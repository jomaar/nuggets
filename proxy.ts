import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const WRITE_METHODS = new Set(['POST', 'PATCH', 'DELETE'])

/** Returns true if the session cookie matches the SESSION_SECRET. */
function isAuthenticated(req: NextRequest): boolean {
  const secret = process.env.SESSION_SECRET
  if (!secret) return false
  return req.cookies.get('session')?.value === secret
}

/** Narrow Bearer-token auth for the local Mac "Fäden-Weber" worker on inbox/worker routes only. */
function isWorkerAuthorized(req: NextRequest, pathname: string): boolean {
  if (!pathname.startsWith('/api/inbox') && !pathname.startsWith('/api/worker')) {
    return false
  }
  const token = process.env.WORKER_API_TOKEN?.trim()
  if (!token) return false
  const header = req.headers.get('authorization')?.trim() ?? ''
  return header.toLowerCase().startsWith('bearer ') && header.slice(7).trim() === token
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl
  const auth = isAuthenticated(req)

  // Protect pages → redirect to login
  if (
    pathname.startsWith('/add') ||
    pathname.startsWith('/edit') ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/tools') ||
    pathname.startsWith('/brain')
  ) {
    if (!auth) {
      const loginUrl = new URL('/login', req.url)
      loginUrl.searchParams.set('from', pathname)
      return NextResponse.redirect(loginUrl)
    }
  }

  // Protect write API calls (except /api/auth/*)
  if (pathname.startsWith('/api/') && !pathname.startsWith('/api/auth')) {
    if (WRITE_METHODS.has(req.method) && !auth && !isWorkerAuthorized(req, pathname)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/add', '/edit/:path*', '/admin', '/admin/:path*', '/tools', '/brain', '/api/:path*'],
}
