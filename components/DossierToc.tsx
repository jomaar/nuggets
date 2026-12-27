'use client'

import { useEffect, useRef } from 'react'
import { ListTree, X, PanelLeftClose, PanelLeftOpen, Anchor, BookMarked, Sparkles } from 'lucide-react'
import type { DossierMeta } from '@/lib/dossierMeta'

export interface DossierTocHeading {
  index: number
  level: 2 | 3
  text: string
}

interface DossierTocProps {
  headings: DossierTocHeading[]
  activeIndex: number
  meta: DossierMeta | null
  glossaryCount: number
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  drawerOpen: boolean
  onCloseDrawer: () => void
  onSelectHeading: (index: number) => void
  onOpenGlossaryList?: () => void
  isOwner?: boolean
  onAskHeading?: (index: number) => void
}

function TocContent({
  headings,
  activeIndex,
  meta,
  glossaryCount,
  onSelectHeading,
  onOpenGlossaryList,
  isOwner,
  onAskHeading,
}: {
  headings: DossierTocHeading[]
  activeIndex: number
  meta: DossierMeta | null
  glossaryCount: number
  onSelectHeading: (index: number) => void
  onOpenGlossaryList?: () => void
  isOwner?: boolean
  onAskHeading?: (index: number) => void
}) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-4" style={{ overscrollBehavior: 'contain' }}>
      <nav aria-label="Kapitel">
        <ul className="flex flex-col gap-0.5">
          {headings.map(h => {
            const active = h.index === activeIndex
            return (
              <li key={h.index} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSelectHeading(h.index)}
                  aria-current={active ? 'location' : undefined}
                  className="flex-1 min-w-0 text-left rounded-lg px-2.5 py-1.5 transition-colors"
                  style={{
                    paddingLeft: h.level === 3 ? '1.25rem' : '0.625rem',
                    fontSize: h.level === 2 ? '0.8rem' : '0.75rem',
                    fontWeight: active ? 600 : h.level === 2 ? 500 : 400,
                    color: active ? 'var(--accent)' : h.level === 2 ? 'var(--ink)' : 'var(--muted)',
                    background: active ? 'var(--toc-active-bg)' : 'transparent',
                    lineHeight: 1.35,
                  }}
                >
                  <span className="line-clamp-2 break-words">{h.text}</span>
                </button>
                {isOwner && onAskHeading && (
                  <button
                    type="button"
                    onClick={() => onAskHeading(h.index)}
                    aria-label={`Nachfragen zu „${h.text}“`}
                    title="Nachfragen zu diesem Abschnitt"
                    className="opacity-60 hover:opacity-100 flex-shrink-0 p-1 rounded-md transition-opacity"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Sparkles size={13} />
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      </nav>

      {glossaryCount > 0 && onOpenGlossaryList && (
        <button
          type="button"
          onClick={onOpenGlossaryList}
          className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs transition-colors"
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            color: 'var(--ink)',
          }}
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <BookMarked size={13} style={{ color: 'var(--glossary-underline)' }} />
            Griechisch-Glossar
          </span>
          <span className="tabular-nums" style={{ color: 'var(--muted)' }}>
            {glossaryCount}
          </span>
        </button>
      )}

      {meta?.personalAnchors && meta.personalAnchors.length > 0 && (
        <section className="pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <h3
            className="flex items-center gap-1.5 text-[10px] tracking-widest uppercase mb-2 px-1"
            style={{ color: 'var(--muted)' }}
          >
            <Anchor size={11} />
            Persönliche Anker
          </h3>
          <ul className="flex flex-col gap-1.5">
            {meta.personalAnchors.map((anchor, i) => (
              <li
                key={i}
                className="text-xs px-2.5 py-1.5 rounded-lg leading-snug"
                style={{ background: 'var(--bg)', color: 'var(--ink)' }}
              >
                {anchor}
              </li>
            ))}
          </ul>
        </section>
      )}

      {meta?.corpusScope && meta.corpusScope.length > 0 && (
        <section className="pt-3" style={{ borderTop: '1px solid var(--border)' }}>
          <h3
            className="text-[10px] tracking-widest uppercase mb-2 px-1"
            style={{ color: 'var(--muted)' }}
          >
            Corpus-Umfang
          </h3>
          <ul className="flex flex-col gap-1">
            {meta.corpusScope.map((scope, i) => (
              <li
                key={i}
                className="text-[11px] px-1 leading-snug"
                style={{ color: 'var(--muted)' }}
              >
                · {scope}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/**
 * Automatic Table of Contents (H2/H3 + Scroll-Spy) + Dossier metadata view.
 *
 * - Wide screens (>= 1200px): calm, collapsible fixed left sidebar sitting in
 *   the margin outside the centered `max-w-2xl` reading column.
 * - Mobile / narrow / collapsed: native `<dialog>` navigation drawer with
 *   `showModal()`, backdrop click, Escape handling, and focus return.
 */
export default function DossierToc({
  headings,
  activeIndex,
  meta,
  glossaryCount,
  sidebarCollapsed,
  onToggleSidebar,
  drawerOpen,
  onCloseDrawer,
  onSelectHeading,
  onOpenGlossaryList,
  isOwner,
  onAskHeading,
}: DossierTocProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (drawerOpen) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [drawerOpen])

  if (headings.length < 2) return null

  return (
    <>
      {/* Desktop sidebar (CSS hides below 1200px) */}
      <aside className="dossier-toc-sidebar no-print" aria-label="Kapitel-Navigation">
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label="Inhaltsverzeichnis einblenden"
            title="Inhaltsverzeichnis einblenden"
            className="self-start inline-flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-xl transition-colors"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              color: 'var(--ink)',
              boxShadow: '0 2px 10px rgba(0,0,0,0.06)',
            }}
          >
            <PanelLeftOpen size={15} style={{ color: 'var(--accent)' }} />
            <span>Inhalt</span>
          </button>
        ) : (
          <div
            className="rounded-2xl flex flex-col min-h-0 max-h-full overflow-hidden"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              boxShadow: '0 2px 14px rgba(0,0,0,0.05)',
            }}
          >
            <div
              className="flex items-center justify-between gap-2 px-3.5 py-2.5 flex-shrink-0"
              style={{ borderBottom: '1px solid var(--border)' }}
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase" style={{ color: 'var(--muted)' }}>
                <ListTree size={14} style={{ color: 'var(--accent)' }} />
                Inhalt
              </span>
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label="Inhaltsverzeichnis einklappen"
                title="Einklappen"
                className="p-1 rounded-lg"
                style={{ color: 'var(--muted)' }}
              >
                <PanelLeftClose size={15} />
              </button>
            </div>
            <TocContent
              headings={headings}
              activeIndex={activeIndex}
              meta={meta}
              glossaryCount={glossaryCount}
              onSelectHeading={onSelectHeading}
              onOpenGlossaryList={onOpenGlossaryList}
              isOwner={isOwner}
              onAskHeading={onAskHeading}
            />
          </div>
        )}
      </aside>

      {/* Mobile / narrow / collapsed TOC drawer (native modal <dialog>) */}
      <dialog
        ref={dialogRef}
        className="dossier-toc-dialog no-print"
        aria-label="Inhaltsverzeichnis"
        onCancel={e => {
          e.preventDefault()
          onCloseDrawer()
        }}
        onClick={e => {
          if (e.target === dialogRef.current) onCloseDrawer()
        }}
      >
        <div className="dossier-toc-sheet" onClick={e => e.stopPropagation()}>
          <div
            className="flex items-center justify-between gap-2 px-4 py-3 flex-shrink-0"
            style={{ borderBottom: '1px solid var(--border)' }}
          >
            <span className="inline-flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              <ListTree size={16} style={{ color: 'var(--accent)' }} />
              Inhaltsverzeichnis
            </span>
            <button
              type="button"
              autoFocus
              onClick={onCloseDrawer}
              aria-label="Inhaltsverzeichnis schließen"
              className="p-1.5 rounded-lg"
              style={{ color: 'var(--muted)' }}
            >
              <X size={18} />
            </button>
          </div>
          <TocContent
            headings={headings}
            activeIndex={activeIndex}
            meta={meta}
            glossaryCount={glossaryCount}
            onSelectHeading={idx => {
              onCloseDrawer()
              onSelectHeading(idx)
            }}
            onOpenGlossaryList={
              onOpenGlossaryList
                ? () => {
                    onCloseDrawer()
                    onOpenGlossaryList()
                  }
                : undefined
            }
            isOwner={isOwner}
            onAskHeading={
              onAskHeading
                ? idx => {
                    onCloseDrawer()
                    onAskHeading(idx)
                  }
                : undefined
            }
          />
        </div>
      </dialog>
    </>
  )
}
