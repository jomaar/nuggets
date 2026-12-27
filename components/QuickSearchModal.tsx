'use client'

import { useEffect, useRef, useState, useCallback } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { Search, X, BookOpen, Tags, Anchor, MessageSquareText, FileText, Sparkles, Columns2, CornerDownLeft, Loader2 } from 'lucide-react'
import MarkSwatch from './MarkSwatch'
import { useTabs } from './TabsContext'
import { encodeAnchorToken } from '@/lib/bookmarkLink'
import type { MarkKind } from '@/lib/marking'
import type { HybridSearchResult, HybridSearchResponse, SearchResultKind } from '@/lib/hybridSearch'

const OPEN_EVENT = 'nuggets:open-search'

/**
 * Open the global hybrid quick-search modal (`Cmd+K`) from any button or
 * reading overlay, optionally pre-seeding a search query (e.g. a Bible reference).
 */
export function openQuickSearch(initialQuery?: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { query: initialQuery ?? '' } }))
}

type FilterKey = 'all' | 'bible' | 'concept' | 'anchor' | 'comment' | 'mark' | 'text'

const FILTER_TABS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'Alle' },
  { key: 'bible', label: 'Bibel' },
  { key: 'concept', label: 'Konzepte' },
  { key: 'anchor', label: 'Anker' },
  { key: 'comment', label: 'Kommentare' },
  { key: 'mark', label: 'Markierungen' },
  { key: 'text', label: 'Text' },
]

function matchesFilter(kind: SearchResultKind, filter: FilterKey): boolean {
  if (filter === 'all') return true
  if (filter === 'text') return kind === 'paragraph' || kind === 'nugget'
  return kind === filter
}

function kindMeta(kind: SearchResultKind): { label: string; icon: React.ReactNode } {
  switch (kind) {
    case 'bible':
      return { label: 'Bibelstelle', icon: <BookOpen size={12} /> }
    case 'concept':
      return { label: 'Konzept', icon: <Tags size={12} /> }
    case 'anchor':
      return { label: 'Anker', icon: <Anchor size={12} /> }
    case 'comment':
      return { label: 'Kommentar', icon: <MessageSquareText size={12} /> }
    case 'mark':
      return { label: 'Markierung', icon: null }
    case 'paragraph':
      return { label: 'Gedanke', icon: <Sparkles size={12} /> }
    default:
      return { label: 'Nugget', icon: <FileText size={12} /> }
  }
}

/**
 * Global hybrid quick search (`Cmd+K` / `Ctrl+K`), mounted once in `app/layout.tsx`.
 *
 * Uses a native modal `<dialog>` (`showModal()`) following Modern Web Guidance:
 * inert background, top-layer rendering, native `Esc` dismissal, focus return,
 * and `overscroll-behavior: contain`.
 */
export default function QuickSearchModal() {
  const router = useRouter()
  const pathname = usePathname()
  const tabs = useTabs()
  const onNuggetRoute = /^\/nugget\//.test(pathname ?? '')

  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pressedOutsideRef = useRef(false)

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [loading, setLoading] = useState(false)
  const [semanticUsed, setSemanticUsed] = useState(false)
  const [results, setResults] = useState<HybridSearchResult[]>([])
  const [activeIdx, setActiveIdx] = useState(0)

  const openModal = useCallback((initialQuery?: string) => {
    if (typeof initialQuery === 'string' && initialQuery.trim()) {
      setQuery(initialQuery.trim())
    }
    setFilter('all')
    setActiveIdx(0)
    setOpen(true)
  }, [])

  const closeModal = useCallback(() => {
    setOpen(false)
  }, [])

  // Sync native <dialog> top-layer modal state with `open`
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.showModal()
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  // Global keyboard shortcut (Cmd+K / Ctrl+K) + custom open event
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(prev => !prev)
      }
    }
    const onCustomOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ query?: string }>).detail
      openModal(detail?.query)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener(OPEN_EVENT, onCustomOpen)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener(OPEN_EVENT, onCustomOpen)
    }
  }, [openModal])

  // Debounced hybrid search fetch (empty query derives empty list at render time
  // instead of calling setState synchronously inside the effect).
  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as HybridSearchResponse
        setResults(Array.isArray(data.results) ? data.results : [])
        setSemanticUsed(Boolean(data.semanticUsed))
        setActiveIdx(0)
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setResults([])
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, open])

  const effectiveResults = query.trim() ? results : []
  const filteredResults = effectiveResults.filter(r => matchesFilter(r.kind, filter))

  const buildTargetUrl = (r: HybridSearchResult): string => {
    if (r.kind === 'concept' || !r.nuggetId) return r.href
    if (r.anchor?.quote) {
      return `/nugget/${r.nuggetId}?bm=${encodeAnchorToken(r.anchor)}`
    }
    if (query.trim() && r.kind === 'nugget') {
      return `/nugget/${r.nuggetId}?q=${encodeURIComponent(query.trim())}`
    }
    return `/nugget/${r.nuggetId}`
  }

  const openResult = (r: HybridSearchResult, inPeek: boolean) => {
    closeModal()
    if (inPeek && onNuggetRoute && r.nuggetId) {
      tabs.openNuggetId(
        r.nuggetId,
        r.nuggetTitle || r.title,
        r.anchor
          ? { anchor: r.anchor, commentText: r.kind === 'comment' ? r.snippet : null }
          : null,
      )
      return
    }
    // Switching to Haupt tab if a Peek/Nearby tab is currently open on the same route
    if (tabs.activeTab.kind !== 'haupt') {
      tabs.setActiveTab({ kind: 'haupt' })
    }
    router.push(buildTargetUrl(r))
  }

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx(i => (filteredResults.length ? (i + 1) % filteredResults.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx(i => (filteredResults.length ? (i - 1 + filteredResults.length) % filteredResults.length : 0))
    } else if (e.key === 'Enter' && filteredResults[activeIdx]) {
      e.preventDefault()
      openResult(filteredResults[activeIdx], e.shiftKey)
    }
  }

  const isOutsidePanel = (clientX: number, clientY: number) => {
    const r = panelRef.current?.getBoundingClientRect()
    if (!r) return false
    return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom
  }

  return (
    <dialog
      ref={dialogRef}
      className="quick-search-dialog no-print"
      aria-label="Wissenssuche"
      onCancel={e => {
        e.preventDefault()
        closeModal()
      }}
      onPointerDown={e => {
        pressedOutsideRef.current = isOutsidePanel(e.clientX, e.clientY)
      }}
      onPointerUp={e => {
        if (pressedOutsideRef.current && isOutsidePanel(e.clientX, e.clientY)) {
          closeModal()
        }
        pressedOutsideRef.current = false
      }}
    >
      <div ref={panelRef} className="quick-search-panel">
        {/* Search input header */}
        <div
          className="flex items-center gap-2.5 px-4 py-3 flex-shrink-0"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          {loading ? (
            <Loader2 size={17} className="animate-spin flex-shrink-0" style={{ color: 'var(--accent)' }} />
          ) : (
            <Search size={17} className="flex-shrink-0" style={{ color: 'var(--muted)' }} />
          )}
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Suche in Gedanken, Konzepten, Ankern, Kommentaren oder Bibelstellen (z. B. Röm 3,25)…"
            aria-label="Wissensbestand durchsuchen"
            className="flex-1 min-w-0 text-sm outline-none bg-transparent"
            style={{ color: 'var(--ink)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              aria-label="Eingabe löschen"
              className="p-1 rounded-md"
              style={{ color: 'var(--muted)' }}
            >
              <X size={15} />
            </button>
          )}
          <button
            type="button"
            onClick={closeModal}
            aria-label="Suche schließen"
            className="text-[11px] px-1.5 py-0.5 rounded-md hidden sm:inline-block"
            style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
          >
            Esc
          </button>
        </div>

        {/* Kind filter chips (only when results exist) */}
        {effectiveResults.length > 0 && (
          <div
            className="flex items-center gap-1.5 px-3.5 py-2 overflow-x-auto flex-shrink-0"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            {FILTER_TABS.map(tab => {
              const count = tab.key === 'all'
                ? effectiveResults.length
                : effectiveResults.filter(r => matchesFilter(r.kind, tab.key)).length
              if (tab.key !== 'all' && count === 0) return null
              const active = filter === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setFilter(tab.key)
                    setActiveIdx(0)
                  }}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full whitespace-nowrap transition-colors"
                  style={
                    active
                      ? { background: 'var(--accent)', color: '#fff' }
                      : { background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--border)' }
                  }
                >
                  <span>{tab.label}</span>
                  <span className="tabular-nums opacity-75">{count}</span>
                </button>
              )
            })}
            <span className="ml-auto text-[10px] whitespace-nowrap pl-2 hidden sm:inline" style={{ color: 'var(--muted)' }}>
              {semanticUsed ? 'Semantisch + Volltext' : 'Volltext + Index'}
            </span>
          </div>
        )}

        {/* Results list */}
        <div
          className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 flex flex-col gap-1"
          style={{ overscrollBehavior: 'contain' }}
        >
          {!query.trim() ? (
            <div className="px-3 py-6 text-center flex flex-col items-center gap-2">
              <p className="text-sm" style={{ color: 'var(--ink)' }}>
                Schnellzugriff auf dein gesamtes Brain
              </p>
              <p className="text-xs max-w-md leading-relaxed" style={{ color: 'var(--muted)' }}>
                Tippe einen Begriff, eine griechische Vokabel, einen persönlichen Anker, ein Konzept oder eine Bibelstelle wie <span className="font-medium" style={{ color: 'var(--ink)' }}>1 Thess 5,27</span> oder <span className="font-medium" style={{ color: 'var(--ink)' }}>Röm 3,25</span>.
              </p>
            </div>
          ) : loading && results.length === 0 ? (
            <p className="text-xs text-center py-8" style={{ color: 'var(--muted)' }}>
              Durchsuche Wissensbestand…
            </p>
          ) : filteredResults.length === 0 ? (
            <p className="text-sm text-center py-8" style={{ color: 'var(--muted)' }}>
              Keine Treffer für „{query.trim()}“.
            </p>
          ) : (
            filteredResults.map((r, idx) => {
              const active = idx === activeIdx
              const meta = kindMeta(r.kind)
              return (
                <div
                  key={r.id}
                  onMouseEnter={() => setActiveIdx(idx)}
                  className="flex items-start gap-2 rounded-xl px-3 py-2.5 transition-colors"
                  style={{
                    background: active ? 'var(--toc-active-bg)' : 'transparent',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => openResult(r, false)}
                    className="flex-1 min-w-0 text-left flex flex-col gap-1"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {r.kind === 'mark' && r.color && r.markStyle ? (
                        <MarkSwatch kind={r.markStyle as MarkKind} color={r.color} size={13} />
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide px-1.5 py-0.5 rounded-md"
                          style={{ background: 'var(--warm)', color: 'var(--accent)' }}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                      )}
                      {r.semantic && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded-md"
                          style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                        >
                          Semantisch
                        </span>
                      )}
                      {r.subtitle && (
                        <span className="text-xs truncate" style={{ color: 'var(--muted)' }}>
                          {r.subtitle}
                        </span>
                      )}
                    </div>
                    <span
                      className="text-sm font-medium leading-snug line-clamp-1"
                      style={{
                        color: 'var(--ink)',
                        fontFamily: "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                      }}
                    >
                      {r.title}
                    </span>
                    {r.snippet && (
                      <span
                        className="text-xs line-clamp-2 leading-relaxed"
                        style={{
                          color: 'var(--muted)',
                          fontFamily: "var(--font-greek), -apple-system, BlinkMacSystemFont, system-ui, var(--font-dm-sans), sans-serif",
                        }}
                      >
                        {r.snippet}
                      </span>
                    )}
                  </button>

                  {onNuggetRoute && r.nuggetId && (
                    <button
                      type="button"
                      onClick={() => openResult(r, true)}
                      title="Im Peek-Tab öffnen (Shift+Enter)"
                      aria-label={`„${r.title}“ im Peek-Tab öffnen`}
                      className="flex-shrink-0 inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg mt-0.5 transition-colors"
                      style={{
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        color: 'var(--accent)',
                      }}
                    >
                      <Columns2 size={12} />
                      <span className="hidden sm:inline">Peek</span>
                    </button>
                  )}
                </div>
              )
            })
          )}
        </div>

        {/* Footer keyboard hints */}
        <div
          className="hidden sm:flex items-center justify-between gap-3 px-4 py-2 text-[11px] flex-shrink-0"
          style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)', background: 'var(--bg)' }}
        >
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft size={11} /> Öffnen
            </span>
            {onNuggetRoute && <span>· Shift+Enter: Peek-Tab</span>}
          </span>
          <span>⌘K / Ctrl+K</span>
        </div>
      </div>
    </dialog>
  )
}
