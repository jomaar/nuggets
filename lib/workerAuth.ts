import type { NextRequest } from 'next/server'
import { isOwner } from '@/lib/auth'

/**
 * Checks whether a request carries a valid worker Bearer token (`WORKER_API_TOKEN`).
 * Used exclusively by the narrow Mac "Fäden-Weber" pull/push routes
 * (`/api/inbox*`, `/api/worker/*`) so a launchd background script can sync over
 * Tailscale HTTPS without a browser session cookie.
 */
export function hasValidWorkerToken(req: NextRequest): boolean {
  const expected = process.env.WORKER_API_TOKEN?.trim()
  if (!expected) return false
  const authHeader = req.headers.get('authorization')?.trim() ?? ''
  if (!authHeader.toLowerCase().startsWith('bearer ')) return false
  const provided = authHeader.slice(7).trim()
  return provided.length > 0 && provided === expected
}

/**
 * Authorizes either the logged-in owner (session cookie) OR the configured
 * local Mac worker (`Authorization: Bearer <WORKER_API_TOKEN>`).
 */
export async function isOwnerOrWorker(req: NextRequest): Promise<boolean> {
  if (await isOwner()) return true
  return hasValidWorkerToken(req)
}
