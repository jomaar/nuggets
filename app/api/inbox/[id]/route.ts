import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { isOwnerOrWorker } from '@/lib/workerAuth'
import { isValidInboxKind, isValidInboxStatus, serializeInboxItem } from '@/lib/inbox'

// PATCH /api/inbox/:id — update status/content (owner or Mac worker)
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isOwnerOrWorker(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { id } = await params

  let body: {
    kind?: unknown
    status?: unknown
    title?: unknown
    body?: unknown
    payload?: unknown
    model?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 })
  }

  const data: Record<string, unknown> = {}
  if (isValidInboxKind(body.kind)) data.kind = body.kind
  if (isValidInboxStatus(body.status)) data.status = body.status
  if (typeof body.title === 'string') data.title = body.title.trim().slice(0, 200)
  if (typeof body.body === 'string') data.body = body.body.trim().slice(0, 120_000)
  if (typeof body.model === 'string') data.model = body.model.trim().slice(0, 120) || null
  if (body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)) {
    data.payload = JSON.stringify(body.payload)
  }

  try {
    const updated = await prisma.inboxItem.update({ where: { id }, data })
    return NextResponse.json(serializeInboxItem(updated))
  } catch {
    return NextResponse.json({ error: 'Eintrag nicht gefunden.' }, { status: 404 })
  }
}

// DELETE /api/inbox/:id — owner-only delete
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { id } = await params
  await prisma.inboxItem.delete({ where: { id } }).catch(() => null)
  return new NextResponse(null, { status: 204 })
}
