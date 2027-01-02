'use client'

import { useEffect, useState, useCallback, useMemo } from 'react'
import Link from 'next/link'
import DomainIcon from '@/components/DomainIcon'
import { shortName } from '@/components/DomainChips'
import { useOwner } from '@/components/OwnerContext'
import { getLastDomainSlug, setLastDomainSlug } from '@/lib/lastDomain'
import {
  buildTagLookup,
  hasActiveTaxonomy,
  type TagTaxonomy,
} from '@/lib/tagTaxonomy'
import {
  Settings,
  Footprints,
  BookOpen,
  Search,
  Sparkles,
  SlidersHorizontal,
  ArrowUpDown,
  ChevronDown,
  X,
  FileText,
} from 'lucide-react'
import { openQuickSearch } from '@/components/QuickSearchModal'

interface Domain {
  id: string
  name: string
  slug: string
  icon: string | null
  color: string | null
  nuggetCount?: number
}

interface Nugget {
  id: string
  title: string // already resolved server-side (falls back to a derived title)
  domain: Domain | null
  tags: string[]
  isBible: boolean // derived server-side from the <sup data-verse> markers
  isDossier: boolean
  createdAt: string
  updatedAt: string
}

interface Stats {
  totalNuggets: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

type KindFilter = 'all' | 'study' | 'bible' | 'dossier'
type SortMode = 'newest' | 'updated' | 'alpha'

const SORT_LABELS: Record<SortMode, string> = {
  newest: 'Neueste',
  updated: 'Bearbeitet',
  alpha: 'A–Z',
}

const SORT_CYCLE: SortMode[] = ['newest', 'updated', 'alpha']

export default function AllPage() {
  const [nuggets, setNuggets]           = useState<Nugget[]>([])
  const [domains, setDomains]           = useState<Domain[]>([])
  const [taxonomy, setTaxonomy]         = useState<TagTaxonomy>({ dimensions: [] })
  const [search, setSearch]             = useState('')
  const [activeDomain, setActiveDomain] = useState<string>('')
  const [kindFilter, setKindFilter]     = useState<KindFilter>('all')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [openDimId, setOpenDimId]       = useState<string | null>(null)
  const [sortMode, setSortMode]         = useState<SortMode>('newest')
  const [loading, setLoading]           = useState(true)
  const { isOwner, setIsOwner }         = useOwner()
  const [stats, setStats]               = useState<Stats | null>(null)

  // Restore the last used domain filter (shared with app/add's domain default,
  // see lib/lastDomain.ts) and pick up any `?q=` / `?search=` URL parameter so
  // external search links pre-fill the list filter seamlessly. '' means "Alle".
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const saved = getLastDomainSlug()
      if (saved) setActiveDomain(saved)
      const urlParams = new URLSearchParams(window.location.search)
      const initialQ = (urlParams.get('q') || urlParams.get('search') || '').trim()
      if (initialQ) setSearch(initialQ)
    })
    return () => cancelAnimationFrame(raf)
  }, [])

  useEffect(() => {
    fetch('/api/domains')
      .then(r => r.json())
      .then((list: Domain[]) => {
        setDomains(list)
        // If only 0–1 domain actually has nuggets, clear stale domain filter
        // pointing to an empty domain so the user never lands on an empty list.
        setActiveDomain(prev => {
          if (!prev) return ''
          const match = list.find(d => d.slug === prev)
          if (match && (match.nuggetCount ?? 1) === 0) {
            setLastDomainSlug('')
            return ''
          }
          return prev
        })
      })
      .catch(() => {})

    fetch('/api/tags/taxonomy')
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data?.taxonomy) setTaxonomy(data.taxonomy as TagTaxonomy)
      })
      .catch(() => {})
  }, [])

  // Owner-only stats; owner status comes from the layout-provided context.
  useEffect(() => {
    if (isOwner) {
      fetch('/api/stats').then(r => r.json()).then(setStats).catch(() => {})
    }
  }, [isOwner])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (search)       params.set('search', search)
      if (activeDomain) params.set('domain', activeDomain)
      const query = params.toString() ? `?${params}` : ''
      const res = await fetch(`/api/nuggets${query}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as Nugget[]
      setNuggets(data)
    } catch (e) {
      console.error('Fehler beim Laden:', e)
    } finally {
      setLoading(false)
    }
  }, [search, activeDomain])

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [load])

  // Hide empty domains from the top filter strip (domains stay intact in DB,
  // /add, and /admin — and reappear here automatically as soon as >1 domain
  // contains nuggets).
  const populatedDomains = useMemo(
    () => domains.filter(d => (d.nuggetCount ?? 0) > 0 || d.slug === activeDomain),
    [domains, activeDomain],
  )
  const showDomainBar = populatedDomains.length > 1

  const hasAnyBible = useMemo(() => nuggets.some(n => n.isBible), [nuggets])
  const hasAnyDossier = useMemo(() => nuggets.some(n => n.isDossier), [nuggets])

  // Base list after content-type filter (used to compute live tag counts)
  const kindFiltered = useMemo(() => {
    if (kindFilter === 'bible') return nuggets.filter(n => n.isBible)
    if (kindFilter === 'study') return nuggets.filter(n => !n.isBible)
    if (kindFilter === 'dossier') return nuggets.filter(n => n.isDossier)
    return nuggets
  }, [nuggets, kindFilter])

  const taxonomyLookup = useMemo(() => buildTagLookup(taxonomy), [taxonomy])
  const taxonomyActive = hasActiveTaxonomy(taxonomy)

  // Compute live tag frequencies across the kind-filtered nuggets
  const tagCounts = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>()
    for (const n of kindFiltered) {
      for (const t of n.tags ?? []) {
        const lower = t.toLowerCase()
        const canonical = taxonomyLookup.get(lower)?.tag ?? t
        const key = canonical.toLowerCase()
        const existing = counts.get(key)
        if (existing) existing.count++
        else counts.set(key, { label: canonical, count: 1 })
      }
    }
    return counts
  }, [kindFiltered, taxonomyLookup])

  // Build dimensional filter groups from the saved taxonomy (or fallback to
  // top existing tags if no taxonomy has been saved yet).
  const filterGroups = useMemo(() => {
    const selectedSet = new Set(selectedTags.map(t => t.toLowerCase()))

    if (taxonomyActive) {
      const groups = taxonomy.dimensions
        .map(dim => {
          const items = dim.tags
            .map(tag => ({
              tag,
              count: tagCounts.get(tag.toLowerCase())?.count ?? 0,
            }))
            .filter(item => item.count > 0 || selectedSet.has(item.tag.toLowerCase()))
          return { id: dim.id, name: dim.name, items }
        })
        .filter(g => g.items.length > 0)

      // Include any remaining tags not yet in the taxonomy under "Weitere"
      // (so pre-retagging nuggets remain discoverable).
      const otherItems = [...tagCounts.values()]
        .filter(e => !taxonomyLookup.has(e.label.toLowerCase()))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'de'))
        .slice(0, 12)
        .map(e => ({ tag: e.label, count: e.count }))

      if (otherItems.length > 0) {
        groups.push({ id: '__other__', name: 'Weitere Tags', items: otherItems })
      }
      return groups
    }

    // Fallback before taxonomy setup: top 18 existing tags
    const fallbackItems = [...tagCounts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'de'))
      .slice(0, 18)
      .map(e => ({ tag: e.label, count: e.count }))

    return fallbackItems.length > 0
      ? [{ id: '__tags__', name: 'Häufige Tags', items: fallbackItems }]
      : []
  }, [taxonomyActive, taxonomy, tagCounts, selectedTags, taxonomyLookup])

  // Faceted filtering:
  // - Within the same dimension: OR (e.g. Johannes OR Römerbrief)
  // - Across different dimensions: AND (e.g. Wortstudie AND Johannes)
  const visible = useMemo(() => {
    let list = kindFiltered

    if (selectedTags.length > 0) {
      const byDim = new Map<string, Set<string>>()
      for (const tag of selectedTags) {
        const lower = tag.toLowerCase()
        const dimKey = taxonomyLookup.get(lower)?.dimensionId ?? '__other__'
        let set = byDim.get(dimKey)
        if (!set) {
          set = new Set<string>()
          byDim.set(dimKey, set)
        }
        set.add(lower)
      }

      list = list.filter(n => {
        const nuggetTagsLower = new Set((n.tags ?? []).map(t => t.toLowerCase()))
        for (const dimTags of byDim.values()) {
          let matchesDim = false
          for (const t of dimTags) {
            if (nuggetTagsLower.has(t)) {
              matchesDim = true
              break
            }
          }
          if (!matchesDim) return false
        }
        return true
      })
    }

    if (sortMode === 'updated') {
      return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    }
    if (sortMode === 'alpha') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }))
    }
    return list
  }, [kindFiltered, selectedTags, taxonomyLookup, sortMode])

  const toggleTag = (tag: string) => {
    const lower = tag.toLowerCase()
    setSelectedTags(prev =>
      prev.some(t => t.toLowerCase() === lower)
        ? prev.filter(t => t.toLowerCase() !== lower)
        : [...prev, tag],
    )
  }

  const cycleSort = () => {
    const nextIdx = (SORT_CYCLE.indexOf(sortMode) + 1) % SORT_CYCLE.length
    setSortMode(SORT_CYCLE[nextIdx])
  }

  const hasAnyFilter = Boolean(search || activeDomain || kindFilter !== 'all' || selectedTags.length > 0)

  const clearAllFilters = () => {
    setSearch('')
    setActiveDomain('')
    setLastDomainSlug('')
    setKindFilter('all')
    setSelectedTags([])
  }

  return (
    <>
      <header className="pt-3 pb-4">
        {/* Row 1: Title + Auth button (always visible on narrow portrait phones) */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl leading-tight">
              Alle Nuggets
            </h1>
            {isOwner && stats && (
              <p className="text-xs mt-1 tabular-nums" style={{ color: 'var(--muted)' }}>
                {stats.totalNuggets} Nuggets · {((stats.inputTokens + stats.outputTokens) / 1000).toFixed(1)}K Tokens · ~${stats.costUsd.toFixed(3)}
              </p>
            )}
          </div>
          {isOwner ? (
            <button
              onClick={async () => {
                await fetch('/api/auth/logout', { method: 'POST' })
                setIsOwner(false)
                setStats(null)
              }}
              className="text-xs px-3 py-1.5 rounded-lg whitespace-nowrap flex-shrink-0"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              Abmelden
            </button>
          ) : (
            <a
              href="/login"
              className="text-xs px-3 py-1.5 rounded-lg whitespace-nowrap flex-shrink-0"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              Anmelden
            </a>
          )}
        </div>

        {/* Row 2: Tool actions — separated from the title so portrait phones stay uncrowded */}
        <div className="flex flex-wrap items-center gap-2 mt-3 mb-3">
          <button
            type="button"
            onClick={() => openQuickSearch(search)}
            aria-label="Hybride Schnellsuche öffnen (Cmd+K)"
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg whitespace-nowrap"
            style={{ color: 'var(--accent)', border: '1px solid var(--border)', background: 'var(--surface)' }}
          >
            <Search size={13} strokeWidth={1.75} />
            <span>Suche</span>
            <span className="hidden sm:inline opacity-65">⌘K</span>
          </button>
          {isOwner && (
            <Link
              href="/brain"
              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg whitespace-nowrap"
              style={{ color: 'var(--accent)', border: '1px solid var(--border)', background: 'var(--accent-tint)' }}
            >
              <Sparkles size={13} strokeWidth={1.75} />
              <span>Brain</span>
            </Link>
          )}
          {/* Cross-nugget marks overview — public (marks are readable content
              like the rest), reflects the currently active domain filter. */}
          <Link
            href={activeDomain ? `/denkspuren?domain=${activeDomain}` : '/denkspuren'}
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg whitespace-nowrap"
            style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
          >
            <Footprints size={13} strokeWidth={1.75} />
            <span>Denkspuren</span>
          </Link>
          {isOwner && (
            <a
              href="/admin"
              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg whitespace-nowrap"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              <Settings size={13} strokeWidth={1.75} />
              <span>Admin</span>
            </a>
          )}
        </div>

        {/* Domain workspace switcher — only shown when >1 domain actually has nuggets */}
        {showDomainBar && (
          <div className="flex gap-1.5 mb-2.5 overflow-x-auto pb-0.5" style={{ scrollbarWidth: 'none' }}>
            <button
              type="button"
              onClick={() => { setActiveDomain(''); setLastDomainSlug('') }}
              className="px-3 py-1 rounded-full text-xs whitespace-nowrap transition-all flex-shrink-0"
              style={{
                background: activeDomain === '' ? 'var(--accent)' : 'var(--surface)',
                color:      activeDomain === '' ? 'white'         : 'var(--muted)',
                border: `1px solid ${activeDomain === '' ? 'var(--accent)' : 'var(--border)'}`,
              }}
            >
              Alle Bereiche
            </button>
            {populatedDomains.map(d => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  const next = activeDomain === d.slug ? '' : d.slug
                  setActiveDomain(next)
                  setLastDomainSlug(next)
                }}
                className="px-3 py-1 rounded-full text-xs whitespace-nowrap transition-all flex-shrink-0"
                style={{
                  background: activeDomain === d.slug ? 'var(--accent)' : 'var(--surface)',
                  color:      activeDomain === d.slug ? 'white'         : 'var(--muted)',
                  border: `1px solid ${activeDomain === d.slug ? 'var(--accent)' : 'var(--border)'}`,
                }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <DomainIcon slug={d.slug} icon={d.icon} color={d.color} size={13} colored={activeDomain !== d.slug} />
                  <span>{shortName(d.name)}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Content-type quick pills + sort toggle */}
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex gap-1.5 overflow-x-auto pb-0.5 min-w-0" style={{ scrollbarWidth: 'none' }}>
            {(
              [
                { id: 'all',     label: 'Alle',       show: true },
                { id: 'study',   label: 'Studien',    show: hasAnyBible },
                { id: 'bible',   label: 'Bibeltexte', show: hasAnyBible, icon: BookOpen },
                { id: 'dossier', label: 'Dossiers',   show: hasAnyDossier, icon: FileText },
              ] as const
            )
              .filter(opt => opt.show)
              .map(opt => {
                const active = kindFilter === opt.id
                const Icon = 'icon' in opt ? opt.icon : null
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setKindFilter(active && opt.id !== 'all' ? 'all' : opt.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs whitespace-nowrap transition-all flex-shrink-0"
                    style={{
                      background: active ? 'var(--accent)' : 'var(--surface)',
                      color:      active ? 'white'         : 'var(--muted)',
                      border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                    }}
                  >
                    {Icon && <Icon size={12} strokeWidth={1.75} />}
                    <span>{opt.label}</span>
                  </button>
                )
              })}
          </div>

          <button
            type="button"
            onClick={cycleSort}
            title="Sortierung wechseln"
            className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-full whitespace-nowrap flex-shrink-0"
            style={{
              background: 'var(--surface)',
              color: 'var(--muted)',
              border: '1px solid var(--border)',
            }}
          >
            <ArrowUpDown size={12} strokeWidth={1.75} />
            <span>{SORT_LABELS[sortMode]}</span>
          </button>
        </div>

        {/* Search input */}
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Suchen…"
          className="w-full rounded-xl px-4 py-3 text-sm"
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            color: 'var(--ink)',
            fontFamily: 'DM Sans, sans-serif',
            outline: 'none',
          }}
        />

        {/* 3-Dimension Filter Bar — one compact toggle pill per dimension
            (e.g. Art des Textes · Schriftbereich · Thema); tapping opens only
            that dimension's tag chips right underneath so iPhone stays uncluttered. */}
        {filterGroups.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5" style={{ scrollbarWidth: 'none' }}>
              <SlidersHorizontal
                size={13}
                strokeWidth={1.75}
                className="flex-shrink-0 mr-0.5"
                style={{ color: selectedTags.length > 0 ? 'var(--accent)' : 'var(--muted)' }}
                aria-hidden="true"
              />
              {filterGroups.map(group => {
                const isOpen = openDimId === group.id
                const activeInGroup = group.items.filter(item =>
                  selectedTags.some(t => t.toLowerCase() === item.tag.toLowerCase()),
                ).length
                const highlighted = isOpen || activeInGroup > 0
                return (
                  <button
                    key={group.id}
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenDimId(prev => (prev === group.id ? null : group.id))}
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-full whitespace-nowrap transition-all flex-shrink-0"
                    style={{
                      background: activeInGroup > 0 ? 'var(--accent-tint)' : 'var(--surface)',
                      color: highlighted ? 'var(--accent)' : 'var(--muted)',
                      border: `1px solid ${highlighted ? 'var(--accent)' : 'var(--border)'}`,
                      fontWeight: activeInGroup > 0 ? 600 : 500,
                    }}
                  >
                    <span>{group.name}</span>
                    {activeInGroup > 0 && (
                      <span
                        className="text-[10px] px-1.5 py-0.2 rounded-full tabular-nums"
                        style={{ background: 'var(--accent)', color: 'white' }}
                      >
                        {activeInGroup}
                      </span>
                    )}
                    <ChevronDown
                      size={12}
                      strokeWidth={2}
                      style={{
                        transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 150ms ease',
                      }}
                    />
                  </button>
                )
              })}
            </div>

            {openDimId && (() => {
              const activeGroup = filterGroups.find(g => g.id === openDimId)
              if (!activeGroup) return null
              return (
                <div
                  className="p-3 rounded-xl flex flex-wrap gap-1.5"
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                  {activeGroup.items.map(({ tag, count }) => {
                    const active = selectedTags.some(t => t.toLowerCase() === tag.toLowerCase())
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleTag(tag)}
                        aria-pressed={active}
                        className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full transition-all"
                        style={{
                          background: active ? 'var(--accent)' : 'var(--bg)',
                          color:      active ? 'white'         : 'var(--ink)',
                          border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                        }}
                      >
                        <span>{tag}</span>
                        <span
                          className="text-[10px] tabular-nums"
                          style={{ opacity: active ? 0.85 : 0.6 }}
                        >
                          {count}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        )}

        {/* Active filter chips & live result count */}
        {hasAnyFilter && !loading && (
          <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedTags.map(tag => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full"
                  style={{
                    background: 'var(--accent-tint)',
                    color: 'var(--accent)',
                    border: '1px solid var(--accent)',
                  }}
                >
                  <span>{tag}</span>
                  <X size={11} />
                </button>
              ))}
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-xs px-2 py-1 rounded-lg"
                style={{ color: 'var(--muted)' }}
              >
                Zurücksetzen
              </button>
            </div>
            <span className="text-xs tabular-nums" style={{ color: 'var(--muted)' }}>
              {visible.length} von {nuggets.length}
            </span>
          </div>
        )}
      </header>

      {loading && <p className="text-sm" style={{ color: 'var(--muted)' }}>Lädt…</p>}

      {!loading && visible.length === 0 && (
        <p className="text-sm text-center py-12" style={{ color: 'var(--muted)' }}>
          {hasAnyFilter ? 'Keine Treffer für diese Filter.' : 'Noch keine Nuggets. Leg den ersten an!'}
        </p>
      )}

      {/* Nugget list — compact row with title and subtle tag pills */}
      <div className="flex flex-col gap-2">
        {visible.map(n => (
          <Link
            key={n.id}
            href={search ? `/nugget/${n.id}?q=${encodeURIComponent(search)}` : `/nugget/${n.id}`}
            className="flex items-start gap-2.5 px-4 py-2.5 rounded-2xl border transition-all active:scale-[0.99]"
            style={{
              background: 'var(--surface)',
              borderColor: 'var(--border)',
              boxShadow: '0 2px 12px rgba(26,23,20,0.06)',
            }}
          >
            {n.isBible ? (
              <span
                className="inline-flex items-center justify-center p-1.5 rounded-full flex-shrink-0 mt-0.5"
                style={{ background: 'var(--warm)', color: 'var(--muted)' }}
                title="Bibeltext"
              >
                <BookOpen size={13} strokeWidth={1.75} />
              </span>
            ) : n.domain ? (
              <span
                className="inline-flex items-center justify-center p-1.5 rounded-full flex-shrink-0 mt-0.5"
                style={{ background: 'var(--warm)', color: 'var(--muted)' }}
                title={n.domain.name}
              >
                <DomainIcon slug={n.domain.slug} icon={n.domain.icon} color={n.domain.color} size={13} colored />
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
                {n.title}
              </div>
              {n.tags && n.tags.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {n.tags.slice(0, 4).map(tag => {
                    const isSelected = selectedTags.some(t => t.toLowerCase() === tag.toLowerCase())
                    return (
                      <span
                        key={tag}
                        className="text-[10px] leading-tight px-1.5 py-0.5 rounded-full"
                        style={{
                          background: isSelected ? 'var(--accent-tint)' : 'var(--bg)',
                          color: isSelected ? 'var(--accent)' : 'var(--muted)',
                        }}
                      >
                        {tag}
                      </span>
                    )
                  })}
                </div>
              )}
            </div>
          </Link>
        ))}
      </div>
    </>
  )
}
