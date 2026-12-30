'use client'

import { useState, useEffect, useRef } from 'react'
import {
  BookOpen, X, ChevronLeft, ChevronRight, ArrowLeft, Maximize2, Minimize2, Sparkles, ExternalLink, Loader2,
} from 'lucide-react'
import type { AnchorToken } from '@/lib/bookmarkLink'

export interface BibleChapterIndex {
  chapter: number
  verses: number[]
}

export interface BibleVersePos {
  chapter: number
  verse: number
}

export interface BibleParallelInfo {
  id: string
  title: string
  sourceLabel: string | null
  language: 'el' | 'de'
}

interface ParallelVersePayload {
  chapter: number
  verse: number
  verseMarker: string
  text: string
  anchor: AnchorToken
}

interface BibleNavigatorProps {
  nuggetId: string
  bookTitle: string
  chapters: BibleChapterIndex[]
  currentPos: BibleVersePos | null
  parallel: BibleParallelInfo | null
  pickerOpen: boolean
  onClosePicker: () => void
  parallelOpen: boolean
  onCloseParallel: () => void
  onJumpToVerse: (chapter: number, verse: number) => void
  onOpenParallelInPeek: (anchor?: AnchorToken | null) => void
  isOwner: boolean
  onAskAboutVerse?: (chapter: number, verse: number, parallelText?: string) => void
}

/** Parse quick-jump input like "6,2", "6.2", "6:2", or bare chapter "6". */
function parseQuickJump(raw: string, chapters: BibleChapterIndex[]): BibleVersePos | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const cv = /^(\d{1,3})\s*[.,:\s]\s*(\d{1,3})$/.exec(trimmed)
  if (cv) {
    const ch = Number(cv[1])
    const v = Number(cv[2])
    const foundCh = chapters.find(c => c.chapter === ch)
    if (foundCh && foundCh.verses.includes(v)) return { chapter: ch, verse: v }
    return null
  }
  const bare = /^(\d{1,3})$/.exec(trimmed)
  if (bare) {
    const ch = Number(bare[1])
    const foundCh = chapters.find(c => c.chapter === ch)
    if (foundCh && foundCh.verses.length > 0) {
      return { chapter: ch, verse: foundCh.verses[0] }
    }
  }
  return null
}

/**
 * Bible Book Navigator:
 *   1. Native `<dialog>` 2-tap Chapter → Verse jump popup (plus keyboard quick-jump)
 *      so readers can jump anywhere in pure, uninterrupted scroll-style prose.
 *   2. Optional non-blocking Parallel Text bottom sheet (e.g. Nestle-Aland NA28
 *      Greek synced live to the current German verse, or vice versa), with
 *      verse stepping, Peek-Tab handoff, and 1-click AI word analysis.
 */
export default function BibleNavigator({
  nuggetId,
  bookTitle,
  chapters,
  currentPos,
  parallel,
  pickerOpen,
  onClosePicker,
  parallelOpen,
  onCloseParallel,
  onJumpToVerse,
  onOpenParallelInPeek,
  isOwner,
  onAskAboutVerse,
}: BibleNavigatorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null)
  const [quickInput, setQuickInput] = useState('')
  const [quickError, setQuickError] = useState('')

  // Parallel sheet state — keyed by `${nuggetId}:${chapter}.${verse}` so switching
  // nuggets or verses requires zero synchronous setState inside effects.
  const [expanded, setExpanded] = useState(false)
  const [verseCache, setVerseCache] = useState<Record<string, ParallelVersePayload | null>>({})

  const closePickerClean = () => {
    setSelectedChapter(null)
    setQuickInput('')
    setQuickError('')
    onClosePicker()
  }

  // Sync native <dialog> imperative open/close state
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (pickerOpen) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [pickerOpen])

  // Active verse target for the parallel sheet (defaults to first verse of book)
  const activeChapter = currentPos?.chapter ?? chapters[0]?.chapter ?? null
  const activeVerse = currentPos?.verse ?? chapters[0]?.verses[0] ?? null
  const activePos: BibleVersePos | null =
    activeChapter !== null && activeVerse !== null
      ? { chapter: activeChapter, verse: activeVerse }
      : null

  const cacheKey = activePos ? `${nuggetId}:${activePos.chapter}.${activePos.verse}` : null
  const isCached = cacheKey !== null && Object.prototype.hasOwnProperty.call(verseCache, cacheKey)
  const parallelVerse = isCached && cacheKey ? verseCache[cacheKey] : null
  const parallelLoading = parallelOpen && !!parallel && cacheKey !== null && !isCached

  // Live-fetch the matching parallel verse whenever the parallel sheet is open on an uncached verse
  useEffect(() => {
    if (!parallelOpen || !parallel || activeChapter === null || activeVerse === null || !cacheKey) return
    if (isCached) return
    let cancelled = false
    fetch(`/api/bible-parallel?nuggetId=${encodeURIComponent(nuggetId)}&chapter=${activeChapter}&verse=${activeVerse}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled) return
        const payload: ParallelVersePayload | null = data?.verseData ?? null
        setVerseCache(prev => ({ ...prev, [cacheKey]: payload }))
      })
      .catch(() => {
        if (!cancelled) {
          setVerseCache(prev => ({ ...prev, [cacheKey]: null }))
        }
      })
    return () => { cancelled = true }
  }, [parallelOpen, parallel, nuggetId, activeChapter, activeVerse, cacheKey, isCached])

  if (chapters.length === 0) return null

  const effectiveSelectedChapter = chapters.length === 1 ? chapters[0].chapter : selectedChapter
  const activeChapterObj = effectiveSelectedChapter !== null
    ? chapters.find(c => c.chapter === effectiveSelectedChapter) ?? null
    : null

  // Flat ordered verse list for prev/next stepping inside the parallel sheet
  const allVerses: BibleVersePos[] = chapters.flatMap(c =>
    c.verses.map(v => ({ chapter: c.chapter, verse: v })),
  )
  const flatIdx = activePos
    ? allVerses.findIndex(p => p.chapter === activePos.chapter && p.verse === activePos.verse)
    : -1

  const stepParallelVerse = (dir: -1 | 1) => {
    if (allVerses.length === 0) return
    const nextIdx = flatIdx === -1
      ? 0
      : Math.max(0, Math.min(allVerses.length - 1, flatIdx + dir))
    const target = allVerses[nextIdx]
    if (target) onJumpToVerse(target.chapter, target.verse)
  }

  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const parsed = parseQuickJump(quickInput, chapters)
    if (!parsed) {
      setQuickError('Stelle nicht in diesem Text gefunden (z. B. 3,16 oder 4).')
      return
    }
    closePickerClean()
    onJumpToVerse(parsed.chapter, parsed.verse)
  }

  return (
    <>
      {/* 2-Tap Chapter / Verse Jump Modal */}
      <dialog
        ref={dialogRef}
        className="bible-nav-dialog no-print"
        aria-label="Kapitel und Vers wählen"
        onCancel={e => {
          e.preventDefault()
          closePickerClean()
        }}
        onClick={e => {
          if (e.target === dialogRef.current) closePickerClean()
        }}
      >
        <div
          className="bible-nav-panel w-full sm:max-w-md flex flex-col overflow-hidden"
          onClick={e => e.stopPropagation()}
        >
          {/* Header */}
          <div
            className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-3 flex-shrink-0"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              {activeChapterObj && chapters.length > 1 ? (
                <button
                  type="button"
                  onClick={() => setSelectedChapter(null)}
                  aria-label="Zurück zur Kapitelauswahl"
                  className="p-1 -ml-1 rounded-lg"
                  style={{ color: 'var(--accent)' }}
                >
                  <ArrowLeft size={17} />
                </button>
              ) : (
                <BookOpen size={16} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
              )}
              <div className="min-w-0">
                <h2 className="text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>
                  {activeChapterObj
                    ? `${bookTitle} · Kapitel ${activeChapterObj.chapter}`
                    : `${bookTitle} · Kapitel`}
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                  {activeChapterObj
                    ? 'Vers antippen zum Springen (Fließtext bleibt rein)'
                    : `${chapters.length} Kapitel · Versangaben bleiben ausgeblendet`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={closePickerClean}
              aria-label="Schließen"
              className="p-1.5 rounded-lg"
              style={{ color: 'var(--muted)' }}
            >
              <X size={18} />
            </button>
          </div>

          {/* Fast keyboard jump input (e.g. "6,2" or "3") */}
          <form
            onSubmit={handleQuickSubmit}
            className="px-4 py-2.5 flex items-center gap-2 flex-shrink-0"
            style={{ background: 'var(--bg)', borderBottom: '1px solid var(--border)' }}
          >
            <input
              type="text"
              inputMode="decimal"
              value={quickInput}
              onChange={e => {
                setQuickInput(e.target.value)
                if (quickError) setQuickError('')
              }}
              placeholder="Direktsprung z. B. 3,16 oder 4"
              aria-label="Kapitel und Vers direkt eingeben"
              className="flex-1 text-xs px-3 py-1.5 rounded-lg outline-none"
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--ink)',
              }}
            />
            <button
              type="submit"
              disabled={!quickInput.trim()}
              className="text-xs font-medium px-3 py-1.5 rounded-lg disabled:opacity-40"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              Springen
            </button>
          </form>
          {quickError && (
            <p className="text-[11px] px-4 pt-2" style={{ color: 'var(--act-delete)' }}>
              {quickError}
            </p>
          )}

          {/* Grid Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5" style={{ overscrollBehavior: 'contain' }}>
            {!activeChapterObj ? (
              <div className="grid grid-cols-5 sm:grid-cols-6 gap-2">
                {chapters.map(ch => {
                  const isCurrent = currentPos?.chapter === ch.chapter
                  return (
                    <button
                      key={ch.chapter}
                      type="button"
                      onClick={() => setSelectedChapter(ch.chapter)}
                      className="h-11 rounded-xl text-sm font-medium tabular-nums transition-all active:scale-95 flex items-center justify-center"
                      style={
                        isCurrent
                          ? { background: 'var(--accent)', color: '#fff' }
                          : { background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--border)' }
                      }
                    >
                      {ch.chapter}
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: 'var(--muted)' }}>
                    Vers wählen ({activeChapterObj.verses.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      closePickerClean()
                      onJumpToVerse(activeChapterObj.chapter, activeChapterObj.verses[0] ?? 1)
                    }}
                    className="text-xs font-medium px-2.5 py-1 rounded-lg"
                    style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                  >
                    Anfang Kap. {activeChapterObj.chapter}
                  </button>
                </div>
                <div className="grid grid-cols-6 sm:grid-cols-7 gap-1.5">
                  {activeChapterObj.verses.map(v => {
                    const isCurrent =
                      currentPos?.chapter === activeChapterObj.chapter && currentPos?.verse === v
                    return (
                      <button
                        key={v}
                        type="button"
                        onClick={() => {
                          closePickerClean()
                          onJumpToVerse(activeChapterObj.chapter, v)
                        }}
                        className="h-10 rounded-lg text-sm tabular-nums transition-all active:scale-95 flex items-center justify-center"
                        style={
                          isCurrent
                            ? { background: 'var(--accent)', color: '#fff', fontWeight: 600 }
                            : { background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--border)' }
                        }
                      >
                        {v}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </dialog>

      {/* Non-blocking Parallel Greek/German Verse Bottom Sheet (e.g. Nestle-Aland NA28) */}
      {parallelOpen && parallel && activePos && (
        <div
          role="dialog"
          aria-modal={false}
          aria-label={`Paralleltext ${parallel.title}`}
          className="fixed left-0 right-0 bottom-0 z-[60] flex flex-col sheet-enter no-print"
          style={{
            height: expanded ? '100dvh' : '38dvh',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderBottom: 'none',
            borderRadius: expanded ? 0 : '20px 20px 0 0',
            boxShadow: '0 -8px 40px rgba(0,0,0,0.18)',
            paddingTop: expanded ? 'env(safe-area-inset-top)' : undefined,
            paddingBottom: 'env(safe-area-inset-bottom)',
            transition: 'height 0.2s ease, border-radius 0.2s ease',
          }}
        >
          {/* Sheet Header */}
          <div
            className="flex items-center gap-2 px-4 pt-3 pb-2.5 flex-shrink-0"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-md flex-shrink-0"
                  style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                >
                  {parallel.language === 'el' ? 'Ελ · Urtext' : 'DE · Parallel'}
                </span>
                <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ink)' }}>
                  {activePos.chapter},{activePos.verse}
                </span>
              </div>
              <p className="text-[11px] truncate mt-0.5" style={{ color: 'var(--muted)' }}>
                {parallel.sourceLabel || parallel.title}
              </p>
            </div>

            <button
              type="button"
              onClick={() => stepParallelVerse(-1)}
              disabled={flatIdx <= 0}
              aria-label="Vorheriger Vers"
              className="p-1.5 rounded-lg disabled:opacity-35"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              onClick={() => stepParallelVerse(1)}
              disabled={flatIdx === -1 || flatIdx >= allVerses.length - 1}
              aria-label="Nächster Vers"
              className="p-1.5 rounded-lg disabled:opacity-35"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
            >
              <ChevronRight size={16} />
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
              onClick={onCloseParallel}
              aria-label="Paralleltext schließen"
              className="p-1.5 rounded-lg"
              style={{ color: 'var(--muted)' }}
            >
              <X size={17} />
            </button>
          </div>

          {/* Verse Text */}
          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3.5" style={{ overscrollBehavior: 'contain' }}>
            {parallelLoading ? (
              <div className="flex items-center gap-2 text-xs py-4" style={{ color: 'var(--muted)' }}>
                <Loader2 size={14} className="animate-spin" />
                Lädt Vers {activePos.chapter},{activePos.verse}…
              </div>
            ) : parallelVerse ? (
              <p
                className="leading-relaxed"
                style={{
                  color: 'var(--ink)',
                  fontSize: parallel.language === 'el' ? '1.12rem' : '0.98rem',
                  lineHeight: 1.72,
                  fontFamily:
                    "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                }}
              >
                {parallelVerse.text}
              </p>
            ) : (
              <p className="text-xs py-4" style={{ color: 'var(--muted)' }}>
                Vers {activePos.chapter},{activePos.verse} wurde in „{parallel.title}“ nicht gefunden.
              </p>
            )}
          </div>

          {/* Footer Actions */}
          <div
            className="flex items-center justify-between gap-2 px-4 py-2.5 flex-shrink-0 flex-wrap"
            style={{ borderTop: '1px solid var(--border)', background: 'var(--bg)' }}
          >
            <button
              type="button"
              onClick={() => onOpenParallelInPeek(parallelVerse?.anchor ?? null)}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg"
              style={{ background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--border)' }}
            >
              <ExternalLink size={13} style={{ color: 'var(--accent)' }} />
              Im Peek-Tab öffnen
            </button>

            {isOwner && onAskAboutVerse && (
              <button
                type="button"
                onClick={() => onAskAboutVerse(activePos.chapter, activePos.verse, parallelVerse?.text)}
                className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg"
                style={{ background: 'var(--accent)', color: '#fff' }}
              >
                <Sparkles size={13} />
                KI-Wortanalyse
              </button>
            )}
          </div>
        </div>
      )}
    </>
  )
}
