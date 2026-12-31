'use client'
import { useEffect } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Bookmark, Plus, List, Network, Tags, type LucideIcon } from 'lucide-react'

const links: { href: string; label: string; Icon: LucideIcon }[] = [
  { href: '/',         label: 'Lesezeichen', Icon: Bookmark },
  { href: '/add',      label: 'Neu',      Icon: Plus },
  { href: '/all',      label: 'Alle',     Icon: List },
  { href: '/concepts', label: 'Konzepte', Icon: Tags },
  { href: '/graph',    label: 'Netz',     Icon: Network },
]

function isEditableFocused(): boolean {
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export default function BottomNav() {
  const path = usePathname()

  // iOS WebKit / Standalone PWA guard: after closing the virtual keyboard or
  // navigating away from a form page (/add), WebKit can leave
  // `visualViewport.offsetTop` non-zero, causing `position: fixed; bottom: 0`
  // bars to float mid-screen or scroll with the document. Nudging scrollTo
  // to the current scroll offset (no visual jump) forces WebKit to re-sync
  // the visual and layout viewports.
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return

    let timer = 0
    const resyncIfStuck = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (isEditableFocused()) return
        if (Math.abs(vv.offsetTop) > 1) {
          window.scrollTo(window.scrollX, window.scrollY)
        }
      }, 120)
    }

    resyncIfStuck()
    vv.addEventListener('resize', resyncIfStuck)
    window.addEventListener('focusout', resyncIfStuck)
    return () => {
      window.clearTimeout(timer)
      vv.removeEventListener('resize', resyncIfStuck)
      window.removeEventListener('focusout', resyncIfStuck)
    }
  }, [path])

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 flex justify-around items-center px-4 pt-1 z-50"
      style={{
        background: 'var(--surface)',
        borderTop: '1px solid var(--border)',
        boxShadow: '0 -1px 8px rgba(0,0,0,0.04)',
        // Promote to its own compositor layer so iOS WebKit does not paint the
        // bar into the scrolling document layer.
        transform: 'translate3d(0, 0, 0)',
        // Keep the home-indicator inset itself (taps there trigger the iOS
        // home gesture) but trim the extra padding to a minimum.
        paddingBottom: 'calc(0.25rem + env(safe-area-inset-bottom))',
      }}
    >
      {links.map(({ href, label, Icon }) => {
        const active = path === href
        return (
          <Link
            key={href}
            href={href}
            className="flex flex-col items-center gap-0.5 min-w-[60px] transition-colors"
            style={{ color: active ? 'var(--accent)' : 'var(--muted)' }}
          >
            <Icon size={22} strokeWidth={active ? 2.25 : 1.75} />
            <span className="text-[10px] tracking-wide">{label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
