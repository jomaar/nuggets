'use client'

import { useCallback, useId, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, Check, Compass, Eye, EyeOff, Link2, Save, Share2, X } from 'lucide-react'
import { useModalDialog } from '@/components/useModalDialog'
import { openKnowledgeCompass } from '@/components/KnowledgeCompass'
import type { LinkKind } from '@/lib/bookmarkLink'
import {
  HIGHLIGHT_PALETTE, UNDERLINE_PALETTE, MARK_LABEL_MAX,
  markColorVar, markKey, markLabel, hasMarkLabel, parseMarkScheme,
  markDimension, markGloss,
  type MarkKind, type MarkScheme,
} from '@/lib/marking'
import type { MarkTemplateView } from '@/lib/markTemplates'

export interface DocumentMarkEntry {
  text: string
  color: string
  kind: MarkKind
  markIndex: number
}

/**
 * A scheme the legend can adopt: either a curated template or another nugget's
 * scheme. `templateId` is set only for the former — it is what the header pill
 * shows and what unlocks the template's long-form glossary.
 */
interface ImportSource {
  id: string
  title: string
  scheme: MarkScheme
  templateId: string | null
  description?: string
}

function SchemeSourceCard({ source, onPick }: { source: ImportSource; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="text-left px-3 py-2.5 rounded-lg flex flex-col gap-1.5 transition-all active:scale-[0.99]"
      style={{ background: 'var(--warm)' }}
    >
      <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
        {source.title}
      </span>
      {source.description && (
        <span className="text-xs" style={{ color: 'var(--muted)' }}>{source.description}</span>
      )}
      <span className="flex flex-wrap gap-x-3 gap-y-1">
        {Object.entries(source.scheme).map(([key, label]) => {
          const [kind, color] = key.split(':') as [MarkKind, string]
          return (
            <span key={key} className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--muted)' }}>
              <span
                className="flex-shrink-0"
                style={kind === 'hl'
                  ? {
                      width: 12, height: 12, borderRadius: '50%',
                      background: markColorVar('hl', color),
                      border: '1px solid var(--swatch-border)',
                    }
                  : {
                      width: 12, height: 12, borderRadius: 4,
                      background: 'var(--surface)',
                      border: '1px solid var(--swatch-border)',
                      boxShadow: `inset 0 -3px 0 ${markColorVar('ul', color)}`,
                    }}
              />
              {label}
            </span>
          )
        })}
      </span>
    </button>
  )
}

interface NuggetMarksSheetProps {
  open: boolean
  onClose: () => void
  nuggetId: string
  isOwner: boolean
  marks: DocumentMarkEntry[]
  scheme: MarkScheme
  templates: MarkTemplateView[] | null
  templateId: string | null
  hiddenMarks: string[]
  pureText: boolean
  copiedMark: { index: number; kind: LinkKind } | null
  onScrollToMark: (markIndex: number) => void
  onCopyMarkLink: (markIndex: number, kind: LinkKind) => void
  onToggleMarkHidden: (kind: MarkKind, color: string) => void
  onSetAllMarksHidden: (hidden: boolean, keys: string[]) => void
  onCommitMarkLabel: (kind: MarkKind, color: string, value: string) => Promise<void>
  onApplyImport: (next: MarkScheme, nextTemplateId: string | null) => Promise<void>
  onTemplateCreated: (created: MarkTemplateView) => Promise<void>
}

/**
 * Single-view "Markierungen" sheet (native modal `<dialog>`).
 *
 * Shows the colour/dimension legend (with per-colour renaming, visibility eyes,
 * glossary explanations, and "Als Vorlage speichern") plus every reader marking
 * in document order with jump-to and internal/external deep-link actions.
 *
 * "Schema übernehmen" (Vorlagen & Andere Nuggets + Ersetzen/Ergänzen) runs as
 * an in-sheet sub-view so there are no stacked overlays or top-layer conflicts.
 */
export default function NuggetMarksSheet({
  open,
  onClose,
  nuggetId,
  isOwner,
  marks,
  scheme,
  templates,
  templateId,
  hiddenMarks,
  pureText,
  copiedMark,
  onScrollToMark,
  onCopyMarkLink,
  onToggleMarkHidden,
  onSetAllMarksHidden,
  onCommitMarkLabel,
  onApplyImport,
  onTemplateCreated,
}: NuggetMarksSheetProps) {
  const titleId = useId()
  const surfaceRef = useRef<HTMLDivElement>(null)

  const [glossaryOpen, setGlossaryOpen] = useState(false)
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [templateName, setTemplateName] = useState('')
  const [templateError, setTemplateError] = useState('')

  // In-sheet sub-view for "Schema übernehmen".
  const [importOpen, setImportOpen] = useState(false)
  const [importSources, setImportSources] = useState<ImportSource[] | null>(null)
  const [importSource, setImportSource] = useState<ImportSource | null>(null)

  const handleClose = useCallback(() => {
    setImportOpen(false)
    setImportSource(null)
    setSaveTemplateOpen(false)
    setTemplateName('')
    setTemplateError('')
    onClose()
  }, [onClose])

  const dialogRef = useModalDialog(open, handleClose, surfaceRef)

  const activeTemplate = templates?.find(t => t.id === templateId) ?? null

  // Legend rows: every (style, colour) that occurs in the document or carries a
  // custom name — grouped by colour PAIR (highlight then its matching underline).
  const legendRows = HIGHLIGHT_PALETTE.flatMap((hl, i) => [
    { kind: 'hl' as MarkKind, ...hl },
    { kind: 'ul' as MarkKind, ...UNDERLINE_PALETTE[i] },
  ]).filter(r =>
    marks.some(m => m.kind === r.kind && m.color === r.name) ||
    hasMarkLabel(scheme, r.kind, r.name),
  )

  const allLegendHidden = legendRows.length > 0 &&
    legendRows.every(r => hiddenMarks.includes(markKey(r.kind, r.name)))

  const openImport = () => {
    setImportOpen(true)
    setImportSource(null)
    setImportSources(null)
    fetch('/api/nuggets')
      .then(r => (r.ok ? r.json() : []))
      .then((rows: { id: string; title: string; markScheme?: string }[]) =>
        setImportSources(rows
          .map(r => ({ id: r.id, title: r.title, scheme: parseMarkScheme(r.markScheme), templateId: null }))
          .filter(r => r.id !== nuggetId && Object.keys(r.scheme).length > 0)))
      .catch(() => setImportSources([]))
  }

  const applyAndExitImport = async (next: MarkScheme, nextTemplateId: string | null) => {
    setImportOpen(false)
    setImportSource(null)
    await onApplyImport(next, nextTemplateId)
  }

  const pickImportSource = (source: ImportSource) => {
    if (Object.keys(scheme).length === 0) void applyAndExitImport(source.scheme, source.templateId)
    else setImportSource(source)
  }

  const saveAsTemplate = async () => {
    const name = templateName.trim()
    if (!name) return
    setTemplateError('')
    const res = await fetch('/api/mark-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, scheme }),
    })
    if (!res.ok) {
      setTemplateError(res.status === 409 ? 'Dieser Name ist schon vergeben.' : 'Speichern fehlgeschlagen.')
      return
    }
    const created: MarkTemplateView = await res.json()
    await onTemplateCreated(created)
    setSaveTemplateOpen(false)
    setTemplateName('')
  }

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
            {importOpen && (
              <button
                type="button"
                onClick={() => {
                  if (importSource) setImportSource(null)
                  else setImportOpen(false)
                }}
                aria-label="Zurück zu Markierungen"
                className="flex items-center justify-center p-1 rounded-lg"
                style={{ color: 'var(--muted)' }}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <h1 id={titleId} className="text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>
              {importOpen ? 'Schema übernehmen' : 'Markierungen'}
            </h1>
          </div>
          <button
            type="button"
            autoFocus={!importOpen}
            onClick={handleClose}
            aria-label="Markierungen schließen"
            className="flex items-center justify-center p-1.5 rounded-lg"
            style={{ color: 'var(--muted)' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="nugget-sheet-body px-3 py-3 flex flex-col gap-2">
          {importOpen ? (
            importSource ? (
              <>
                <p className="text-sm" style={{ color: 'var(--ink)' }}>
                  Dieses Nugget hat bereits benannte Farben. Wie soll das Schema von
                  „{importSource.title}“ übernommen werden?
                </p>
                <button
                  type="button"
                  onClick={() => void applyAndExitImport(importSource.scheme, importSource.templateId)}
                  className="text-left text-sm px-3 py-2.5 rounded-lg transition-all active:scale-[0.99]"
                  style={{ background: 'var(--accent)', color: 'white' }}
                >
                  Ersetzen — Schema der Quelle 1:1 übernehmen
                </button>
                <button
                  type="button"
                  onClick={() => void applyAndExitImport({ ...importSource.scheme, ...scheme }, importSource.templateId)}
                  className="text-left text-sm px-3 py-2.5 rounded-lg transition-all active:scale-[0.99]"
                  style={{ color: 'var(--accent)', border: '1px solid var(--accent)' }}
                >
                  Ergänzen — nur Farben ohne eigenen Namen füllen
                </button>
              </>
            ) : (
              <>
                {templates && templates.length > 0 && (
                  <>
                    <h2 className="text-xs tracking-widest uppercase px-1" style={{ color: 'var(--muted)' }}>
                      Vorlagen
                    </h2>
                    {templates.map(t => (
                      <SchemeSourceCard
                        key={t.id}
                        source={{ id: t.id, title: t.name, scheme: t.scheme, templateId: t.id, description: t.description }}
                        onPick={() => pickImportSource({ id: t.id, title: t.name, scheme: t.scheme, templateId: t.id })}
                      />
                    ))}
                  </>
                )}

                <h2 className="text-xs tracking-widest uppercase px-1 mt-2" style={{ color: 'var(--muted)' }}>
                  Andere Nuggets
                </h2>
                {importSources === null ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--muted)' }}>Lädt…</p>
                ) : importSources.length === 0 ? (
                  <p className="text-sm text-center py-4" style={{ color: 'var(--muted)' }}>
                    Kein anderes Nugget hat benannte Farben.
                  </p>
                ) : (
                  importSources.map(src => (
                    <SchemeSourceCard key={src.id} source={src} onPick={() => pickImportSource(src)} />
                  ))
                )}
              </>
            )
          ) : (
            <>
              {(legendRows.length > 0 || isOwner) && (
                <div className="flex flex-col gap-1.5 pb-2 mb-1" style={{ borderBottom: '1px solid var(--border)' }}>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs tracking-widest uppercase flex-shrink-0" style={{ color: 'var(--muted)' }}>
                      Legende
                    </h2>
                    <span
                      className="text-xs px-2 py-0.5 rounded-full flex-1 min-w-0 truncate"
                      style={activeTemplate
                        ? { color: 'var(--accent)', background: 'var(--warm)' }
                        : { color: 'var(--muted)' }}
                      title={activeTemplate?.description || undefined}
                    >
                      {activeTemplate ? activeTemplate.name : 'Keine Vorlage'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        handleClose()
                        requestAnimationFrame(() => openKnowledgeCompass('marks'))
                      }}
                      aria-label="Farbsystem-Guide öffnen"
                      title="Wie markiere ich konsistent? (Farbsystem-Guide)"
                      className="flex items-center justify-center p-1.5 rounded-lg flex-shrink-0"
                      style={{ color: 'var(--accent)', border: '1px solid var(--border)' }}
                    >
                      <Compass size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setGlossaryOpen(o => !o)}
                      aria-pressed={glossaryOpen}
                      aria-label="Bedeutungen erklären"
                      title={glossaryOpen ? 'Erklärungen ausblenden' : 'Was bedeuten die Farben?'}
                      className="flex items-center justify-center p-1.5 rounded-lg flex-shrink-0"
                      style={glossaryOpen
                        ? { color: 'var(--surface)', background: 'var(--accent)' }
                        : { color: 'var(--muted)', border: '1px solid var(--border)' }}
                    >
                      <BookOpen size={15} />
                    </button>
                    {legendRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onSetAllMarksHidden(
                          !allLegendHidden,
                          legendRows.map(r => markKey(r.kind, r.name)),
                        )}
                        disabled={pureText}
                        aria-label={allLegendHidden ? 'Alle Markierungen einblenden' : 'Alle Markierungen ausblenden'}
                        title={pureText ? '„Nur Text" ist aktiv' : allLegendHidden ? 'Alle einblenden' : 'Alle ausblenden'}
                        className="flex items-center justify-center p-1.5 rounded-lg flex-shrink-0 disabled:opacity-40"
                        style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                      >
                        {allLegendHidden ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    )}
                    {isOwner && Object.keys(scheme).length > 0 && (
                      <button
                        type="button"
                        onClick={() => { setSaveTemplateOpen(true); setTemplateError(''); setTemplateName('') }}
                        aria-label="Als Vorlage speichern"
                        title="Als Vorlage speichern"
                        className="flex items-center justify-center p-1.5 rounded-lg flex-shrink-0"
                        style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                      >
                        <Save size={15} />
                      </button>
                    )}
                    {isOwner && (
                      <button
                        type="button"
                        onClick={openImport}
                        className="text-xs px-2.5 py-1 rounded-full flex-shrink-0"
                        style={{ color: 'var(--accent)', border: '1px solid var(--accent)' }}
                      >
                        Vorlage …
                      </button>
                    )}
                  </div>

                  {isOwner && saveTemplateOpen && (
                    <div className="flex flex-col gap-1.5 p-2 rounded-lg" style={{ background: 'var(--warm)' }}>
                      <div className="flex items-center gap-2">
                        <input
                          autoFocus
                          value={templateName}
                          onChange={e => setTemplateName(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') void saveAsTemplate() }}
                          placeholder="Name der Vorlage"
                          maxLength={40}
                          className="flex-1 min-w-0 text-sm px-2.5 py-1.5 rounded-lg outline-none"
                          style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                        />
                        <button
                          type="button"
                          onClick={() => void saveAsTemplate()}
                          disabled={!templateName.trim()}
                          className="text-xs px-2.5 py-1.5 rounded-full flex-shrink-0 disabled:opacity-40"
                          style={{ color: 'var(--surface)', background: 'var(--accent)' }}
                        >
                          Speichern
                        </button>
                        <button
                          type="button"
                          onClick={() => setSaveTemplateOpen(false)}
                          aria-label="Abbrechen"
                          className="flex items-center justify-center p-1.5 rounded-lg flex-shrink-0"
                          style={{ color: 'var(--muted)' }}
                        >
                          <X size={15} />
                        </button>
                      </div>
                      {templateError && (
                        <p className="text-xs" style={{ color: 'var(--act-delete)' }}>{templateError}</p>
                      )}
                    </div>
                  )}

                  {legendRows.map(r => {
                    const rowHidden = hiddenMarks.includes(markKey(r.kind, r.name))
                    return (
                      <div
                        key={markKey(r.kind, r.name)}
                        className="flex flex-col gap-1"
                        style={{ opacity: rowHidden ? 0.45 : 1 }}
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className="flex-shrink-0"
                            style={r.kind === 'hl'
                              ? {
                                  width: 20, height: 20, borderRadius: '50%',
                                  background: markColorVar('hl', r.name),
                                  border: '1px solid var(--swatch-border)',
                                }
                              : {
                                  width: 20, height: 20, borderRadius: 6,
                                  background: 'var(--surface)',
                                  border: '1px solid var(--swatch-border)',
                                  boxShadow: `inset 0 -5px 0 ${markColorVar('ul', r.name)}`,
                                }}
                          />
                          {isOwner ? (
                            <input
                              // Value in the key: uncontrolled inputs must remount when
                              // the scheme changes underneath them (import, rename).
                              key={`${markKey(r.kind, r.name)}=${scheme[markKey(r.kind, r.name)] ?? ''}`}
                              defaultValue={scheme[markKey(r.kind, r.name)] ?? ''}
                              placeholder={r.label}
                              maxLength={MARK_LABEL_MAX}
                              onBlur={e => void onCommitMarkLabel(r.kind, r.name, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                              className="flex-1 min-w-0 text-sm px-2.5 py-1.5 rounded-lg outline-none"
                              style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
                            />
                          ) : (
                            <span className="flex-1 min-w-0 text-sm" style={{ color: 'var(--ink)' }}>
                              {markLabel(scheme, r.kind, r.name)}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => onToggleMarkHidden(r.kind, r.name)}
                            disabled={pureText}
                            aria-pressed={rowHidden}
                            aria-label={rowHidden ? 'Markierung einblenden' : 'Markierung ausblenden'}
                            title={pureText ? '„Nur Text" ist aktiv' : rowHidden ? 'Einblenden' : 'Ausblenden'}
                            className="flex items-center justify-center p-1.5 rounded-lg flex-shrink-0 disabled:opacity-40"
                            style={{ color: 'var(--muted)' }}
                          >
                            {rowHidden ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        </div>
                        {glossaryOpen && (
                          <p className="text-xs pl-[30px] pr-1 leading-snug" style={{ color: 'var(--muted)' }}>
                            <span style={{ color: 'var(--accent)' }}>{markDimension(r.name).name}</span>
                            {' · '}
                            {activeTemplate?.glossary[markKey(r.kind, r.name)] ?? markGloss(r.kind, r.name)}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {marks.length > 0 && (
                <p
                  className="flex items-center gap-3 flex-wrap text-[11px] leading-snug flex-shrink-0"
                  style={{ color: 'var(--muted)' }}
                >
                  <span className="inline-flex items-center gap-1">
                    <Link2 size={12} /> Link für ein anderes Nugget
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Share2 size={12} /> Kurzlink zum Teilen
                  </span>
                </p>
              )}

              {marks.length === 0 ? (
                <p className="text-sm text-center py-6" style={{ color: 'var(--muted)' }}>
                  Keine Markierungen in diesem Nugget.
                </p>
              ) : (
                marks.map((m, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-1 rounded-lg flex-shrink-0 overflow-hidden"
                    style={{
                      background: m.kind === 'hl' ? markColorVar('hl', m.color) : 'var(--warm)',
                      opacity: hiddenMarks.includes(markKey(m.kind, m.color)) ? 0.45 : 1,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onScrollToMark(m.markIndex)}
                      className="flex-1 min-w-0 text-left text-sm px-3 py-2 transition-all active:scale-[0.99]"
                      style={{ color: 'var(--ink)' }}
                    >
                      {hasMarkLabel(scheme, m.kind, m.color) && (
                        <span
                          className="block text-[10px] tracking-wide uppercase mb-0.5"
                          style={{ color: 'var(--muted)' }}
                        >
                          {markLabel(scheme, m.kind, m.color)}
                        </span>
                      )}
                      <span
                        className="block line-clamp-2 break-words"
                        style={m.kind === 'ul' ? {
                          textDecoration: 'underline',
                          textDecorationThickness: '0.18em',
                          textDecorationColor: markColorVar('ul', m.color),
                          textUnderlineOffset: '0.14em',
                          textDecorationSkipInk: 'none',
                        } : undefined}
                      >
                        {m.text || '—'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onCopyMarkLink(m.markIndex, 'internal')}
                      aria-label="Link zum Einfügen in ein Nugget kopieren"
                      className="flex-shrink-0 flex items-center justify-center p-2 rounded-lg transition-transform active:scale-95"
                      style={{ color: 'var(--ink)' }}
                    >
                      {copiedMark?.index === m.markIndex && copiedMark.kind === 'internal'
                        ? <Check size={15} /> : <Link2 size={15} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onCopyMarkLink(m.markIndex, 'external')}
                      aria-label="Kurzlink zum Teilen kopieren"
                      className="flex-shrink-0 flex items-center justify-center p-2 mr-1 rounded-lg transition-transform active:scale-95"
                      style={{ color: 'var(--ink)' }}
                    >
                      {copiedMark?.index === m.markIndex && copiedMark.kind === 'external'
                        ? <Check size={15} /> : <Share2 size={15} />}
                    </button>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
