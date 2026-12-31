import type { Metadata, Viewport } from 'next'
import { DM_Sans, Gentium_Plus } from 'next/font/google'
import BottomNav from '@/components/BottomNav'
import TabBar from '@/components/TabBar'
import QuickSearchModal from '@/components/QuickSearchModal'
import KnowledgeCompass from '@/components/KnowledgeCompass'
import DeployToast from '@/components/DeployToast'
import AiUsageToast from '@/components/AiUsageToast'
import { OwnerProvider } from '@/components/OwnerContext'
import { TabsProvider } from '@/components/TabsContext'
import { isOwner } from '@/lib/auth'
import { readingThemeBootScript } from '@/lib/readingTheme'
import './globals.css'

const dmSans = DM_Sans({
  subsets: ['latin'],
  // 600 for headings, 700 for <strong> in nugget content — without these cuts
  // the browser can only synthesize a fake bold from the 500 weight, which is
  // what made emphasised text look barely different from the body.
  weight: ['300', '400', '500', '600', '700'],
  variable: '--font-dm-sans',
  display: 'swap',
})

// Polytonic Greek & Greek Extended typeface (unicode-range scoped by Next.js
// to Greek glyphs only, so Latin/German prose remains in DM Sans while Greek
// breathing marks, accents and iota subscripts render crisply).
const gentiumPlus = Gentium_Plus({
  subsets: ['greek', 'greek-ext'],
  weight: ['400', '700'],
  style: ['normal', 'italic'],
  variable: '--font-greek',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Nuggets',
  description: 'Deine Wissens-Nuggets – immer zur rechten Zeit',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Nuggets',
  },
}

// No themeColor here: the reading-theme boot script owns that meta tag.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Lock pinch-zoom: accidental zoom gestures kept breaking the layout.
  // Font size is adjusted via iOS system text-size settings instead.
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
}

const buildVersion = process.env.NEXT_PUBLIC_BUILD_VERSION ?? 'dev'

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Owner status is read once here from the session cookie and shared via context,
  // so individual pages no longer each fetch /api/auth/me on mount.
  const owner = await isOwner()
  return (
    // suppressHydrationWarning: the boot scripts below set attributes on <html>.
    <html lang="de" className={`${dmSans.variable} ${gentiumPlus.variable}`} suppressHydrationWarning>
      <head>
        <link rel="apple-touch-icon" href="/icon-192.png" />
        {/* CSS Custom Highlight API rules for in-nugget search. Kept inline
            (not in globals.css) because the Tailwind v4 / Lightning CSS build
            optimizer rejects the ::highlight() functional pseudo-element. The
            referenced CSS vars are defined globally on :root in globals.css. */}
        <style
          dangerouslySetInnerHTML={{
            __html: `
::highlight(search-all) { background: var(--hl-yellow); color: var(--ink); }
::highlight(search-current) { background: var(--accent); color: #fff; }
::highlight(annotation) { background: color-mix(in srgb, var(--accent) 12%, transparent); text-decoration: underline dotted var(--accent); text-decoration-thickness: 2px; text-underline-offset: 0.2em; }
::highlight(annotation-active) { background: color-mix(in srgb, var(--accent) 26%, transparent); }
/* Spinnennetz Stufe 2 — the passage a "Naheliegendes" search was triggered
   from, persistently marked so returning to Haupt (or a Peek-Tab) shows
   exactly what's currently being referenced. Deliberately teal + wavy: none
   of the 6 mark/underline palette colours (lib/marking.ts) are teal, and
   "wavy" is visually distinct from both the dotted comment underline and any
   solid colour underline the owner applied themselves — this must never be
   mistaken for a real markierung. */
::highlight(nearby-source) { background: color-mix(in srgb, #0d9488 14%, transparent); text-decoration: underline wavy #0d9488; text-decoration-thickness: 2px; text-underline-offset: 0.22em; }
/* Dossier glossary overlay — non-destructive underline on Greek/Hebrew terms
   and transliterations matched against the dossier's glossary table or el/he
   ConceptLabels. Quiet at rest (no wash), soft tint when hovered/tapped. */
::highlight(glossary) { text-decoration: underline dotted var(--glossary-underline); text-decoration-thickness: 1.5px; text-underline-offset: 0.22em; }
::highlight(glossary-active) { background: var(--glossary-active-bg); text-decoration: underline solid var(--glossary-underline); text-decoration-thickness: 2px; text-underline-offset: 0.22em; }
/* Phase B non-destructive inline reading overlays: Bible references (indigo/blue
   subtle underline) and first-mention Concept links (calm dashed purple underline).
   Distinct from comments (accent wash + dotted), glossary (bronze dotted), and
   reader marks (solid thick underlines / pastel highlights). */
::highlight(bible-ref) { text-decoration: underline solid var(--bible-ref-underline); text-decoration-thickness: 1.5px; text-underline-offset: 0.22em; }
::highlight(bible-ref-active) { background: var(--bible-ref-active-bg); text-decoration: underline solid var(--bible-ref-underline); text-decoration-thickness: 2px; text-underline-offset: 0.22em; }
::highlight(concept-link) { text-decoration: underline dashed var(--concept-link-underline); text-decoration-thickness: 1.25px; text-underline-offset: 0.22em; }
::highlight(concept-link-active) { background: var(--concept-link-active-bg); text-decoration: underline solid var(--concept-link-underline); text-decoration-thickness: 1.75px; text-underline-offset: 0.22em; }
/* Brief non-destructive orientation flash after jumping to a Bible verse in
   pure flow-text mode (clears automatically after ~2s, zero DOM mutation). */
::highlight(verse-jump) { background: var(--hl-yellow); color: var(--ink); }
`,
          }}
        />
        {/* Apply the saved nugget reading font size before first paint, so the
            text never flashes at the default size first. Mirrors the key/clamp
            in lib/nuggetFontSize.ts. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=parseInt(localStorage.getItem('nugget-font-size'),10);if(s>=13&&s<=24)document.documentElement.style.setProperty('--nugget-font-size',s+'px')}catch(e){}`,
          }}
        />
        {/* Apply the saved reading theme before first paint, so a dark reader
            never gets a white flash. */}
        <script dangerouslySetInnerHTML={{ __html: readingThemeBootScript() }} />
        {/* Flag an iPad running us as a standalone (windowed) web app, so the
            sticky bars can keep their top-left controls out from under the
            iPadOS window-control pill (.win-controls-inset in globals.css).
            iPadOS reports itself as a Mac, so touch points are what tells the
            two apart — a real Mac has none, and neither has window controls
            painted over web content. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var ua=navigator.userAgent||'',p=navigator.platform||'';if((navigator.maxTouchPoints||0)>1&&(/iPad/.test(ua)||/Mac/.test(p))&&(matchMedia('(display-mode: standalone)').matches||navigator.standalone))document.documentElement.classList.add('win-controls')}catch(e){}`,
          }}
        />
      </head>
      <body>
        <OwnerProvider initialIsOwner={owner}>
          <TabsProvider>
            <QuickSearchModal />
            <KnowledgeCompass />
            <DeployToast currentVersion={buildVersion} />
            <AiUsageToast />
            <BottomNav />
            <div className="app-content-shell">
              <div className="max-w-2xl mx-auto px-4 pb-24">
                <TabBar />
                {children}
                <p className="no-print text-center pb-1" style={{ fontSize: '10px', color: 'var(--muted)' }}>
                  {buildVersion}
                </p>
                <p className="no-print text-center pb-4 flex justify-center gap-4" style={{ fontSize: '10px' }}>
                  <a href="/impressum" style={{ color: 'var(--muted)' }}>Impressum</a>
                  <a href="/datenschutz" style={{ color: 'var(--muted)' }}>Datenschutz</a>
                </p>
              </div>
            </div>
          </TabsProvider>
        </OwnerProvider>
      </body>
    </html>
  )
}
