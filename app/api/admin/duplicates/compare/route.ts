import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { CLAUDE_MODEL } from '@/lib/anthropic'
import { fallbackTitle, htmlToMarkdown } from '@/lib/content'
import { countInlineMarks } from '@/lib/duplicates'
import { generateStructuredLlmReply, parseLocalModel, parseProviderChoice } from '@/lib/llm'

export const dynamic = 'force-dynamic'
export const maxDuration = 240

const KEEPALIVE_INTERVAL_MS = 5_000
const COMPARE_TIMEOUT_MS = 150_000
const MAX_NUGGETS_PER_COMPARE = 6
const MAX_CHARS_PER_NUGGET = 12_000

const SYSTEM_PROMPT = `Du bist ein präziser, texttreuer Redakteur und Wissensarchitekt für persönliche deutschsprachige Wissens-Nuggets (oft Theologie, Bibelstudium, Exegese, Wortstudien und Dossiers).

Aufgabe:
Du erhältst 2 bis 6 ähnliche Nuggets (z. B. Original und KI-Überarbeitung, Entwurf und erweiterte Fassung oder zwei parallele Notizen zum selben Thema).
Vergleiche sie gründlich und liefere eine verlässliche Entscheidungsgrundlage OHNE Informationsverlust:

1. Ermittle das EINZELNE beste Basis-Nugget ("recommendedKeepId"): dasjenige mit dem reichhaltigsten Inhalt, der besten Struktur UND – sofern angegeben – persönlicher Durcharbeitung (Markierungen, Kommentare, Lesezeichen).
2. Prüfe für JEDES andere Nugget genau, ob es relevante Fakten, Argumente, Bibelstellen, griechische/hebräische Begriffe, direkte Zitate, Tabellen oder Mermaid-Diagramme enthält, die im empfohlenen Basis-Nugget FEHLEN ("uniqueDetailsMissingFromBest").
   - Wenn ein Nugget inhaltlich komplett im besten Nugget aufgeht (nur anders formuliert oder gekürzt): verdict = "redundant" und uniqueDetailsMissingFromBest = [].
   - Wenn es echte, nicht enthaltene Informationen oder wichtige Nuancen bringt: verdict = "has_unique_info" und liste JEDES fehlende Detail kurz, konkret und stichpunktartig auf!
3. Setze "isMergeRecommended":
   - false, wenn das beste Nugget bereits alles Wesentliche enthält (man also einfach die Kopien entfernen kann),
   - true, wenn mindestens ein anderes Nugget wertvolle, fehlende Inhalte hat, die verlustfrei ins Basis-Nugget zusammengeführt werden sollten.

Antworte ausschließlich auf Deutsch im vorgegebenen JSON-Schema.`

interface CompareSchemaResult {
  recommendedKeepId?: string
  isMergeRecommended?: boolean
  summary?: string
  recommendationReason?: string
  perNugget?: {
    id?: string
    verdict?: 'best' | 'redundant' | 'has_unique_info'
    strengths?: string
    uniqueDetailsMissingFromBest?: string[]
  }[]
}

/**
 * POST /api/admin/duplicates/compare — Owner-only SSE endpoint that compares
 * 2–6 similar nuggets via the chosen LLM (LM Studio Gemma 4, Claude, or Gemini
 * Neon) to determine the best version and report any unique details that would
 * be lost if copies were deleted without merging.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    nuggetIds?: unknown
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

  if (nuggetIds.length < 2 || nuggetIds.length > MAX_NUGGETS_PER_COMPARE) {
    return NextResponse.json(
      { error: `Bitte 2 bis ${MAX_NUGGETS_PER_COMPARE} Nuggets zum Vergleichen auswählen.` },
      { status: 400 },
    )
  }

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
            createdAt: true,
            updatedAt: true,
            annotations: { select: { quote: true, body: true } },
            _count: { select: { bookmarks: true, annotations: true } },
          },
        })

        // Keep requested order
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

        // Scale per-nugget cap so total prompt stays comfortable on local Gemma 4
        const perNuggetBudget = Math.min(
          MAX_CHARS_PER_NUGGET,
          Math.max(4_000, Math.floor(32_000 / ordered.length)),
        )

        const docsText = ordered
          .map((n, idx) => {
            const title = n.title || fallbackTitle(n.contentHtml)
            const marks = countInlineMarks(n.contentHtml)
            const md = (n.contentMarkdown?.trim() || htmlToMarkdown(n.contentHtml)).trim()
            const trimmedMd =
              md.length > perNuggetBudget
                ? `${md.slice(0, perNuggetBudget)}\n[… gekürzt bei ${perNuggetBudget} von ${md.length} Zeichen …]`
                : md
            const commentsBlock =
              n.annotations.length > 0
                ? `\nRandkommentare des Nutzers:\n${n.annotations.map(a => `- Zu „${a.quote.slice(0, 60)}“: ${a.body}`).join('\n')}`
                : ''
            return [
              `=== NUGGET ${idx + 1} ===`,
              `ID: ${n.id}`,
              `Titel: ${title}`,
              `Erstellt: ${n.createdAt.toISOString().slice(0, 10)} | Wörter: ${n.contentPlain.trim().split(/\s+/).length} | Markierungen: ${marks} | Kommentare: ${n._count.annotations} | Lesezeichen: ${n._count.bookmarks}`,
              '',
              trimmedMd,
              commentsBlock,
            ]
              .filter(Boolean)
              .join('\n')
          })
          .join('\n\n')

        sendEvent({
          type: 'progress',
          message: `Vergleiche ${ordered.length} Nuggets inhaltlich auf Vollständigkeit & Struktur…`,
        })

        const llmRes = await generateStructuredLlmReply<CompareSchemaResult>({
          system: SYSTEM_PROMPT,
          userMessage: `Vergleiche diese ${ordered.length} ähnlichen Nuggets:\n\n${docsText}`,
          schemaName: 'compare_duplicate_nuggets',
          schema: {
            type: 'object',
            properties: {
              recommendedKeepId: {
                type: 'string',
                description: 'Exakte ID des besten / vollständigsten Basis-Nuggets',
              },
              isMergeRecommended: {
                type: 'boolean',
                description: 'true, wenn andere Nuggets fehlende wichtige Informationen haben und ein Merge lohnt; false, wenn das beste Nugget bereits alles abdeckt',
              },
              summary: {
                type: 'string',
                description: 'Knappe deutsche Gesamteinschätzung (2–3 Sätze)',
              },
              recommendationReason: {
                type: 'string',
                description: 'Warum genau dieses Basis-Nugget am stärksten ist (1–2 Sätze)',
              },
              perNugget: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Exakte Nugget-ID' },
                    verdict: {
                      type: 'string',
                      enum: ['best', 'redundant', 'has_unique_info'],
                    },
                    strengths: {
                      type: 'string',
                      description: 'Kurze Einschätzung zu Struktur/Inhalt dieses Nuggets (1 Satz)',
                    },
                    uniqueDetailsMissingFromBest: {
                      type: 'array',
                      description: 'Konkrete Fakten/Bibelstellen/Begriffe/Argumente in diesem Nugget, die im empfohlenen Basis-Nugget fehlen (leer bei "best" oder "redundant")',
                      items: { type: 'string' },
                    },
                  },
                  required: ['id', 'verdict', 'strengths', 'uniqueDetailsMissingFromBest'],
                  additionalProperties: false,
                },
              },
            },
            required: [
              'recommendedKeepId',
              'isMergeRecommended',
              'summary',
              'recommendationReason',
              'perNugget',
            ],
            additionalProperties: false,
          },
          maxTokens: 2048,
          provider,
          localModel,
          anthropicModel: CLAUDE_MODEL,
          geminiThinkingLevel: 'LOW',
          timeoutMs: COMPARE_TIMEOUT_MS,
          operation: 'Duplikat-Vergleich',
        })

        const validIds = new Set(ordered.map(n => n.id))
        const recommendedKeepId =
          typeof llmRes.data?.recommendedKeepId === 'string' && validIds.has(llmRes.data.recommendedKeepId)
            ? llmRes.data.recommendedKeepId
            : ordered[0].id

        const perNuggetRaw = Array.isArray(llmRes.data?.perNugget) ? llmRes.data.perNugget : []
        const perNugget = ordered.map(n => {
          const found = perNuggetRaw.find(p => p?.id === n.id)
          const verdict =
            found?.verdict === 'best' || found?.verdict === 'redundant' || found?.verdict === 'has_unique_info'
              ? found.verdict
              : n.id === recommendedKeepId
                ? 'best'
                : 'redundant'
          return {
            id: n.id,
            verdict,
            strengths: typeof found?.strengths === 'string' ? found.strengths.trim() : '',
            uniqueDetailsMissingFromBest: Array.isArray(found?.uniqueDetailsMissingFromBest)
              ? found.uniqueDetailsMissingFromBest.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              : [],
          }
        })

        sendEvent({
          type: 'result',
          comparison: {
            recommendedKeepId,
            isMergeRecommended: Boolean(llmRes.data?.isMergeRecommended),
            summary: typeof llmRes.data?.summary === 'string' ? llmRes.data.summary.trim() : '',
            recommendationReason:
              typeof llmRes.data?.recommendationReason === 'string'
                ? llmRes.data.recommendationReason.trim()
                : '',
            perNugget,
          },
          aiUsage: llmRes.aiUsage,
        })
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Vergleich fehlgeschlagen.'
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
