import { NextResponse } from 'next/server'
import { isOwner } from '@/lib/auth'
import { getLlmStatus } from '@/lib/llm'

/**
 * GET /api/llm/status — owner-only diagnostic view of configured LLM backends
 * (LM Studio reachability + active model, Anthropic, Gemini, Worker token).
 * Never exposes keys, tokens, or private URLs.
 */
export async function GET() {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return NextResponse.json(await getLlmStatus())
}
