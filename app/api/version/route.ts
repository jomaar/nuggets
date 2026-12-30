import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/**
 * GET /api/version — lightweight, zero-DB public endpoint returning the live
 * server build version (identical to the footer string in `app/layout.tsx`).
 *
 * Powers `components/DeployToast.tsx` so an already-open tab or iOS PWA notices
 * immediately when a fresh Netcup deployment has gone live without requiring
 * the user to scroll to the footer of `/all`.
 */
export function GET() {
  const version = process.env.NEXT_PUBLIC_BUILD_VERSION ?? 'dev'
  return NextResponse.json(
    { version },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    },
  )
}
