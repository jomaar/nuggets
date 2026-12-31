import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { htmlToPlain, normalizeToHtml } from '@/lib/content'
import { extractAndLinkConcepts } from '@/lib/concepts'
import { reindexNugget } from '@/lib/knowledgeUnits'
import { invalidateOverlaysCache } from '@/lib/globalOverlays'
import { parseLocalModel, parseProviderChoice } from '@/lib/aiUsage'
import { cleanTagLabel, parseNuggetTags } from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'

/**
 * Redirect ShortLinks belonging to soon-to-be-deleted duplicate nuggets onto
 * `targetNuggetId` so external deep links (`/s/<code>`) keep resolving.
 */
async function migrateShortLinks(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  fromIds: string[],
  targetNuggetId: string,
): Promise<number> {
  if (fromIds.length === 0) return 0
  const links = await tx.shortLink.findMany({
    where: { nuggetId: { in: fromIds } },
    select: { id: true, path: true },
  })
  let migrated = 0
  for (const link of links) {
    // Strip old anchor params if the target nugget has different text, pointing
    // cleanly to the surviving / merged nugget.
    const nextPath = `/nugget/${targetNuggetId}`
    const conflict = await tx.shortLink.findUnique({
      where: { path: nextPath },
      select: { id: true },
    })
    if (conflict) {
      // Another shortlink already points directly to targetNuggetId — keep the
      // existing code unique by appending a harmless query parameter so the
      // old shared code STILL resolves to the new nugget.
      await tx.shortLink.update({
        where: { id: link.id },
        data: { nuggetId: targetNuggetId, path: `${nextPath}?from=${link.id}` },
      })
    } else {
      await tx.shortLink.update({
        where: { id: link.id },
        data: { nuggetId: targetNuggetId, path: nextPath },
      })
    }
    migrated++
  }
  return migrated
}

/**
 * POST /api/admin/duplicates/resolve — Owner-only safe resolution of a
 * duplicate group in one of two explicit modes:
 *   1. `keep_best`: keep `keepId` untouched (merging missing tags/URLs from
 *      deleted copies), migrate ShortLinks, and delete `deleteIds`.
 *   2. `save_merged`: save the reviewed Master-Nugget Markdown as a new
 *      nugget, migrate ShortLinks from `deleteSourceIds`, delete only the
 *      user-selected `deleteSourceIds`, reindex KnowledgeUnits, and optionally
 *      run concept extraction.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  const mode = body.mode

  if (mode === 'keep_best') {
    const keepId = typeof body.keepId === 'string' ? body.keepId.trim() : ''
    const deleteIds = Array.isArray(body.deleteIds)
      ? [...new Set(body.deleteIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && id.trim() !== keepId))]
      : []

    if (!keepId || deleteIds.length === 0) {
      return NextResponse.json(
        { error: 'Bitte ein Basis-Nugget und mindestens eine zu löschende Kopie angeben.' },
        { status: 400 },
      )
    }

    const [keepRow, deleteRows] = await Promise.all([
      prisma.nugget.findUnique({
        where: { id: keepId },
        select: { id: true, tags: true, sourceUrl: true, sourceLabel: true, aiChatUrl: true, updatedAt: true },
      }),
      prisma.nugget.findMany({
        where: { id: { in: deleteIds } },
        select: { id: true, tags: true, sourceUrl: true, sourceLabel: true, aiChatUrl: true },
      }),
    ])

    if (!keepRow) {
      return NextResponse.json({ error: 'Basis-Nugget nicht gefunden.' }, { status: 404 })
    }
    if (deleteRows.length === 0) {
      return NextResponse.json({ ok: true, keepId, deletedCount: 0, migratedLinks: 0 })
    }

    // Union missing metadata onto keepRow without touching contentHtml or updatedAt
    const mergedTags = parseNuggetTags(keepRow.tags)
    const seenLower = new Set(mergedTags.map(t => t.toLowerCase()))
    let sourceUrl = keepRow.sourceUrl
    let sourceLabel = keepRow.sourceLabel
    let aiChatUrl = keepRow.aiChatUrl

    for (const d of deleteRows) {
      for (const t of parseNuggetTags(d.tags)) {
        if (!seenLower.has(t.toLowerCase())) {
          seenLower.add(t.toLowerCase())
          mergedTags.push(t)
        }
      }
      if (!sourceUrl && d.sourceUrl) {
        sourceUrl = d.sourceUrl
        sourceLabel = d.sourceLabel ?? sourceLabel
      }
      if (!aiChatUrl && d.aiChatUrl) {
        aiChatUrl = d.aiChatUrl
      }
    }

    const validDeleteIds = deleteRows.map(d => d.id)
    let migratedLinks = 0

    await prisma.$transaction(async tx => {
      migratedLinks = await migrateShortLinks(tx, validDeleteIds, keepId)
      await tx.nugget.update({
        where: { id: keepId },
        data: {
          tags: JSON.stringify(mergedTags),
          sourceUrl,
          sourceLabel,
          aiChatUrl,
          updatedAt: keepRow.updatedAt,
        },
      })
      await tx.nugget.deleteMany({ where: { id: { in: validDeleteIds } } })
    })

    invalidateOverlaysCache()

    return NextResponse.json({
      ok: true,
      keepId,
      deletedCount: validDeleteIds.length,
      migratedLinks,
    })
  }

  if (mode === 'save_merged') {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const markdown = typeof body.markdown === 'string' ? body.markdown.trim() : ''
    if (!markdown) {
      return NextResponse.json({ error: 'Zusammengeführter Inhalt darf nicht leer sein.' }, { status: 400 })
    }

    const tags = Array.isArray(body.tags)
      ? [...new Set(body.tags.map(cleanTagLabel).filter(Boolean))]
      : []
    const domainId = typeof body.domainId === 'string' && body.domainId.trim() ? body.domainId.trim() : null
    const sourceUrl = typeof body.sourceUrl === 'string' && body.sourceUrl.trim() ? body.sourceUrl.trim() : null
    const sourceLabel = typeof body.sourceLabel === 'string' && body.sourceLabel.trim() ? body.sourceLabel.trim() : null
    const aiChatUrl = typeof body.aiChatUrl === 'string' && body.aiChatUrl.trim() ? body.aiChatUrl.trim() : null
    const dossierMeta = typeof body.dossierMeta === 'string' && body.dossierMeta.trim() ? body.dossierMeta.trim() : null
    const deleteSourceIds = Array.isArray(body.deleteSourceIds)
      ? [...new Set(body.deleteSourceIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
      : []
    const runAnalysis = body.runAnalysis !== false
    const provider = parseProviderChoice(body.provider)
    const localModel = parseLocalModel(body.localModel)

    const contentHtml = normalizeToHtml(markdown)
    const contentPlain = htmlToPlain(contentHtml)

    let createdId = ''
    let deletedCount = 0
    let migratedLinks = 0

    await prisma.$transaction(async tx => {
      const created = await tx.nugget.create({
        data: {
          title,
          contentMarkdown: markdown,
          contentHtml,
          contentPlain,
          tags: JSON.stringify(tags),
          domainId,
          sourceUrl,
          sourceLabel,
          aiChatUrl,
          dossierMeta,
        },
        select: { id: true },
      })
      createdId = created.id

      if (deleteSourceIds.length > 0) {
        const existingToDelete = await tx.nugget.findMany({
          where: { id: { in: deleteSourceIds } },
          select: { id: true },
        })
        const validDeleteIds = existingToDelete.map(r => r.id).filter(id => id !== createdId)
        if (validDeleteIds.length > 0) {
          migratedLinks = await migrateShortLinks(tx, validDeleteIds, createdId)
          await tx.nugget.deleteMany({ where: { id: { in: validDeleteIds } } })
          deletedCount = validDeleteIds.length
        }
      }
    })

    invalidateOverlaysCache()

    // Best-effort reindex for "Naheliegendes" & hybrid search
    try {
      await reindexNugget(createdId)
    } catch (e) {
      console.warn('[duplicates/resolve] reindexNugget failed (non-fatal):', e)
    }

    let analysisResult: { ok: boolean; error?: string; warning?: string; aiUsage?: unknown } | null = null
    if (runAnalysis) {
      analysisResult = await extractAndLinkConcepts(createdId, contentPlain, {
        domainId,
        reviseContent: false,
        provider,
        localModel,
      })
    }

    return NextResponse.json({
      ok: true,
      createdId,
      deletedCount,
      migratedLinks,
      ...(analysisResult && !analysisResult.ok ? { analysisError: analysisResult.error } : {}),
      ...(analysisResult && analysisResult.ok && analysisResult.aiUsage ? { aiUsage: analysisResult.aiUsage } : {}),
    })
  }

  return NextResponse.json({ error: 'Unbekannter Modus.' }, { status: 400 })
}
