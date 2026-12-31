import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { CLAUDE_MODEL } from '@/lib/anthropic'
import { fallbackTitle, htmlToMarkdown } from '@/lib/content'
import { countInlineMarks, mergeClusterMetadata } from '@/lib/duplicates'
import { generateLlmReply, parseLocalModel, parseProviderChoice } from '@/lib/llm'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const KEEPALIVE_INTERVAL_MS = 5_000
const MERGE_TIMEOUT_MS = 180_000
const MAX_NUGGETS_PER_MERGE = 6
const MAX_INSTRUCTIONS_CHARS = 1_500

const SYSTEM_PROMPT = `Du bist ein sorgfältiger, texttreuer Redakteur für persönliche deutschsprachige Wissens-Nuggets (häufig Theologie, Exegese, Bibelstudium, Wortstudien und Dossiers).

Aufgabe:
Führe die übergebenen ähnlichen Nuggets zu EINEM einzigen, klar gegliederten, **verlustfreien Master-Nugget** im Markdown-Format zusammen.

Verbindliche Regeln:
1. **Kein Informationsverlust:** Übernimm ALLE substanziellen Fakten, Argumente, Nuancen, Bibelstellen, griechischen/hebräischen Begriffe (inkl. Diakritika und Transliteration), direkte Zitate, Quellenangaben und persönlichen Randkommentare aus allen Versionen.
2. **Keine Redundanz:** Führe deckungsgleiche Absätze zu einer klaren, prägnanten Formulierung zusammen statt Abschnitte doppelt aufzuführen.
3. **Beste Struktur als Rückgrat:** Orientiere dich an der Struktur des als „BASIS-NUGGET“ markierten Textes und gliedere ergänzende Details nahtlos an den thematisch passenden Stellen ein (mit klaren Markdown-Überschriften ##, ###, Listen und ggf. Tabellen).
4. **Diagramme & Tabellen schützen:** Bewahre alle vorhandenen \`\`\`mermaid-Codeblöcke und Markdown-Tabellen syntaktisch exakt intakt (bei zwei Varianten eines Diagramms behalte die vollständigere).
5. **Reine Markdown-Ausgabe:** Gib AUSSCHLIESSLICH das zusammengeführte Markdown-Dokument zurück — keine Einleitung, kein Meta-Kommentar über deine Änderungen und keinen umschließenden \`\`\`markdown-Codeblock um das Gesamtdokument.`

function unwrapOuterMarkdownFence(text: string): string {
  const trimmed = text.trim()
  const match = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(trimmed)
  return match ? match[1].trim() : trimmed
}

/**
 * POST /api/admin/duplicates/merge — Owner-only SSE endpoint that synthesizes
 * a lossless Master-Nugget Markdown draft from 2–6 similar nuggets.
 *
 * Non-destructive: returns a preview + merged metadata + effort warnings so
 * the user inspects and explicitly confirms before saving via `/resolve`.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    nuggetIds?: unknown
    baseNuggetId?: unknown
    instructions?: unknown
    provider?: unknown
    localModel?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  const nuggetIds = Array.isArray(body.nuggetIds)
    ? [...new Set(body.nuggetIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
    : []

  if (nuggetIds.length < 2 || nuggetIds.length > MAX_NUGGETS_PER_MERGE) {
    return NextResponse.json(
      { error: `Bitte 2 bis ${MAX_NUGGETS_PER_MERGE} Nuggets zum Zusammenführen auswählen.` },
      { status: 400 },
    )
  }

  const baseNuggetId = typeof body.baseNuggetId === 'string' ? body.baseNuggetId.trim() : undefined
  const instructions =
    typeof body.instructions === 'string'
      ? body.instructions.trim().slice(0, MAX_INSTRUCTIONS_CHARS)
      : ''
  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)

  const encoder = new TextEncoder()
  let closed = false
  let keepalive: ReturnType<typeof setInterval> | null = null

  const cleanup = () => {
    closed = true
    if (keepalive) {
      clearInterval(keepalive)
      keepalive = null
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          cleanup()
        }
      }
      const sendEvent = (payload: Record<string, unknown>) => {
        send(`data: ${JSON.stringify(payload)}\n\n`)
      }

      send(': started\n\n')
      keepalive = setInterval(() => send(': ping\n\n'), KEEPALIVE_INTERVAL_MS)

      try {
        const rows = await prisma.nugget.findMany({
          where: { id: { in: nuggetIds } },
          select: {
            id: true,
            title: true,
            contentMarkdown: true,
            contentHtml: true,
            contentPlain: true,
            tags: true,
            sourceUrl: true,
            sourceLabel: true,
            aiChatUrl: true,
            domainId: true,
            dossierMeta: true,
            createdAt: true,
            annotations: { select: { quote: true, body: true } },
            _count: { select: { bookmarks: true, annotations: true, shortLinks: true } },
          },
        })

        const byId = new Map(rows.map(r => [r.id, r]))
        const ordered = nuggetIds
          .map(id => byId.get(id))
          .filter((r): r is NonNullable<typeof r> => Boolean(r))

        if (ordered.length < 2) {
          sendEvent({ type: 'error', error: 'Mindestens zwei der gewählten Nuggets wurden nicht mehr gefunden.' })
          cleanup()
          controller.close()
          return
        }

        const effectiveBaseId =
          baseNuggetId && ordered.some(n => n.id === baseNuggetId)
            ? baseNuggetId
            : ordered[0].id

        // Place base nugget first so the model anchors structure on it
        const sortedForPrompt = [...ordered].sort((a, b) =>
          a.id === effectiveBaseId ? -1 : b.id === effectiveBaseId ? 1 : 0,
        )

        const perNuggetBudget = Math.min(18_000, Math.max(5_000, Math.floor(42_000 / sortedForPrompt.length)))

        const docsText = sortedForPrompt
          .map((n, idx) => {
            const title = n.title || fallbackTitle(n.contentHtml)
            const md = (n.contentMarkdown?.trim() || htmlToMarkdown(n.contentHtml)).trim()
            const trimmedMd =
              md.length > perNuggetBudget
                ? `${md.slice(0, perNuggetBudget)}\n[… gekürzt …]`
                : md
            const roleLabel = idx === 0 ? 'BASIS-NUGGET (Struktur-Rückgrat)' : `ERGÄNZUNGS-VERSION ${idx}`
            const comments =
              n.annotations.length > 0
                ? `\nEigene Randkommentare des Nutzers (wichtige Gedanken ggf. einarbeiten):\n${n.annotations.map(a => `- Zu „${a.quote.slice(0, 80)}“: ${a.body}`).join('\n')}`
                : ''
            return `=== ${roleLabel} ===\nTitel: ${title}\n\n${trimmedMd}${comments}`
          })
          .join('\n\n')

        const userMessage = [
          `Führe die folgenden ${sortedForPrompt.length} Nuggets verlustfrei zu einem einzigen Master-Nugget zusammen.`,
          instructions ? `Zusätzliche Anweisung des Nutzers: ${instructions}` : null,
          '',
          docsText,
        ]
          .filter((p): p is string => p !== null)
          .join('\n')

        sendEvent({
          type: 'progress',
          message: `Führe ${sortedForPrompt.length} Nuggets verlustfrei zusammen…`,
        })

        const reply = await generateLlmReply({
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userMessage }],
          maxTokens: 8192,
          temperature: 0.25,
          provider,
          localModel,
          anthropicModel: CLAUDE_MODEL,
          timeoutMs: MERGE_TIMEOUT_MS,
          operation: 'Duplikate zusammenführen',
        })

        const markdown = unwrapOuterMarkdownFence(reply.text)
        if (!markdown) {
          sendEvent({ type: 'error', error: 'Die KI hat ein leeres Ergebnis geliefert.' })
        } else {
          const mergedMeta = mergeClusterMetadata(sortedForPrompt, effectiveBaseId)
          const sources = sortedForPrompt.map(n => ({
            id: n.id,
            title: n.title || fallbackTitle(n.contentHtml),
            marksCount: countInlineMarks(n.contentHtml),
            annotationsCount: n._count.annotations,
            bookmarksCount: n._count.bookmarks,
            shortLinksCount: n._count.shortLinks,
          }))

          sendEvent({
            type: 'result',
            merged: {
              title: mergedMeta.title,
              markdown,
              tags: mergedMeta.tags,
              sourceUrl: mergedMeta.sourceUrl,
              sourceLabel: mergedMeta.sourceLabel,
              aiChatUrl: mergedMeta.aiChatUrl,
              domainId: mergedMeta.domainId,
              dossierMeta: mergedMeta.dossierMeta,
              sources,
            },
            aiUsage: reply.aiUsage,
          })
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Zusammenführen fehlgeschlagen.'
        sendEvent({ type: 'error', error: msg })
      } finally {
        cleanup()
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
