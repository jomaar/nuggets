import { NextRequest, NextResponse } from 'next/server'
import { runHybridSearch } from '@/lib/hybridSearch'

/**
 * GET /api/search?q=…&limit=… — Hybrid knowledge search (`Cmd+K`).
 *
 * Public read endpoint (matching /api/nearby, /api/marks, /api/concepts):
 * combines local KnowledgeUnit semantic embeddings (when daemon is running)
 * with Bible reference lookup, concepts, personal anchors, annotations,
 * tags, and full-text nugget search. Zero paid LLM calls.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams
  const q = params.get('q')?.trim() ?? ''
  if (!q) {
    return NextResponse.json({ query: '', semanticUsed: false, results: [] })
  }

  const limitRaw = params.get('limit')
  const limit = limitRaw !== null && Number.isFinite(Number(limitRaw))
    ? Math.max(1, Math.min(40, Math.trunc(Number(limitRaw))))
    : 28

  const payload = await runHybridSearch(q, limit)
  return NextResponse.json(payload)
}
