'use client'

import { useEffect, useRef, useState } from 'react'
import {
  X, Sparkles, Check, Maximize2, Minimize2, Loader2, Send,
  Lightbulb, AlertTriangle, Wand2, Layers, Compass, RefreshCw,
} from 'lucide-react'
import {
  markColorVar, markDimension, type MarkScheme,
} from '@/lib/marking'
import type { MarkTemplateView } from '@/lib/markTemplates'
import type { MarkCoachAdvice, MarkCoachSuggestion } from '@/lib/markCoach'
import type { MarkCoachTarget } from '@/components/NuggetEditor'
import { commentMarkdownToHtml } from '@/lib/content'
import { openKnowledgeCompass } from '@/components/KnowledgeCompass'
import LlmProviderPicker, { useLlmProviderChoice } from '@/components/LlmProviderPicker'
import { AiUsageBadge } from '@/components/AiUsageToast'
import { getSavedLocalModel, getSavedProviderChoice, recordAiUsage } from '@/lib/aiTelemetry'
import type { AiUsageSummary, LlmProviderChoice } from '@/lib/aiUsage'

interface FollowUpTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  providerLabel?: string
  model?: string
  aiUsage?: AiUsageSummary | null
}

const FOLLOWUP_STARTERS = [
  'Warum genau diese Farbe und nicht Gelb oder Blau?',
  'Geht es noch sparsamer — welche 1 Markierung reicht?',
  'Wie grenze ich hier Highlight und Unterstreichung ab?',
]

interface MarkCoachSheetProps {
  nuggetId: string
  target: MarkCoachTarget
  templates: MarkTemplateView[] | null
  activeTemplateId: string | null
  onApplyTemplate: (scheme: MarkScheme, templateId: string) => Promise<void>
  onClose: () => void
}

/**
 * Contextual "Markier-Coach" ("Training on the Job") bottom sheet / side panel.
 *
 * Analyses a user-selected passage via `POST /api/mark-coach`, explains which
 * template & 6-colour/2-level marks fit best and WHY, and lets the user apply
 * individual suggestions (or all at once) directly into the live Tiptap reader
 * with one click.
 */
export default function MarkCoachSheet({
  nuggetId,
  target,
  templates,
  activeTemplateId,
  onApplyTemplate,
  onClose,
}: MarkCoachSheetProps) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [advice, setAdvice] = useState<MarkCoachAdvice | null>(null)
  const [providerInfo, setProviderInfo] = useState<string>('')
  const [initialUsage, setInitialUsage] = useState<AiUsageSummary | null>(null)
  const [provider, setProvider] = useLlmProviderChoice()
  const [requestedProvider, setRequestedProvider] = useState<LlmProviderChoice>(() => getSavedProviderChoice())
  const [appliedKeys, setAppliedKeys] = useState<Record<string, boolean>>({})
  const [applyWarning, setApplyWarning] = useState('')
  const [applyingTemplate, setApplyingTemplate] = useState(false)
  const [templateAppliedJustNow, setTemplateAppliedJustNow] = useState(false)
  const [expanded, setExpanded] = useState(false)

  // Follow-up conversation inside the same coaching session
  const [turns, setTurns] = useState<FollowUpTurn[]>([])
  const [question, setQuestion] = useState('')
  const [sending, setSending] = useState(false)
  const [followupError, setFollowupError] = useState('')
  const [reloadNonce, setReloadNonce] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const turnSeqRef = useRef(0)

  // Fetch initial structured coaching advice on mount (or explicit retry / provider change)
  useEffect(() => {
    let cancelled = false
    fetch('/api/mark-coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nuggetId,
        selectedText: target.selectedText,
        surroundingText: target.surroundingText,
        provider: requestedProvider,
        localModel: getSavedLocalModel() || undefined,
      }),
    })
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(data.error || `Anfrage fehlgeschlagen (HTTP ${res.status}).`)
        }
        return data
      })
      .then(data => {
        if (cancelled) return
        setAdvice(data.advice ?? null)
        setInitialUsage(recordAiUsage(data.aiUsage, 'Markier-Coach'))
        setProviderInfo(
          data.providerLabel && data.model
            ? `${data.providerLabel} · ${data.model}`
            : data.model || '',
        )
        setError('')
      })
      .catch(err => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Markier-Coach nicht erreichbar.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [nuggetId, target.selectedText, target.surroundingText, reloadNonce, requestedProvider])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (turns.length > 0 && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [turns, sending])

  const suggestionKey = (s: MarkCoachSuggestion, idx: number) =>
    `${idx}:${s.kind}:${s.color}:${s.quote}`

  const handleApplyOne = (s: MarkCoachSuggestion, idx: number) => {
    setApplyWarning('')
    const ok = target.applyMark(s.quote, s.kind, s.color)
    if (ok) {
      setAppliedKeys(prev => ({ ...prev, [suggestionKey(s, idx)]: true }))
    } else {
      setApplyWarning(
        `Die Stelle „${s.quote.slice(0, 42)}“ konnte im Text nicht exakt zugeordnet werden — bitte manuell markieren.`,
      )
    }
  }

  const handleApplyAll = () => {
    if (!advice) return
    setApplyWarning('')
    let missed = 0
    const nextApplied: Record<string, boolean> = { ...appliedKeys }
    advice.suggestions.forEach((s, idx) => {
      const k = suggestionKey(s, idx)
      if (nextApplied[k]) return
      const ok = target.applyMark(s.quote, s.kind, s.color)
      if (ok) nextApplied[k] = true
      else missed++
    })
    setAppliedKeys(nextApplied)
    if (missed > 0) {
      setApplyWarning(
        `${missed} Vorschlag${missed > 1 ? 'e' : ''} konnte${missed > 1 ? 'n' : ''} nicht automatisch gesetzt werden — bitte kurz von Hand markieren.`,
      )
    }
  }

  // Match recommendedTemplate against loaded templates so user can apply with 1 click
  const matchedTemplate =
    advice && templates
      ? templates.find(
          t => t.name.toLowerCase() === advice.recommendedTemplate.toLowerCase(),
        ) ?? null
      : null
  const isRecommendedAlreadyActive =
    Boolean(matchedTemplate && activeTemplateId && matchedTemplate.id === activeTemplateId)

  const handleAdoptRecommendedTemplate = async () => {
    if (!matchedTemplate || applyingTemplate) return
    setApplyingTemplate(true)
    try {
      await onApplyTemplate(matchedTemplate.scheme, matchedTemplate.id)
      setTemplateAppliedJustNow(true)
    } finally {
      setApplyingTemplate(false)
    }
  }

  const sendFollowUp = async (rawQ: string) => {
    const q = rawQ.trim()
    if (!q || sending) return
    setSending(true)
    setFollowupError('')
    setQuestion('')

    const userTurn: FollowUpTurn = { id: `u-${++turnSeqRef.current}`, role: 'user', content: q }
    const history = turns.map(t => ({ role: t.role, content: t.content }))
    setTurns(prev => [...prev, userTurn])

    const summary = advice
      ? [
          `Vorlage: ${advice.recommendedTemplate} (${advice.templateReason})`,
          `Faustregel: ${advice.ruleOfThumb}`,
          ...advice.suggestions.map(
            s => `- ${s.kind === 'hl' ? 'Highlight' : 'Unterstreichung'} ${s.color} (${s.label}): „${s.quote}“ → ${s.why}`,
          ),
        ].join('\n')
      : ''

    try {
      const res = await fetch('/api/mark-coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nuggetId,
          selectedText: target.selectedText,
          surroundingText: target.surroundingText,
          question: q,
          previousAdviceSummary: summary,
          history,
          provider,
          localModel: getSavedLocalModel() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setFollowupError(data.error || `Anfrage fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      const recordedUsage = recordAiUsage(data.aiUsage, 'Markier-Coach Nachfrage')
      setTurns(prev => [
        ...prev,
        {
          id: `a-${++turnSeqRef.current}`,
          role: 'assistant',
          content: data.answer || '',
          providerLabel: data.providerLabel,
          model: data.model,
          aiUsage: recordedUsage,
        },
      ])
    } catch {
      setFollowupError('Netzwerkfehler — bitte erneut versuchen.')
    } finally {
      setSending(false)
    }
  }

  const unappliedCount = advice
    ? advice.suggestions.filter((s, idx) => !appliedKeys[suggestionKey(s, idx)]).length
    : 0

  return (
    <div
      role="dialog"
      aria-modal={false}
      aria-label="KI Markier-Coach"
      className={[
        'fixed z-[65] flex flex-col sheet-enter no-print',
        expanded
          ? 'inset-0'
          : 'left-0 right-0 bottom-0 h-[66dvh] sm:left-auto sm:right-4 sm:bottom-4 sm:w-[460px] sm:h-[min(680px,82dvh)] sm:rounded-2xl overflow-hidden',
      ].join(' ')}
      style={{
        background: 'var(--surface)',
        border: expanded ? 'none' : '1px solid var(--border)',
        boxShadow: '0 -8px 40px rgba(0,0,0,0.22)',
        paddingTop: expanded ? 'env(safe-area-inset-top)' : undefined,
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center gap-2 px-4 pt-3 pb-2.5 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <Sparkles size={16} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
            Markier-Coach · Training on the Job
          </h2>
          <p className="text-xs truncate mt-0.5" style={{ color: 'var(--ink)' }} title={target.selectedText}>
            „{target.selectedText.length > 72 ? `${target.selectedText.slice(0, 72)}…` : target.selectedText}“
          </p>
        </div>
        <button
          type="button"
          onClick={() => openKnowledgeCompass('marks')}
          aria-label="Farbsystem-Guide im Kompass öffnen"
          title="Farbsystem-Guide öffnen"
          className="p-1.5 rounded-lg"
          style={{ color: 'var(--accent)', border: '1px solid var(--border)' }}
        >
          <Compass size={15} />
        </button>
        <button
          type="button"
          onClick={() => setExpanded(e => !e)}
          aria-pressed={expanded}
          aria-label={expanded ? 'Vollbild verlassen' : 'Vollbild'}
          className="p-1.5 rounded-lg"
          style={
            expanded
              ? { color: '#fff', background: 'var(--accent)', border: '1px solid var(--accent)' }
              : { color: 'var(--muted)', border: '1px solid var(--border)' }
          }
        >
          {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Schließen"
          className="p-1.5 rounded-lg"
          style={{ color: 'var(--muted)' }}
        >
          <X size={17} />
        </button>
      </div>

      {/* Provider switcher bar (re-runs initial analysis on explicit change) */}
      <div
        className="px-4 py-2 flex items-center justify-between gap-2 flex-wrap flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg)' }}
      >
        <LlmProviderPicker
          value={provider}
          onChange={next => {
            setProvider(next)
            setRequestedProvider(next)
            setLoading(true)
            setError('')
            setReloadNonce(n => n + 1)
          }}
          disabled={loading || sending}
          compact
        />
        {initialUsage && <AiUsageBadge usage={initialUsage} />}
      </div>

      {/* Body */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5"
        style={{ overscrollBehavior: 'contain' }}
      >
        {loading && (
          <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
            <Loader2 size={22} className="animate-spin" style={{ color: 'var(--accent)' }} />
            <p className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
              Analysiere Struktur, Aussage & Schlüsselwörter…
            </p>
            <p className="text-[11px] max-w-xs" style={{ color: 'var(--muted)' }}>
              Prüft passendes Raster, Highlight (Aussage) vs. Unterstreichung (Wortlaut) und eine klare Lern-Regel.
            </p>
          </div>
        )}

        {!loading && error && (
          <div
            className="rounded-xl p-3.5 flex flex-col gap-2.5"
            style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
          >
            <p className="text-xs" style={{ color: 'var(--act-delete)' }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => {
                setLoading(true)
                setError('')
                setReloadNonce(n => n + 1)
              }}
              className="self-start inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              <RefreshCw size={13} />
              Erneut versuchen
            </button>
          </div>
        )}

        {!loading && advice && (
          <>
            {/* Recommended Template Strip */}
            <div
              className="rounded-xl p-3 flex flex-col gap-2"
              style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--ink)' }}>
                  <Layers size={13} style={{ color: 'var(--accent)' }} />
                  Empfohlenes Raster: {advice.recommendedTemplate}
                </span>
                {matchedTemplate && (isRecommendedAlreadyActive || templateAppliedJustNow ? (
                  <span
                    className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full"
                    style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                  >
                    <Check size={12} />
                    Aktiv
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={handleAdoptRecommendedTemplate}
                    disabled={applyingTemplate}
                    className="text-[11px] font-medium px-2.5 py-1 rounded-full transition-opacity disabled:opacity-50"
                    style={{ background: 'var(--accent)', color: '#fff' }}
                  >
                    {applyingTemplate ? 'Übernehme…' : `Raster „${matchedTemplate.name}“ aktivieren`}
                  </button>
                ))}
              </div>
              {advice.templateReason && (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                  {advice.templateReason}
                </p>
              )}
            </div>

            {/* Concrete 1-Click Suggestions */}
            {advice.suggestions.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[11px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--muted)' }}
                  >
                    Konkreter Vorschlag ({advice.suggestions.length})
                  </span>
                  {unappliedCount > 0 && (
                    <button
                      type="button"
                      onClick={handleApplyAll}
                      className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-lg transition-transform active:scale-95"
                      style={{ background: 'var(--accent)', color: '#fff' }}
                    >
                      <Wand2 size={12} />
                      Alle anwenden ({unappliedCount})
                    </button>
                  )}
                </div>

                {applyWarning && (
                  <p className="text-[11px]" style={{ color: 'var(--act-delete)' }}>
                    {applyWarning}
                  </p>
                )}

                {advice.suggestions.map((s, idx) => {
                  const k = suggestionKey(s, idx)
                  const applied = Boolean(appliedKeys[k])
                  const dim = markDimension(s.color)
                  const styleVar = markColorVar(s.kind, s.color)
                  const isHl = s.kind === 'hl'

                  return (
                    <div
                      key={k}
                      className="rounded-xl p-3 flex flex-col gap-2"
                      style={{
                        background: 'var(--bg)',
                        border: applied ? '1px solid var(--accent)' : '1px solid var(--border)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="flex-shrink-0"
                            style={
                              isHl
                                ? {
                                    width: 14,
                                    height: 14,
                                    borderRadius: '50%',
                                    background: styleVar,
                                    border: '1px solid var(--swatch-border)',
                                  }
                                : {
                                    width: 14,
                                    height: 14,
                                    borderRadius: 4,
                                    background: 'var(--surface)',
                                    border: '1px solid var(--swatch-border)',
                                    boxShadow: `inset 0 -3.5px 0 ${styleVar}`,
                                  }
                            }
                          />
                          <span className="text-xs font-semibold truncate" style={{ color: 'var(--ink)' }}>
                            {s.label}
                          </span>
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded-md flex-shrink-0"
                            style={{ background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--border)' }}
                          >
                            {isHl ? 'Highlight · Aussage' : 'Linie · Wortlaut'} · {dim.name}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleApplyOne(s, idx)}
                          disabled={applied}
                          className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0 transition-transform active:scale-95 disabled:opacity-70"
                          style={
                            applied
                              ? { background: 'var(--accent-tint)', color: 'var(--accent)' }
                              : { background: 'var(--surface)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                          }
                        >
                          {applied ? (
                            <>
                              <Check size={12} />
                              Gesetzt
                            </>
                          ) : (
                            'Anwenden'
                          )}
                        </button>
                      </div>

                      {/* Real colour-styled preview of the exact quote */}
                      <p
                        className="text-sm leading-relaxed px-2.5 py-1.5 rounded-lg"
                        style={{
                          background: 'var(--surface)',
                          color: 'var(--ink)',
                          fontFamily: 'var(--font-greek), inherit',
                        }}
                      >
                        <span
                          style={
                            isHl
                              ? {
                                  background: styleVar,
                                  borderRadius: 3,
                                  padding: '0.06em 0.2em',
                                }
                              : {
                                  textDecoration: 'underline',
                                  textDecorationColor: styleVar,
                                  textDecorationThickness: '2.5px',
                                  textUnderlineOffset: '3px',
                                }
                          }
                        >
                          {s.quote}
                        </span>
                      </p>

                      {/* Why this colour & style */}
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                        {s.why}
                      </p>
                    </div>
                  )
                })}
              </div>
            )}

            {/* Training on the Job — Rule of Thumb */}
            {advice.ruleOfThumb && (
              <div
                className="rounded-xl p-3 flex items-start gap-2.5"
                style={{ background: 'var(--accent-tint)', border: '1px solid var(--border)' }}
              >
                <Lightbulb size={15} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--accent)' }}>
                    Merksatz fürs nächste Mal
                  </p>
                  <p className="text-xs leading-relaxed mt-0.5" style={{ color: 'var(--ink)' }}>
                    {advice.ruleOfThumb}
                  </p>
                </div>
              </div>
            )}

            {/* Common Mistake to Avoid */}
            {advice.avoidTip && (
              <div
                className="rounded-xl p-3 flex items-start gap-2.5"
                style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
              >
                <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--muted)' }} />
                <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                  <strong style={{ color: 'var(--ink)' }}>Vermeiden: </strong>
                  {advice.avoidTip}
                </p>
              </div>
            )}

            {providerInfo && (
              <p className="text-[10px] text-right" style={{ color: 'var(--muted)' }}>
                {providerInfo}
              </p>
            )}

            {/* Follow-up Training Conversation */}
            <div className="pt-2 flex flex-col gap-2" style={{ borderTop: '1px solid var(--border)' }}>
              <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
                Nachfragen zum Markieren
              </span>

              {turns.length === 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {FOLLOWUP_STARTERS.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => void sendFollowUp(prompt)}
                      className="text-left text-[11px] px-2.5 py-1.5 rounded-lg transition-colors"
                      style={{
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        color: 'var(--ink)',
                      }}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}

              {turns.map(t => (
                <div
                  key={t.id}
                  className={`flex flex-col ${t.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  {t.role === 'user' ? (
                    <div
                      className="text-xs px-3 py-2 rounded-2xl max-w-[90%]"
                      style={{ background: 'var(--accent)', color: '#fff' }}
                    >
                      {t.content}
                    </div>
                  ) : (
                    <div
                      className="nugget-content text-xs px-3 py-2.5 rounded-2xl w-full"
                      style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                      dangerouslySetInnerHTML={{ __html: commentMarkdownToHtml(t.content) }}
                    />
                  )}
                </div>
              ))}

              {sending && (
                <div className="flex items-center gap-2 text-xs py-1" style={{ color: 'var(--muted)' }}>
                  <Loader2 size={13} className="animate-spin" />
                  <span>Markier-Coach denkt mit…</span>
                </div>
              )}

              {followupError && (
                <p className="text-xs" style={{ color: 'var(--act-delete)' }}>
                  {followupError}
                </p>
              )}
            </div>
          </>
        )}
      </div>

      {/* Follow-up Input Footer */}
      {!loading && advice && (
        <form
          onSubmit={e => {
            e.preventDefault()
            void sendFollowUp(question)
          }}
          className="px-3.5 py-2.5 flex items-center gap-2 flex-shrink-0"
          style={{ borderTop: '1px solid var(--border)', background: 'var(--surface)' }}
        >
          <input
            type="text"
            value={question}
            onChange={e => setQuestion(e.target.value)}
            placeholder="Rückfrage, z. B. „Warum nicht Pink?“…"
            className="flex-1 text-xs px-3 py-2 rounded-xl outline-none"
            style={{
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              color: 'var(--ink)',
            }}
          />
          <button
            type="submit"
            disabled={!question.trim() || sending}
            aria-label="Rückfrage senden"
            className="p-2 rounded-xl disabled:opacity-40"
            style={{ background: 'var(--accent)', color: '#fff' }}
          >
            <Send size={15} />
          </button>
        </form>
      )}
    </div>
  )
}
