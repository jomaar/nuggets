/**
 * Per-device reading theme (Kindle-style: white / sepia / dark). The value is
 * stored in localStorage and applied as `data-theme` on <html>, which switches
 * the CSS-variable palettes in globals.css for the WHOLE app — leaving a nugget
 * at night must not flash a white list page.
 *
 * Client-only and best-effort, like lib/nuggetFontSize.ts. The flash-free
 * initial apply happens in an inline boot script in layout.tsx, generated here
 * (`readingThemeBootScript`) so key and colours have a single source of truth.
 */

export type ReadingTheme = 'light' | 'sepia' | 'dark'

/** One selectable theme, including the colours its preview button wears. */
export interface ReadingThemeOption {
  name: ReadingTheme
  label: string
  /** Page background: preview fill. Mirrors --surface / --bg in globals.css. */
  background: string
  /** Text colour of the preview. Mirrors --ink in globals.css. */
  ink: string
  /** Browser/status-bar colour (<meta name="theme-color">). */
  themeColor: string
}

export const READING_THEMES: ReadingThemeOption[] = [
  { name: 'light', label: 'Weiß',   background: '#FFFFFF', ink: '#1C1C1E', themeColor: '#FFFFFF' },
  { name: 'sepia', label: 'Sepia',  background: '#F4ECD8', ink: '#4A3728', themeColor: '#F4ECD8' },
  { name: 'dark',  label: 'Dunkel', background: '#1A1816', ink: '#CFC8BD', themeColor: '#1A1816' },
]

export const DEFAULT_READING_THEME: ReadingTheme = 'light'

/** localStorage key holding the chosen theme name. */
const STORAGE_KEY = 'nugget-reading-theme'

/** The option for a stored value; anything unknown resolves to the default. */
function resolveOption(value: string | null): ReadingThemeOption {
  return READING_THEMES.find(option => option.name === value) ?? READING_THEMES[0]
}

/** The stored theme, or the default when unset/invalid. */
export function getReadingTheme(): ReadingTheme {
  if (typeof window === 'undefined') return DEFAULT_READING_THEME
  try {
    return resolveOption(window.localStorage.getItem(STORAGE_KEY)).name
  } catch {
    return DEFAULT_READING_THEME
  }
}

/** Persist a theme and apply it to the document immediately. */
export function setReadingTheme(theme: ReadingTheme): void {
  if (typeof window === 'undefined') return
  document.documentElement.dataset.theme = theme
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolveOption(theme).themeColor)
  try {
    window.localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    /* best-effort */
  }
}

/**
 * Inline script for <head>: applies the stored theme before first paint. It
 * also CREATES the theme-color meta tag — a server-rendered one would be white
 * until hydration, and React would own (and could reset) its value.
 */
export function readingThemeBootScript(): string {
  const colors = Object.fromEntries(READING_THEMES.map(o => [o.name, o.themeColor]))
  return (
    `(function(){var c=${JSON.stringify(colors)},t=null;` +
    `try{t=localStorage.getItem('${STORAGE_KEY}')}catch(e){}` +
    `if(!Object.prototype.hasOwnProperty.call(c,t))t='${DEFAULT_READING_THEME}';` +
    `document.documentElement.dataset.theme=t;` +
    `var m=document.createElement('meta');m.name='theme-color';m.content=c[t];document.head.appendChild(m)})()`
  )
}
