'use client'

import { useCallback, useEffect, useState } from 'react'
import { Cpu, Download, Laptop, Loader2, PowerOff, RefreshCw, Sparkles, Wand2 } from 'lucide-react'
import type { LlmProviderChoice } from '@/lib/aiUsage'
import {
  getSavedLocalModel,
  getSavedProviderChoice,
  saveLocalModel,
  saveProviderChoice,
  subscribeLocalModel,
  subscribeProviderChoice,
} from '@/lib/aiTelemetry'

export interface LocalModelOption {
  id: string
  state: 'loaded' | 'not-loaded' | 'unknown'
  quantization?: string
  maxContextLength?: number
}

export interface LlmStatusSnapshot {
  preference: string
  order: ('local' | 'anthropic' | 'gemini')[]
  local: {
    configured: boolean
    reachable: boolean
    activeModel: string | null
    models: LocalModelOption[]
    error?: string | null
  }
  anthropic: {
    configured: boolean
    model: string
  }
  gemini: {
    configured: boolean
    model: string
  }
}

const STATUS_TTL_MS = 60_000
let cachedStatus: LlmStatusSnapshot | null = null
let cachedAt = 0
let inflightStatus: Promise<LlmStatusSnapshot | null> | null = null

export async function fetchLlmStatusCached(force = false): Promise<LlmStatusSnapshot | null> {
  if (!force && cachedStatus && Date.now() - cachedAt < STATUS_TTL_MS) {
    return cachedStatus
  }
  if (!inflightStatus || force) {
    inflightStatus = fetch('/api/llm/status', { cache: 'no-store' })
      .then(r => (r.ok ? (r.json() as Promise<LlmStatusSnapshot>) : null))
      .then(data => {
        if (data) {
          cachedStatus = data
          cachedAt = Date.now()
        }
        return data
      })
      .catch(() => null)
      .finally(() => {
        inflightStatus = null
      })
  }
  return inflightStatus
}

/**
 * Shared hook keeping the user's selected LLM provider (`auto` | `local` |
 * `anthropic` | `gemini`) persisted in `localStorage` and synchronized across
 * all open AI dialogs/forms in the same tab.
 */
export function useLlmProviderChoice(): [LlmProviderChoice, (next: LlmProviderChoice) => void] {
  const [choice, setChoice] = useState<LlmProviderChoice>('auto')

  useEffect(() => {
    const sync = () => setChoice(getSavedProviderChoice())
    const raf = requestAnimationFrame(sync)
    const unsub = subscribeProviderChoice(setChoice)
    return () => {
      cancelAnimationFrame(raf)
      unsub()
    }
  }, [])

  const update = useCallback((next: LlmProviderChoice) => {
    setChoice(next)
    saveProviderChoice(next)
  }, [])

  return [choice, update]
}

/**
 * Shared hook keeping the user's selected LM Studio model ID persisted in
 * `localStorage` and synchronized across all open AI dialogs/forms.
 */
export function useLlmLocalModel(): [string, (next: string) => void] {
  const [model, setModel] = useState<string>('')

  useEffect(() => {
    const sync = () => setModel(getSavedLocalModel())
    const raf = requestAnimationFrame(sync)
    const unsub = subscribeLocalModel(setModel)
    return () => {
      cancelAnimationFrame(raf)
      unsub()
    }
  }, [])

  const update = useCallback((next: string) => {
    setModel(next)
    saveLocalModel(next)
  }, [])

  return [model, update]
}

interface LlmProviderPickerProps {
  value: LlmProviderChoice
  onChange: (next: LlmProviderChoice) => void
  disabled?: boolean
  /** Tighter single-row styling for narrow spaces like BubbleMenu popovers. */
  compact?: boolean
  label?: string
  className?: string
}

const OPTIONS: {
  id: LlmProviderChoice
  label: string
  shortLabel: string
  Icon: typeof Sparkles
}[] = [
  { id: 'auto',      label: 'Auto',        shortLabel: 'Auto',   Icon: Wand2 },
  { id: 'local',     label: 'LM Studio',   shortLabel: 'Mac',    Icon: Laptop },
  { id: 'anthropic', label: 'Claude',      shortLabel: 'Claude', Icon: Cpu },
  { id: 'gemini',    label: 'Gemini Neon', shortLabel: 'Neon',   Icon: Sparkles },
]

export default function LlmProviderPicker({
  value,
  onChange,
  disabled = false,
  compact = false,
  label = 'KI-Modell',
  className = '',
}: LlmProviderPickerProps) {
  const [status, setStatus] = useState<LlmStatusSnapshot | null>(cachedStatus)
  const [localModel, setLocalModel] = useLlmLocalModel()
  const [refreshing, setRefreshing] = useState(false)
  const [loadingModel, setLoadingModel] = useState(false)
  const [unloadingModel, setUnloadingModel] = useState(false)
  const [loadMessage, setLoadMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchLlmStatusCached().then(data => {
      if (!cancelled && data) setStatus(data)
    })
    return () => { cancelled = true }
  }, [])

  const localModels = status?.local.models ?? []
  const effectiveLocalModel =
    (localModel && localModels.some(m => m.id === localModel) ? localModel : '') ||
    status?.local.activeModel ||
    localModels[0]?.id ||
    ''
  const selectedLocalInfo = localModels.find(m => m.id === effectiveLocalModel)

  const refreshStatus = async () => {
    if (refreshing) return
    setRefreshing(true)
    setLoadMessage(null)
    try {
      const fresh = await fetchLlmStatusCached(true)
      if (fresh) setStatus(fresh)
    } finally {
      setRefreshing(false)
    }
  }

  const triggerLoadModel = async () => {
    if (!effectiveLocalModel || loadingModel || disabled) return
    setLoadingModel(true)
    setLoadMessage(null)
    try {
      const res = await fetch('/api/llm/local/load', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: effectiveLocalModel }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setLoadMessage({ kind: 'err', text: data.error || `Laden fehlgeschlagen (HTTP ${res.status}).` })
        return
      }
      const fresh = await fetchLlmStatusCached(true)
      if (fresh) setStatus(fresh)
      setLoadMessage({
        kind: 'ok',
        text: data.alreadyLoaded
          ? 'Modell war bereits geladen.'
          : typeof data.loadTimeSeconds === 'number'
            ? `Geladen in ${data.loadTimeSeconds.toFixed(1)} s.`
            : 'Modell auf dem Mac geladen.',
      })
    } catch {
      setLoadMessage({ kind: 'err', text: 'Netzwerkfehler beim Laden des Modells.' })
    } finally {
      setLoadingModel(false)
    }
  }

  const triggerUnloadModel = async () => {
    if (!effectiveLocalModel || unloadingModel || loadingModel || disabled) return
    setUnloadingModel(true)
    setLoadMessage(null)
    try {
      const res = await fetch('/api/llm/local/unload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: effectiveLocalModel }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setLoadMessage({ kind: 'err', text: data.error || `Entladen fehlgeschlagen (HTTP ${res.status}).` })
        return
      }
      const fresh = await fetchLlmStatusCached(true)
      if (fresh) setStatus(fresh)
      setLoadMessage({
        kind: 'ok',
        text: data.alreadyUnloaded ? 'Modell war bereits entladen.' : 'Modell aus dem Mac-RAM entladen.',
      })
    } catch {
      setLoadMessage({ kind: 'err', text: 'Netzwerkfehler beim Entladen des Modells.' })
    } finally {
      setUnloadingModel(false)
    }
  }

  const dotColor = (id: LlmProviderChoice): string | null => {
    if (!status || id === 'auto') return null
    if (id === 'local') {
      if (status.local.reachable) return 'var(--ul-green)'
      return status.local.configured ? 'var(--warn)' : 'var(--border)'
    }
    if (id === 'anthropic') return status.anthropic.configured ? 'var(--ul-green)' : 'var(--border)'
    if (id === 'gemini') return status.gemini.configured ? 'var(--ul-green)' : 'var(--border)'
    return null
  }

  const hintText = (): string | null => {
    if (!status || compact) return null
    if (value === 'local') {
      if (status.local.reachable) {
        if (selectedLocalInfo?.state === 'not-loaded') {
          return 'Wird beim Start per JIT geladen (Auto-Evict + 5-Min.-TTL) · $0.00'
        }
        return `Mac über Tailscale aktiv (${effectiveLocalModel || 'LM Studio'}) · Auto-Evict / 5-Min.-TTL · $0.00`
      }
      if (status.local.error && status.local.configured) {
        return `LM Studio (Mac): ${status.local.error}`
      }
      return status.local.configured
        ? 'LM Studio auf dem Mac ist derzeit offline / schläft'
        : 'LM Studio (LLM_LOCAL_BASE_URL) auf dem Server nicht konfiguriert'
    }
    if (value === 'anthropic') {
      return status.anthropic.configured
        ? `Anthropic Claude (${status.anthropic.model})`
        : 'ANTHROPIC_API_KEY nicht konfiguriert'
    }
    if (value === 'gemini') {
      return status.gemini.configured
        ? `Google ${status.gemini.model} · $3 / $15 pro 1M Tokens`
        : 'GEMINI_API_KEY auf dem Server noch nicht gesetzt'
    }
    if (status.local.reachable) {
      return `Auto: nutzt zuerst LM Studio (${effectiveLocalModel || status.local.activeModel}) → Cloud-Fallback`
    }
    if (status.anthropic.configured) {
      return `Auto: Mac offline → Claude (${status.anthropic.model})`
    }
    if (status.gemini.configured) {
      return `Auto: Gemini (${status.gemini.model})`
    }
    return null
  }

  const hint = hintText()

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {!compact && label && (
        <span className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
          {label}
        </span>
      )}
      <div
        role="radiogroup"
        aria-label={label}
        className="inline-flex flex-wrap items-center gap-1"
      >
        {OPTIONS.map(opt => {
          const active = value === opt.id
          const dot = dotColor(opt.id)
          const Icon = opt.Icon
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => {
                setLoadMessage(null)
                onChange(opt.id)
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 ${
                compact ? 'text-[11px] px-2 py-1' : 'text-xs px-2.5 py-1.5'
              }`}
              style={{
                background: active ? 'var(--accent-tint)' : 'var(--surface)',
                color: active ? 'var(--accent)' : 'var(--muted)',
                border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                fontWeight: active ? 600 : 400,
              }}
            >
              <Icon size={compact ? 11 : 12} />
              <span>{compact ? opt.shortLabel : opt.label}</span>
              {dot && (
                <span
                  aria-hidden="true"
                  className="inline-block rounded-full flex-shrink-0"
                  style={{ width: '6px', height: '6px', background: dot }}
                />
              )}
            </button>
          )
        })}
      </div>

      {/* LM Studio model selector & on-demand loader over Tailscale */}
      {value === 'local' && status?.local.reachable && localModels.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            aria-label="LM Studio Modell auf dem Mac"
            value={effectiveLocalModel}
            disabled={disabled || loadingModel}
            onChange={e => {
              setLoadMessage(null)
              setLocalModel(e.target.value)
            }}
            className="text-xs px-2 py-1 rounded-lg outline-none min-w-0 max-w-full flex-1"
            style={{
              background: 'var(--surface)',
              color: 'var(--ink)',
              border: '1px solid var(--border)',
            }}
          >
            {localModels.map(m => (
              <option key={m.id} value={m.id}>
                {m.state === 'loaded' ? '● ' : m.state === 'not-loaded' ? '○ ' : ''}
                {m.id}
                {m.state === 'loaded' ? ' (geladen)' : m.state === 'not-loaded' ? ' (bei Bedarf laden)' : ''}
              </option>
            ))}
          </select>
          {selectedLocalInfo?.state === 'not-loaded' && (
            <button
              type="button"
              onClick={() => void triggerLoadModel()}
              disabled={disabled || loadingModel || unloadingModel}
              className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg whitespace-nowrap disabled:opacity-50"
              style={{
                background: 'var(--accent-tint)',
                color: 'var(--accent)',
                border: '1px solid var(--accent)',
              }}
              title="Modell jetzt manuell über Tailscale in LM Studio laden (ohne Vorladen nutzt Nuggets automatisch JIT + 5-Min.-TTL)"
            >
              {loadingModel ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
              <span>{loadingModel ? 'Lädt…' : 'Laden'}</span>
            </button>
          )}
          {selectedLocalInfo?.state === 'loaded' && (
            <button
              type="button"
              onClick={() => void triggerUnloadModel()}
              disabled={disabled || loadingModel || unloadingModel}
              className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg whitespace-nowrap disabled:opacity-50"
              style={{
                background: 'var(--surface)',
                color: 'var(--muted)',
                border: '1px solid var(--border)',
              }}
              title="Modell jetzt aus dem RAM des Macs entladen"
            >
              {unloadingModel ? <Loader2 size={11} className="animate-spin" /> : <PowerOff size={11} />}
              <span>{unloadingModel ? 'Entlädt…' : 'Entladen'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshStatus()}
            disabled={refreshing || loadingModel}
            aria-label="LM Studio Modelle aktualisieren"
            title="LM Studio Modelle auf dem Mac neu abfragen"
            className="p-1 rounded-lg flex-shrink-0 disabled:opacity-40"
            style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      )}

      {value === 'local' && status && !status.local.reachable && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px]" style={{ color: 'var(--warn)' }}>
            {status.local.configured
              ? `Mac/LM Studio nicht erreichbar (${status.local.error || 'offline'})`
              : 'LLM_LOCAL_BASE_URL ist auf dem Server noch nicht gesetzt.'}
          </span>
          {status.local.configured && (
            <button
              type="button"
              onClick={() => void refreshStatus()}
              disabled={refreshing}
              className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              <RefreshCw size={10} className={refreshing ? 'animate-spin' : ''} />
              Prüfen
            </button>
          )}
        </div>
      )}

      {loadMessage && (
        <p
          className="text-[11px] leading-snug"
          style={{ color: loadMessage.kind === 'err' ? 'var(--act-delete)' : 'var(--accent)' }}
        >
          {loadMessage.text}
        </p>
      )}

      {hint && (
        <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
          {hint}
        </p>
      )}
    </div>
  )
}
