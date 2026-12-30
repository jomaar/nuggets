'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  Compass, X, Sparkles, ArrowRight, Crosshair, Layers, Route, CheckCircle2, AlertCircle, Search,
} from 'lucide-react'
import {
  ROUTE_GUIDES, CYCLE_STAGES, PLAYBOOKS, resolveCompassRoute,
  type CycleStage,
} from '@/lib/compassGuide'
import { MARK_DIMENSIONS, markColorVar } from '@/lib/marking'
import { openQuickSearch } from '@/components/QuickSearchModal'

type CompassTab = 'context' | 'map' | 'playbooks'

const OPEN_EVENT = 'nuggets:open-compass'

/** Short mnemonic per semantic colour (mirrors MARK_DIMENSIONS in lib/marking.ts). */
const DIMENSION_CUES: Record<string, string> = {
  yellow: 'worum es geht',
  orange: 'woher es kommt',
  pink: 'wogegen es steht',
  green: 'was folgt',
  blue: 'wie es gebaut ist',
  purple: 'was ich denke',
}

/** Open the contextual Knowledge Compass from anywhere in the app. */
export function openKnowledgeCompass(tab?: CompassTab): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { tab } }))
}

interface LiveNuggetSnapshot {
  headings: number
  marks: number
  tables: number
  mermaid: number
  hasGlossary: boolean
}

/** Non-destructive read-only snapshot of the currently rendered nugget DOM. */
function readLiveNuggetSnapshot(): LiveNuggetSnapshot | null {
  if (typeof document === 'undefined') return null
  const content = document.querySelector('.nugget-content')
  if (!content) return null
  const headings = content.querySelectorAll('h2, h3').length
  const marks = content.querySelectorAll('mark, u[data-color]').length
  const tables = content.querySelectorAll('.tableWrapper, table').length
  const mermaid = content.querySelectorAll('.mermaid-diagram').length
  const hasGlossary = Boolean(document.querySelector('[aria-label="Inhaltsverzeichnis öffnen"], .dossier-toc-sidebar'))
  return { headings, marks, tables, mermaid, hasGlossary }
}

/**
 * Interactive 5-stage Knowledge Web Cycle SVG.
 * Uses exclusively CSS custom properties so it adapts cleanly to Weiß / Sepia / Dunkel.
 */
function KnowledgeCycleSvg({
  activeId,
  onSelect,
}: {
  activeId: CycleStage['id']
  onSelect: (id: CycleStage['id']) => void
}) {
  // 5 stations arranged evenly on a calm horizontal oval/pentagon
  const nodes: { id: CycleStage['id']; x: number; y: number; step: number; title: string; short: string }[] = [
    { id: 'capture',   x: 110, y: 54,  step: 1, title: 'Erfassen',      short: 'Input rein' },
    { id: 'structure', x: 310, y: 54,  step: 2, title: 'Strukturieren', short: 'H2/H3 → TOC' },
    { id: 'study',     x: 420, y: 158, step: 3, title: 'Durcharbeiten', short: '12 Farben & ✨' },
    { id: 'connect',   x: 210, y: 214, step: 4, title: 'Vernetzen',     short: 'Netz & Peeks' },
    { id: 'think',     x: 56,  y: 158, step: 5, title: 'Weiterdenken',  short: 'Brain & Inbox' },
  ]

  const arrows = [
    'M 164 54 L 248 54',
    'M 358 76 Q 402 104 410 128',
    'M 384 182 Q 320 212 268 214',
    'M 152 210 Q 98 198 76 182',
    'M 64 128 Q 74 96 96 76',
  ]

  return (
    <svg
      viewBox="0 0 480 256"
      role="img"
      aria-label="Kreislauf deines Wissensnetzes in 5 Schritten"
      className="w-full h-auto select-none"
      style={{ maxHeight: '220px' }}
    >
      <defs>
        <marker
          id="compass-arrow"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted)" opacity="0.65" />
        </marker>
      </defs>

      {/* Center calm label */}
      <text
        x="228"
        y="128"
        textAnchor="middle"
        fontSize="11"
        fontWeight="600"
        letterSpacing="0.08em"
        fill="var(--muted)"
      >
        DEIN WISSENSNETZ
      </text>
      <text
        x="228"
        y="145"
        textAnchor="middle"
        fontSize="10"
        fill="var(--muted)"
        opacity="0.75"
      >
        Station antippen
      </text>

      {/* Connecting flow arrows */}
      {arrows.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke="var(--border)"
          strokeWidth="2"
          markerEnd="url(#compass-arrow)"
        />
      ))}

      {/* Clickable stage pills */}
      {nodes.map(n => {
        const active = n.id === activeId
        const w = 112
        const h = 46
        return (
          <g
            key={n.id}
            transform={`translate(${n.x - w / 2}, ${n.y - h / 2})`}
            onClick={() => onSelect(n.id)}
            role="button"
            tabIndex={0}
            aria-pressed={active}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelect(n.id)
              }
            }}
            style={{ cursor: 'pointer' }}
          >
            <rect
              width={w}
              height={h}
              rx="14"
              fill={active ? 'var(--accent)' : 'var(--surface)'}
              stroke={active ? 'var(--accent)' : 'var(--border)'}
              strokeWidth={active ? '2' : '1.25'}
            />
            <text
              x={w / 2}
              y="20"
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="600"
              fill={active ? '#ffffff' : 'var(--ink)'}
            >
              {n.step}. {n.title}
            </text>
            <text
              x={w / 2}
              y="35"
              textAnchor="middle"
              fontSize="9.5"
              fill={active ? 'rgba(255,255,255,0.86)' : 'var(--muted)'}
            >
              {n.short}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/**
 * Interactive, context-aware "Wissensnetz-Kompass" built directly into Nuggets.
 *
 * - Opens on demand via the unobtrusive bottom-left Compass button, the `?`
 *   keyboard shortcut, or `openKnowledgeCompass()` (never blocks on page load).
 * - Adapts automatically to the active route (`usePathname()`) AND inspects the
 *   currently rendered nugget live (headings/TOC status, marks, tables, Mermaid).
 * - Offers a live UI Spotlight ("Zeigen") that pulses the actual target control
 *   on screen instead of making the user hunt for icons.
 */
export default function KnowledgeCompass() {
  const pathname = usePathname()
  const router = useRouter()
  const dialogRef = useRef<HTMLDialogElement>(null)

  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<CompassTab>('context')
  const [activeStageId, setActiveStageId] = useState<CycleStage['id']>('structure')
  const [activePlaybookId, setActivePlaybookId] = useState<string>('old-nuggets')
  const [snapshot, setSnapshot] = useState<LiveNuggetSnapshot | null>(null)
  const [spotlightToast, setSpotlightToast] = useState<string | null>(null)
  const spotlightTimerRef = useRef<number>(0)
  const spotlightElRef = useRef<HTMLElement | null>(null)

  const routeKey = resolveCompassRoute(pathname || '/')
  const routeGuide = ROUTE_GUIDES[routeKey]
  const activeStage = CYCLE_STAGES.find(s => s.id === activeStageId) ?? CYCLE_STAGES[0]
  const activePlaybook = PLAYBOOKS.find(p => p.id === activePlaybookId) ?? PLAYBOOKS[0]

  const openModal = useCallback((preferredTab?: CompassTab) => {
    setSnapshot(pathname?.startsWith('/nugget/') ? readLiveNuggetSnapshot() : null)
    if (preferredTab) setTab(preferredTab)
    else setTab('context')
    // Pre-select the matching cycle stage for the current route
    if (pathname?.startsWith('/add') || pathname?.startsWith('/tools')) setActiveStageId('capture')
    else if (pathname?.startsWith('/edit/')) setActiveStageId('structure')
    else if (pathname?.startsWith('/nugget/') || pathname?.startsWith('/denkspuren')) setActiveStageId('study')
    else if (pathname?.startsWith('/graph') || pathname?.startsWith('/concepts')) setActiveStageId('connect')
    else if (pathname?.startsWith('/brain')) setActiveStageId('think')
    setOpen(true)
  }, [pathname])

  const closeModal = useCallback(() => {
    setOpen(false)
  }, [])

  // Sync React state with native top-layer <dialog>
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  // Global custom event + `?` keyboard shortcut (only when not typing)
  useEffect(() => {
    const onCustomOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: CompassTab }>).detail
      openModal(detail?.tab)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return
      e.preventDefault()
      openModal()
    }
    window.addEventListener(OPEN_EVENT, onCustomOpen)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener(OPEN_EVENT, onCustomOpen)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openModal])

  // Cleanup any active spotlight ring on unmount or navigation
  const clearSpotlight = useCallback(() => {
    clearTimeout(spotlightTimerRef.current)
    if (spotlightElRef.current) {
      spotlightElRef.current.classList.remove('compass-spotlight-ring')
      spotlightElRef.current = null
    }
    setSpotlightToast(null)
  }, [])

  useEffect(() => clearSpotlight, [pathname, clearSpotlight])

  /** Close the modal and visually spotlight a real control on the live page. */
  const triggerSpotlight = (selector: string, hint?: string) => {
    closeModal()
    requestAnimationFrame(() => {
      const candidates = Array.from(document.querySelectorAll(selector)) as HTMLElement[]
      const target = candidates.find(el => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })
      if (!target) {
        setSpotlightToast('Dieses Element ist auf dieser Ansicht gerade nicht sichtbar (evtl. erst einloggen oder Überschriften setzen).')
        clearTimeout(spotlightTimerRef.current)
        spotlightTimerRef.current = window.setTimeout(() => setSpotlightToast(null), 3200)
        return
      }
      clearSpotlight()
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      target.classList.add('compass-spotlight-ring')
      spotlightElRef.current = target
      setSpotlightToast(hint || 'Hier findest du diese Funktion.')
      spotlightTimerRef.current = window.setTimeout(clearSpotlight, 3200)
    })
  }

  const runAction = (action?: { href?: string; trigger?: 'quick-search' }) => {
    if (!action) return
    closeModal()
    if (action.trigger === 'quick-search') {
      requestAnimationFrame(() => openQuickSearch())
    } else if (action.href) {
      router.push(action.href)
    }
  }

  // Hide the floating button on login & print views
  if (pathname?.startsWith('/login') || pathname?.endsWith('/print')) {
    return null
  }

  return (
    <>
      {/* Subtle floating Compass trigger — bottom-left mirror of ScrollJumpButton */}
      <button
        type="button"
        onClick={() => openModal()}
        aria-label="Wissensnetz-Kompass öffnen (?)"
        title="Wissensnetz-Kompass (?)"
        className="compass-trigger no-print fixed z-[35] flex items-center justify-center w-10 h-10 rounded-full transition-all active:scale-95"
        style={{
          left: 'max(14px, env(safe-area-inset-left))',
          bottom: 'calc(68px + env(safe-area-inset-bottom))',
          background: 'var(--surface)',
          color: 'var(--accent)',
          border: '1px solid var(--border)',
          boxShadow: '0 3px 12px rgba(0,0,0,0.12)',
        }}
      >
        <Compass size={19} strokeWidth={1.9} />
      </button>

      {/* Non-blocking spotlight hint banner */}
      {spotlightToast && (
        <div
          role="status"
          className="no-print fixed left-4 right-4 sm:left-1/2 sm:-translate-x-1/2 sm:max-w-md z-[70] px-4 py-2.5 rounded-2xl flex items-center justify-between gap-3 text-xs font-medium"
          style={{
            bottom: 'calc(118px + env(safe-area-inset-bottom))',
            background: 'var(--accent)',
            color: '#fff',
            boxShadow: '0 8px 28px rgba(0,0,0,0.25)',
          }}
        >
          <span>{spotlightToast}</span>
          <button
            type="button"
            onClick={clearSpotlight}
            aria-label="Hinweis schließen"
            className="p-0.5 rounded-md opacity-80 hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Native top-layer modal dialog */}
      <dialog
        ref={dialogRef}
        className="compass-dialog no-print"
        aria-label="Wissensnetz-Kompass"
        onCancel={e => {
          e.preventDefault()
          closeModal()
        }}
        onClick={e => {
          if (e.target === dialogRef.current) closeModal()
        }}
      >
        <div
          className="compass-panel w-full sm:max-w-2xl flex flex-col overflow-hidden"
          onClick={e => e.stopPropagation()}
        >
          {/* Header */}
          <div
            className="flex items-center justify-between gap-3 px-4 sm:px-5 pt-4 pb-3 flex-shrink-0"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="flex items-center justify-center w-8 h-8 rounded-xl flex-shrink-0"
                style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
              >
                <Compass size={17} />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold leading-tight" style={{ color: 'var(--ink)' }}>
                  Wissensnetz-Kompass
                </h2>
                <p className="text-[11px] truncate" style={{ color: 'var(--muted)' }}>
                  Kontext: {routeGuide.label} · Taste „?“ öffnet jederzeit
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => runAction({ trigger: 'quick-search' })}
                className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  color: 'var(--ink)',
                }}
              >
                <Search size={13} style={{ color: 'var(--accent)' }} />
                <span>⌘K</span>
              </button>
              <button
                type="button"
                autoFocus
                onClick={closeModal}
                aria-label="Kompass schließen"
                className="p-1.5 rounded-lg"
                style={{ color: 'var(--muted)' }}
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* 3-Tab Switcher */}
          <div
            className="flex gap-1.5 px-4 sm:px-5 py-2.5 flex-shrink-0"
            style={{ background: 'var(--bg)', borderBottom: '1px solid var(--border)' }}
            role="tablist"
            aria-label="Kompass-Ansichten"
          >
            {(
              [
                { id: 'context', label: 'Hier & Jetzt', Icon: Sparkles },
                { id: 'map', label: 'Wissensnetz', Icon: Layers },
                { id: 'playbooks', label: 'Spielzüge', Icon: Route },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = tab === id
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(id)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl transition-colors"
                  style={
                    active
                      ? { background: 'var(--accent)', color: '#fff' }
                      : { background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--border)' }
                  }
                >
                  <Icon size={14} />
                  <span>{label}</span>
                </button>
              )
            })}
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 flex flex-col gap-4" style={{ overscrollBehavior: 'contain' }}>
            {/* TAB 1: CONTEXTUAL LIVE RADAR */}
            {tab === 'context' && (
              <>
                <div>
                  <h3 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>
                    {routeGuide.headline}
                  </h3>
                  <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--muted)' }}>
                    {routeGuide.tagline}
                  </p>
                </div>

                {/* Live Nugget Structure Sensor — only on /nugget/[id] */}
                {routeKey === 'nugget' && snapshot && (
                  <div
                    className="rounded-2xl p-3.5 flex flex-col gap-2"
                    style={{
                      background: snapshot.headings >= 2 ? 'var(--accent-tint)' : 'var(--warm)',
                      border: `1px solid ${snapshot.headings >= 2 ? 'var(--accent)' : 'var(--border)'}`,
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {snapshot.headings >= 2 ? (
                        <CheckCircle2 size={16} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
                      ) : (
                        <AlertCircle size={16} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--warn)' }} />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
                          {snapshot.headings >= 2
                            ? `Studienmodus aktiv: ${snapshot.headings} Kapitel-Überschriften erkannt`
                            : 'Dieses Nugget hat noch kein Inhaltsverzeichnis (< 2 Überschriften)'}
                        </p>
                        <p className="text-xs mt-0.5 leading-snug" style={{ color: 'var(--muted)' }}>
                          {snapshot.headings >= 2
                            ? 'Inhaltsverzeichnis (TOC) und ✨ Abschnitt-KI neben jeder Überschrift sind automatisch freigeschaltet.'
                            : 'Setze im Bearbeiten-Modus (✏️) einfach 2–3 Überschriften mit „## “ — sofort erscheinen Inhaltsverzeichnis & ✨ Abschnitt-KI!'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 pl-6">
                      <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--surface)', color: 'var(--ink)' }}>
                        {snapshot.headings} Überschriften
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--surface)', color: 'var(--ink)' }}>
                        {snapshot.marks} Markierungen
                      </span>
                      {snapshot.tables > 0 && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--surface)', color: 'var(--ink)' }}>
                          {snapshot.tables} Tabellen (filterbar)
                        </span>
                      )}
                      {snapshot.mermaid > 0 && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--surface)', color: 'var(--ink)' }}>
                          {snapshot.mermaid} Diagramm
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Contextual Action Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {routeGuide.cards.map(card => (
                    <div
                      key={card.id}
                      className="rounded-2xl p-3.5 flex flex-col gap-2"
                      style={{
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                        >
                          {card.badge}
                        </span>
                        {card.spotlightSelector && (
                          <button
                            type="button"
                            onClick={() => triggerSpotlight(card.spotlightSelector!, card.spotlightHint)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-lg transition-colors"
                            style={{ color: 'var(--accent)', background: 'var(--surface)', border: '1px solid var(--border)' }}
                          >
                            <Crosshair size={11} />
                            Zeigen
                          </button>
                        )}
                      </div>
                      <h4 className="text-sm font-semibold leading-snug" style={{ color: 'var(--ink)' }}>
                        {card.title}
                      </h4>
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                        {card.summary}
                      </p>
                      <p
                        className="text-[11px] px-2.5 py-1.5 rounded-lg mt-auto leading-snug"
                        style={{ background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--border)' }}
                      >
                        {card.how}
                      </p>
                      {card.action && (
                        <button
                          type="button"
                          onClick={() => runAction(card.action)}
                          className="self-start inline-flex items-center gap-1 text-xs font-medium mt-0.5"
                          style={{ color: 'var(--accent)' }}
                        >
                          {card.action.label}
                          <ArrowRight size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* TAB 2: INTERACTIVE 5-STAGE KNOWLEDGE WEB MAP */}
            {tab === 'map' && (
              <>
                <div
                  className="rounded-2xl p-3"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                >
                  <KnowledgeCycleSvg activeId={activeStageId} onSelect={setActiveStageId} />
                </div>

                {/* Selected Stage Inspector */}
                <div
                  className="rounded-2xl p-4 flex flex-col gap-3"
                  style={{ background: 'var(--bg)', border: '1px solid var(--accent)' }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold"
                        style={{ background: 'var(--accent)', color: '#fff' }}
                      >
                        {activeStage.step}
                      </span>
                      <h3 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>
                        {activeStage.title}
                      </h3>
                    </div>
                    {activeStage.tryHref && (
                      <button
                        type="button"
                        onClick={() => runAction({ href: activeStage.tryHref })}
                        className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl"
                        style={{ background: 'var(--accent)', color: '#fff' }}
                      >
                        {activeStage.tryLabel || 'Öffnen'}
                        <ArrowRight size={13} />
                      </button>
                    )}
                  </div>

                  <p className="text-xs leading-relaxed" style={{ color: 'var(--ink)' }}>
                    <strong>Wann:</strong> {activeStage.when}
                  </p>

                  <div className="flex flex-wrap gap-1.5">
                    {activeStage.creates.map(item => (
                      <span
                        key={item}
                        className="text-[11px] px-2.5 py-0.5 rounded-full font-medium"
                        style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                      >
                        ✦ {item}
                      </span>
                    ))}
                  </div>

                  <ul className="flex flex-col gap-1.5 pt-1" style={{ borderTop: '1px solid var(--border)' }}>
                    {activeStage.tips.map((tip, i) => (
                      <li key={i} className="text-xs leading-relaxed flex gap-2" style={{ color: 'var(--muted)' }}>
                        <span style={{ color: 'var(--accent)' }}>→</span>
                        <span>{tip}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            )}

            {/* TAB 3: PLAYBOOKS & 6-COLOUR CHEATSHEET */}
            {tab === 'playbooks' && (
              <>
                {/* Playbook selector pills */}
                <div className="flex flex-wrap gap-1.5">
                  {PLAYBOOKS.map(pb => {
                    const active = pb.id === activePlaybookId
                    return (
                      <button
                        key={pb.id}
                        type="button"
                        onClick={() => setActivePlaybookId(pb.id)}
                        className="text-xs px-3 py-1.5 rounded-xl font-medium transition-colors"
                        style={
                          active
                            ? { background: 'var(--accent-tint)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                            : { background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--border)' }
                        }
                      >
                        {pb.badge}
                      </button>
                    )
                  })}
                </div>

                {/* Active Playbook Card */}
                <div
                  className="rounded-2xl p-4 flex flex-col gap-3"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                >
                  <div>
                    <h3 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>
                      {activePlaybook.title}
                    </h3>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                      {activePlaybook.goal}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2">
                    {activePlaybook.steps.map((s, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl p-3 flex items-start justify-between gap-3"
                        style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold" style={{ color: 'var(--ink)' }}>
                            {s.label}
                          </p>
                          <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--muted)' }}>
                            {s.detail}
                          </p>
                        </div>
                        {(s.href || s.trigger) && (
                          <button
                            type="button"
                            onClick={() => runAction({ href: s.href, trigger: s.trigger })}
                            className="flex-shrink-0 inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-lg"
                            style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                          >
                            Los
                            <ArrowRight size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* 6-Colour Semantic Dimension Strip */}
                <div
                  className="rounded-2xl p-3.5 flex flex-col gap-2"
                  style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
                      6 Farben · Merksatz fürs Markieren
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                      Highlight = Aussage · Linie = Wortlaut
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {MARK_DIMENSIONS.map(d => (
                      <div
                        key={d.color}
                        title={`${d.hlGloss}\n${d.ulGloss}`}
                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg"
                        style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                      >
                        <span
                          className="w-3.5 h-3.5 rounded-full flex-shrink-0"
                          style={{
                            background: markColorVar('hl', d.color),
                            boxShadow: `inset 0 -3px 0 ${markColorVar('ul', d.color)}`,
                            border: '1px solid var(--swatch-border)',
                          }}
                        />
                        <div className="min-w-0">
                          <span className="block text-xs font-semibold leading-tight" style={{ color: 'var(--ink)' }}>
                            {d.name}
                          </span>
                          <span className="block text-[10px] truncate" style={{ color: 'var(--muted)' }}>
                            {DIMENSION_CUES[d.color] ?? d.hlGloss}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </dialog>
    </>
  )
}
