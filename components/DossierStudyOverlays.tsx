'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import Link from 'next/link'
import { Sparkles, Filter, Rows3, Table2, X, BookOpen } from 'lucide-react'
import type { GlossaryEntry } from '@/lib/glossary'

interface PositionedHeading {
  index: number
  text: string
  top: number
}

interface PositionedTable {
  index: number
  top: number
  totalRows: number
}

export interface ActiveGlossaryPopover {
  entry: GlossaryEntry
  rect: { left: number; top: number; bottom: number; width: number }
}

interface DossierStudyOverlaysProps {
  /** Outer positioned wrapper containing BOTH contentRef and this overlay layer. */
  containerRef: React.RefObject<HTMLDivElement | null>
  /** Inner contentRef wrapping NuggetReader (NEVER mutated with text nodes). */
  contentRef: React.RefObject<HTMLDivElement | null>
  /** Revision counter bumped when reader DOM changes (e.g. Tiptap mount / resize). */
  layoutTick: number
  isOwner: boolean
  pureText: boolean
  onAskSection: (headingIndex: number) => void
  activeGlossary: ActiveGlossaryPopover | null
  onCloseGlossary: () => void
  onPopoverPointerEnter: () => void
  onPopoverPointerLeave: () => void
}

/**
 * Non-destructive reading overlays rendered strictly OUTSIDE `contentRef`, so
 * zero DOM text nodes ever enter ProseMirror or pollute W3C text-quote anchor
 * prefix/suffix context (`Range.toString()`).
 *
 * Provides:
 *   1. Subtle per-H2/H3 "Nachfragen" AI button (owner-only), aligned with each heading.
 *   2. Compact per-table Filter + Karten/Tabelle toggle bar aligned with each table.
 *   3. Floating Glossary Popover for hovered/tapped Greek/Hebrew terms.
 */
export default function DossierStudyOverlays({
  containerRef,
  contentRef,
  layoutTick,
  isOwner,
  pureText,
  onAskSection,
  activeGlossary,
  onCloseGlossary,
  onPopoverPointerEnter,
  onPopoverPointerLeave,
}: DossierStudyOverlaysProps) {
  const [headings, setHeadings] = useState<PositionedHeading[]>([])
  const [tables, setTables] = useState<PositionedTable[]>([])
  const [openFilterTable, setOpenFilterTable] = useState<number | null>(null)
  const [tableQueries, setTableQueries] = useState<Record<number, string>>({})
  const [tableMatchCounts, setTableMatchCounts] = useState<Record<number, number>>({})
  const [cardModeTables, setCardModeTables] = useState<Record<number, boolean>>({})
  const popoverRef = useRef<HTMLDivElement>(null)

  const measure = useCallback(() => {
    const container = containerRef.current
    const root = contentRef.current
    if (!container || !root) return

    const containerRect = container.getBoundingClientRect()

    // Measure H2/H3 positions for the subtle per-section AI button
    const headingEls = Array.from(root.querySelectorAll('h2, h3')) as HTMLElement[]
    const nextHeadings: PositionedHeading[] = headingEls.map((el, index) => {
      const r = el.getBoundingClientRect()
      return {
        index,
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
        top: r.top - containerRect.top + Math.max(0, (r.height - 26) / 2),
      }
    })
    setHeadings(nextHeadings)

    // Measure tables & attach CSS-only data-col-label attributes to <td> cells
    // (attribute only — zero text nodes — powers mobile stacked card view).
    const wrappers = Array.from(root.querySelectorAll('.tableWrapper')) as HTMLElement[]
    const nextTables: PositionedTable[] = []
    wrappers.forEach((wrapper, index) => {
      const table = wrapper.querySelector('table')
      if (!table) return
      const rows = Array.from(table.querySelectorAll('tr'))
      if (rows.length < 2) return

      const headerCells = Array.from(rows[0].children).map(c =>
        (c.textContent ?? '').replace(/\s+/g, ' ').trim(),
      )
      const bodyRows = rows.slice(1)
      for (const row of bodyRows) {
        Array.from(row.children).forEach((cell, ci) => {
          const label = headerCells[ci]
          if (label && cell.tagName === 'TD' && cell.getAttribute('data-col-label') !== label) {
            cell.setAttribute('data-col-label', label)
          }
        })
      }

      const r = wrapper.getBoundingClientRect()
      nextTables.push({
        index,
        top: Math.max(0, r.top - containerRect.top - 26),
        totalRows: bodyRows.length,
      })
    })
    setTables(nextTables)
  }, [containerRef, contentRef])

  useEffect(() => {
    const raf = requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    const ro = new ResizeObserver(measure)
    if (contentRef.current) ro.observe(contentRef.current)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', measure)
      ro.disconnect()
    }
  }, [measure, layoutTick, contentRef])

  // Apply live row filtering & card-mode CSS classes to tables without touching contentHtml
  const applyTableFilter = useCallback(
    (tableIndex: number, query: string) => {
      const root = contentRef.current
      if (!root) return
      const wrapper = root.querySelectorAll('.tableWrapper')[tableIndex] as HTMLElement | undefined
      const table = wrapper?.querySelector('table')
      if (!table) return
      const bodyRows = Array.from(table.querySelectorAll('tr')).slice(1)
      const needle = query.trim().toLowerCase()
      let visible = 0
      for (const row of bodyRows) {
        const text = (row.textContent ?? '').toLowerCase()
        const hit = !needle || text.includes(needle)
        row.classList.toggle('dossier-row-hidden', !hit)
        if (hit) visible++
      }
      setTableMatchCounts(prev => ({ ...prev, [tableIndex]: visible }))
      requestAnimationFrame(measure)
    },
    [contentRef, measure],
  )

  const handleQueryChange = (tableIndex: number, value: string) => {
    setTableQueries(prev => ({ ...prev, [tableIndex]: value }))
    applyTableFilter(tableIndex, value)
  }

  const toggleCardMode = (tableIndex: number) => {
    const root = contentRef.current
    if (!root) return
    const wrapper = root.querySelectorAll('.tableWrapper')[tableIndex] as HTMLElement | undefined
    if (!wrapper) return
    const next = !cardModeTables[tableIndex]
    wrapper.classList.toggle('dossier-table-cards', next)
    setCardModeTables(prev => ({ ...prev, [tableIndex]: next }))
    requestAnimationFrame(measure)
  }

  // Close glossary popover on Escape
  useEffect(() => {
    if (!activeGlossary) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseGlossary()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeGlossary, onCloseGlossary])

  // Compute viewport-safe position for the Glossary Popover
  const popoverStyle = (() => {
    if (!activeGlossary || typeof window === 'undefined') return undefined
    const POPOVER_W = Math.min(320, window.innerWidth - 24)
    const centerX = activeGlossary.rect.left + activeGlossary.rect.width / 2
    const left = Math.max(12, Math.min(window.innerWidth - POPOVER_W - 12, centerX - POPOVER_W / 2))
    const spaceBelow = window.innerHeight - activeGlossary.rect.bottom
    const placeAbove = spaceBelow < 180 && activeGlossary.rect.top > 180
    return {
      position: 'fixed' as const,
      left,
      width: POPOVER_W,
      ...(placeAbove
        ? { bottom: window.innerHeight - activeGlossary.rect.top + 8 }
        : { top: activeGlossary.rect.bottom + 8 }),
      zIndex: 55,
    }
  })()

  return (
    <>
      {/* Positioned sibling layer for per-heading AI ask buttons and per-table controls */}
      {!pureText && (
        <div
          className="dossier-overlay-ui no-print pointer-events-none absolute inset-0"
          aria-hidden={false}
        >
          {/* Per-H2/H3 contextual AI button (owner-only) */}
          {isOwner &&
            headings.map(h => (
              <button
                key={`ask-${h.index}`}
                type="button"
                onClick={() => onAskSection(h.index)}
                aria-label={`Nachfragen zu Abschnitt „${h.text}“`}
                title="Nachfragen zu diesem Abschnitt"
                className="dossier-section-ask-btn pointer-events-auto absolute right-0 flex items-center justify-center w-7 h-7 rounded-lg"
                style={{
                  top: h.top,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  color: 'var(--accent)',
                }}
              >
                <Sparkles size={13} />
              </button>
            ))}

          {/* Per-table filter & responsive card-view controls */}
          {tables.map(t => {
            const filterOpen = openFilterTable === t.index
            const q = tableQueries[t.index] ?? ''
            const matched = tableMatchCounts[t.index] ?? t.totalRows
            const isCards = !!cardModeTables[t.index]
            return (
              <div
                key={`tbl-ctrl-${t.index}`}
                className="pointer-events-auto absolute right-0 flex items-center gap-1"
                style={{ top: t.top, zIndex: filterOpen ? 20 : 10 }}
              >
                {filterOpen && (
                  <div
                    className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg"
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--accent)',
                      boxShadow: '0 4px 14px rgba(0,0,0,0.12)',
                    }}
                  >
                    <input
                      autoFocus
                      type="search"
                      value={q}
                      onChange={e => handleQueryChange(t.index, e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          handleQueryChange(t.index, '')
                          setOpenFilterTable(null)
                        }
                      }}
                      placeholder="Tabelle filtern…"
                      aria-label="Tabelle filtern"
                      className="text-xs outline-none bg-transparent w-32 sm:w-44"
                      style={{ color: 'var(--ink)' }}
                    />
                    <span className="text-[10px] tabular-nums whitespace-nowrap" style={{ color: 'var(--muted)' }}>
                      {matched}/{t.totalRows}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        handleQueryChange(t.index, '')
                        setOpenFilterTable(null)
                      }}
                      aria-label="Filter schließen"
                      style={{ color: 'var(--muted)' }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}

                {t.totalRows >= 2 && !filterOpen && (
                  <button
                    type="button"
                    onClick={() => setOpenFilterTable(t.index)}
                    aria-label="Tabelle filtern"
                    title="Tabelle filtern"
                    className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md transition-colors"
                    style={{
                      background: q ? 'var(--accent-tint)' : 'var(--surface)',
                      border: `1px solid ${q ? 'var(--accent)' : 'var(--border)'}`,
                      color: q ? 'var(--accent)' : 'var(--muted)',
                    }}
                  >
                    <Filter size={11} />
                    <span>{q ? `${matched}/${t.totalRows}` : 'Filter'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => toggleCardMode(t.index)}
                  aria-pressed={isCards}
                  aria-label={isCards ? 'Als Tabelle anzeigen' : 'Als Karten anzeigen'}
                  title={isCards ? 'Tabellenansicht' : 'Kompakte Kartenansicht'}
                  className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md transition-colors"
                  style={{
                    background: isCards ? 'var(--accent-tint)' : 'var(--surface)',
                    border: `1px solid ${isCards ? 'var(--accent)' : 'var(--border)'}`,
                    color: isCards ? 'var(--accent)' : 'var(--muted)',
                  }}
                >
                  {isCards ? <Table2 size={11} /> : <Rows3 size={11} />}
                  <span className="hidden sm:inline">{isCards ? 'Tabelle' : 'Karten'}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* Non-destructive Greek/Hebrew Glossary Popover (hover + tap, WCAG 1.4.13 hoverable) */}
      {activeGlossary && popoverStyle && (
        <div
          ref={popoverRef}
          role="tooltip"
          className="glossary-popover no-print p-3.5"
          style={popoverStyle}
          onPointerEnter={onPopoverPointerEnter}
          onPointerLeave={onPopoverPointerLeave}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-base font-semibold leading-snug" style={{ color: 'var(--ink)' }}>
                {activeGlossary.entry.term}
              </div>
              {activeGlossary.entry.transliteration && (
                <div className="text-xs italic mt-0.5" style={{ color: 'var(--quote-label)' }}>
                  {activeGlossary.entry.transliteration}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onCloseGlossary}
              aria-label="Glossar-Hinweis schließen"
              className="p-1 rounded-md flex-shrink-0"
              style={{ color: 'var(--muted)' }}
            >
              <X size={14} />
            </button>
          </div>

          <p className="text-xs mt-2 leading-relaxed" style={{ color: 'var(--ink)' }}>
            {activeGlossary.entry.meaning}
          </p>

          {(activeGlossary.entry.context || activeGlossary.entry.conceptId) && (
            <div
              className="mt-2 pt-2 flex items-center justify-between gap-2 text-[11px]"
              style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)' }}
            >
              <span className="truncate">{activeGlossary.entry.context}</span>
              {activeGlossary.entry.conceptId && (
                <Link
                  href={`/concepts/${activeGlossary.entry.conceptId}`}
                  className="inline-flex items-center gap-1 flex-shrink-0 font-medium"
                  style={{ color: 'var(--accent-light)' }}
                >
                  <BookOpen size={11} />
                  Konzept
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}
