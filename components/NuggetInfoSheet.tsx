'use client'

import { useCallback, useId, useRef, useState } from 'react'
import Link from 'next/link'
import { X, Anchor, Sparkles, Plus, Waypoints, ArrowLeft } from 'lucide-react'
import { useModalDialog } from '@/components/useModalDialog'
import LlmProviderPicker, { useLlmProviderChoice } from '@/components/LlmProviderPicker'
import type { LlmProviderChoice } from '@/lib/aiUsage'
import type { DossierMeta } from '@/lib/dossierMeta'

export interface InfoConceptLabel {
  language: string
  term: string
}

export interface InfoConcept {
  id: string
  description: string
  labels: InfoConceptLabel[]
  _count: { nuggets: number }
}

export interface InfoNuggetConceptEntry {
  relevance: number
  note: string | null
  concept: InfoConcept
}

interface NuggetInfoSheetProps {
  open: boolean
  onClose: () => void
  nuggetId: string
  createdAt: string
  analyzedAt: string | null
  sourceUrl: string | null
  sourceLabel: string | null
  aiChatUrl: string | null
  tags: string[]
  dossierMeta: DossierMeta | null
  concepts: InfoNuggetConceptEntry[]
  isOwner: boolean
  analyzing: boolean
  analyzeError: string
  onAnalyze: (provider: LlmProviderChoice) => void
  onUnlinkConcept: (conceptId: string) => void
  onConceptLinked: () => Promise<void>
}

function primaryLabel(labels: InfoConceptLabel[]): string {
  return (
    labels.find(l => l.language === 'de')?.term ??
    labels.find(l => l.language === 'en')?.term ??
    labels[0]?.term ?? '?'
  )
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('de-DE', {
    day: 'numeric', month: 'long', year: 'numeric',
  })
}

/**
 * Single-view "Details & Konzepte" sheet (native modal `<dialog>`).
 *
 * Previously rendered inline above the document header, so tapping ℹ️ while
 * deep in a long dossier produced no visible feedback. Opening as a top-layer
 * sheet makes metadata, sources, dossier anchors, and concepts immediately
 * reachable at any scroll position without losing reading context.
 *
 * Also hosts the owner's "Konzept verknüpfen" workflow as an in-sheet sub-view
 * so there are no stacked modals or top-layer z-index conflicts.
 */
export default function NuggetInfoSheet({
  open,
  onClose,
  nuggetId,
  createdAt,
  analyzedAt,
  sourceUrl,
  sourceLabel,
  aiChatUrl,
  tags,
  dossierMeta,
  concepts,
  isOwner,
  analyzing,
  analyzeError,
  onAnalyze,
  onUnlinkConcept,
  onConceptLinked,
}: NuggetInfoSheetProps) {
  const titleId = useId()
  const surfaceRef = useRef<HTMLDivElement>(null)

  // In-sheet sub-view for manually linking an existing concept.
  const [addingConcept, setAddingConcept] = useState(false)
  const [conceptCandidates, setConceptCandidates] = useState<InfoConcept[] | null>(null)
  const [conceptQuery, setConceptQuery] = useState('')
  const [pickedConcept, setPickedConcept] = useState<InfoConcept | null>(null)
  const [conceptNote, setConceptNote] = useState('')
  const [savingConcept, setSavingConcept] = useState(false)
  const [provider, setProvider] = useLlmProviderChoice()

  const handleClose = useCallback(() => {
    setAddingConcept(false)
    setPickedConcept(null)
    setConceptQuery('')
    setConceptNote('')
    onClose()
  }, [onClose])

  const dialogRef = useModalDialog(open, handleClose, surfaceRef)

  const startAddConcept = () => {
    setAddingConcept(true)
    setPickedConcept(null)
    setConceptQuery('')
    setConceptNote('')
    setConceptCandidates(null)
    fetch('/api/concepts')
      .then(r => (r.ok ? r.json() : []))
      .then((rows: InfoConcept[]) => setConceptCandidates(rows))
      .catch(() => setConceptCandidates([]))
  }

  const linkConcept = async () => {
    if (!pickedConcept || !conceptNote.trim() || savingConcept) return
    setSavingConcept(true)
    try {
      const res = await fetch(`/api/nuggets/${nuggetId}/concepts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conceptId: pickedConcept.id, note: conceptNote.trim() }),
      })
      if (res.ok) {
        setAddingConcept(false)
        setPickedConcept(null)
        setConceptNote('')
        await onConceptLinked()
      }
    } finally {
      setSavingConcept(false)
    }
  }

  const conceptMatches = (conceptCandidates ?? [])
    .filter(c => !concepts.some(({ concept }) => concept.id === c.id))
    .filter(c => {
      const q = conceptQuery.trim().toLowerCase()
      return !q || c.labels.some(l => l.term.toLowerCase().includes(q))
    })
    .slice(0, 30)

  return (
    <dialog
      ref={dialogRef}
      className="nugget-sheet-dialog no-print"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div ref={surfaceRef} className="nugget-sheet-surface">
        <div className="nugget-sheet-handle" aria-hidden="true" />
        <div
          className="flex items-center justify-between gap-2 px-4 pt-1 pb-3 flex-shrink-0"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {addingConcept && (
              <button
                type="button"
                onClick={() => {
                  if (pickedConcept) setPickedConcept(null)
                  else setAddingConcept(false)
                }}
                aria-label="Zurück zu Details"
                className="flex items-center justify-center p-1 rounded-lg"
                style={{ color: 'var(--muted)' }}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <h1 id={titleId} className="text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>
              {addingConcept ? 'Konzept verknüpfen' : 'Details & Konzepte'}
            </h1>
          </div>
          <button
            type="button"
            autoFocus={!addingConcept}
            onClick={handleClose}
            aria-label="Details schließen"
            className="flex items-center justify-center p-1.5 rounded-lg"
            style={{ color: 'var(--muted)' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="nugget-sheet-body flex flex-col gap-5 px-4 py-4">
          {addingConcept ? (
            pickedConcept ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm" style={{ color: 'var(--ink)' }}>
                  Verknüpfung mit „{primaryLabel(pickedConcept.labels)}“ — was sagt DIESES Nugget dazu?
                </p>
                <textarea
                  value={conceptNote}
                  onChange={e => setConceptNote(e.target.value)}
                  placeholder='Eine These, kein Themen-Schlagwort — z. B. „Sünde wird hier als Rechtsbegriff verhandelt, nicht als Zustand“'
                  rows={3}
                  className="text-sm px-3 py-2 rounded-lg resize-none outline-none"
                  style={{ background: 'var(--warm)', color: 'var(--ink)', border: '1px solid var(--border)' }}
                  autoFocus
                />
                <button
                  type="button"
                  onClick={linkConcept}
                  disabled={!conceptNote.trim() || savingConcept}
                  className="text-left text-sm px-3 py-2.5 rounded-lg transition-all active:scale-[0.99] disabled:opacity-50"
                  style={{ background: 'var(--accent)', color: 'white' }}
                >
                  {savingConcept ? 'Speichert…' : 'Verknüpfen'}
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <input
                  type="text"
                  value={conceptQuery}
                  onChange={e => setConceptQuery(e.target.value)}
                  placeholder="Konzept suchen…"
                  className="text-sm px-3 py-2 rounded-lg flex-shrink-0 outline-none"
                  style={{ background: 'var(--warm)', color: 'var(--ink)', border: '1px solid var(--border)' }}
                  autoFocus
                />
                {conceptCandidates === null ? (
                  <p className="text-sm text-center py-6" style={{ color: 'var(--muted)' }}>
                    Lädt…
                  </p>
                ) : conceptMatches.length === 0 ? (
                  <p className="text-sm text-center py-6" style={{ color: 'var(--muted)' }}>
                    {conceptQuery.trim() ? 'Kein Treffer.' : 'Keine weiteren Konzepte.'}
                  </p>
                ) : (
                  conceptMatches.map(c => (
                    <button
                      type="button"
                      key={c.id}
                      onClick={() => setPickedConcept(c)}
                      className="text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-2 transition-all active:scale-[0.99]"
                      style={{ background: 'var(--warm)' }}
                    >
                      <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
                        {primaryLabel(c.labels)}
                      </span>
                      <span className="text-xs flex-shrink-0 tabular-nums" style={{ color: 'var(--muted)' }}>
                        {c._count.nuggets}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )
          ) : (
            <>
              {/* Status & Links */}
              <section className="flex flex-col gap-2">
                <h2 className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
                  Status
                </h2>
                <p className="text-sm" style={{ color: 'var(--ink)' }}>
                  Erstellt: {formatDate(createdAt)}
                </p>
                {(sourceUrl || aiChatUrl) && (
                  <div className="flex gap-4 flex-wrap pt-1">
                    {sourceUrl && (
                      <a
                        href={sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs flex items-center gap-1.5"
                        style={{ color: 'var(--accent-light)' }}
                      >
                        <span>↗</span>
                        <span>{sourceLabel || 'Quelle'}</span>
                      </a>
                    )}
                    {aiChatUrl && (
                      <a
                        href={aiChatUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs flex items-center gap-1.5"
                        style={{ color: 'var(--accent)' }}
                      >
                        <span>✦</span>
                        <span>KI-Chat öffnen</span>
                      </a>
                    )}
                  </div>
                )}
              </section>

              {/* Tags */}
              {tags.length > 0 && (
                <section className="flex flex-wrap gap-2">
                  {tags.map(tag => (
                    <span
                      key={tag}
                      className="text-xs px-2.5 py-1 rounded-full"
                      style={{ background: 'var(--warm)', color: 'var(--muted)' }}
                    >
                      {tag}
                    </span>
                  ))}
                </section>
              )}

              {/* Dossier metadata — single authoritative home (removed duplicate from DossierToc) */}
              {dossierMeta && (dossierMeta.personalAnchors?.length || dossierMeta.corpusScope?.length) && (
                <section className="flex flex-col gap-3 pt-4" style={{ borderTop: '1px solid var(--border)' }}>
                  {dossierMeta.personalAnchors && dossierMeta.personalAnchors.length > 0 && (
                    <div>
                      <h2
                        className="text-[11px] font-medium tracking-widest uppercase mb-2 flex items-center gap-1.5"
                        style={{ color: 'var(--muted)' }}
                      >
                        <Anchor size={12} />
                        Persönliche Anker
                      </h2>
                      <ul className="flex flex-col gap-1.5">
                        {dossierMeta.personalAnchors.map((a, i) => (
                          <li
                            key={i}
                            className="text-xs px-3 py-1.5 rounded-lg leading-snug"
                            style={{ background: 'var(--bg)', color: 'var(--ink)' }}
                          >
                            {a}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {dossierMeta.corpusScope && dossierMeta.corpusScope.length > 0 && (
                    <div>
                      <h2 className="text-[11px] font-medium tracking-widest uppercase mb-1.5" style={{ color: 'var(--muted)' }}>
                        Corpus-Umfang
                      </h2>
                      <ul className="flex flex-col gap-1">
                        {dossierMeta.corpusScope.map((c, i) => (
                          <li key={i} className="text-xs" style={{ color: 'var(--muted)' }}>
                            · {c}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {/* Concepts */}
              {(concepts.length > 0 || isOwner) && (
                <section className="pt-4" style={{ borderTop: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
                    <h2 className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
                      Konzepte
                    </h2>
                    <div className="flex items-center gap-1.5">
                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => onAnalyze(provider)}
                          disabled={analyzing}
                          aria-label={analyzedAt ? 'KI-Analyse erneut ausführen' : 'KI-Analyse ausführen'}
                          className="text-xs px-2.5 py-1 rounded-full flex items-center gap-1.5"
                          style={{ color: 'var(--accent)', border: '1px solid var(--accent)', opacity: analyzing ? 0.5 : 1 }}
                        >
                          <Sparkles size={13} />
                          <span>{analyzing ? 'Analysiere …' : analyzedAt ? 'Neu analysieren' : 'Analysieren'}</span>
                        </button>
                      )}
                      {isOwner && (
                        <button
                          type="button"
                          onClick={startAddConcept}
                          aria-label="Konzept verknüpfen"
                          className="w-6 h-6 rounded-full flex items-center justify-center"
                          style={{ color: 'var(--accent)', border: '1px solid var(--accent)' }}
                        >
                          <Plus size={13} />
                        </button>
                      )}
                      <Link
                        href={`/graph?type=nugget&id=${nuggetId}`}
                        onClick={handleClose}
                        className="text-xs px-2.5 py-1 rounded-full flex items-center gap-1.5"
                        style={{ color: 'var(--accent)', border: '1px solid var(--accent)' }}
                      >
                        <Waypoints size={13} />
                        <span>Netz</span>
                      </Link>
                    </div>
                  </div>
                  {isOwner && (
                    <div className="mb-3">
                      <LlmProviderPicker
                        value={provider}
                        onChange={setProvider}
                        disabled={analyzing}
                        compact
                      />
                    </div>
                  )}
                  {analyzeError && (
                    <p className="text-xs mb-2" style={{ color: 'var(--accent)' }}>
                      {analyzeError}
                    </p>
                  )}
                  {concepts.length === 0 ? (
                    <p className="text-xs" style={{ color: 'var(--muted)' }}>
                      {analyzedAt ? 'Noch keine Konzepte verknüpft.' : 'Noch nicht analysiert.'}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {concepts.map(({ concept, note }) => (
                        <div key={concept.id}>
                          <div className="inline-flex items-center gap-1">
                            <Link
                              href={`/concepts/${concept.id}`}
                              onClick={handleClose}
                              className="inline-flex text-xs px-2.5 py-1 rounded-full items-center gap-1.5"
                              style={{ color: 'var(--accent)', border: '1px solid var(--accent)' }}
                            >
                              <span>{primaryLabel(concept.labels)}</span>
                              <span style={{ opacity: 0.6 }}>{concept._count.nuggets}</span>
                            </Link>
                            {isOwner && (
                              <button
                                type="button"
                                onClick={() => onUnlinkConcept(concept.id)}
                                aria-label="Verknüpfung entfernen"
                                className="w-5 h-5 rounded-full flex items-center justify-center"
                                style={{ color: 'var(--muted)' }}
                              >
                                <X size={12} />
                              </button>
                            )}
                          </div>
                          {note && (
                            <p className="text-xs mt-1" style={{ color: 'var(--muted)', lineHeight: '1.5' }}>
                              {note}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
