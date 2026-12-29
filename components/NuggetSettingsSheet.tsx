'use client'

import { useId, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import {
  X, Type, Hash, MessageSquare, BookMarked, BookOpen, Tags,
  RotateCcw, Printer, ChevronRight,
} from 'lucide-react'
import ToggleSwitch from '@/components/ToggleSwitch'
import ReadingThemePicker from '@/components/ReadingThemePicker'
import SpeechPlayer from '@/components/SpeechPlayer'
import HoldToDeleteButton from '@/components/HoldToDeleteButton'
import { useModalDialog } from '@/components/useModalDialog'
import type { SpeechControls } from '@/components/useSpeech'
import { MIN_FONT_SIZE, MAX_FONT_SIZE, DEFAULT_FONT_SIZE, FONT_SIZE_STEP } from '@/lib/nuggetFontSize'

interface NuggetSettingsSheetProps {
  open: boolean
  onClose: () => void
  nuggetId: string
  isOwner: boolean
  pureText: boolean
  onTogglePureText: () => void
  hasVerses: boolean
  showVerses: boolean
  onToggleVerses: () => void
  annotationCount: number
  showAnnotationMarks: boolean
  onToggleAnnotationMarks: () => void
  glossaryCount: number
  showGlossary: boolean
  onToggleGlossary: () => void
  onOpenGlossaryModal: () => void
  bibleRefCount: number
  showBibleRefs: boolean
  onToggleBibleRefs: () => void
  conceptLinkCount: number
  showConceptLinks: boolean
  onToggleConceptLinks: () => void
  fontSize: number
  onChangeFontSize: (delta: number) => void
  onResetFontSize: () => void
  speech: SpeechControls
  onDelete: () => void
}

function SettingsToggleTile({ icon, label, checked, onChange, disabled }: {
  icon: ReactNode
  label: string
  checked: boolean
  onChange: () => void
  disabled?: boolean
}) {
  return (
    <div className="nugget-settings-tile" data-disabled={disabled}>
      <span style={{ color: 'var(--muted)' }}>{icon}</span>
      <span className="text-xs" style={{ color: 'var(--ink)' }}>{label}</span>
      <span style={{ marginLeft: 'auto' }}>
        <ToggleSwitch checked={checked} onChange={onChange} disabled={disabled} label={label} />
      </span>
    </div>
  )
}

/**
 * Single-view "Einstellungen & Aktionen" bottom sheet (native modal `<dialog>`).
 *
 * Replaces the old inline expansion inside the sticky bar, which grew past
 * 400 px on mobile once Themes, Vorlesen, and ChatBrain overlays landed and
 * pushed the reading text out of view. Groups controls into three clear zones:
 *   1. Leseschichten — what is visible in THIS nugget (Nur Text + overlays + Glossar modal)
 *   2. Darstellung — per-device typography & reading theme (Schrift + Weiß/Sepia/Dunkel)
 *   3. Aktionen — document actions (Vorlesen, Als PDF, Löschen)
 */
export default function NuggetSettingsSheet({
  open,
  onClose,
  nuggetId,
  isOwner,
  pureText,
  onTogglePureText,
  hasVerses,
  showVerses,
  onToggleVerses,
  annotationCount,
  showAnnotationMarks,
  onToggleAnnotationMarks,
  glossaryCount,
  showGlossary,
  onToggleGlossary,
  onOpenGlossaryModal,
  bibleRefCount,
  showBibleRefs,
  onToggleBibleRefs,
  conceptLinkCount,
  showConceptLinks,
  onToggleConceptLinks,
  fontSize,
  onChangeFontSize,
  onResetFontSize,
  speech,
  onDelete,
}: NuggetSettingsSheetProps) {
  const titleId = useId()
  const surfaceRef = useRef<HTMLDivElement>(null)
  const dialogRef = useModalDialog(open, onClose, surfaceRef)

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
          <h1 id={titleId} className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            Einstellungen &amp; Aktionen
          </h1>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            aria-label="Einstellungen schließen"
            className="flex items-center justify-center p-1.5 rounded-lg"
            style={{ color: 'var(--muted)' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="nugget-sheet-body flex flex-col gap-5 px-4 py-4">
          {/* Group 1: Leseschichten */}
          <section className="flex flex-col gap-2.5">
            <h2 className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
              Leseschichten
            </h2>
            <div className="nugget-settings-grid">
              <SettingsToggleTile
                icon={<Type size={15} />}
                label="Nur Text"
                checked={pureText}
                onChange={onTogglePureText}
              />
              {hasVerses && (
                <SettingsToggleTile
                  icon={<Hash size={15} />}
                  label="Versangaben"
                  checked={showVerses}
                  disabled={pureText}
                  onChange={onToggleVerses}
                />
              )}
              {annotationCount > 0 && (
                <SettingsToggleTile
                  icon={<MessageSquare size={15} />}
                  label="Kommentarstellen"
                  checked={showAnnotationMarks}
                  disabled={pureText}
                  onChange={onToggleAnnotationMarks}
                />
              )}
              {glossaryCount > 0 && (
                <SettingsToggleTile
                  icon={<BookMarked size={15} />}
                  label="Glossar"
                  checked={showGlossary}
                  disabled={pureText}
                  onChange={onToggleGlossary}
                />
              )}
              {bibleRefCount > 0 && (
                <SettingsToggleTile
                  icon={<BookOpen size={15} />}
                  label="Bibelstellen"
                  checked={showBibleRefs}
                  disabled={pureText}
                  onChange={onToggleBibleRefs}
                />
              )}
              {conceptLinkCount > 0 && (
                <SettingsToggleTile
                  icon={<Tags size={15} />}
                  label="Konzept-Links"
                  checked={showConceptLinks}
                  disabled={pureText}
                  onChange={onToggleConceptLinks}
                />
              )}
            </div>

            {glossaryCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onOpenGlossaryModal()
                }}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs transition-colors"
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  color: 'var(--ink)',
                }}
              >
                <span className="inline-flex items-center gap-2 font-medium">
                  <BookMarked size={14} style={{ color: 'var(--glossary-underline)' }} />
                  Griechisch-Glossar durchsuchen
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums" style={{ color: 'var(--muted)' }}>
                  {glossaryCount}
                  <ChevronRight size={14} />
                </span>
              </button>
            )}
          </section>

          {/* Group 2: Darstellung */}
          <section className="flex flex-col gap-3 pt-4" style={{ borderTop: '1px solid var(--border)' }}>
            <h2 className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
              Darstellung
            </h2>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs" style={{ color: 'var(--ink)' }}>Schriftgröße</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onChangeFontSize(-FONT_SIZE_STEP)}
                  disabled={fontSize <= MIN_FONT_SIZE}
                  aria-label="Schrift verkleinern"
                  className="flex items-center justify-center w-8 h-8 rounded-lg disabled:opacity-40"
                  style={{ color: 'var(--ink)', border: '1px solid var(--border)', fontSize: '12px' }}
                >
                  A
                </button>
                <span className="text-xs tabular-nums w-10 text-center" style={{ color: 'var(--ink)' }}>
                  {fontSize} px
                </span>
                <button
                  type="button"
                  onClick={() => onChangeFontSize(FONT_SIZE_STEP)}
                  disabled={fontSize >= MAX_FONT_SIZE}
                  aria-label="Schrift vergrößern"
                  className="flex items-center justify-center w-8 h-8 rounded-lg disabled:opacity-40"
                  style={{ color: 'var(--ink)', border: '1px solid var(--border)', fontSize: '17px' }}
                >
                  A
                </button>
                <button
                  type="button"
                  onClick={onResetFontSize}
                  disabled={fontSize === DEFAULT_FONT_SIZE}
                  aria-label="Schriftgröße zurücksetzen"
                  className="flex items-center justify-center w-8 h-8 rounded-lg disabled:opacity-40"
                  style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
                >
                  <RotateCcw size={14} />
                </button>
              </div>
            </div>
            <ReadingThemePicker />
          </section>

          {/* Group 3: Aktionen */}
          <section className="flex flex-col gap-2.5 pt-4" style={{ borderTop: '1px solid var(--border)' }}>
            <h2 className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'var(--muted)' }}>
              Aktionen
            </h2>
            <div className="flex items-center gap-2 flex-wrap">
              <SpeechPlayer {...speech} />
              <Link
                href={`/nugget/${nuggetId}/print`}
                onClick={onClose}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
              >
                <Printer size={14} />
                Als PDF
              </Link>
              {isOwner && (
                <HoldToDeleteButton
                  onConfirm={() => {
                    onClose()
                    onDelete()
                  }}
                  label="Löschen"
                  className="ml-auto"
                />
              )}
            </div>
          </section>
        </div>
      </div>
    </dialog>
  )
}
