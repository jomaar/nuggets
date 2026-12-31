'use client'

import { useCallback, useEffect, useState } from 'react'
import { Cpu, Laptop, Sparkles, Wand2 } from 'lucide-react'
import type { LlmProviderChoice } from '@/lib/aiUsage'
import {
  getSavedProviderChoice,
  saveProviderChoice,
  subscribeProviderChoice,
} from '@/lib/aiTelemetry'

interface LlmStatusSnapshot {
  preference: string
  order: ('local' | 'anthropic' | 'gemini')[]
  local: {
    configured: boolean
    reachable: boolean
    activeModel: string | null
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

async function fetchLlmStatusCached(): Promise<LlmStatusSnapshot | null> {
  if (cachedStatus && Date.now() - cachedAt < STATUS_TTL_MS) {
    return cachedStatus
  }
  if (!inflightStatus) {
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

  useEffect(() => {
    let cancelled = false
    fetchLlmStatusCached().then(data => {
      if (!cancelled && data) setStatus(data)
    })
    return () => { cancelled = true }
  }, [])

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
        return `Mac über Tailscale aktiv (${status.local.activeModel || 'geladenes Modell'}) · $0.00`
      }
      return status.local.configured
        ? 'LM Studio auf dem Mac ist derzeit offline / schläft'
        : 'LM Studio (LLM_LOCAL_BASE_URL) nicht konfiguriert'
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
    // Auto mode summary
    if (status.local.reachable) {
      return `Auto: nutzt zuerst LM Studio (${status.local.activeModel}) → Cloud-Fallback`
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
    <div className={`flex flex-col gap-1 ${className}`}>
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
              onClick={() => onChange(opt.id)}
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
      {hint && (
        <p className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
          {hint}
        </p>
      )}
    </div>
  )
}
