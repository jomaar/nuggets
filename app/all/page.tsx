'use client'

import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import DomainIcon from '@/components/DomainIcon'
import { shortName } from '@/components/DomainChips'
import { useOwner } from '@/components/OwnerContext'
import { getLastDomainSlug, setLastDomainSlug } from '@/lib/lastDomain'
import { Settings, Footprints, BookOpen, Search, Sparkles } from 'lucide-react'
import { openQuickSearch } from '@/components/QuickSearchModal'

interface Domain {
  id: string
  name: string
  slug: string
  icon: string | null
  color: string | null
}

interface Nugget {
  id: string
  title: string // already resolved server-side (falls back to a derived title)
  domain: Domain | null
  isBible: boolean // derived server-side from the <sup data-verse> markers
}

interface Stats {
  totalNuggets: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

export default function AllPage() {
  const [nuggets, setNuggets]           = useState<Nugget[]>([])
  const [domains, setDomains]           = useState<Domain[]>([])
  const [search, setSearch]             = useState('')
  const [activeDomain, setActiveDomain] = useState<string>('')
  // "Bibel" filter — a sibling of the domain chips (selecting one clears the
  // other), but not a domain: Bible texts are recognised by their verse markers,
  // so this filters the loaded rows client-side via the derived `isBible` flag.
  const [bibleOnly, setBibleOnly]       = useState(false)
  const [loading, setLoading]           = useState(true)
  const { isOwner, setIsOwner }         = useOwner()
  const [stats, setStats]               = useState<Stats | null>(null)

  // Restore the last used domain filter (shared with app/add's domain default,
  // see lib/lastDomain.ts) so a user working in one domain for a while doesn't
  // have to re-select it after every restart. '' means "Alle".
  useEffect(() => {
    setActiveDomain(getLastDomainSlug())
  }, [])

  useEffect(() => {
    fetch('/api/domains')
      .then(r => r.json())
      .then(setDomains)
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
      const data = await res.json()
      setNuggets(data)
    } catch (e) {
      console.error('Fehler beim Laden:', e)
    } finally {
      setLoading(false)
    }
  }, [search, activeDomain])

  useEffect(() => {
    const t = setTimeout(load, 300)
    return () => clearTimeout(t)
  }, [load])

  const visible = bibleOnly ? nuggets.filter(n => n.isBible) : nuggets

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
        <div className="flex flex-wrap items-center gap-2 mt-3 mb-4">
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
              <span>Prompts</span>
            </a>
          )}
        </div>

        {/* Domain filter */}
        {domains.length > 0 && (
          <div className="flex gap-2 mb-3 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
            <button
              onClick={() => { setActiveDomain(''); setBibleOnly(false); setLastDomainSlug('') }}
              className="px-3 py-1.5 rounded-full text-sm whitespace-nowrap transition-all flex-shrink-0"
              style={{
                background: activeDomain === '' && !bibleOnly ? 'var(--accent)' : 'var(--surface)',
                color:      activeDomain === '' && !bibleOnly ? 'white'         : 'var(--muted)',
                border: `1px solid ${activeDomain === '' && !bibleOnly ? 'var(--accent)' : 'var(--border)'}`,
              }}
            >
              Alle
            </button>
            {domains.map(d => (
              <button
                key={d.id}
                onClick={() => {
                  const next = activeDomain === d.slug ? '' : d.slug
                  setActiveDomain(next)
                  setBibleOnly(false)
                  setLastDomainSlug(next)
                }}
                className="px-3 py-1.5 rounded-full text-sm whitespace-nowrap transition-all flex-shrink-0"
                style={{
                  background: activeDomain === d.slug ? 'var(--accent)' : 'var(--surface)',
                  color:      activeDomain === d.slug ? 'white'         : 'var(--muted)',
                  border: `1px solid ${activeDomain === d.slug ? 'var(--accent)' : 'var(--border)'}`,
                }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <DomainIcon slug={d.slug} icon={d.icon} color={d.color} size={14} colored={activeDomain !== d.slug} />
                  <span className="hidden sm:inline lg:hidden">{shortName(d.name)}</span>
                  <span className="hidden lg:inline">{d.name}</span>
                </span>
              </button>
            ))}
            {/* Bible texts — not a domain, so it clears the domain filter and
                filters the loaded rows by their verse markers instead. */}
            <button
              onClick={() => {
                const next = !bibleOnly
                setBibleOnly(next)
                if (next) { setActiveDomain(''); setLastDomainSlug('') }
              }}
              className="px-3 py-1.5 rounded-full text-sm whitespace-nowrap transition-all flex-shrink-0"
              style={{
                background: bibleOnly ? 'var(--accent)' : 'var(--surface)',
                color:      bibleOnly ? 'white'         : 'var(--muted)',
                border: `1px solid ${bibleOnly ? 'var(--accent)' : 'var(--border)'}`,
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <BookOpen size={14} strokeWidth={1.75} />
                <span className="hidden sm:inline">Bibel</span>
              </span>
            </button>
          </div>
        )}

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
      </header>

      {loading && <p className="text-sm" style={{ color: 'var(--muted)' }}>Lädt…</p>}

      {!loading && visible.length === 0 && (
        <p className="text-sm text-center py-12" style={{ color: 'var(--muted)' }}>
          {search || activeDomain || bibleOnly ? 'Keine Treffer.' : 'Noch keine Nuggets. Leg den ersten an!'}
        </p>
      )}

      {/* Title-only list — tap a row to open the single view */}
      <div className="flex flex-col gap-2">
        {visible.map(n => (
          <Link
            key={n.id}
            href={search ? `/nugget/${n.id}?q=${encodeURIComponent(search)}` : `/nugget/${n.id}`}
            className="flex items-center gap-2 px-5 py-2.5 rounded-2xl border transition-all active:scale-[0.99]"
            style={{
              background: 'var(--surface)',
              borderColor: 'var(--border)',
              boxShadow: '0 2px 12px rgba(26,23,20,0.06)',
            }}
          >
            {n.domain && (
              <span
                className="inline-flex items-center text-xs px-2 py-1 rounded-full flex-shrink-0"
                style={{ background: 'var(--warm)', color: 'var(--muted)' }}
              >
                <DomainIcon slug={n.domain.slug} icon={n.domain.icon} color={n.domain.color} size={13} colored />
              </span>
            )}
            <span className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
              {n.title}
            </span>
          </Link>
        ))}
      </div>
    </>
  )
}
