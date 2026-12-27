import { NextRequest, NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { normalizeToHtml, htmlToMarkdown, htmlToPlain } from '@/lib/content'
import { parseMarkdownFrontmatter, sanitizeDossierMeta } from '@/lib/dossierMeta'
import { reindexNugget } from '@/lib/knowledgeUnits'
import { invalidateOverlaysCache } from '@/lib/globalOverlays'
import { parseInboxPayload, serializeInboxItem } from '@/lib/inbox'

/**
 * POST /api/inbox/:id/apply — owner-only 1-click adoption of a Fäden-Inbox
 * proposal into the live Nuggets corpus:
 *   - `dossier_draft` / `synthesis` / `raw_transcript` / `voice_memo` → creates a Nugget
 *   - `concept_link` → upserts a manual `NuggetConcept` edge
 *   - `bridge` / `tension` → creates an `Insight` (when anchored on a concept) or a Nugget
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params
  const item = await prisma.inboxItem.findUnique({ where: { id } })
  if (!item) {
    return NextResponse.json({ error: 'Eintrag nicht gefunden.' }, { status: 404 })
  }
  if (item.status === 'applied') {
    return NextResponse.json(serializeInboxItem(item))
  }

  const payload = parseInboxPayload(item.payload)

  // Branch 1: Concept link proposal → upsert manual NuggetConcept edge
  if (item.kind === 'concept_link' && payload.nuggetId && payload.conceptId) {
    await prisma.nuggetConcept.upsert({
      where: {
        nuggetId_conceptId: {
          nuggetId: payload.nuggetId,
          conceptId: payload.conceptId,
        },
      },
      create: {
        nuggetId: payload.nuggetId,
        conceptId: payload.conceptId,
        relevance: 0.75,
        note: item.body.trim().slice(0, 1000),
        source: 'manual',
      },
      update: {
        note: item.body.trim().slice(0, 1000),
        source: 'manual',
      },
    })
    invalidateOverlaysCache()
    const appliedUrl = `/nugget/${payload.nuggetId}`
    const updated = await prisma.inboxItem.update({
      where: { id },
      data: {
        status: 'applied',
        payload: JSON.stringify({ ...payload, appliedUrl }),
      },
    })
    return NextResponse.json({ item: serializeInboxItem(updated), appliedUrl })
  }

  // Branch 2: Bridge / tension anchored to a Concept → create persisted Insight
  if ((item.kind === 'bridge' || item.kind === 'tension') && payload.anchorConceptId) {
    const anchorConcept = await prisma.concept.findUnique({
      where: { id: payload.anchorConceptId },
      select: { id: true },
    })
    if (anchorConcept) {
      const inputHash = crypto
        .createHash('sha256')
        .update(`inbox:${item.id}:${item.title}:${item.body}`)
        .digest('hex')
      const insight = await prisma.insight.create({
        data: {
          kind: item.kind,
          status: 'kept',
          title: item.title || 'Fäden-Impuls',
          body: item.body,
          anchorConceptId: anchorConcept.id,
          refs: JSON.stringify({
            conceptIds: payload.conceptId ? [payload.conceptId] : [],
            nuggetIds: payload.sourceNuggetIds ?? (payload.nuggetId ? [payload.nuggetId] : []),
          }),
          inputHash,
          model: item.model || 'faeden-weber',
        },
      })
      const appliedUrl = `/concepts/${anchorConcept.id}`
      const updated = await prisma.inboxItem.update({
        where: { id },
        data: {
          status: 'applied',
          payload: JSON.stringify({ ...payload, appliedUrl, appliedInsightId: insight.id }),
        },
      })
      return NextResponse.json({ item: serializeInboxItem(updated), appliedUrl })
    }
  }

  // Branch 3: Dossier draft / synthesis / raw text → create a new Nugget (preserving YAML frontmatter!)
  const parsed = parseMarkdownFrontmatter(item.body)
  const title = parsed.title || item.title || 'Neues Dossier'
  const tags = parsed.tags.length > 0 ? parsed.tags : (payload.tags ?? [])
  const dossierMeta = sanitizeDossierMeta(payload.dossierMeta) ?? parsed.meta ?? null
  const contentHtml = normalizeToHtml(parsed.hasFrontmatter ? parsed.body : item.body)
  const contentMarkdown = htmlToMarkdown(contentHtml)
  const contentPlain = htmlToPlain(contentHtml)

  const domainSlug = payload.domainSlug || 'faith'
  const domain = await prisma.domain.findUnique({ where: { slug: domainSlug }, select: { id: true } })

  const nugget = await prisma.nugget.create({
    data: {
      title,
      contentHtml,
      contentMarkdown,
      contentPlain,
      tags: JSON.stringify(tags),
      dossierMeta: dossierMeta ? JSON.stringify(dossierMeta) : null,
      domainId: domain?.id ?? null,
      sourceLabel: item.model ? `Fäden-Inbox (${item.model})` : 'Fäden-Inbox',
    },
  })

  invalidateOverlaysCache()
  void reindexNugget(nugget.id)

  const appliedUrl = `/nugget/${nugget.id}`
  const updated = await prisma.inboxItem.update({
    where: { id },
    data: {
      status: 'applied',
      payload: JSON.stringify({ ...payload, appliedUrl, appliedNuggetId: nugget.id }),
    },
  })

  return NextResponse.json({ item: serializeInboxItem(updated), appliedUrl })
}
