import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { CLAUDE_MODEL } from '@/lib/anthropic'
import { fallbackTitle } from '@/lib/content'
import { buildAiUsageSummary, type AiUsageSummary } from '@/lib/aiUsage'
import { generateStructuredLlmReply, parseLocalModel, parseProviderChoice } from '@/lib/llm'
import {
  DEFAULT_DIMENSION_SKELETON,
  cleanTagLabel,
  parseNuggetTags,
  sanitizeTagTaxonomy,
  slugifyDimensionId,
  type TagTaxonomy,
} from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'
export const maxDuration = 600

const KEEPALIVE_INTERVAL_MS = 5_000
const CALL_TIMEOUT_MS = 150_000
const MAX_GUIDANCE_CHARS = 1_000
/** Keep each Map prompt compact (~2–3K tokens) so local Gemma 4 26B/31B runs reliably. */
const MAP_CHUNK_SIZE = 15
const DIRECT_THRESHOLD = 18

const MAP_SYSTEM_PROMPT = `Du bist ein Wissensarchitekt für eine deutschsprachige Wissens-App ("Nuggets") mit Schwerpunkt Bibelstudium, Exegese, Theologie und geistlicher Wissensverarbeitung.

Aufgabe (Map-Phase):
Extrahiere für dieses Teilpaket von Nuggets prägnante deutsche Tag-Kandidaten in genau 3 Dimensionen:
1. "textart" (Art des Textes): Dokument- oder Arbeitsform, z. B. "Bibeltext", "Wortstudie", "Auslegung", "Predigtkritik", "Dossier", "Systematik", "Notiz".
2. "schriftbereich" (Schriftbereich): Biblische Bücher oder Buchgruppen, die in diesen Nuggets im Mittelpunkt stehen (z. B. "Johannes", "Paulus", "Römerbrief", "Korintherbriefe", "Epheserbrief", "Evangelien", "Altes Testament").
3. "thema" (Thema): Übergeordnete theologische oder geistliche Leitthemen (z. B. "Christologie", "Kreuz & Sühne", "Hermeneutik", "Geist & Erkenntnis", "Gemeinde", "Nachfolge").

Regeln:
- Pro Dimension nur wirklich passende, wiederkehrende Oberbegriffe aus DIESEM Paket (ca. 3–8 Kandidaten pro Dimension).
- Kurze deutsche Substantivformen (1–3 Wörter), keine Präfixe wie "Thema:".
- Ergänze "observation" mit 1 kurzen deutschen Satz zu den dominanten Mustern dieses Pakets.`

const REDUCE_SYSTEM_PROMPT = `Du bist ein erfahrener Wissensarchitekt für eine persönliche deutschsprachige Wissens-App ("Nuggets") mit Schwerpunkt Bibelstudium, Exegese, Theologie und geistlicher Wissensverarbeitung (daneben können vereinzelt andere Themen vorkommen).

Aufgabe (Reduce-Phase):
Verdichte die gesammelten Map-Kandidaten aus dem gesamten Nugget-Bestand zu einer klaren, schlanken, einheitlichen **Tag-Taxonomie mit 3 gut erkennbaren Dimensionen**, damit sich der Bestand über Filter sauber strukturieren lässt.

Die 3 Standard-Dimensionen (Name und Umfang sinnvoll an den Bestand anpassen):
1. "Art des Textes" (ca. 5–7 Tags): Dokument- oder Arbeitsform, z. B. "Bibeltext", "Wortstudie", "Auslegung", "Predigtkritik", "Dossier", "Systematik", "Notiz" — nur aufnehmen, was im Bestand wirklich vorkommt.
2. "Schriftbereich" (ca. 5–10 Tags): Zentrale biblische Bücher oder Korpora, die im Bestand häufig vorkommen (z. B. "Johannes", "Paulus", "Römerbrief", "Korintherbriefe", "Epheserbrief", "Evangelien", "Altes Testament"). Fasse seltene Einzelbücher sinnvoll zusammen statt für 1 Nugget einen eigenen Tag zu erzeugen.
3. "Thema" (ca. 8–14 Tags): Übergreifende theologische, geistliche oder inhaltliche Leitthemen, die mehrere Nuggets verbinden (z. B. "Christologie", "Kreuz & Sühne", "Hermeneutik", "Gemeinde", "Geist & Erkenntnis", "Nachfolge").

Verbindliche Qualitätsregeln:
- Insgesamt ca. 18–30 kanonische Tags über alle 3 Dimensionen zusammen — NICHT zu kleinteilig!
- Synonyme und Varianten aus den Map-Paketen konsequent zu EINER klaren deutschen Standardform zusammenführen (1–3 Wörter, Substantivform).
- Keine Doppelungen zwischen den Dimensionen (jeder Tag darf nur in genau einer Dimension vorkommen).
- Kein Präfix wie "Thema:" — die App ordnet jeden Tag automatisch seiner Dimension zu.
- Gib zusätzlich eine kurze, hilfreiche deutsche Begründung ("rationale", 2–4 Sätze) für die gewählte Struktur.`

interface MapChunkResult {
  textart?: string[]
  schriftbereich?: string[]
  thema?: string[]
  observation?: string
}

interface ProposeSchemaResult {
  dimensions?: {
    name?: string
    description?: string
    tags?: string[]
  }[]
  rationale?: string
}

const REDUCE_SCHEMA = {
  type: 'object',
  properties: {
    dimensions: {
      type: 'array',
      description: '3 klar unterscheidbare Strukturierungs-Dimensionen mit ihren kanonischen Tags.',
      items: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Kurzer deutscher Dimensionsname, z. B. "Art des Textes", "Schriftbereich", "Thema"',
          },
          description: {
            type: 'string',
            description: 'Kurze deutsche Erläuterung (1 Satz), wofür diese Dimension steht',
          },
          tags: {
            type: 'array',
            description: 'Kanonische, eindeutige Tags dieser Dimension',
            items: { type: 'string' },
          },
        },
        required: ['name', 'description', 'tags'],
        additionalProperties: false,
      },
    },
    rationale: {
      type: 'string',
      description: 'Kurze deutsche Begründung (2–4 Sätze) für die gewählte Struktur',
    },
  },
  required: ['dimensions', 'rationale'],
  additionalProperties: false,
}

const MAP_SCHEMA = {
  type: 'object',
  properties: {
    textart: {
      type: 'array',
      description: 'Kandidaten für Art des Textes in diesem Paket',
      items: { type: 'string' },
    },
    schriftbereich: {
      type: 'array',
      description: 'Kandidaten für Schriftbereich / biblische Bücher in diesem Paket',
      items: { type: 'string' },
    },
    thema: {
      type: 'array',
      description: 'Kandidaten für übergreifende Themen in diesem Paket',
      items: { type: 'string' },
    },
    observation: {
      type: 'string',
      description: '1 kurzer deutscher Satz zu dominanten Mustern in diesem Paket',
    },
  },
  required: ['textart', 'schriftbereich', 'thema', 'observation'],
  additionalProperties: false,
}

function addCandidates(bucket: Map<string, { label: string; count: number }>, list: unknown) {
  if (!Array.isArray(list)) return
  const seenInChunk = new Set<string>()
  for (const item of list) {
    const label = cleanTagLabel(item)
    if (!label) continue
    const lower = label.toLowerCase()
    if (seenInChunk.has(lower)) continue
    seenInChunk.add(lower)
    const existing = bucket.get(lower)
    if (existing) existing.count++
    else bucket.set(lower, { label, count: 1 })
  }
}

function formatCandidateBucket(bucket: Map<string, { label: string; count: number }>): string {
  const sorted = [...bucket.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'de'),
  )
  if (sorted.length === 0) return '(keine)'
  return sorted.map(e => (e.count > 1 ? `${e.label} (${e.count}×)` : e.label)).join(', ')
}

/**
 * POST /api/admin/taxonomy/propose — Owner-only Map-Reduce SSE endpoint.
 *
 * For > 18 nuggets, runs a two-stage Map-Reduce pipeline so local models with
 * bounded context (e.g. Gemma 4 26B / 31B on 36 GB RAM) never overflow:
 *   - Map: chunks of 15 nuggets (~2–3K tokens each) propose candidate tags in
 *     3 dimensions (Art des Textes, Schriftbereich, Thema).
 *   - Reduce: a single compact (~1.5K token) synthesis call consolidates and
 *     deduplicates all chunk candidates into the final canonical taxonomy.
 *
 * Does NOT modify the database.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    provider?: unknown
    localModel?: unknown
    guidance?: unknown
    domainSlug?: unknown
  }
  try {
    body = await req.json()
  } catch {
    body = {}
  }

  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)
  const guidance =
    typeof body.guidance === 'string'
      ? body.guidance.trim().slice(0, MAX_GUIDANCE_CHARS)
      : ''
  const domainSlug =
    typeof body.domainSlug === 'string' && body.domainSlug.trim()
      ? body.domainSlug.trim()
      : undefined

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
        sendEvent({ type: 'progress', phase: 'load', step: 0, totalSteps: 1, message: 'Lade alle Nuggets aus der Datenbank…' })

        const nuggets = await prisma.nugget.findMany({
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
              take: 4,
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

        if (nuggets.length === 0) {
          sendEvent({ type: 'error', error: 'Keine Nuggets in der Datenbank gefunden.' })
          cleanup()
          controller.close()
          return
        }

        const existingTagCounts = new Map<string, number>()
        let bibleCount = 0
        let dossierCount = 0

        const digestEntries = nuggets.map((n, idx) => {
          const title = n.title || fallbackTitle(n.contentHtml)
          const isBible = n.contentHtml.includes('data-verse=')
          const isDossier = Boolean(n.dossierMeta && n.dossierMeta.trim())
          if (isBible) bibleCount++
          if (isDossier) dossierCount++

          const tags = parseNuggetTags(n.tags)
          for (const t of tags) {
            existingTagCounts.set(t, (existingTagCounts.get(t) ?? 0) + 1)
          }
          const conceptTerms = n.concepts
            .map(c => {
              const de = c.concept.labels.find(l => l.language === 'de')?.term
              return de ?? c.concept.labels[0]?.term ?? ''
            })
            .filter(Boolean)
          const flags = [
            isBible ? 'Bibeltext' : null,
            isDossier ? 'Dossier' : null,
            n.domain?.name ?? null,
          ].filter(Boolean)
          const snippet = n.contentPlain.replace(/\s+/g, ' ').trim().slice(0, 160)
          const metaParts = [
            flags.length > 0 ? `[${flags.join(' · ')}]` : null,
            tags.length > 0 ? `Tags: ${tags.join(', ')}` : null,
            conceptTerms.length > 0 ? `Konzepte: ${conceptTerms.join(', ')}` : null,
          ].filter(Boolean)
          return `${idx + 1}. ${title}${metaParts.length ? ` | ${metaParts.join(' | ')}` : ''}\n   Auszug: ${snippet}`
        })

        const topTagsSummary = [...existingTagCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 40)
          .map(([t, c]) => `${t} (${c})`)
          .join(', ')

        let totalInputTokens = 0
        let totalOutputTokens = 0
        let lastUsage: AiUsageSummary | null = null
        let reduceUserMessage: string
        let mapChunkCount = 0

        if (nuggets.length <= DIRECT_THRESHOLD) {
          // Small corpus: single direct pass fits easily in any model's context
          sendEvent({
            type: 'progress',
            phase: 'reduce',
            step: 1,
            totalSteps: 1,
            message: `Analysiere ${nuggets.length} Nuggets direkt…`,
          })
          reduceUserMessage = [
            `Bestandsübersicht (${nuggets.length} Nuggets; davon ${bibleCount} Bibeltexte, ${dossierCount} Dossiers):`,
            topTagsSummary ? `Bisherige Tags: ${topTagsSummary}` : null,
            guidance ? `Zusätzlicher Wunsch des Nutzers (hoch priorisieren): ${guidance}` : null,
            '',
            digestEntries.join('\n'),
          ]
            .filter((p): p is string => p !== null)
            .join('\n')
        } else {
          // Map-Reduce pipeline: chunk nuggets into 15-item slices so local
          // Gemma 4 26B/31B stays fast, accurate, and safely within context.
          const chunks: string[][] = []
          for (let i = 0; i < digestEntries.length; i += MAP_CHUNK_SIZE) {
            chunks.push(digestEntries.slice(i, i + MAP_CHUNK_SIZE))
          }
          mapChunkCount = chunks.length
          const totalSteps = chunks.length + 1

          const textartBucket = new Map<string, { label: string; count: number }>()
          const schriftBucket = new Map<string, { label: string; count: number }>()
          const themaBucket = new Map<string, { label: string; count: number }>()
          const observations: string[] = []
          let succeededChunks = 0

          for (let i = 0; i < chunks.length; i++) {
            if (closed || req.signal.aborted) {
              cleanup()
              controller.close()
              return
            }

            const startNum = i * MAP_CHUNK_SIZE + 1
            const endNum = Math.min((i + 1) * MAP_CHUNK_SIZE, nuggets.length)
            sendEvent({
              type: 'progress',
              phase: 'map',
              step: i + 1,
              totalSteps,
              message: `Map-Phase ${i + 1}/${chunks.length}: Analysiere Nuggets ${startNum}–${endNum} von ${nuggets.length}…`,
            })

            const mapMessage = [
              `Teilpaket ${i + 1} von ${chunks.length} (Nuggets ${startNum}–${endNum} von ${nuggets.length}):`,
              guidance ? `Nutzerhinweis: ${guidance}` : null,
              '',
              chunks[i].join('\n'),
            ]
              .filter((p): p is string => p !== null)
              .join('\n')

            try {
              const mapRes = await generateStructuredLlmReply<MapChunkResult>({
                system: MAP_SYSTEM_PROMPT,
                userMessage: mapMessage,
                schemaName: 'taxonomy_map_chunk',
                schema: MAP_SCHEMA,
                maxTokens: 1024,
                provider,
                localModel,
                anthropicModel: CLAUDE_MODEL,
                geminiThinkingLevel: 'LOW',
                timeoutMs: CALL_TIMEOUT_MS,
                operation: `Taxonomie Map ${i + 1}/${chunks.length}`,
              })

              totalInputTokens += mapRes.aiUsage.inputTokens
              totalOutputTokens += mapRes.aiUsage.outputTokens
              lastUsage = mapRes.aiUsage
              succeededChunks++

              addCandidates(textartBucket, mapRes.data?.textart)
              addCandidates(schriftBucket, mapRes.data?.schriftbereich)
              addCandidates(themaBucket, mapRes.data?.thema)
              if (typeof mapRes.data?.observation === 'string' && mapRes.data.observation.trim()) {
                observations.push(`Paket ${i + 1}: ${mapRes.data.observation.trim()}`)
              }
            } catch (chunkErr) {
              const errMsg = chunkErr instanceof Error ? chunkErr.message : 'Map-Paket fehlgeschlagen.'
              // Fail fast if the very first chunk fails (e.g. LM Studio offline or bad key)
              if (i === 0) {
                sendEvent({ type: 'error', error: errMsg })
                cleanup()
                controller.close()
                return
              }
              observations.push(`Paket ${i + 1}: (übersprungen wegen Fehler)`)
            }
          }

          if (succeededChunks === 0) {
            sendEvent({ type: 'error', error: 'Keines der Map-Pakete konnte ausgewertet werden.' })
            cleanup()
            controller.close()
            return
          }

          sendEvent({
            type: 'progress',
            phase: 'reduce',
            step: totalSteps,
            totalSteps,
            message: `Reduce-Phase: Verdichte Kandidaten aus ${succeededChunks} Paketen zur finalen 3-Dimensionen-Taxonomie…`,
          })

          reduceUserMessage = [
            `Gesamtbestand: ${nuggets.length} Nuggets (davon ${bibleCount} Bibeltexte, ${dossierCount} Dossiers), ausgewertet in ${succeededChunks} Map-Paketen.`,
            guidance ? `Zusätzlicher Wunsch des Nutzers (hoch priorisieren): ${guidance}` : null,
            '',
            'Gesammelte Map-Kandidaten (Zahl in Klammern = in wie vielen Paketen genannt):',
            `- Art des Textes: ${formatCandidateBucket(textartBucket)}`,
            `- Schriftbereich: ${formatCandidateBucket(schriftBucket)}`,
            `- Thema: ${formatCandidateBucket(themaBucket)}`,
            '',
            observations.length > 0 ? `Beobachtungen aus den Paketen:\n${observations.join('\n')}` : null,
            topTagsSummary ? `\nBisherige häufigste Tags im Bestand (oft uneinheitlich): ${topTagsSummary}` : null,
          ]
            .filter((p): p is string => p !== null)
            .join('\n')
        }

        if (closed || req.signal.aborted) {
          cleanup()
          controller.close()
          return
        }

        const reduceRes = await generateStructuredLlmReply<ProposeSchemaResult>({
          system: REDUCE_SYSTEM_PROMPT,
          userMessage: reduceUserMessage,
          schemaName: 'propose_tag_taxonomy',
          schema: REDUCE_SCHEMA,
          maxTokens: 2048,
          provider,
          localModel,
          anthropicModel: CLAUDE_MODEL,
          geminiThinkingLevel: 'LOW',
          timeoutMs: CALL_TIMEOUT_MS,
          operation: 'Tag-Taxonomie (Reduce)',
        })

        totalInputTokens += reduceRes.aiUsage.inputTokens
        totalOutputTokens += reduceRes.aiUsage.outputTokens
        lastUsage = reduceRes.aiUsage

        const rawDimensions = Array.isArray(reduceRes.data?.dimensions)
          ? reduceRes.data.dimensions.map((d, i) => ({
              id: slugifyDimensionId(d?.name ?? '', i),
              name: d?.name ?? DEFAULT_DIMENSION_SKELETON[i]?.name ?? `Dimension ${i + 1}`,
              description: d?.description ?? '',
              tags: Array.isArray(d?.tags) ? d.tags : [],
            }))
          : []

        const taxonomy: TagTaxonomy = sanitizeTagTaxonomy({ dimensions: rawDimensions })
        const totalTags = taxonomy.dimensions.reduce((acc, d) => acc + d.tags.length, 0)

        const aggregatedUsage = buildAiUsageSummary({
          provider: lastUsage.provider,
          providerLabel: lastUsage.providerLabel,
          model: lastUsage.model,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          operation:
            mapChunkCount > 0
              ? `Tag-Taxonomie Map-Reduce (${nuggets.length} Nuggets)`
              : `Tag-Taxonomie (${nuggets.length} Nuggets)`,
        })

        if (totalTags === 0) {
          sendEvent({
            type: 'error',
            error: 'Die KI hat keine verwertbaren Tags vorgeschlagen. Bitte erneut versuchen oder Hinweis präzisieren.',
          })
        } else {
          sendEvent({
            type: 'result',
            taxonomy,
            rationale: typeof reduceRes.data?.rationale === 'string' ? reduceRes.data.rationale.trim() : '',
            nuggetCount: nuggets.length,
            mapChunks: mapChunkCount,
            aiUsage: aggregatedUsage,
          })
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Taxonomie-Vorschlag fehlgeschlagen.'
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
