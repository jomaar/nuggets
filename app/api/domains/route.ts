import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'

/** GET /api/domains — all domains in display order, including nugget counts */
export async function GET() {
  const domains = await prisma.domain.findMany({
    select: {
      id: true,
      name: true,
      slug: true,
      icon: true,
      color: true,
      _count: { select: { nuggets: true } },
    },
    orderBy: { name: 'asc' },
  })
  return NextResponse.json(
    domains.map(({ _count, ...d }) => ({
      ...d,
      nuggetCount: _count.nuggets,
    })),
  )
}
