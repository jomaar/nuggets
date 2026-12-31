import { NextRequest, NextResponse } from 'next/server'
import { isOwner } from '@/lib/auth'
import { parseLocalModel, unloadLocalModel } from '@/lib/llm'

export const dynamic = 'force-dynamic'

/**
 * POST /api/llm/local/unload — owner-only endpoint to immediately unload a
 * loaded LM Studio model instance on the Mac over Tailscale (`POST /api/v1/models/unload`).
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

  const result = await unloadLocalModel(model)
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 502 })
  }

  return NextResponse.json(result)
}
