'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import {
  Sparkles, Inbox, Send, Loader2, Check, X, Upload, ArrowUpRight,
  MessageSquarePlus, FilePlus2, BookmarkPlus, Trash2, RefreshCw, Wand2,
} from 'lucide-react'
import VoiceRecorderButton from '@/components/VoiceRecorderButton'
import LlmProviderPicker, { useLlmProviderChoice } from '@/components/LlmProviderPicker'
import { AiUsageBadge } from '@/components/AiUsageToast'
import { getSavedLocalModel, recordAiUsage } from '@/lib/aiTelemetry'
import type { AiUsageSummary } from '@/lib/aiUsage'
import { commentMarkdownToHtml } from '@/lib/content'
import type { BrainSource } from '@/lib/brainRag'
import type { InboxItemView, InboxKind } from '@/lib/inbox'

interface ChatTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  providerLabel?: string
  model?: string
  aiUsage?: AiUsageSummary | null
  semanticUsed?: boolean
  sources?: BrainSource[]
  questionText?: string
  savedNuggetUrl?: string
  pinnedSourceIdx?: number
  savedInbox?: boolean
}

const STARTER_QUESTIONS = [
  'Welche zentralen Linien und Spannungen zeigen meine Notizen zu Paulus und dem Gesetz?',
  'Was habe ich zu Neuer Schöpfung und Erde als Wohnort festgehalten?',
  'Fasse meine Gedanken zu Mündlichkeit, Schrift und Hermeneutik zusammen.',
]

const KIND_LABELS: Record<InboxKind, string> = {
  raw_transcript: 'Rohtext',
  voice_memo: 'Sprachnotiz',
  dossier_draft: 'Dossier-Entwurf',
  concept_link: 'Konzept-Link',
  bridge: 'Brücke',
  tension: 'Spannung',
  synthesis: 'Synthese',
}

/**
 * Owner-only ChatBrain hub (`/brain`):
 *   - Tab 1 ("Frag dein Brain"): Global RAG chat across embeddings, full-text,
 *     concepts, anchors, comments, and insights with Voice-First input,
 *     clickable `?bm=` source chips, and 1-click save to Nugget / Annotation / Inbox.
 *   - Tab 2 ("Fäden-Inbox"): Pull-principle queue for raw transcripts & voice
 *     monologues (processed by local Mac LM Studio worker or on demand) +
 *     1-click adoption of worker proposals into live Nuggets / Concepts / Insights.
 */
export default function BrainPage() {
  const [tab, setTab] = useState<'chat' | 'inbox'>('chat')

  // Chat state
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [input, setInput] = useState('')
  const [provider, setProvider] = useLlmProviderChoice()
  const [interimVoice, setInterimVoice] = useState('')
  const [voiceError, setVoiceError] = useState('')
  const [sending, setSending] = useState(false)
  const [chatError, setChatError] = useState('')
  const [busyTurnAction, setBusyTurnAction] = useState<string | null>(null)
  const turnSeqRef = useRef(0)

  // Inbox state
  const [inboxItems, setInboxItems] = useState<InboxItemView[]>([])
  const [inboxFilter, setInboxFilter] = useState<'active' | 'applied' | 'all'>('active')
  const [loadingInbox, setLoadingInbox] = useState(true)
  const [composeOpen, setComposeOpen] = useState(false)
  const [rawTitle, setRawTitle] = useState('')
  const [rawKind, setRawKind] = useState<'raw_transcript' | 'voice_memo'>('voice_memo')
  const [rawBody, setRawBody] = useState('')
  const [rawInterim, setRawInterim] = useState('')
  const [rawVoiceError, setRawVoiceError] = useState('')
  const [submittingRaw, setSubmittingRaw] = useState(false)
  const [inboxNotice, setInboxNotice] = useState('')
  const [busyInboxId, setBusyInboxId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadInbox = useCallback(async (filter: 'active' | 'applied' | 'all' = inboxFilter) => {
    setLoadingInbox(true)
    try {
      const res = await fetch(`/api/inbox?status=${filter}`)
      if (res.ok) {
        setInboxItems(await res.json())
      }
    } finally {
      setLoadingInbox(false)
    }
  }, [inboxFilter])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/inbox?status=${inboxFilter}`)
      .then(r => (r.ok ? r.json() : []))
      .then((rows: InboxItemView[]) => {
        if (!cancelled) setInboxItems(rows)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingInbox(false)
      })
    return () => { cancelled = true }
  }, [inboxFilter])

  const readyCount = inboxItems.filter(i => i.status === 'ready').length

  // --- Chat handlers ---

  const sendQuestion = async (rawQ: string) => {
    const q = rawQ.trim()
    if (!q || sending) return
    setSending(true)
    setChatError('')
    setVoiceError('')
    setInput('')
    setInterimVoice('')

    const history = turns.map(t => ({ role: t.role, content: t.content }))
    const userTurn: ChatTurn = { id: `u-${++turnSeqRef.current}`, role: 'user', content: q }
    setTurns(prev => [...prev, userTurn])

    try {
      const res = await fetch('/api/brain/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          history,
          provider,
          localModel: getSavedLocalModel() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setChatError(data.error || `Anfrage fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      const recordedUsage = recordAiUsage(data.aiUsage, 'Frag dein Brain')
      const assistantTurn: ChatTurn = {
        id: `a-${++turnSeqRef.current}`,
        role: 'assistant',
        content: data.answer || '',
        providerLabel: data.providerLabel,
        model: data.model,
        aiUsage: recordedUsage,
        semanticUsed: Boolean(data.semanticUsed),
        sources: Array.isArray(data.sources) ? data.sources : [],
        questionText: q,
      }
      setTurns(prev => [...prev, assistantTurn])
    } catch {
      setChatError('Netzwerkfehler — bitte erneut versuchen.')
    } finally {
      setSending(false)
    }
  }

  const queueInputAsVoiceMemo = async () => {
    const text = input.trim()
    if (!text) return
    setSubmittingRaw(true)
    try {
      const res = await fetch('/api/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'voice_memo',
          title: text.split(/[.!?\n]/)[0].trim().slice(0, 72) || 'Sprachnotiz',
          body: text,
        }),
      })
      if (res.ok) {
        setInput('')
        setInboxNotice('Als Sprachnotiz in die Fäden-Inbox eingereiht.')
        setTab('inbox')
        await loadInbox('active')
      }
    } finally {
      setSubmittingRaw(false)
    }
  }

  const saveTurnAsNugget = async (turn: ChatTurn) => {
    if (busyTurnAction || turn.savedNuggetUrl) return
    setBusyTurnAction(`nugget:${turn.id}`)
    try {
      const title = turn.questionText
        ? turn.questionText.slice(0, 90)
        : 'Brain-Synthese'
      const markdown = turn.questionText
        ? `## Frage\n\n${turn.questionText}\n\n## Synthese\n\n${turn.content}`
        : turn.content
      const res = await fetch('/api/nuggets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          contentMarkdown: markdown,
          sourceLabel: 'Frag dein Brain',
          tags: ['Brain-Synthese'],
          analyze: false,
        }),
      })
      if (res.ok) {
        const created = await res.json()
        setTurns(prev =>
          prev.map(t => (t.id === turn.id ? { ...t, savedNuggetUrl: `/nugget/${created.id}` } : t)),
        )
      }
    } finally {
      setBusyTurnAction(null)
    }
  }

  const pinTurnToSource = async (turn: ChatTurn, source: BrainSource) => {
    if (!source.nuggetId || !source.anchor || busyTurnAction) return
    setBusyTurnAction(`pin:${turn.id}:${source.index}`)
    try {
      const body = turn.questionText
        ? `**Brain-Frage:** ${turn.questionText}\n\n${turn.content}`
        : turn.content
      const res = await fetch('/api/annotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nuggetId: source.nuggetId,
          ...source.anchor,
          body,
        }),
      })
      if (res.ok) {
        setTurns(prev =>
          prev.map(t => (t.id === turn.id ? { ...t, pinnedSourceIdx: source.index } : t)),
        )
      }
    } finally {
      setBusyTurnAction(null)
    }
  }

  const saveTurnToInbox = async (turn: ChatTurn) => {
    if (busyTurnAction || turn.savedInbox) return
    setBusyTurnAction(`inbox:${turn.id}`)
    try {
      const res = await fetch('/api/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'synthesis',
          status: 'ready',
          title: turn.questionText?.slice(0, 90) || 'Brain-Synthese',
          body: turn.content,
          model: [turn.providerLabel, turn.model].filter(Boolean).join(' · ') || null,
          payload: {
            sourceNuggetIds: (turn.sources ?? [])
              .map(s => s.nuggetId)
              .filter((id): id is string => Boolean(id)),
          },
        }),
      })
      if (res.ok) {
        setTurns(prev => prev.map(t => (t.id === turn.id ? { ...t, savedInbox: true } : t)))
        await loadInbox(inboxFilter)
      }
    } finally {
      setBusyTurnAction(null)
    }
  }

  // --- Inbox handlers ---

  const handleRawFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = String(reader.result ?? '')
      setRawBody(text)
      if (!rawTitle.trim()) {
        setRawTitle(file.name.replace(/\.(md|txt)$/i, ''))
      }
      setRawKind('raw_transcript')
    }
    reader.readAsText(file, 'UTF-8')
    e.target.value = ''
  }

  const submitRawToInbox = async (distillNow: boolean) => {
    if (!rawBody.trim() || submittingRaw) return
    setSubmittingRaw(true)
    setInboxNotice('')
    try {
      const res = await fetch('/api/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: rawKind,
          title: rawTitle.trim() || (rawKind === 'voice_memo' ? 'Sprachnotiz' : 'Roh-Transkript'),
          body: rawBody.trim(),
          distillNow,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setInboxNotice(data.error || `Fehler (HTTP ${res.status}).`)
        return
      }
      setRawTitle('')
      setRawBody('')
      setComposeOpen(false)
      setInboxNotice(
        distillNow
          ? 'Dossier-Entwurf wurde direkt erstellt und liegt bereit zur Übernahme.'
          : 'In die Warteschlange für den lokalen Mac-Fäden-Weber eingereiht.',
      )
      await loadInbox('active')
    } finally {
      setSubmittingRaw(false)
    }
  }

  const applyInboxItem = async (id: string) => {
    setBusyInboxId(id)
    setInboxNotice('')
    try {
      const res = await fetch(`/api/inbox/${id}/apply`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setInboxNotice(data.error || 'Übernehmen fehlgeschlagen.')
        return
      }
      setInboxNotice('Erfolgreich in den Wissensbestand übernommen.')
      await loadInbox(inboxFilter)
    } finally {
      setBusyInboxId(null)
    }
  }

  const dismissInboxItem = async (id: string) => {
    setBusyInboxId(id)
    try {
      await fetch(`/api/inbox/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'dismissed' }),
      })
      setInboxItems(prev => prev.filter(i => i.id !== id))
    } finally {
      setBusyInboxId(null)
    }
  }

  const deleteInboxItem = async (id: string) => {
    setBusyInboxId(id)
    try {
      await fetch(`/api/inbox/${id}`, { method: 'DELETE' })
      setInboxItems(prev => prev.filter(i => i.id !== id))
    } finally {
      setBusyInboxId(null)
    }
  }

  return (
    <>
      <header className="pt-3 pb-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-xs tracking-widest uppercase mb-0.5" style={{ color: 'var(--muted)' }}>
              ChatBrain · Voice-First
            </p>
            <h1 className="text-3xl">Brain</h1>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-xl" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
            <button
              type="button"
              onClick={() => setTab('chat')}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg transition-colors"
              style={
                tab === 'chat'
                  ? { background: 'var(--accent)', color: '#fff' }
                  : { color: 'var(--muted)' }
              }
            >
              <Sparkles size={13} />
              Frag dein Brain
            </button>
            <button
              type="button"
              onClick={() => setTab('inbox')}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg transition-colors"
              style={
                tab === 'inbox'
                  ? { background: 'var(--accent)', color: '#fff' }
                  : { color: 'var(--muted)' }
              }
            >
              <Inbox size={13} />
              Fäden-Inbox
              {readyCount > 0 && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-full tabular-nums font-medium"
                  style={
                    tab === 'inbox'
                      ? { background: 'rgba(255,255,255,0.22)', color: '#fff' }
                      : { background: 'var(--accent-tint)', color: 'var(--accent)' }
                  }
                >
                  {readyCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {tab === 'chat' ? (
        <div className="flex flex-col gap-4 pb-6">
          {/* Conversation stream */}
          {turns.length === 0 ? (
            <div
              className="rounded-2xl p-5 flex flex-col gap-3"
              style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
            >
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ink)' }}>
                Stelle eine Frage oder sprich einfach drauflos. Dein Brain durchsucht Absätze, Markierungen, Kommentare, Konzepte, persönliche Anker und Denkanstöße und liefert anklickbare Quellen-Chips direkt an die Textstellen.
              </p>
              <div className="flex flex-col gap-2">
                {STARTER_QUESTIONS.map(q => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendQuestion(q)}
                    disabled={sending}
                    className="text-left text-xs px-3.5 py-2.5 rounded-xl transition-colors"
                    style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {turns.map(turn => {
                if (turn.role === 'user') {
                  return (
                    <div key={turn.id} className="flex justify-end">
                      <div
                        className="text-sm px-4 py-2.5 rounded-2xl max-w-[88%]"
                        style={{ background: 'var(--accent)', color: '#fff', lineHeight: 1.5 }}
                      >
                        {turn.content}
                      </div>
                    </div>
                  )
                }

                const pinnableSource = (turn.sources ?? []).find(s => s.nuggetId && s.anchor?.quote)
                return (
                  <article
                    key={turn.id}
                    className="rounded-2xl p-4 flex flex-col gap-3"
                    style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                  >
                    <div
                      className="annotation-body text-sm leading-relaxed"
                      style={{
                        color: 'var(--ink)',
                        fontFamily: "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                      }}
                      dangerouslySetInnerHTML={{ __html: commentMarkdownToHtml(turn.content) }}
                    />

                    {/* Clickable RAG source chips (`?bm=` exact passage jumps) */}
                    {turn.sources && turn.sources.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-2" style={{ borderTop: '1px solid var(--border)' }}>
                        {turn.sources.map(src => (
                          <Link
                            key={src.index}
                            href={src.href}
                            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full transition-colors max-w-full"
                            style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                            title={src.snippet}
                          >
                            <span className="font-semibold" style={{ color: 'var(--accent)' }}>[{src.index}]</span>
                            <span className="truncate max-w-[14rem]">{src.title}</span>
                            <ArrowUpRight size={11} style={{ color: 'var(--muted)' }} className="flex-shrink-0" />
                          </Link>
                        ))}
                      </div>
                    )}

                    {/* 1-click save bar + provider attribution */}
                    <div
                      className="flex items-center justify-between gap-2 pt-2 flex-wrap"
                      style={{ borderTop: '1px solid var(--border)' }}
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {turn.aiUsage ? (
                          <AiUsageBadge usage={turn.aiUsage} />
                        ) : (
                          <span className="text-[10px]" style={{ color: 'var(--muted)' }}>
                            {[turn.providerLabel, turn.model, turn.semanticUsed ? 'Semantisch' : null]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        )}
                        {turn.aiUsage && turn.semanticUsed && (
                          <span className="text-[10px]" style={{ color: 'var(--muted)' }}>
                            · Semantisch
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {pinnableSource && (
                          turn.pinnedSourceIdx ? (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg"
                              style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                            >
                              <Check size={12} /> An [{turn.pinnedSourceIdx}] angeheftet
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => pinTurnToSource(turn, pinnableSource)}
                              disabled={busyTurnAction !== null}
                              className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg"
                              style={{ color: 'var(--accent)', border: '1px solid var(--border)' }}
                            >
                              <MessageSquarePlus size={12} />
                              Als Kommentar an [{pinnableSource.index}]
                            </button>
                          )
                        )}
                        {turn.savedNuggetUrl ? (
                          <Link
                            href={turn.savedNuggetUrl}
                            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg font-medium"
                            style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                          >
                            <Check size={12} /> Nugget öffnen
                          </Link>
                        ) : (
                          <button
                            type="button"
                            onClick={() => saveTurnAsNugget(turn)}
                            disabled={busyTurnAction !== null}
                            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg"
                            style={{ color: 'var(--ink)', border: '1px solid var(--border)' }}
                          >
                            <FilePlus2 size={12} />
                            Als Nugget
                          </button>
                        )}
                        {!turn.savedInbox && (
                          <button
                            type="button"
                            onClick={() => saveTurnToInbox(turn)}
                            disabled={busyTurnAction !== null}
                            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg"
                            style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                          >
                            <BookmarkPlus size={12} />
                            Inbox
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs px-2" style={{ color: 'var(--muted)' }}>
              <Loader2 size={14} className="animate-spin" />
              Durchsucht Wissensbestand & formuliert Antwort…
            </div>
          )}

          {(chatError || voiceError) && (
            <p className="text-xs px-3 py-2 rounded-xl" style={{ background: 'var(--warm)', color: 'var(--act-delete)' }}>
              {chatError || voiceError}
            </p>
          )}

          {/* Voice-First Composer */}
          <form
            onSubmit={e => {
              e.preventDefault()
              sendQuestion(input)
            }}
            className="rounded-2xl p-3 flex flex-col gap-2"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            <LlmProviderPicker
              value={provider}
              onChange={setProvider}
              disabled={sending}
              compact
              className="px-1"
            />
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  sendQuestion(input)
                }
              }}
              placeholder="Frage dein Brain oder tippe auf das Mikrofon und rede einfach drauflos…"
              rows={3}
              className="w-full text-sm px-2 py-1 outline-none resize-none bg-transparent"
              style={{ color: 'var(--ink)', lineHeight: 1.5 }}
            />
            {interimVoice && (
              <p className="text-xs italic px-2" style={{ color: 'var(--muted)' }}>
                🎙️ {interimVoice}…
              </p>
            )}
            <div className="flex items-center justify-between gap-2 pt-1 flex-wrap" style={{ borderTop: '1px solid var(--border)' }}>
              <VoiceRecorderButton
                disabled={sending}
                onTranscript={chunk => setInput(prev => (prev.trim() ? `${prev.trim()} ${chunk}` : chunk))}
                onInterim={setInterimVoice}
                onError={setVoiceError}
              />
              <div className="flex items-center gap-1.5">
                {input.trim() && (
                  <button
                    type="button"
                    onClick={queueInputAsVoiceMemo}
                    disabled={submittingRaw || sending}
                    title="Als Sprachnotiz/Monolog für den Mac-Worker in die Fäden-Inbox legen"
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-2 rounded-xl"
                    style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                  >
                    <Inbox size={13} />
                    <span className="hidden sm:inline">In Inbox</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-xl transition-all active:scale-95 disabled:opacity-40"
                  style={{ background: 'var(--accent)', color: '#fff' }}
                >
                  <Send size={14} />
                  Fragen
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : (
        /* Tab 2: Fäden-Inbox */
        <div className="flex flex-col gap-4 pb-6">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { key: 'active', label: 'Offen' },
                  { key: 'applied', label: 'Übernommen' },
                  { key: 'all', label: 'Alle' },
                ] as const
              ).map(f => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setInboxFilter(f.key)}
                  className="text-xs px-3 py-1 rounded-full transition-colors"
                  style={
                    inboxFilter === f.key
                      ? { background: 'var(--accent)', color: '#fff' }
                      : { background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--border)' }
                  }
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => loadInbox(inboxFilter)}
                aria-label="Inbox aktualisieren"
                className="p-1.5 rounded-lg"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                onClick={() => setComposeOpen(o => !o)}
                className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
                style={{ background: 'var(--accent)', color: '#fff' }}
              >
                <Upload size={13} />
                Rohtext / Sprachnotiz
              </button>
            </div>
          </div>

          {inboxNotice && (
            <p className="text-xs px-3 py-2 rounded-xl" style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}>
              {inboxNotice}
            </p>
          )}

          {/* Raw transcript / voice monologue submission card */}
          {composeOpen && (
            <div
              className="rounded-2xl p-4 flex flex-col gap-3"
              style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
                  Rohtext oder Sprach-Monolog einreichen
                </h2>
                <button type="button" onClick={() => setComposeOpen(false)} aria-label="Schließen" style={{ color: 'var(--muted)' }}>
                  <X size={16} />
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.txt"
                onChange={handleRawFileUpload}
                style={{ display: 'none' }}
              />
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs px-2.5 py-1 rounded-lg"
                  style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                >
                  ↑ Datei laden (z. B. *_raw.md)
                </button>
                <VoiceRecorderButton
                  disabled={submittingRaw}
                  onTranscript={chunk => setRawBody(prev => (prev.trim() ? `${prev.trim()} ${chunk}` : chunk))}
                  onInterim={setRawInterim}
                  onError={setRawVoiceError}
                />
              </div>
              {rawInterim && (
                <p className="text-xs italic" style={{ color: 'var(--muted)' }}>🎙️ {rawInterim}…</p>
              )}
              {rawVoiceError && (
                <p className="text-xs" style={{ color: 'var(--act-delete)' }}>{rawVoiceError}</p>
              )}
              <input
                value={rawTitle}
                onChange={e => setRawTitle(e.target.value)}
                placeholder="Arbeitstitel (optional)"
                className="w-full text-sm px-3 py-2 rounded-xl outline-none"
                style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
              />
              <textarea
                value={rawBody}
                onChange={e => setRawBody(e.target.value)}
                placeholder="Roh-Chatprotokoll oder gesprochenen Gedanken-Monolog hier einfügen oder diktieren…"
                rows={6}
                className="w-full text-sm px-3 py-2 rounded-xl outline-none resize-y"
                style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)', lineHeight: 1.55 }}
              />
              <div className="flex items-center justify-end gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => submitRawToInbox(false)}
                  disabled={submittingRaw || !rawBody.trim()}
                  className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl disabled:opacity-40"
                  style={{ color: 'var(--ink)', border: '1px solid var(--border)' }}
                >
                  <Inbox size={13} />
                  Für Mac-Worker einreihen
                </button>
                <button
                  type="button"
                  onClick={() => submitRawToInbox(true)}
                  disabled={submittingRaw || !rawBody.trim()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-xl disabled:opacity-40"
                  style={{ background: 'var(--accent)', color: '#fff' }}
                >
                  {submittingRaw ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} />}
                  Jetzt direkt verdichten
                </button>
              </div>
            </div>
          )}

          {/* Inbox list */}
          {loadingInbox ? (
            <p className="text-xs py-6 text-center" style={{ color: 'var(--muted)' }}>
              Lädt Fäden-Inbox…
            </p>
          ) : inboxItems.length === 0 ? (
            <div
              className="rounded-2xl p-6 text-center flex flex-col gap-2"
              style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
            >
              <p className="text-sm" style={{ color: 'var(--ink)' }}>
                Keine offenen Fäden in der Inbox.
              </p>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                Reiche hier ein Roh-Protokoll (`*_raw.md`) oder eine Sprachnotiz ein — dein lokaler MacBook-Worker (`scripts/faeden-weber.ts`) verdichtet es kostenlos mit LM Studio zu strukturierten Dossiers und findet neue Querverweise.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {inboxItems.map(item => (
                <article
                  key={item.id}
                  className="rounded-2xl p-4 flex flex-col gap-2.5"
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex flex-col gap-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="text-[10px] font-medium uppercase tracking-wide px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                        >
                          {KIND_LABELS[item.kind] ?? item.kind}
                        </span>
                        <span
                          className="text-[10px] px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--warm)', color: 'var(--muted)' }}
                        >
                          {item.status === 'queued'
                            ? 'Wartet auf Mac-Worker'
                            : item.status === 'processing'
                              ? 'In Bearbeitung…'
                              : item.status === 'applied'
                                ? 'Übernommen ✓'
                                : 'Bereit'}
                        </span>
                        {item.model && (
                          <span className="text-[10px]" style={{ color: 'var(--muted)' }}>
                            {item.model}
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
                        {item.title || 'Vorschlag'}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => deleteInboxItem(item.id)}
                      disabled={busyInboxId === item.id}
                      aria-label="Löschen"
                      className="p-1 rounded-md flex-shrink-0"
                      style={{ color: 'var(--muted)' }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>

                  {item.kind === 'concept_link' && (item.payload.conceptLabel || item.payload.nuggetTitle) && (
                    <p className="text-xs" style={{ color: 'var(--muted)' }}>
                      Verknüpft <strong style={{ color: 'var(--ink)' }}>{item.payload.conceptLabel || item.payload.conceptId}</strong> ↔ <strong style={{ color: 'var(--ink)' }}>{item.payload.nuggetTitle || item.payload.nuggetId}</strong>
                    </p>
                  )}

                  <div
                    className="annotation-body text-xs leading-relaxed max-h-56 overflow-y-auto px-3 py-2 rounded-xl"
                    style={{
                      background: 'var(--bg)',
                      border: '1px solid var(--border)',
                      color: 'var(--ink)',
                      fontFamily: "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                    }}
                    dangerouslySetInnerHTML={{ __html: commentMarkdownToHtml(item.body.slice(0, 3500)) }}
                  />

                  <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
                    {item.status === 'applied' && item.payload.appliedUrl ? (
                      <Link
                        href={item.payload.appliedUrl}
                        className="inline-flex items-center gap-1 text-xs font-medium px-3 py-1.5 rounded-xl"
                        style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                      >
                        <ArrowUpRight size={13} />
                        Übernommenen Eintrag öffnen
                      </Link>
                    ) : (
                      <>
                        {item.status !== 'dismissed' && (
                          <button
                            type="button"
                            onClick={() => dismissInboxItem(item.id)}
                            disabled={busyInboxId === item.id}
                            className="text-xs px-3 py-1.5 rounded-xl"
                            style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                          >
                            Verwerfen
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => applyInboxItem(item.id)}
                          disabled={busyInboxId === item.id}
                          className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-1.5 rounded-xl transition-all active:scale-95 disabled:opacity-40"
                          style={{ background: 'var(--accent)', color: '#fff' }}
                        >
                          {busyInboxId === item.id ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                          {item.kind === 'concept_link'
                            ? 'Verknüpfen'
                            : item.kind === 'bridge' || item.kind === 'tension'
                              ? 'Als Denkanstoß übernehmen'
                              : 'Als Nugget übernehmen'}
                        </button>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  )
}
