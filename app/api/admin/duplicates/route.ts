import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { computeDuplicateClusters } from '@/lib/duplicates'

export const dynamic = 'force-dynamic'

/**
 * GET /api/admin/duplicates?threshold=0.72 — Owner-only zero-LLM scan for
 * near-duplicate and overlapping nuggets across the database.
 */
export async function GET(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const thresholdRaw = Number(req.nextUrl.searchParams.get('threshold') ?? '0.72')
  const threshold = Number.isFinite(thresholdRaw)
    ? Math.max(0.5, Math.min(0.95, thresholdRaw))
    : 0.72

  const rows = await prisma.nugget.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      title: true,
      contentHtml: true,
      contentPlain: true,
      tags: true,
      sourceUrl: true,
      sourceLabel: true,
      aiChatUrl: true,
      dossierMeta: true,
      domainId: true,
      domain: { select: { id: true, name: true, slug: true, icon: true, color: true } },
      createdAt: true,
      updatedAt: true,
      _count: {
        select: {
          bookmarks: true,
          annotations: true,
          concepts: true,
          shortLinks: true,
        },
      },
    },
    take: 500,
  })

  const result = await computeDuplicateClusters(
    rows.map(({ _count, ...r }) => ({
      ...r,
      bookmarksCount: _count.bookmarks,
      annotationsCount: _count.annotations,
      conceptsCount: _count.concepts,
      shortLinksCount: _count.shortLinks,
    })),
    { threshold },
  )

  return NextResponse.json(result)
}
