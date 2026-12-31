import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { parseTagTaxonomy } from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'

/**
 * GET /api/tags/taxonomy — Public read returning the saved multi-dimensional
 * tag taxonomy so `/all` can group filter chips into clean dimensions
 * (e.g. "Art des Textes", "Schriftbereich", "Thema").
 */
export async function GET() {
  const settings = await prisma.appSettings.findUnique({
    where: { id: 'global' },
    select: { tagTaxonomy: true },
  })
  return NextResponse.json({
    taxonomy: parseTagTaxonomy(settings?.tagTaxonomy),
  })
}
