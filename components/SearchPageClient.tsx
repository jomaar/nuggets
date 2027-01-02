'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  Anchor,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Compass,
  Copy,
  FileText,
  Loader2,
  MessageSquareText,
  Search,
  Sparkles,
  Tags,
  X,
} from 'lucide-react'
import MarkSwatch from '@/components/MarkSwatch'
import { encodeAnchorToken } from '@/lib/bookmarkLink'
import { parseBibleDeepLinkInput } from '@/lib/bibleRefs'
import type { MarkKind } from '@/lib/marking'
import type {
  HybridSearchResponse,
  HybridSearchResult,
  SearchResultKind,
} from '@/lib/hybridSearch'
import { openKnowledgeCompass } from '@/components/KnowledgeCompass'

export type SearchFilterKey =
  | 'all'
  | 'bible'
  | 'concept'
  | 'anchor'
  | 'comment'
  | 'mark'
  | 'text'

const FILTER_TABS: { key: SearchFilterKey; label: string }[] = [
  { key: 'all', label: 'Alle' },
  { key: 'bible', label: 'Bibel' },
  { key: 'concept', label: 'Konzepte' },
  { key: 'anchor', label: 'Anker' },
  { key: 'comment', label: 'Kommentare' },
  { key: 'mark', label: 'Markierungen' },
  { key: 'text', label: 'Text' },
]

function matchesFilter(kind: SearchResultKind, filter: SearchFilterKey): boolean {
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

function resultHref(r: HybridSearchResult): string {
  if (r.nuggetId && r.anchor) {
    return `/nugget/${r.nuggetId}?bm=${encodeAnchorToken(r.anchor)}`
  }
  return r.href
}

interface SearchPageClientProps {
  initialQuery: string
  initialFilter: SearchFilterKey
  initialResults: HybridSearchResult[]
  initialSemanticUsed: boolean
}

export default function SearchPageClient({
  initialQuery,
  initialFilter,
  initialResults,
  initialSemanticUsed,
}: SearchPageClientProps) {
  const router = useRouter()
  const [query, setQuery] = useState(initialQuery)
  const [filter, setFilter] = useState<SearchFilterKey>(initialFilter)
  const [results, setResults] = useState<HybridSearchResult[]>(initialResults)
  const [semanticUsed, setSemanticUsed] = useState(initialSemanticUsed)
  const [loading, setLoading] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState(false)

  // Skip the first effect run when SSR already populated results for initialQuery
  const lastFetchedQueryRef = useRef(initialQuery.trim())

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed === lastFetchedQueryRef.current) return
    if (!trimmed) {
      lastFetchedQueryRef.current = ''
      const raf = requestAnimationFrame(() => {
        setResults([])
        setSemanticUsed(false)
        setLoading(false)
      })
      router.replace('/search', { scroll: false })
      return () => cancelAnimationFrame(raf)
    }

    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setLoading(true)
      try {
        const params = new URLSearchParams({ q: trimmed })
        if (filter !== 'all') params.set('filter', filter)
        router.replace(`/search?${params.toString()}`, { scroll: false })

        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}&limit=32`, {
          signal: controller.signal,
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as HybridSearchResponse
        lastFetchedQueryRef.current = trimmed
        setResults(Array.isArray(data.results) ? data.results : [])
        setSemanticUsed(Boolean(data.semanticUsed))
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setResults([])
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 220)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, filter, router])

  const trimmedQuery = query.trim()
  const detectedBibleRef = useMemo(
    () => (trimmedQuery ? parseBibleDeepLinkInput(trimmedQuery) : null),
    [trimmedQuery],
  )

  const filteredResults = useMemo(
    () => results.filter(r => matchesFilter(r.kind, filter)),
    [results, filter],
  )

  const countsByFilter = useMemo(() => {
    const counts: Record<SearchFilterKey, number> = {
      all: results.length,
      bible: 0,
      concept: 0,
      anchor: 0,
      comment: 0,
      mark: 0,
      text: 0,
    }
    for (const r of results) {
      if (r.kind === 'paragraph' || r.kind === 'nugget') counts.text++
      else counts[r.kind]++
    }
    return counts
  }, [results])

  const copyShortcutPrefix = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/search?q=`)
      setCopiedUrl(true)
      window.setTimeout(() => setCopiedUrl(false), 1800)
    } catch { /* ignore clipboard failure */ }
  }

  return (
    <main className="py-5 flex flex-col gap-4">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            href="/all"
            aria-label="Zurück zu allen Nuggets"
            className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 transition-opacity hover:opacity-80"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}
          >
            <ArrowLeft size={16} />
          </Link>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight" style={{ color: 'var(--ink)' }}>
              Wissenssuche
            </h1>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              Semantik, Konzepte, Kommentare, Markierungen, Bibelstellen &amp; Volltext
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => openKnowledgeCompass('playbooks', 'bible-deeplink')}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded-xl transition-opacity hover:opacity-80"
          style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
        >
          <Compass size={13} />
          Share-Sheet &amp; Hilfe
        </button>
      </header>

      {/* Search input card */}
      <section
        className="rounded-2xl p-3.5 flex flex-col gap-3"
        style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
      >
        <div className="relative flex items-center">
          <Search
            size={16}
            className="absolute left-3.5 pointer-events-none"
            style={{ color: 'var(--muted)' }}
          />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Begriff, Satz, griechisches Wort oder Bibelstelle suchen…"
            autoFocus={!initialQuery}
            className="w-full pl-10 pr-10 py-2.5 rounded-xl text-sm outline-none"
            style={{
              background: 'var(--bg)',
              color: 'var(--ink)',
              border: '1px solid var(--border)',
            }}
          />
          {loading ? (
            <Loader2
              size={15}
              className="absolute right-3.5 animate-spin"
              style={{ color: 'var(--accent)' }}
            />
          ) : (
            query && (
              <button
                type="button"
                aria-label="Suche leeren"
                onClick={() => setQuery('')}
                className="absolute right-2.5 p-1 rounded-lg transition-opacity hover:opacity-80"
                style={{ color: 'var(--muted)' }}
              >
                <X size={15} />
              </button>
            )
          )}
        </div>

        {/* Filter pills */}
        {trimmedQuery && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {FILTER_TABS.map(tab => {
              const count = countsByFilter[tab.key]
              const active = filter === tab.key
              if (tab.key !== 'all' && count === 0 && !active) return null
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key)}
                  className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-xl font-medium transition-colors"
                  style={
                    active
                      ? { background: 'var(--accent-tint)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                      : { background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--border)' }
                  }
                >
                  <span>{tab.label}</span>
                  <span className="text-[10px] opacity-80">{count}</span>
                </button>
              )
            })}
          </div>
        )}

        {/* Status / secondary actions strip */}
        {trimmedQuery && (
          <div
            className="flex items-center justify-between gap-2 flex-wrap pt-2 text-[11px]"
            style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)' }}
          >
            <div className="flex items-center gap-2 flex-wrap">
              <span>
                {filteredResults.length} {filteredResults.length === 1 ? 'Treffer' : 'Treffer'}
              </span>
              {semanticUsed && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium"
                  style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                >
                  <Sparkles size={11} />
                  Semantisch + Volltext
                </span>
              )}
            </div>
            <Link
              href={`/all?q=${encodeURIComponent(trimmedQuery)}`}
              className="inline-flex items-center gap-1 font-medium transition-opacity hover:opacity-80"
              style={{ color: 'var(--accent)' }}
            >
              In „Alle“ filtern
              <ArrowRight size={12} />
            </Link>
          </div>
        )}
      </section>

      {/* Direct Bible jump banner when query contains a Bible reference */}
      {detectedBibleRef && (
        <section
          className="rounded-2xl p-3.5 flex items-center justify-between gap-3 flex-wrap"
          style={{ background: 'var(--surface)', border: '1px solid var(--accent)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen size={16} className="flex-shrink-0" style={{ color: 'var(--accent)' }} />
            <div className="min-w-0">
              <p className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
                Bibelstelle erkannt: {detectedBibleRef.display}
              </p>
              <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                Direkt im Bibeltext aufschlagen
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <Link
              href={`/bible?ref=${encodeURIComponent(detectedBibleRef.raw)}`}
              className="text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              Deutsch (DE)
            </Link>
            <Link
              href={`/bible?ref=${encodeURIComponent(detectedBibleRef.raw)}&lang=el`}
              className="text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--border)' }}
            >
              NA28
            </Link>
          </div>
        </section>
      )}

      {/* Empty state (no query yet) */}
      {!trimmedQuery && (
        <section
          className="rounded-2xl p-4 flex flex-col gap-3"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        >
          <div>
            <h2 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Direkt-Suche per Link oder Share Sheet
            </h2>
            <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--muted)' }}>
              Übergib beliebigen Text, Fachbegriffe oder ganze markierte Sätze an{' '}
              <code style={{ color: 'var(--ink)' }}>/search?q=…</code> — Nuggets durchsucht
              automatisch semantische Absätze, Konzepte, Kommentare, Markierungen, Bibelstellen
              und den gesamten Volltext.
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={copyShortcutPrefix}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--bg)', color: 'var(--ink)', border: '1px solid var(--border)' }}
            >
              {copiedUrl ? <Check size={13} style={{ color: 'var(--accent)' }} /> : <Copy size={13} />}
              {copiedUrl ? 'Vorlage kopiert' : 'URL-Vorlage kopieren (/search?q=)'}
            </button>
            <Link
              href="/bible"
              className="inline-flex items-center gap-1 text-xs font-medium"
              style={{ color: 'var(--accent)' }}
            >
              Zum Bibel-Direktsprung
              <ArrowRight size={13} />
            </Link>
          </div>
        </section>
      )}

      {/* Results list */}
      {trimmedQuery && !loading && filteredResults.length === 0 && (
        <section
          className="rounded-2xl p-5 text-center flex flex-col items-center gap-2"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        >
          <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
            Keine Treffer für „{trimmedQuery}“
            {filter !== 'all' ? ` in „${FILTER_TABS.find(t => t.key === filter)?.label}“` : ''}
          </p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Probiere ein kürzeres Stichwort, wechsle den Filter auf „Alle“ oder suche in der Gesamtliste.
          </p>
          {filter !== 'all' && results.length > 0 && (
            <button
              type="button"
              onClick={() => setFilter('all')}
              className="mt-1 text-xs font-medium px-3 py-1.5 rounded-xl"
              style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
            >
              Alle {results.length} Treffer anzeigen
            </button>
          )}
        </section>
      )}

      {filteredResults.length > 0 && (
        <section className="flex flex-col gap-2">
          {filteredResults.map(r => {
            const meta = kindMeta(r.kind)
            const href = resultHref(r)
            return (
              <Link
                key={r.id}
                href={href}
                className="rounded-2xl p-3.5 flex flex-col gap-1.5 transition-opacity hover:opacity-90"
                style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {r.kind === 'mark' && r.color ? (
                      <MarkSwatch
                        kind={(r.markStyle === 'ul' ? 'ul' : 'hl') as MarkKind}
                        color={r.color}
                      />
                    ) : (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0"
                        style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                      >
                        {meta.icon}
                        {meta.label}
                      </span>
                    )}
                    <span className="text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>
                      {r.title}
                    </span>
                  </div>
                  {r.semantic && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-md flex-shrink-0"
                      style={{ background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--border)' }}
                    >
                      Semantisch
                    </span>
                  )}
                </div>

                {r.subtitle && (
                  <p className="text-[11px] truncate" style={{ color: 'var(--muted)' }}>
                    {r.subtitle}
                  </p>
                )}

                {r.snippet && (
                  <p className="text-xs leading-relaxed line-clamp-3" style={{ color: 'var(--ink)' }}>
                    {r.snippet}
                  </p>
                )}
              </Link>
            )
          })}
        </section>
      )}
    </main>
  )
}
