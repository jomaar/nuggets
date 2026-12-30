'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { RefreshCw, Sparkles, X } from 'lucide-react'

const SEEN_STORAGE_KEY = 'nuggets-seen-build-version'
const POLL_INTERVAL_MS = 45_000
const LOADED_AUTO_HIDE_MS = 8_000

type ToastNotice =
  | { kind: 'loaded'; version: string }
  | { kind: 'available'; version: string }

interface AriaNotifyDocument extends Document {
  ariaNotify?: (message: string, options?: { priority?: 'normal' | 'high' }) => void
}

/**
 * One-time deployment notification toast ("Neues Deployment geladen" /
 * "Neues Deployment live · Neu laden").
 *
 * Handles both real-world flows without ever nagging twice for the same build:
 * 1. Fresh load after a deploy: compares `currentVersion` against the last
 *    seen version in `localStorage` and shows a calm one-time confirmation.
 * 2. Already-open tab / iOS PWA while a deploy finishes: checks `/api/version`
 *    on tab focus (`visibilitychange`) and every 45 s while visible; pops up
 *    with a 1-tap "Neu laden" button as soon as the server serves a newer build.
 *
 * Uses native `popover="manual"` (top layer, no light-dismiss) with safe
 * fallback positioning, suppresses display while a modal `<dialog>` is open,
 * and announces via `ariaNotify()` + an `aria-live="polite"` fallback region.
 */
export default function DeployToast({ currentVersion }: { currentVersion: string }) {
  const popoverId = useId()
  const popoverRef = useRef<HTMLDivElement>(null)
  const autoHideTimerRef = useRef<number>(0)
  const dismissedAvailableRef = useRef<string | null>(null)
  const [notice, setNotice] = useState<ToastNotice | null>(null)
  const [liveMessage, setLiveMessage] = useState('')

  const announce = useCallback((text: string) => {
    const doc = document as AriaNotifyDocument
    if (typeof doc.ariaNotify === 'function') {
      try {
        doc.ariaNotify(text, { priority: 'normal' })
        return
      } catch {
        /* fall back to live region */
      }
    }
    setLiveMessage(text)
  }, [])

  const hidePopover = useCallback(() => {
    clearTimeout(autoHideTimerRef.current)
    const el = popoverRef.current
    if (el && typeof el.hidePopover === 'function') {
      try {
        if (el.matches(':popover-open')) el.hidePopover()
      } catch {
        /* ignore if already closed */
      }
    }
    setNotice(null)
  }, [])

  const showNotice = useCallback(
    (next: ToastNotice) => {
      // Never pop up behind/over an open modal dialog
      if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) {
        return
      }
      setNotice(next)
      const msg =
        next.kind === 'available'
          ? `Neues Deployment verfügbar: ${next.version}. Aktionen verfügbar.`
          : `Neues Deployment geladen: ${next.version}.`
      announce(msg)
    },
    [announce],
  )

  // Sync the native `popover="manual"` top-layer state whenever `notice` changes
  useEffect(() => {
    const el = popoverRef.current
    if (!el) return
    clearTimeout(autoHideTimerRef.current)

    if (!notice) {
      if (typeof el.hidePopover === 'function') {
        try {
          if (el.matches(':popover-open')) el.hidePopover()
        } catch {
          /* ignore */
        }
      }
      return
    }

    if (typeof el.showPopover === 'function') {
      try {
        if (!el.matches(':popover-open')) el.showPopover()
      } catch {
        /* fallback CSS handles display when Popover API is unavailable */
      }
    }

    // "available" stays persistent until the user clicks Reload or Close.
    // "loaded" auto-hides gently after 8 s unless focus is inside the toast.
    if (notice.kind === 'loaded') {
      const scheduleHide = () => {
        autoHideTimerRef.current = window.setTimeout(() => {
          const active = document.activeElement
          if (el.contains(active)) {
            scheduleHide()
            return
          }
          hidePopover()
        }, LOADED_AUTO_HIDE_MS)
      }
      scheduleHide()
    }

    return () => clearTimeout(autoHideTimerRef.current)
  }, [notice, hidePopover])

  // Flow 1: Detect a newly loaded build once per version via localStorage
  useEffect(() => {
    if (!currentVersion || currentVersion === 'dev') return
    try {
      const prev = localStorage.getItem(SEEN_STORAGE_KEY)
      localStorage.setItem(SEEN_STORAGE_KEY, currentVersion)
      if (prev && prev !== currentVersion) {
        const raf = requestAnimationFrame(() => {
          showNotice({ kind: 'loaded', version: currentVersion })
        })
        return () => cancelAnimationFrame(raf)
      }
    } catch {
      /* ignore private-mode storage errors */
    }
  }, [currentVersion, showNotice])

  // Flow 2: Poll `/api/version` gently while visible (plus immediately on tab focus)
  useEffect(() => {
    if (!currentVersion || currentVersion === 'dev') return
    let cancelled = false

    const checkServerVersion = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const res = await fetch('/api/version', { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const data = (await res.json()) as { version?: unknown }
        const serverVersion = typeof data.version === 'string' ? data.version.trim() : ''
        if (
          !serverVersion ||
          serverVersion === 'dev' ||
          serverVersion === currentVersion ||
          dismissedAvailableRef.current === serverVersion
        ) {
          return
        }
        showNotice({ kind: 'available', version: serverVersion })
      } catch {
        /* offline / transient error — ignore quietly */
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkServerVersion()
    }

    const interval = window.setInterval(() => {
      void checkServerVersion()
    }, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [currentVersion, showNotice])

  const handleDismiss = () => {
    if (notice?.kind === 'available') {
      dismissedAvailableRef.current = notice.version
    }
    hidePopover()
  }

  const handleReload = () => {
    if (notice?.kind === 'available') {
      // Pre-record the incoming version so the page doesn't pop up a second
      // "loaded" toast immediately after the user intentionally clicked Reload.
      try {
        localStorage.setItem(SEEN_STORAGE_KEY, notice.version)
      } catch {
        /* ignore */
      }
    }
    window.location.reload()
  }

  return (
    <div role="region" aria-label="Deployment-Benachrichtigungen" className="no-print">
      {/* Persistent polite live-region fallback for browsers without ariaNotify() */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>

      <div
        id={popoverId}
        ref={popoverRef}
        popover="manual"
        className={`deploy-toast${notice ? ' is-visible' : ''}`}
      >
        {notice && (
          <div className="deploy-toast-inner">
            <span className="deploy-toast-icon" aria-hidden="true">
              <Sparkles size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold leading-tight" style={{ color: 'var(--ink)' }}>
                {notice.kind === 'available'
                  ? 'Neues Deployment ist live'
                  : 'Neues Deployment geladen'}
              </p>
              <p className="text-[11px] leading-snug mt-0.5 break-words" style={{ color: 'var(--muted)' }}>
                Stand: {notice.version}
              </p>
            </div>
            {notice.kind === 'available' && (
              <button
                type="button"
                onClick={handleReload}
                className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-lg flex-shrink-0 transition-transform active:scale-95"
                style={{ background: 'var(--accent)', color: '#fff' }}
              >
                <RefreshCw size={12} />
                <span>Neu laden</span>
              </button>
            )}
            <button
              type="button"
              popoverTarget={popoverId}
              popoverTargetAction="hide"
              onClick={handleDismiss}
              aria-label="Hinweis schließen"
              className="p-1 rounded-lg flex-shrink-0"
              style={{ color: 'var(--muted)' }}
            >
              <X size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
