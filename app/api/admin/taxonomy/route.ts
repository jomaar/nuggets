import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import {
  buildTagLookup,
  parseNuggetTags,
  parseTagTaxonomy,
  sanitizeTagTaxonomy,
} from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'

/**
 * GET /api/admin/taxonomy — Owner-only view of the saved tag taxonomy plus
 * live corpus tag statistics (total nuggets, distinct tags, how many nuggets
 * currently carry tags outside the taxonomy).
 */
export async function GET() {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const [settings, nuggets] = await Promise.all([
    prisma.appSettings.findUnique({
      where: { id: 'global' },
      select: { tagTaxonomy: true },
    }),
    prisma.nugget.findMany({
      select: { id: true, tags: true },
    }),
  ])

  const taxonomy = parseTagTaxonomy(settings?.tagTaxonomy)
  const lookup = buildTagLookup(taxonomy)

  const counts = new Map<string, { label: string; count: number }>()
  let untaggedCount = 0
  let nonCanonicalNuggets = 0

  for (const n of nuggets) {
    const tags = parseNuggetTags(n.tags)
    if (tags.length === 0) {
      untaggedCount++
      continue
    }
    let hasNonCanonical = false
    for (const tag of tags) {
      const lower = tag.toLowerCase()
      const existing = counts.get(lower)
      if (existing) {
        existing.count++
      } else {
        counts.set(lower, { label: tag, count: 1 })
      }
      if (lookup.size > 0 && !lookup.has(lower)) {
        hasNonCanonical = true
      }
    }
    if (hasNonCanonical) nonCanonicalNuggets++
  }

  const topExistingTags = [...counts.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'de'))
    .slice(0, 40)

  return NextResponse.json({
    taxonomy,
    stats: {
      totalNuggets: nuggets.length,
      untaggedCount,
      distinctExistingTags: counts.size,
      nonCanonicalNuggets,
      topExistingTags,
    },
  })
}

/**
 * PATCH /api/admin/taxonomy — Owner-only save of the edited dimensional tag
 * taxonomy into `AppSettings.tagTaxonomy`.
 */
export async function PATCH(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { taxonomy?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  const clean = sanitizeTagTaxonomy(body.taxonomy)
  clean.updatedAt = new Date().toISOString()

  await prisma.appSettings.upsert({
    where: { id: 'global' },
    update: { tagTaxonomy: JSON.stringify(clean) },
    create: { id: 'global', tagTaxonomy: JSON.stringify(clean) },
  })

  return NextResponse.json({ ok: true, taxonomy: clean })
}
