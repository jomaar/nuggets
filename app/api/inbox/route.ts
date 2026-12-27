import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwnerOrWorker } from '@/lib/workerAuth'
import {
  isValidInboxKind,
  isValidInboxStatus,
  serializeInboxItem,
  distillRawToDossier,
  type InboxKind,
  type InboxStatus,
} from '@/lib/inbox'

const MAX_BODY_CHARS = 120_000

/**
 * GET /api/inbox?status=ready|queued|all — list Fäden-Inbox items.
 * Owner or authenticated Mac worker only (contains private drafts/transcripts).
 */
export async function GET(req: NextRequest) {
  if (!(await isOwnerOrWorker(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const statusParam = req.nextUrl.searchParams.get('status')?.trim() || 'active'
  const where =
    statusParam === 'all'
      ? {}
      : statusParam === 'active'
        ? { status: { in: ['ready', 'queued', 'processing'] } }
        : isValidInboxStatus(statusParam)
          ? { status: statusParam }
          : {}

  const rows = await prisma.inboxItem.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  return NextResponse.json(rows.map(serializeInboxItem))
}

/**
 * POST /api/inbox — create a queued raw transcript / voice monologue OR submit
 * a worker-generated proposal (`status: "ready"`).
 *
 * Pass `distillNow: true` for `raw_transcript` / `voice_memo` to run immediate
 * LLM distillation via `lib/llm.ts` instead of waiting for the Mac worker cron.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwnerOrWorker(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    kind?: unknown
    status?: unknown
    title?: unknown
    body?: unknown
    payload?: unknown
    sourceNuggetId?: unknown
    model?: unknown
    distillNow?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 })
  }

  const kind: InboxKind = isValidInboxKind(body.kind) ? body.kind : 'raw_transcript'
  const rawBody = typeof body.body === 'string' ? body.body.trim().slice(0, MAX_BODY_CHARS) : ''
  if (!rawBody) {
    return NextResponse.json({ error: 'Inhalt erforderlich.' }, { status: 400 })
  }

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : ''
  const payloadObj =
    body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {}
  const sourceNuggetId = typeof body.sourceNuggetId === 'string' ? body.sourceNuggetId.trim() || null : null
  const model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) || null : null

  // Optional immediate distillation (owner clicks "Jetzt direkt verdichten")
  if (body.distillNow === true && (kind === 'raw_transcript' || kind === 'voice_memo')) {
    try {
      const distilled = await distillRawToDossier({ title, rawText: rawBody, kind })
      const created = await prisma.inboxItem.create({
        data: {
          kind: 'dossier_draft',
          status: 'ready',
          title: distilled.title,
          body: distilled.markdown,
          payload: JSON.stringify({
            ...payloadObj,
            tags: distilled.tags,
            dossierMeta: distilled.dossierMeta,
          }),
          sourceNuggetId,
          model: distilled.modelLabel,
        },
      })
      return NextResponse.json(serializeInboxItem(created), { status: 201 })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Verdichtung fehlgeschlagen.'
      return NextResponse.json({ error: message }, { status: 502 })
    }
  }

  const defaultStatus: InboxStatus =
    kind === 'raw_transcript' || kind === 'voice_memo' ? 'queued' : 'ready'
  const status: InboxStatus = isValidInboxStatus(body.status) ? body.status : defaultStatus

  const created = await prisma.inboxItem.create({
    data: {
      kind,
      status,
      title: title || (kind === 'voice_memo' ? 'Sprachnotiz' : 'Rohtext'),
      body: rawBody,
      payload: JSON.stringify(payloadObj),
      sourceNuggetId,
      model,
    },
  })

  return NextResponse.json(serializeInboxItem(created), { status: 201 })
}
