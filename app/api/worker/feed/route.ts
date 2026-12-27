import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwnerOrWorker } from '@/lib/workerAuth'
import { fallbackTitle } from '@/lib/content'
import { parseDossierMeta } from '@/lib/dossierMeta'
import { serializeInboxItem } from '@/lib/inbox'

/**
 * GET /api/worker/feed?since=<iso>&limit=25 — Pull-principle feed for the
 * local MacBook Max "Fäden-Weber" worker (`scripts/faeden-weber.ts`).
 *
 * Strictly owner-or-worker authenticated (`SESSION_SECRET` cookie or
 * `Authorization: Bearer <WORKER_API_TOKEN>`). Returns:
 *   - `queuedItems`: raw transcripts / voice memos waiting for local distillation
 *   - `recentNuggets`: concise summaries of recently created/updated nuggets
 *   - `concepts`: existing concept nodes (id + labels + description) so the
 *     worker can propose real cross-links without inventing duplicates.
 */
export async function GET(req: NextRequest) {
  if (!(await isOwnerOrWorker(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const sinceRaw = req.nextUrl.searchParams.get('since')?.trim()
  const sinceDate = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? new Date(sinceRaw) : undefined
  const limitRaw = Number(req.nextUrl.searchParams.get('limit') ?? '20')
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, Math.trunc(limitRaw))) : 20

  const [queuedRows, nuggetRows, conceptRows] = await Promise.all([
    prisma.inboxItem.findMany({
      where: { status: 'queued' },
      orderBy: { createdAt: 'asc' },
      take: 20,
    }),
    prisma.nugget.findMany({
      where: sinceDate ? { updatedAt: { gte: sinceDate } } : undefined,
      orderBy: { updatedAt: 'desc' },
      take: limit,
      select: {
        id: true,
        title: true,
        tags: true,
        dossierMeta: true,
        contentPlain: true,
        contentHtml: true,
        updatedAt: true,
        domain: { select: { slug: true, name: true } },
        concepts: { select: { conceptId: true, note: true } },
      },
    }),
    prisma.concept.findMany({
      include: { labels: true },
      take: 200,
    }),
  ])

  const recentNuggets = nuggetRows.map(n => {
    const meta = parseDossierMeta(n.dossierMeta)
    let tags: string[] = []
    try {
      const parsed = JSON.parse(n.tags || '[]')
      if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
    } catch { /* ignore */ }
    return {
      id: n.id,
      title: n.title || fallbackTitle(n.contentHtml),
      domainSlug: n.domain?.slug ?? null,
      tags,
      personalAnchors: meta?.personalAnchors ?? [],
      excerpt: n.contentPlain.slice(0, 1400),
      linkedConceptIds: n.concepts.map(c => c.conceptId),
      updatedAt: n.updatedAt.toISOString(),
    }
  })

  const concepts = conceptRows.map(c => ({
    id: c.id,
    primaryLabel:
      c.labels.find(l => l.language === 'de')?.term ??
      c.labels.find(l => l.language === 'en')?.term ??
      c.labels[0]?.term ??
      '',
    labels: c.labels.map(l => ({ language: l.language, term: l.term })),
    description: c.description,
  }))

  return NextResponse.json({
    queuedItems: queuedRows.map(serializeInboxItem),
    recentNuggets,
    concepts,
  })
}
