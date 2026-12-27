'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import Link from 'next/link'
import { Sparkles, Filter, Rows3, Table2, X, BookOpen, Columns2, ArrowUpRight, Search, Waypoints, Tags, Loader2 } from 'lucide-react'
import { encodeAnchorToken, type AnchorToken } from '@/lib/bookmarkLink'
import type { GlossaryEntry } from '@/lib/glossary'
import type { BibleRefSpan } from '@/lib/bibleRefs'
import type { OverlayConceptItem } from '@/lib/globalOverlays'
import { openQuickSearch } from './QuickSearchModal'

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

export interface PopoverRect {
  left: number
  top: number
  bottom: number
  width: number
}

export interface ActiveGlossaryPopover {
  entry: GlossaryEntry
  rect: PopoverRect
}

export interface ActiveBiblePopover {
  ref: BibleRefSpan
  rect: PopoverRect
}

export interface ActiveConceptPopover {
  concept: OverlayConceptItem
  rect: PopoverRect
}

interface BibleLookupResult {
  found: boolean
  ref?: string
  bookName?: string
  verseMarker?: string
  nuggetId?: string
  nuggetTitle?: string
  sourceLabel?: string | null
  text?: string
  anchor?: AnchorToken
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
  activeBibleRef: ActiveBiblePopover | null
  onCloseBibleRef: () => void
  activeConcept: ActiveConceptPopover | null
  onCloseConcept: () => void
  /** Open a target nugget (+ optional W3C anchor) directly in a Peek-Tab. */
  onOpenPeek: (nuggetId: string, title: string, anchor?: AnchorToken | null) => void
}

function computePopoverStyle(rect: PopoverRect, maxWidth = 336): React.CSSProperties {
  if (typeof window === 'undefined') return {}
  const w = Math.min(maxWidth, window.innerWidth - 24)
  const centerX = rect.left + rect.width / 2
  const left = Math.max(12, Math.min(window.innerWidth - w - 12, centerX - w / 2))
  const spaceBelow = window.innerHeight - rect.bottom
  const placeAbove = spaceBelow < 210 && rect.top > 210
  return {
    position: 'fixed',
    left,
    width: w,
    ...(placeAbove
      ? { bottom: window.innerHeight - rect.top + 8 }
      : { top: rect.bottom + 8 }),
    zIndex: 55,
  }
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
 *   4. Floating Bible Reference Popover (Phase B) with live verse lookup + Peek-Tab jump.
 *   5. Floating Concept Preview Popover (Phase B) with edge reading + related nuggets.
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
  activeBibleRef,
  onCloseBibleRef,
  activeConcept,
  onCloseConcept,
  onOpenPeek,
}: DossierStudyOverlaysProps) {
  const [headings, setHeadings] = useState<PositionedHeading[]>([])
  const [tables, setTables] = useState<PositionedTable[]>([])
  const [openFilterTable, setOpenFilterTable] = useState<number | null>(null)
  const [tableQueries, setTableQueries] = useState<Record<number, string>>({})
  const [tableMatchCounts, setTableMatchCounts] = useState<Record<number, number>>({})
  const [cardModeTables, setCardModeTables] = useState<Record<number, boolean>>({})

  // Cached on-demand lookup for tapped Bible references (`/api/bible-lookup`)
  const bibleCacheRef = useRef<Map<string, BibleLookupResult>>(new Map())
  const [bibleLookup, setBibleLookup] = useState<{ key: string; loading: boolean; data: BibleLookupResult | null }>({
    key: '',
    loading: false,
    data: null,
  })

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

  // Fetch exact Bible verse preview when a Bible reference popover opens
  useEffect(() => {
    if (!activeBibleRef) return
    const key = activeBibleRef.ref.raw
    const cached = bibleCacheRef.current.get(key)
    if (cached) {
      setBibleLookup({ key, loading: false, data: cached })
      return
    }
    const controller = new AbortController()
    setBibleLookup({ key, loading: true, data: null })
    fetch(`/api/bible-lookup?ref=${encodeURIComponent(key)}`, { signal: controller.signal })
      .then(r => (r.ok ? r.json() : { found: false }))
      .then((data: BibleLookupResult) => {
        bibleCacheRef.current.set(key, data)
        if (!controller.signal.aborted) {
          setBibleLookup({ key, loading: false, data })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setBibleLookup({ key, loading: false, data: { found: false } })
        }
      })
    return () => controller.abort()
  }, [activeBibleRef])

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

  // Close any open overlay popover on Escape
  useEffect(() => {
    if (!activeGlossary && !activeBibleRef && !activeConcept) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseGlossary()
        onCloseBibleRef()
        onCloseConcept()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeGlossary, activeBibleRef, activeConcept, onCloseGlossary, onCloseBibleRef, onCloseConcept])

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
      {activeGlossary && (
        <div
          role="tooltip"
          className="glossary-popover no-print p-3.5"
          style={computePopoverStyle(activeGlossary.rect, 320)}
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

          {(activeGlossary.entry.context || activeGlossary.entry.conceptId || activeGlossary.entry.sourceNuggetTitle) && (
            <div
              className="mt-2 pt-2 flex items-center justify-between gap-2 text-[11px]"
              style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)' }}
            >
              <span className="truncate">
                {activeGlossary.entry.context || activeGlossary.entry.sourceNuggetTitle}
              </span>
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

      {/* Non-destructive Bible Reference Popover (Phase B) */}
      {activeBibleRef && (
        <div
          role="dialog"
          aria-label={`Bibelstelle ${activeBibleRef.ref.display}`}
          className="glossary-popover no-print p-3.5"
          style={computePopoverStyle(activeBibleRef.rect, 344)}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--accent)' }}>
                <BookOpen size={13} />
                <span>{activeBibleRef.ref.display}</span>
                {bibleLookup.data?.found && bibleLookup.data.sourceLabel && (
                  <span className="text-[10px] font-normal px-1.5 py-0.5 rounded-full" style={{ background: 'var(--warm)', color: 'var(--muted)' }}>
                    {bibleLookup.data.sourceLabel}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onCloseBibleRef}
              aria-label="Bibelstellen-Vorschau schließen"
              className="p-1 rounded-md flex-shrink-0"
              style={{ color: 'var(--muted)' }}
            >
              <X size={14} />
            </button>
          </div>

          {bibleLookup.loading ? (
            <div className="flex items-center gap-2 text-xs py-3" style={{ color: 'var(--muted)' }}>
              <Loader2 size={13} className="animate-spin" />
              Suche Vers in deinen Bibel-Nuggets…
            </div>
          ) : bibleLookup.data?.found && bibleLookup.data.nuggetId ? (
            <>
              <p className="text-xs mt-2 leading-relaxed" style={{ color: 'var(--ink)' }}>
                {bibleLookup.data.text}
              </p>
              <div className="mt-3 pt-2 flex items-center gap-2 flex-wrap" style={{ borderTop: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => {
                    onCloseBibleRef()
                    onOpenPeek(
                      bibleLookup.data!.nuggetId!,
                      bibleLookup.data!.nuggetTitle || activeBibleRef.ref.bookName,
                      bibleLookup.data!.anchor ?? null,
                    )
                  }}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg font-medium"
                  style={{ background: 'var(--accent)', color: '#fff' }}
                >
                  <Columns2 size={12} />
                  Im Peek-Tab
                </button>
                <Link
                  href={
                    bibleLookup.data.anchor
                      ? `/nugget/${bibleLookup.data.nuggetId}?bm=${encodeAnchorToken(bibleLookup.data.anchor)}`
                      : `/nugget/${bibleLookup.data.nuggetId}`
                  }
                  onClick={onCloseBibleRef}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg"
                  style={{ color: 'var(--accent)', border: '1px solid var(--border)' }}
                >
                  <ArrowUpRight size={12} />
                  Zum Vers
                </Link>
              </div>
            </>
          ) : (
            <div className="mt-2 flex flex-col gap-2">
              <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                Kein importiertes Bibel-Nugget für <strong>{activeBibleRef.ref.bookName}</strong> ({activeBibleRef.ref.chapter},{activeBibleRef.ref.verse}) gefunden.
              </p>
              <button
                type="button"
                onClick={() => {
                  const q = activeBibleRef.ref.raw
                  onCloseBibleRef()
                  openQuickSearch(q)
                }}
                className="self-start inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg"
                style={{ color: 'var(--accent)', border: '1px solid var(--accent)' }}
              >
                <Search size={12} />
                Im Brain nach „{activeBibleRef.ref.raw}“ suchen
              </button>
            </div>
          )}
        </div>
      )}

      {/* Non-destructive First-Mention Concept Preview Popover (Phase B) */}
      {activeConcept && (
        <div
          role="dialog"
          aria-label={`Konzept ${activeConcept.concept.primaryLabel}`}
          className="glossary-popover no-print p-3.5"
          style={computePopoverStyle(activeConcept.rect, 352)}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'var(--ink)' }}>
                <Tags size={13} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
                <span className="truncate">{activeConcept.concept.primaryLabel}</span>
              </div>
              {activeConcept.concept.ancientLabel && (
                <div className="text-xs italic mt-0.5" style={{ color: 'var(--quote-label)' }}>
                  {activeConcept.concept.ancientLabel}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onCloseConcept}
              aria-label="Konzept-Vorschau schließen"
              className="p-1 rounded-md flex-shrink-0"
              style={{ color: 'var(--muted)' }}
            >
              <X size={14} />
            </button>
          </div>

          {activeConcept.concept.description && (
            <p className="text-xs mt-1.5 leading-relaxed line-clamp-3" style={{ color: 'var(--muted)' }}>
              {activeConcept.concept.description}
            </p>
          )}

          {activeConcept.concept.currentNuggetNote && (
            <div className="mt-2 px-2.5 py-1.5 rounded-lg text-xs leading-snug" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
              <span className="text-[10px] uppercase tracking-wider block mb-0.5" style={{ color: 'var(--muted)' }}>
                In diesem Nugget
              </span>
              {activeConcept.concept.currentNuggetNote}
            </div>
          )}

          {activeConcept.concept.relatedNuggets.length > 0 && (
            <div className="mt-2.5 flex flex-col gap-1.5">
              <span className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
                Verwandte Nuggets ({activeConcept.concept.nuggetCount})
              </span>
              {activeConcept.concept.relatedNuggets.map(rn => (
                <div
                  key={rn.id}
                  className="flex items-start justify-between gap-2 px-2 py-1.5 rounded-lg"
                  style={{ background: 'var(--bg)' }}
                >
                  <Link
                    href={`/nugget/${rn.id}`}
                    onClick={onCloseConcept}
                    className="flex-1 min-w-0"
                  >
                    <span className="text-xs font-medium block truncate" style={{ color: 'var(--ink)' }}>
                      {rn.title}
                    </span>
                    {rn.note && (
                      <span className="text-[11px] line-clamp-2 block mt-0.5" style={{ color: 'var(--muted)' }}>
                        {rn.note}
                      </span>
                    )}
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      onCloseConcept()
                      onOpenPeek(rn.id, rn.title, null)
                    }}
                    title="Im Peek-Tab öffnen"
                    aria-label={`„${rn.title}“ im Peek-Tab öffnen`}
                    className="p-1 rounded-md flex-shrink-0"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Columns2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div
            className="mt-2.5 pt-2 flex items-center justify-between gap-2 text-xs"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <Link
              href={`/concepts/${activeConcept.concept.id}`}
              onClick={onCloseConcept}
              className="inline-flex items-center gap-1 font-medium"
              style={{ color: 'var(--accent)' }}
            >
              <ArrowUpRight size={13} />
              Konzeptseite
            </Link>
            <Link
              href={`/graph?type=concept&id=${activeConcept.concept.id}`}
              onClick={onCloseConcept}
              className="inline-flex items-center gap-1"
              style={{ color: 'var(--muted)' }}
            >
              <Waypoints size={13} />
              Im Netz
            </Link>
          </div>
        </div>
      )}
    </>
  )
}
