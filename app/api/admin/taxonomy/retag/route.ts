import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { CLAUDE_MODEL } from '@/lib/anthropic'
import { fallbackTitle } from '@/lib/content'
import { buildAiUsageSummary, type AiUsageSummary } from '@/lib/aiUsage'
import { generateStructuredLlmReply, parseLocalModel, parseProviderChoice } from '@/lib/llm'
import {
  buildTagLookup,
  canonicalizeTags,
  flattenTaxonomyTags,
  hasActiveTaxonomy,
  parseNuggetTags,
  parseTagTaxonomy,
  sanitizeTagTaxonomy,
  tagsEqual,
  type TagTaxonomy,
} from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'
export const maxDuration = 600

const KEEPALIVE_INTERVAL_MS = 5_000
const BATCH_TIMEOUT_MS = 120_000
const DEFAULT_BATCH_SIZE = 8

interface RetagBatchResult {
  items?: {
    id?: string
    tags?: string[]
  }[]
}

export interface RetagProposal {
  id: string
  title: string
  oldTags: string[]
  newTags: string[]
  changed: boolean
}

function buildRetagSystemPrompt(taxonomy: TagTaxonomy): string {
  const dimLines = taxonomy.dimensions
    .filter(d => d.tags.length > 0)
    .map(d => {
      const desc = d.description ? ` — ${d.description}` : ''
      return `• ${d.name}${desc}\n  Erlaubte Tags: ${d.tags.join(', ')}`
    })
    .join('\n')

  return `Du klassifizierst deutschsprachige Wissens-Nuggets anhand einer FESTEN, vorgegebenen Tag-Taxonomie.

VORGEGEBENE TAXONOMIE (AUSSCHLIESSLICH diese Tags sind erlaubt):
${dimLines}

STRENGE REGELN:
1. Verwende AUSSCHLIESSLICH exakte Tag-Schreibweisen aus den Listen oben. Erfinde KEINE neuen Tags und ändere keine Schreibweisen!
2. Vergib pro Nugget 2–4 treffende Tags über die Dimensionen hinweg:
   - Idealerweise genau 1 Tag aus der ersten Dimension (Art des Textes), falls passend.
   - 0–2 Tags aus der Schriftbereich-Dimension, NUR wenn sich das Nugget wirklich auf dieses biblische Buch / Korpus bezieht.
   - 1–2 Tags aus der Themen-Dimension, die den Kerninhalt präzise treffen.
3. Lieber 2–3 präzise Tags als 5 schwammige. Wenn ein Nugget ein reiner Bibeltext mit Versnummern ist (Markierung [Bibeltext]), vergib unbedingt den passenden Bibeltext-Tag und das zugehörige Buch/Korpus.
4. Liefere für JEDE übergebene Nugget-ID genau einen Eintrag in "items" zurück.`
}

/**
 * POST /api/admin/taxonomy/retag — Owner-only SSE endpoint that classifies
 * nuggets in small batches against the approved dimensional taxonomy and
 * streams live progress + per-nugget `oldTags → newTags` proposals.
 *
 * Non-destructive: does NOT write to the database. The user reviews the diff
 * in `/admin` and applies selected updates via `POST /api/admin/taxonomy/apply`.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    taxonomy?: unknown
    provider?: unknown
    localModel?: unknown
    onlyUnclean?: unknown
    domainSlug?: unknown
    batchSize?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  let taxonomy: TagTaxonomy
  if (body.taxonomy) {
    taxonomy = sanitizeTagTaxonomy(body.taxonomy)
  } else {
    const settings = await prisma.appSettings.findUnique({
      where: { id: 'global' },
      select: { tagTaxonomy: true },
    })
    taxonomy = parseTagTaxonomy(settings?.tagTaxonomy)
  }

  if (!hasActiveTaxonomy(taxonomy)) {
    return NextResponse.json(
      { error: 'Bitte zuerst eine Tag-Taxonomie vorschlagen oder anlegen.' },
      { status: 400 },
    )
  }

  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)
  const onlyUnclean = Boolean(body.onlyUnclean)
  const domainSlug =
    typeof body.domainSlug === 'string' && body.domainSlug.trim()
      ? body.domainSlug.trim()
      : undefined
  const batchSizeRaw = Number(body.batchSize ?? DEFAULT_BATCH_SIZE)
  const batchSize = Number.isFinite(batchSizeRaw)
    ? Math.max(4, Math.min(15, Math.trunc(batchSizeRaw)))
    : DEFAULT_BATCH_SIZE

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
        const allNuggets = await prisma.nugget.findMany({
          where: domainSlug ? { domain: { slug: domainSlug } } : undefined,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            title: true,
            tags: true,
            dossierMeta: true,
            contentHtml: true,
            contentPlain: true,
            domain: { select: { name: true } },
            concepts: {
              take: 5,
              orderBy: { relevance: 'desc' },
              select: {
                concept: {
                  select: {
                    labels: { select: { language: true, term: true } },
                  },
                },
              },
            },
          },
          take: 500,
        })

        const lookup = buildTagLookup(taxonomy)
        const targets = onlyUnclean
          ? allNuggets.filter(n => {
              const existing = parseNuggetTags(n.tags)
              if (existing.length === 0) return true
              return existing.some(t => !lookup.has(t.toLowerCase()))
            })
          : allNuggets

        if (targets.length === 0) {
          sendEvent({
            type: 'done',
            totalProcessed: 0,
            changedCount: 0,
            failedBatches: 0,
            message: 'Alle Nuggets haben bereits gültige Taxonomie-Tags.',
          })
          cleanup()
          controller.close()
          return
        }

        const systemPrompt = buildRetagSystemPrompt(taxonomy)
        const allowedTagsList = flattenTaxonomyTags(taxonomy)
        const total = targets.length
        const batchCount = Math.ceil(total / batchSize)

        let doneCount = 0
        let changedCount = 0
        let failedBatches = 0
        let totalInputTokens = 0
        let totalOutputTokens = 0
        let lastUsage: AiUsageSummary | null = null

        for (let b = 0; b < batchCount; b++) {
          if (closed || req.signal.aborted) break

          const slice = targets.slice(b * batchSize, (b + 1) * batchSize)
          sendEvent({
            type: 'progress',
            done: doneCount,
            total,
            batchIndex: b + 1,
            batchCount,
            message: `Klassifiziere Paket ${b + 1}/${batchCount} (${doneCount}/${total} Nuggets)…`,
          })

          const batchItemsText = slice
            .map(n => {
              const title = n.title || fallbackTitle(n.contentHtml)
              const isBible = n.contentHtml.includes('data-verse=')
              const isDossier = Boolean(n.dossierMeta && n.dossierMeta.trim())
              const oldTags = parseNuggetTags(n.tags)
              const conceptTerms = n.concepts
                .map(c => c.concept.labels.find(l => l.language === 'de')?.term ?? c.concept.labels[0]?.term ?? '')
                .filter(Boolean)
              const flags = [
                isBible ? 'Bibeltext' : null,
                isDossier ? 'Dossier' : null,
                n.domain?.name ?? null,
              ].filter(Boolean)
              const excerpt = n.contentPlain.replace(/\s+/g, ' ').trim().slice(0, 700)
              return [
                `ID: ${n.id}`,
                `Titel: ${title}`,
                flags.length ? `Merkmale: [${flags.join(' · ')}]` : null,
                oldTags.length ? `Bisherige Tags: ${oldTags.join(', ')}` : 'Bisherige Tags: (keine)',
                conceptTerms.length ? `Konzepte: ${conceptTerms.join(', ')}` : null,
                `Textauszug: ${excerpt}`,
              ]
                .filter((line): line is string => line !== null)
                .join('\n')
            })
            .join('\n\n---\n\n')

          const userMessage = `Klassifiziere die folgenden ${slice.length} Nuggets streng nach den erlaubten Tags (${allowedTagsList.join(', ')}):\n\n${batchItemsText}`

          try {
            const llmRes = await generateStructuredLlmReply<RetagBatchResult>({
              system: systemPrompt,
              userMessage,
              schemaName: 'retag_nuggets_batch',
              schema: {
                type: 'object',
                properties: {
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'string', description: 'Exakte Nugget-ID aus der Eingabe' },
                        tags: {
                          type: 'array',
                          description: '2–4 erlaubte Tags aus der vorgegebenen Taxonomie',
                          items: { type: 'string' },
                        },
                      },
                      required: ['id', 'tags'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['items'],
                additionalProperties: false,
              },
              maxTokens: 1536,
              provider,
              localModel,
              anthropicModel: CLAUDE_MODEL,
              geminiThinkingLevel: 'LOW',
              timeoutMs: BATCH_TIMEOUT_MS,
              operation: 'Nuggets neu taggen',
            })

            totalInputTokens += llmRes.aiUsage.inputTokens
            totalOutputTokens += llmRes.aiUsage.outputTokens
            lastUsage = llmRes.aiUsage

            const byId = new Map<string, string[]>()
            for (const item of llmRes.data?.items ?? []) {
              if (typeof item?.id === 'string' && Array.isArray(item.tags)) {
                byId.set(item.id.trim(), item.tags)
              }
            }

            const proposals: RetagProposal[] = slice.map(n => {
              const title = n.title || fallbackTitle(n.contentHtml)
              const oldTags = parseNuggetTags(n.tags)
              const rawSuggested = byId.get(n.id)
              // Strict canonicalization: only approved taxonomy tags survive.
              // If the model omitted a nugget ID in this batch, fall back to
              // keeping its existing tags unchanged rather than wiping them.
              const newTags = rawSuggested
                ? canonicalizeTags(rawSuggested, taxonomy, true)
                : oldTags
              const effectiveNew = rawSuggested && newTags.length === 0 ? oldTags : newTags
              const changed = !tagsEqual(oldTags, effectiveNew)
              if (changed) changedCount++
              return {
                id: n.id,
                title,
                oldTags,
                newTags: effectiveNew,
                changed,
              }
            })

            doneCount += slice.length
            sendEvent({
              type: 'batch',
              proposals,
              done: doneCount,
              total,
              batchIndex: b + 1,
              batchCount,
            })
          } catch (batchErr) {
            failedBatches++
            doneCount += slice.length
            const errMsg = batchErr instanceof Error ? batchErr.message : 'Paket fehlgeschlagen'
            sendEvent({
              type: 'batch_error',
              batchIndex: b + 1,
              batchCount,
              done: doneCount,
              total,
              error: errMsg,
            })
            // If the very first batch fails (e.g. LM Studio offline or bad API key),
            // stop immediately instead of repeating the same failure 11 times.
            if (b === 0) break
          }
        }

        const aggregatedUsage: AiUsageSummary | undefined = lastUsage
          ? buildAiUsageSummary({
              provider: lastUsage.provider,
              providerLabel: lastUsage.providerLabel,
              model: lastUsage.model,
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              operation: `Neu-Tagging (${doneCount} Nuggets)`,
            })
          : undefined

        sendEvent({
          type: 'done',
          totalProcessed: doneCount,
          changedCount,
          failedBatches,
          ...(aggregatedUsage ? { aiUsage: aggregatedUsage } : {}),
        })
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Neu-Tagging fehlgeschlagen.'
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
