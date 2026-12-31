import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { extractAndLinkConcepts } from '@/lib/concepts'
import { parseLocalModel, parseProviderChoice } from '@/lib/aiUsage'

// POST /api/nuggets/:id/analyze — run the concept analysis on demand (owner-only).
// Serves both the deferred "Sammelmodus" nugget (never analysed) and a later
// re-analysis after the text has grown.
//
// Contract:
// - Content is NEVER rewritten (no reviseContent) — a rewrite would orphan the
//   text-quote anchors of highlights, bookmarks and comments.
// - Only AI edges (source "ai") are replaced; hand-made links survive, and
//   lib/concepts.ts skips re-finding them.
// - Concepts are NOT swept before the call: the AI can re-match them, so they
//   keep their ids (and the insights anchored on them). Afterwards only the
//   concepts this nugget used to link AND that ended up edgeless are removed.
// - On failure the previous AI edges are restored, so a failed call never
//   leaves the nugget with fewer concepts than before.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { id: nuggetId } = await params

  const body = await req.json().catch(() => ({})) as { provider?: unknown; localModel?: unknown }
  const provider = parseProviderChoice(body?.provider)
  const localModel = parseLocalModel(body?.localModel)

  const nugget = await prisma.nugget.findUnique({
    where: { id: nuggetId },
    select: { contentMarkdown: true, contentPlain: true, domainId: true },
  })
  if (!nugget) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const text = nugget.contentMarkdown || nugget.contentPlain
  if (!text.trim()) return NextResponse.json({ error: 'Kein Text zum Analysieren.' }, { status: 400 })

  const previousAiEdges = await prisma.nuggetConcept.findMany({
    where: { nuggetId, source: 'ai' },
  })
  await prisma.nuggetConcept.deleteMany({ where: { nuggetId, source: 'ai' } })

  const extraction = await extractAndLinkConcepts(nuggetId, text, {
    domainId: nugget.domainId,
    reviseContent: false,
    provider,
    localModel,
  })

  if (!extraction.ok) {
    if (previousAiEdges.length > 0) await prisma.nuggetConcept.createMany({ data: previousAiEdges })
    return NextResponse.json({ error: extraction.error }, { status: 502 })
  }

  const dropped = previousAiEdges.map(edge => edge.conceptId)
  if (dropped.length > 0) {
    await prisma.concept.deleteMany({ where: { id: { in: dropped }, nuggets: { none: {} } } })
  }

  return NextResponse.json({
    ok: true,
    warning: 'warning' in extraction ? (extraction.warning ?? null) : null,
    aiUsage: 'aiUsage' in extraction ? (extraction.aiUsage ?? null) : null,
  })
}
