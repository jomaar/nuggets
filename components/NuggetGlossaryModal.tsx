'use client'

import { useCallback, useId, useRef, useState } from 'react'
import { BookMarked, X } from 'lucide-react'
import { useModalDialog } from '@/components/useModalDialog'
import type { GlossaryEntry } from '@/lib/glossary'

interface NuggetGlossaryModalProps {
  open: boolean
  onClose: () => void
  entries: GlossaryEntry[]
}

/**
 * Full glossary quick-browse modal (native `<dialog>`).
 * Reachable both from the Dossier TOC AND from the Settings sheet's
 * Leseschichten section (so nuggets without ≥2 H2/H3 headings can still browse
 * their matched Greek/Hebrew glossary entries).
 */
export default function NuggetGlossaryModal({ open, onClose, entries }: NuggetGlossaryModalProps) {
  const titleId = useId()
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState('')
  const handleClose = useCallback(() => {
    setFilter('')
    onClose()
  }, [onClose])
  const dialogRef = useModalDialog(open, handleClose, surfaceRef)

  const filtered = entries.filter(entry => {
    const q = filter.trim().toLowerCase()
    if (!q) return true
    return (
      entry.term.toLowerCase().includes(q) ||
      entry.transliteration.toLowerCase().includes(q) ||
      entry.meaning.toLowerCase().includes(q) ||
      entry.context.toLowerCase().includes(q)
    )
  })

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
          <h1 id={titleId} className="text-sm font-semibold inline-flex items-center gap-2" style={{ color: 'var(--ink)' }}>
            <BookMarked size={15} style={{ color: 'var(--glossary-underline)' }} />
            Griechisch-Glossar ({entries.length})
          </h1>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Glossar schließen"
            className="flex items-center justify-center p-1.5 rounded-lg"
            style={{ color: 'var(--muted)' }}
          >
            <X size={18} />
          </button>
        </div>
        <div className="px-4 py-2.5 flex-shrink-0" style={{ borderBottom: '1px solid var(--border)' }}>
          <input
            autoFocus
            type="search"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Begriff, Transliteration oder Bedeutung filtern…"
            className="w-full text-sm px-3 py-1.5 rounded-lg outline-none"
            style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
          />
        </div>
        <div className="nugget-sheet-body px-4 py-3 flex flex-col gap-2">
          {filtered.length === 0 ? (
            <p className="text-sm text-center py-6" style={{ color: 'var(--muted)' }}>
              Kein passender Glossar-Eintrag.
            </p>
          ) : (
            filtered.map(entry => (
              <div
                key={entry.id}
                className="rounded-xl px-3.5 py-2.5 flex flex-col gap-1"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  fontFamily: "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                }}
              >
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                  <span className="text-base font-semibold" style={{ color: 'var(--ink)' }}>
                    {entry.term}
                  </span>
                  {entry.transliteration && (
                    <span className="text-xs italic" style={{ color: 'var(--quote-label)' }}>
                      {entry.transliteration}
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ink)' }}>
                  {entry.meaning}
                </p>
                {entry.context && (
                  <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    {entry.context}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </dialog>
  )
}
