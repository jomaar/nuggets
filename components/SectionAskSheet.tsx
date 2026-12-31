'use client'

import { useState, useRef, useEffect } from 'react'
import { X, Send, Sparkles, Maximize2, Minimize2, MessageSquarePlus, Check, Loader2 } from 'lucide-react'
import { commentMarkdownToHtml } from '@/lib/content'
import type { AnchorToken } from '@/lib/bookmarkLink'
import LlmProviderPicker, { useLlmProviderChoice } from '@/components/LlmProviderPicker'
import { AiUsageBadge } from '@/components/AiUsageToast'
import { getSavedLocalModel, recordAiUsage } from '@/lib/aiTelemetry'
import type { AiUsageSummary } from '@/lib/aiUsage'

export interface AskSectionTarget {
  heading: string
  text: string
  anchor: AnchorToken | null
}

interface Turn {
  id: string
  role: 'user' | 'assistant'
  content: string
  providerLabel?: string
  model?: string
  aiUsage?: AiUsageSummary | null
  pinnedAnnotationId?: string
  questionForPin?: string
}

const STARTER_PROMPTS = [
  'Fasse die Kernaussage und strittige Punkte kurz zusammen.',
  'Welche Gegenpositionen oder Einwände gibt es dazu?',
  'Vertiefe die griechischen Schlüsselbegriffe in diesem Abschnitt.',
]

interface SectionAskSheetProps {
  nuggetId: string
  target: AskSectionTarget
  onClose: () => void
  /**
   * Persist an AI reply as a standard margin comment (`Annotation`) anchored to
   * this section heading using the existing W3C text-quote anchor system.
   */
  onPinAsAnnotation: (anchor: AnchorToken, markdownBody: string) => Promise<string | null>
  /** Jump to / open a newly pinned annotation in AnnotationSheet. */
  onOpenPinnedAnnotation?: (annotationId: string) => void
}

/**
 * Contextual per-section AI study dialog ("Nachfragen zu diesem Abschnitt").
 *
 * - Mobile: calm bottom sheet (62dvh, expandable to 100dvh, matching AnnotationSheet).
 * - Desktop: sleek floating side panel on the right without blocking the text.
 * - Uses `POST /api/ask` (owner-only, provider-independent `lib/llm.ts`).
 * - Any good answer can be pinned with 1 click as a persistent `Annotation`.
 */
export default function SectionAskSheet({
  nuggetId,
  target,
  onClose,
  onPinAsAnnotation,
  onOpenPinnedAnnotation,
}: SectionAskSheetProps) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [question, setQuestion] = useState('')
  const [provider, setProvider] = useLlmProviderChoice()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [pinningId, setPinningId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const turnSeqRef = useRef(0)

  // Focus input on mount (caller keys this sheet by `target.heading` so switching
  // sections starts a clean conversation without resetting state inside an effect).
  useEffect(() => {
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns, sending])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const sendQuestion = async (rawQ: string) => {
    const q = rawQ.trim()
    if (!q || sending) return
    setSending(true)
    setError('')
    setQuestion('')

    const userTurn: Turn = { id: `u-${++turnSeqRef.current}`, role: 'user', content: q }
    const history = turns.map(t => ({ role: t.role, content: t.content }))
    setTurns(prev => [...prev, userTurn])

    try {
      const res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nuggetId,
          sectionHeading: target.heading,
          sectionText: target.text,
          question: q,
          history,
          provider,
          localModel: getSavedLocalModel() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || `Anfrage fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      const recordedUsage = recordAiUsage(data.aiUsage, 'Abschnitt fragen')
      const assistantTurn: Turn = {
        id: `a-${++turnSeqRef.current}`,
        role: 'assistant',
        content: data.answer || '',
        providerLabel: data.providerLabel,
        model: data.model,
        aiUsage: recordedUsage,
        questionForPin: q,
      }
      setTurns(prev => [...prev, assistantTurn])
    } catch {
      setError('Netzwerkfehler — bitte erneut versuchen.')
    } finally {
      setSending(false)
    }
  }

  const handlePin = async (turn: Turn) => {
    if (!target.anchor || pinningId || turn.pinnedAnnotationId) return
    setPinningId(turn.id)
    try {
      const body = turn.questionForPin
        ? `**Frage:** ${turn.questionForPin}\n\n${turn.content}`
        : turn.content
      const createdId = await onPinAsAnnotation(target.anchor, body)
      if (createdId) {
        setTurns(prev =>
          prev.map(t => (t.id === turn.id ? { ...t, pinnedAnnotationId: createdId } : t)),
        )
      }
    } finally {
      setPinningId(null)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal={false}
      aria-label={`Nachfragen zu ${target.heading}`}
      className={[
        'fixed z-[65] flex flex-col sheet-enter no-print',
        expanded
          ? 'inset-0'
          : 'left-0 right-0 bottom-0 h-[62dvh] sm:left-auto sm:right-4 sm:bottom-4 sm:w-[440px] sm:h-[min(640px,78dvh)]',
      ].join(' ')}
      style={{
        background: 'var(--surface)',
        border: expanded ? 'none' : '1px solid var(--border)',
        borderRadius: expanded ? 0 : undefined,
        boxShadow: '0 -8px 40px rgba(0,0,0,0.2)',
        paddingTop: expanded ? 'env(safe-area-inset-top)' : undefined,
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      {/* Rounded top corners on mobile, all corners on desktop (unless fullscreen) */}
      <div
        className="flex items-center gap-2 px-4 pt-3 pb-2.5 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <Sparkles size={15} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
            Nachfragen zum Abschnitt
          </h2>
          <p className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }} title={target.heading}>
            {target.heading}
          </p>
        </div>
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

      {/* Compact provider selector bar */}
      <div
        className="px-4 py-2 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg)' }}
      >
        <LlmProviderPicker
          value={provider}
          onChange={setProvider}
          disabled={sending}
          compact
        />
      </div>

      {/* Messages area */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-3"
        style={{ overscrollBehavior: 'contain' }}
      >
        {turns.length === 0 && (
          <div className="flex flex-col gap-2 py-2">
            <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
              Stelle eine Rückfrage zu diesem Abschnitt. Griechische Begriffe werden automatisch übersetzt; gute Antworten lassen sich mit einem Klick als Kommentar anheften.
            </p>
            <div className="flex flex-col gap-1.5 mt-1">
              {STARTER_PROMPTS.map(prompt => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => sendQuestion(prompt)}
                  disabled={sending}
                  className="text-left text-xs px-3 py-2 rounded-xl transition-colors"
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
          </div>
        )}

        {turns.map(turn => (
          <div
            key={turn.id}
            className={`flex flex-col gap-1.5 ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            {turn.role === 'user' ? (
              <div
                className="text-sm px-3.5 py-2 rounded-2xl max-w-[90%]"
                style={{
                  background: 'var(--accent)',
                  color: '#fff',
                  lineHeight: 1.45,
                }}
              >
                {turn.content}
              </div>
            ) : (
              <div
                className="w-full rounded-2xl px-3.5 py-3 flex flex-col gap-2"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                }}
              >
                <div
                  className="annotation-body text-sm leading-relaxed"
                  style={{
                    color: 'var(--ink)',
                    fontFamily: "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                  }}
                  dangerouslySetInnerHTML={{ __html: commentMarkdownToHtml(turn.content) }}
                />
                <div
                  className="flex items-center justify-between gap-2 pt-2 flex-wrap"
                  style={{ borderTop: '1px solid var(--border)' }}
                >
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    {turn.aiUsage ? (
                      <AiUsageBadge usage={turn.aiUsage} />
                    ) : (
                      <span className="text-[10px] truncate" style={{ color: 'var(--muted)' }}>
                        {[turn.providerLabel, turn.model].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </div>
                  {target.anchor && (
                    turn.pinnedAnnotationId ? (
                      <button
                        type="button"
                        onClick={() => onOpenPinnedAnnotation?.(turn.pinnedAnnotationId!)}
                        className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg font-medium"
                        style={{
                          background: 'var(--accent-tint)',
                          color: 'var(--accent)',
                        }}
                      >
                        <Check size={13} />
                        Als Kommentar angeheftet
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handlePin(turn)}
                        disabled={pinningId === turn.id}
                        className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg transition-colors"
                        style={{
                          color: 'var(--accent)',
                          border: '1px solid var(--accent)',
                        }}
                      >
                        <MessageSquarePlus size={13} />
                        {pinningId === turn.id ? 'Heftet an…' : 'Als Kommentar anheften'}
                      </button>
                    )
                  )}
                </div>
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="flex items-center gap-2 text-xs py-1" style={{ color: 'var(--muted)' }}>
            <Loader2 size={14} className="animate-spin" />
            Denkt nach…
          </div>
        )}

        {error && (
          <p className="text-xs px-3 py-2 rounded-xl" style={{ background: 'var(--warm)', color: 'var(--act-delete)' }}>
            {error}
          </p>
        )}
      </div>

      {/* Input form */}
      <form
        onSubmit={e => {
          e.preventDefault()
          sendQuestion(question)
        }}
        className="flex items-end gap-2 px-4 py-3 flex-shrink-0"
        style={{ borderTop: '1px solid var(--border)' }}
      >
        <textarea
          ref={inputRef}
          value={question}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              sendQuestion(question)
            }
          }}
          placeholder="Frage zu diesem Abschnitt…"
          rows={2}
          className="flex-1 text-sm px-3 py-2 rounded-xl outline-none resize-none"
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            color: 'var(--ink)',
            lineHeight: 1.45,
          }}
        />
        <button
          type="submit"
          disabled={sending || !question.trim()}
          aria-label="Frage senden"
          className="flex items-center justify-center w-10 h-10 rounded-xl flex-shrink-0 transition-all active:scale-95 disabled:opacity-40"
          style={{ background: 'var(--accent)', color: '#fff' }}
        >
          <Send size={16} />
        </button>
      </form>
    </div>
  )
}
