import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import {
  cleanTagLabel,
  sanitizeTagTaxonomy,
} from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'

interface TagUpdateItem {
  id: string
  tags: string[]
}

/**
 * POST /api/admin/taxonomy/apply — Owner-only batch apply of reviewed tag
 * updates. Runs inside a single Prisma transaction and preserves each nugget's
 * original `updatedAt` timestamp so bulk retagging does not scramble
 * "Zuletzt bearbeitet" sorting on `/all`.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { updates?: unknown; saveTaxonomy?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  if (!Array.isArray(body.updates)) {
    return NextResponse.json({ error: 'updates muss eine Liste sein.' }, { status: 400 })
  }

  const updates: TagUpdateItem[] = []
  for (const raw of body.updates) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as { id?: unknown; tags?: unknown }
    if (typeof item.id !== 'string' || !item.id.trim()) continue
    if (!Array.isArray(item.tags)) continue
    const seen = new Set<string>()
    const tags: string[] = []
    for (const t of item.tags) {
      const cleaned = cleanTagLabel(t)
      if (!cleaned) continue
      const key = cleaned.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      tags.push(cleaned)
    }
    updates.push({ id: item.id.trim(), tags })
  }

  if (updates.length === 0 && !body.saveTaxonomy) {
    return NextResponse.json({ ok: true, updatedCount: 0 })
  }

  // Fetch existing timestamps so bulk metadata tagging never resets updatedAt.
  const ids = updates.map(u => u.id)
  const existingRows = ids.length > 0
    ? await prisma.nugget.findMany({
        where: { id: { in: ids } },
        select: { id: true, updatedAt: true },
      })
    : []
  const existingMap = new Map(existingRows.map(r => [r.id, r.updatedAt]))

  const validUpdates = updates.filter(u => existingMap.has(u.id))

  await prisma.$transaction(async tx => {
    if (body.saveTaxonomy) {
      const cleanTaxonomy = sanitizeTagTaxonomy(body.saveTaxonomy)
      cleanTaxonomy.updatedAt = new Date().toISOString()
      await tx.appSettings.upsert({
        where: { id: 'global' },
        update: { tagTaxonomy: JSON.stringify(cleanTaxonomy) },
        create: { id: 'global', tagTaxonomy: JSON.stringify(cleanTaxonomy) },
      })
    }

    for (const u of validUpdates) {
      await tx.nugget.update({
        where: { id: u.id },
        data: {
          tags: JSON.stringify(u.tags),
          updatedAt: existingMap.get(u.id)!,
        },
      })
    }
  })

  return NextResponse.json({
    ok: true,
    updatedCount: validUpdates.length,
  })
}
