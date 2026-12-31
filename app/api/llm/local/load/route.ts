import { NextRequest, NextResponse } from 'next/server'
import { isOwner } from '@/lib/auth'
import { loadLocalModel, parseLocalModel } from '@/lib/llm'

export const dynamic = 'force-dynamic'
export const maxDuration = 75

/**
 * POST /api/llm/local/load — owner-only endpoint to load a specific downloaded
 * LM Studio model on the remote Mac over Tailscale (`POST /api/v1/models/load`).
 * Never exposes private hostnames, IPs, or tokens.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { model?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  const model = parseLocalModel(body.model)
  if (!model) {
    return NextResponse.json({ error: 'Modellname fehlt.' }, { status: 400 })
  }

  const result = await loadLocalModel(model)
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 502 })
  }

  return NextResponse.json(result)
}
