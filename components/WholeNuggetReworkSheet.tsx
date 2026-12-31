'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Eye, FileText, Sparkles, X } from 'lucide-react'
import { useModalDialog } from '@/components/useModalDialog'
import ToggleSwitch from '@/components/ToggleSwitch'
import LlmProviderPicker, { useLlmProviderChoice } from '@/components/LlmProviderPicker'
import { AiUsageBadge } from '@/components/AiUsageToast'
import { getSavedLocalModel, recordAiUsage } from '@/lib/aiTelemetry'
import type { AiUsageSummary } from '@/lib/aiUsage'
import { normalizeToHtml } from '@/lib/content'
import {
  DOCUMENT_REWORK_ACTIONS,
  type DocumentReworkActionId,
} from '@/lib/documentRework'
import type { DossierMeta } from '@/lib/dossierMeta'

interface WholeNuggetReworkSheetProps {
  open: boolean
  onClose: () => void
  /** Current editor HTML (unsaved edits included; original nugget is never mutated). */
  contentHtml: string
  originalTitle: string
  domainId: string
  sourceUrl: string
  sourceLabel: string
  aiChatUrl: string
  tags: string[]
  dossierMeta: DossierMeta | null
  /** Called with the newly created nugget's id after POST /api/nuggets succeeds. */
  onCreated: (newNuggetId: string) => void
}

interface ReworkResult {
  markdown: string
  providerLabel: string
  model: string
  sourceChars: number
  resultChars: number
  aiUsage: AiUsageSummary | null
}

/**
 * Native modal `<dialog>` sheet for whole-nugget AI polishing on `/edit/[id]`.
 *
 * Deliberately NEVER overwrites the original nugget in-place (which would
 * invalidate highlights, bookmarks, and W3C text-quote anchors). Instead, the
 * user picks combinable polish actions + optional free-text instructions,
 * reviews the reworked Markdown (rendered preview or editable source), adjusts
 * the title & analysis toggle, and creates a brand-new nugget.
 */
export default function WholeNuggetReworkSheet({
  open,
  onClose,
  contentHtml,
  originalTitle,
  domainId,
  sourceUrl,
  sourceLabel,
  aiChatUrl,
  tags,
  dossierMeta,
  onCreated,
}: WholeNuggetReworkSheetProps) {
  const titleId = useId()
  const surfaceRef = useRef<HTMLDivElement>(null)

  const [selectedActions, setSelectedActions] = useState<DocumentReworkActionId[]>([])
  const [customPrompt, setCustomPrompt] = useState('')
  const [provider, setProvider] = useLlmProviderChoice()
  const [loading, setLoading] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ReworkResult | null>(null)
  const [editedMarkdown, setEditedMarkdown] = useState('')
  const [previewMode, setPreviewMode] = useState<'rendered' | 'markdown'>('rendered')
  const [newTitle, setNewTitle] = useState('')
  const [analyzeNow, setAnalyzeNow] = useState(true)

  const handleClose = useCallback(() => {
    setError(null)
    setResult(null)
    setEditedMarkdown('')
    setPreviewMode('rendered')
    onClose()
  }, [onClose])

  const dialogRef = useModalDialog(open, handleClose, surfaceRef)

  const toggleAction = (id: DocumentReworkActionId) => {
    const picked = DOCUMENT_REWORK_ACTIONS.find(a => a.id === id)
    if (!picked) return
    setSelectedActions(prev => {
      if (prev.includes(id)) return prev.filter(a => a !== id)
      // Drop conflicting actions in the same exclusive group (e.g. ~50% vs ~25%).
      const filtered = picked.exclusiveGroup
        ? prev.filter(existingId => {
            const existing = DOCUMENT_REWORK_ACTIONS.find(a => a.id === existingId)
            return existing?.exclusiveGroup !== picked.exclusiveGroup
          })
        : prev
      return [...filtered, id]
    })
  }

  useEffect(() => {
    if (!loading) return
    const started = Date.now()
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [loading])

  const runRework = async () => {
    if (loading || creating) return
    setLoading(true)
    setElapsedSec(0)
    setError(null)
    try {
      const res = await fetch('/api/rework/document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentHtml,
          actions: selectedActions,
          prompt: customPrompt,
          title: originalTitle,
          provider,
          localModel: getSavedLocalModel() || undefined,
        }),
      })

      let payload: Record<string, unknown> | null = null
      const contentType = res.headers.get('content-type') ?? ''

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}))
        throw new Error(
          (typeof errBody?.error === 'string' && errBody.error) ||
            `KI-Überarbeitung fehlgeschlagen (HTTP ${res.status}).`,
        )
      }

      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        const parseFrame = (frame: string): Record<string, unknown> | null => {
          let parsed: Record<string, unknown> | null = null
          for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (!raw) continue
            try {
              parsed = JSON.parse(raw) as Record<string, unknown>
            } catch {
              /* ignore malformed event */
            }
          }
          return parsed
        }

        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split(/\r?\n\r?\n/)
          buffer = parts.pop() ?? ''
          for (const part of parts) {
            const event = parseFrame(part)
            if (event) payload = event
          }
        }
        buffer += decoder.decode()
        if (buffer.trim()) {
          const event = parseFrame(buffer)
          if (event) payload = event
        }

        if (!payload) {
          throw new Error('Verbindung während der KI-Überarbeitung unterbrochen — bitte erneut versuchen.')
        }
        if (payload.ok === false) {
          throw new Error(
            typeof payload.error === 'string' && payload.error
              ? payload.error
              : 'KI-Überarbeitung fehlgeschlagen.',
          )
        }
      } else {
        payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
      }

      const data = payload as Record<string, unknown>
      if (typeof data.markdown !== 'string' || !data.markdown.trim()) {
        throw new Error('KI lieferte ein leeres Ergebnis.')
      }

      const recordedUsage = recordAiUsage(data.aiUsage, 'Komplett-Überarbeitung')
      const next: ReworkResult = {
        markdown: data.markdown,
        providerLabel: (typeof data.providerLabel === 'string' && data.providerLabel) || 'KI',
        model: typeof data.model === 'string' ? data.model : '',
        sourceChars: Number(data.sourceChars) || 0,
        resultChars: Number(data.resultChars) || 0,
        aiUsage: recordedUsage,
      }
      setResult(next)
      setEditedMarkdown(next.markdown)
      setPreviewMode('rendered')
      setNewTitle(originalTitle.trim() ? `${originalTitle.trim()} (überarbeitet)` : '')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'KI-Überarbeitung fehlgeschlagen.')
    } finally {
      setLoading(false)
      setElapsedSec(0)
    }
  }

  const createNewNugget = async () => {
    if (!editedMarkdown.trim() || creating || loading) return
    setCreating(true)
    setError(null)
    try {
      const res = await fetch('/api/nuggets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim() || undefined,
          contentMarkdown: editedMarkdown,
          domainId: domainId || null,
          sourceUrl: sourceUrl.trim() || null,
          sourceLabel: sourceLabel.trim() || null,
          aiChatUrl: aiChatUrl.trim() || null,
          tags,
          dossierMeta: dossierMeta ?? undefined,
          // Text was already polished explicitly — never run a second AI rewrite.
          reviseContent: false,
          analyze: analyzeNow,
          provider,
          localModel: getSavedLocalModel() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.id) {
        throw new Error(data?.error || `Anlegen fehlgeschlagen (HTTP ${res.status}).`)
      }
      if (data?.aiUsage) recordAiUsage(data.aiUsage, 'Konzept-Analyse')
      handleClose()
      onCreated(data.id as string)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Neues Nugget konnte nicht angelegt werden.')
    } finally {
      setCreating(false)
    }
  }

  const previewHtml = useMemo(
    () => (result && previewMode === 'rendered' ? normalizeToHtml(editedMarkdown) : ''),
    [result, previewMode, editedMarkdown],
  )

  const deltaLabel = useMemo(() => {
    if (!result || result.sourceChars <= 0) return null
    const liveChars = editedMarkdown.trim().length
    const pct = Math.round(((liveChars - result.sourceChars) / result.sourceChars) * 100)
    const sign = pct > 0 ? '+' : ''
    return `${result.sourceChars.toLocaleString('de-DE')} → ${liveChars.toLocaleString('de-DE')} Zeichen (${sign}${pct} %)`
  }, [result, editedMarkdown])

  const busy = loading || creating

  return (
    <dialog
      ref={dialogRef}
      className="nugget-sheet-dialog no-print"
      aria-labelledby={titleId}
      {...({ closedby: busy ? 'none' : 'any' } as Record<string, string>)}
    >
      <div
        ref={surfaceRef}
        className="nugget-sheet-surface"
        style={{ maxWidth: '42rem' }}
      >
        <div className="nugget-sheet-handle" aria-hidden="true" />
        <div
          className="flex items-center justify-between gap-2 px-4 pt-1 pb-3 flex-shrink-0"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {result && !busy && (
              <button
                type="button"
                onClick={() => {
                  setResult(null)
                  setError(null)
                }}
                aria-label="Zurück zur Auswahl"
                className="flex items-center justify-center p-1 rounded-lg"
                style={{ color: 'var(--muted)' }}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <h1 id={titleId} className="text-sm font-semibold inline-flex items-center gap-1.5 truncate" style={{ color: 'var(--ink)' }}>
              <Sparkles size={15} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
              {result ? 'Vorschau · Als neues Nugget' : 'Ganzes Nugget mit KI überarbeiten'}
            </h1>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleClose}
            aria-label="Schließen"
            className="flex items-center justify-center p-1.5 rounded-lg disabled:opacity-40"
            style={{ color: 'var(--muted)' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="nugget-sheet-body px-4 py-4 flex flex-col gap-4">
          {!result ? (
            <>
              <p
                className="text-xs leading-relaxed px-3 py-2 rounded-xl"
                style={{ background: 'var(--warm)', color: 'var(--muted)' }}
              >
                Das Ergebnis wird als <strong style={{ color: 'var(--ink)' }}>neues Nugget</strong> angelegt —
                dein Original, alle Markierungen und Lesezeichen bleiben unverändert.
              </p>

              <LlmProviderPicker
                value={provider}
                onChange={setProvider}
                disabled={busy}
              />

              <section className="flex flex-col gap-2">
                <h2 className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
                  Aktionen (kombinierbar)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {DOCUMENT_REWORK_ACTIONS.map(action => {
                    const active = selectedActions.includes(action.id)
                    return (
                      <button
                        key={action.id}
                        type="button"
                        disabled={busy}
                        onClick={() => toggleAction(action.id)}
                        aria-pressed={active}
                        className="text-left px-3 py-2.5 rounded-xl flex items-start gap-2.5 transition-colors disabled:opacity-50"
                        style={{
                          background: active
                            ? 'color-mix(in srgb, var(--accent) 10%, var(--bg))'
                            : 'var(--bg)',
                          border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                        }}
                      >
                        <span
                          className="mt-0.5 w-4 h-4 rounded-md flex items-center justify-center flex-shrink-0"
                          style={{
                            background: active ? 'var(--accent)' : 'transparent',
                            border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                            color: '#fff',
                          }}
                        >
                          {active && <Check size={11} />}
                        </span>
                        <span className="flex flex-col min-w-0">
                          <span className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
                            {action.label}
                          </span>
                          <span className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>
                            {action.hint}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>

              <section className="flex flex-col gap-1.5">
                <label
                  htmlFor={`${titleId}-prompt`}
                  className="text-[11px] font-medium tracking-widest uppercase"
                  style={{ color: 'var(--muted)' }}
                >
                  Zusätzliche Anweisung (optional)
                </label>
                <textarea
                  id={`${titleId}-prompt`}
                  value={customPrompt}
                  onChange={e => setCustomPrompt(e.target.value)}
                  disabled={busy}
                  rows={3}
                  placeholder="z. B. Fachbegriffe im Original lassen, am Ende 3 Kernthesen als Liste ergänzen…"
                  className="w-full text-sm px-3 py-2 rounded-xl outline-none resize-none"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                />
              </section>
            </>
          ) : (
            <>
              {/* Provider, tokens/cost & length comparison */}
              <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full"
                    style={{ background: 'var(--warm)', color: 'var(--muted)' }}
                  >
                    <Sparkles size={12} style={{ color: 'var(--accent)' }} />
                    {result.providerLabel}{result.model ? ` · ${result.model}` : ''}
                  </span>
                  <AiUsageBadge usage={result.aiUsage} />
                </div>
                {deltaLabel && (
                  <span className="tabular-nums" style={{ color: 'var(--muted)' }}>
                    {deltaLabel}
                  </span>
                )}
              </div>

              {/* Editable title for the new nugget */}
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor={`${titleId}-new-title`}
                  className="text-[11px] font-medium tracking-widest uppercase"
                  style={{ color: 'var(--muted)' }}
                >
                  Titel des neuen Nuggets
                </label>
                <input
                  id={`${titleId}-new-title`}
                  value={newTitle}
                  onChange={e => setNewTitle(e.target.value)}
                  disabled={busy}
                  placeholder="Leer lassen = KI erzeugt Titel"
                  className="w-full text-sm px-3 py-2 rounded-xl outline-none"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                />
              </div>

              {/* Rendered preview / raw Markdown switcher */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
                    Überarbeiteter Inhalt
                  </span>
                  <div
                    className="inline-flex rounded-lg p-0.5 text-xs"
                    style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewMode('rendered')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors"
                      style={previewMode === 'rendered'
                        ? { background: 'var(--surface)', color: 'var(--ink)', fontWeight: 500 }
                        : { color: 'var(--muted)' }}
                    >
                      <Eye size={12} />
                      Vorschau
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMode('markdown')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors"
                      style={previewMode === 'markdown'
                        ? { background: 'var(--surface)', color: 'var(--ink)', fontWeight: 500 }
                        : { color: 'var(--muted)' }}
                    >
                      <FileText size={12} />
                      Markdown
                    </button>
                  </div>
                </div>

                {previewMode === 'rendered' ? (
                  <div
                    className="nugget-content px-3.5 py-3 rounded-xl max-h-72 overflow-y-auto text-sm"
                    style={{
                      background: 'var(--bg)',
                      border: '1px solid var(--border)',
                      overscrollBehavior: 'contain',
                    }}
                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                  />
                ) : (
                  <textarea
                    value={editedMarkdown}
                    onChange={e => setEditedMarkdown(e.target.value)}
                    disabled={busy}
                    rows={12}
                    className="w-full text-xs font-mono px-3 py-2.5 rounded-xl outline-none resize-y"
                    style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                  />
                )}
              </div>

              {/* Analysis toggle */}
              <div
                className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl"
                style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
              >
                <div className="flex flex-col min-w-0">
                  <span className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
                    Konzepte direkt analysieren
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    Aus = Sammelmodus (später in Details auslösbar)
                  </span>
                </div>
                <ToggleSwitch
                  checked={analyzeNow}
                  onChange={() => setAnalyzeNow(a => !a)}
                  disabled={busy}
                  label="Konzepte direkt analysieren"
                />
              </div>
            </>
          )}

          {error && (
            <p className="text-xs px-3 py-2 rounded-lg" style={{ background: 'var(--warm)', color: 'var(--act-delete)' }}>
              {error}
            </p>
          )}
        </div>

        {/* Sticky footer actions */}
        <div
          className="flex items-center justify-end gap-2 px-4 py-3 flex-shrink-0"
          style={{ borderTop: '1px solid var(--border)' }}
        >
          {!result ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={handleClose}
                className="text-xs px-3 py-1.5 rounded-lg disabled:opacity-40"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                Abbrechen
              </button>
              <button
                type="button"
                disabled={busy || !contentHtml.trim()}
                onClick={() => void runRework()}
                className="inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 rounded-lg transition-all active:scale-95 disabled:opacity-50"
                style={{ background: 'var(--accent)', color: 'white' }}
              >
                <Sparkles size={13} />
                {loading
                  ? elapsedSec > 0
                    ? `KI überarbeitet… (${elapsedSec} s)`
                    : 'KI überarbeitet…'
                  : 'Überarbeiten'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setResult(null)
                  setError(null)
                }}
                className="text-xs px-3 py-1.5 rounded-lg disabled:opacity-40"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                Anweisung anpassen
              </button>
              <button
                type="button"
                disabled={busy || !editedMarkdown.trim()}
                onClick={() => void createNewNugget()}
                className="inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 rounded-lg transition-all active:scale-95 disabled:opacity-50"
                style={{ background: 'var(--accent)', color: 'white' }}
              >
                <Sparkles size={13} />
                {creating ? (analyzeNow ? 'Legt an & analysiert…' : 'Legt an…') : 'Als neues Nugget anlegen'}
              </button>
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
