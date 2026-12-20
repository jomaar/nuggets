'use client'

import { useEffect, useState } from 'react'
import {
  DEFAULT_READING_THEME, READING_THEMES, getReadingTheme, setReadingTheme,
  type ReadingTheme,
} from '@/lib/readingTheme'

/**
 * Reading-theme choice (Weiß / Sepia / Dunkel) for the single view's settings
 * panel. Each button previews its theme in that theme's own colours, so it
 * deliberately uses literal values instead of the active palette's variables.
 */
export default function ReadingThemePicker() {
  const [theme, setTheme] = useState<ReadingTheme>(DEFAULT_READING_THEME)

  // localStorage is unavailable during SSR, so the stored value arrives on mount.
  useEffect(() => { setTheme(getReadingTheme()) }, [])

  /** Apply + persist the tapped theme and reflect it in the buttons. */
  const choose = (next: ReadingTheme) => {
    setReadingTheme(next)
    setTheme(next)
  }

  return (
    <div className="nugget-settings-fontrow">
      <span className="text-xs" style={{ color: 'var(--ink)' }}>Hintergrund</span>
      <div className="flex items-center gap-2">
        {READING_THEMES.map(option => {
          const active = option.name === theme
          return (
            <button
              key={option.name}
              onClick={() => choose(option.name)}
              aria-pressed={active}
              className="h-8 px-2.5 rounded-lg text-xs"
              style={{
                background: option.background,
                color: option.ink,
                border: '1px solid var(--border)',
                boxShadow: active ? '0 0 0 2px var(--accent)' : undefined,
              }}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
