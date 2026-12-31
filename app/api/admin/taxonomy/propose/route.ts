import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { CLAUDE_MODEL } from '@/lib/anthropic'
import { fallbackTitle } from '@/lib/content'
import { generateStructuredLlmReply, parseLocalModel, parseProviderChoice } from '@/lib/llm'
import {
  DEFAULT_DIMENSION_SKELETON,
  parseNuggetTags,
  sanitizeTagTaxonomy,
  slugifyDimensionId,
  type TagTaxonomy,
} from '@/lib/tagTaxonomy'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const KEEPALIVE_INTERVAL_MS = 5_000
const PROPOSE_TIMEOUT_MS = 180_000
const MAX_GUIDANCE_CHARS = 1_000

const SYSTEM_PROMPT = `Du bist ein erfahrener Wissensarchitekt für eine persönliche deutschsprachige Wissens-App ("Nuggets") mit Schwerpunkt Bibelstudium, Exegese, Theologie und geistlicher Wissensverarbeitung (daneben können vereinzelt andere Themen vorkommen).

Aufgabe:
Analysiere die übergebene Übersicht ALLER vorhandenen Nuggets und entwirf eine klare, schlanke, einheitliche **Tag-Taxonomie mit 3 gut erkennbaren Dimensionen**, damit sich der Bestand über Filter sauber strukturieren lässt.

Die 3 Standard-Dimensionen (Name und Umfang sinnvoll an den Bestand anpassen):
1. "Art des Textes" (ca. 5–7 Tags): Dokument- oder Arbeitsform, z. B. "Bibeltext", "Wortstudie", "Auslegung", "Predigtkritik", "Dossier", "Systematik", "Notiz" — nur aufnehmen, was im Bestand wirklich vorkommt.
2. "Schriftbereich" (ca. 5–10 Tags): Zentrale biblische Bücher oder Korpora, die im Bestand häufig vorkommen (z. B. "Johannes", "Paulus", "Römerbrief", "Korintherbriefe", "Epheserbrief", "Evangelien", "Altes Testament"). Fasse seltene Einzelbücher sinnvoll zusammen statt für 1 Nugget einen eigenen Tag zu erzeugen.
3. "Thema" (ca. 8–14 Tags): Übergreifende theologische, geistliche oder inhaltliche Leitthemen, die mehrere Nuggets verbinden (z. B. "Christologie", "Kreuz & Sühne", "Hermeneutik", "Gemeinde", "Geist & Erkenntnis", "Nachfolge").

Verbindliche Qualitätsregeln:
- Insgesamt ca. 18–30 kanonische Tags über alle Dimensionen zusammen — NICHT zu kleinteilig! Jeder Tag sollte im Bestand voraussichtlich mindestens 2–3 Nuggets abdecken (Ausnahme: klare Dokumentarten wie "Bibeltext" oder "Dossier").
- Klare, prägnante deutsche Bezeichnungen (1–3 Wörter, Substantivform, einheitliche Schreibweise).
- Keine Synonyme, keine Doppelungen zwischen den Dimensionen (jeder Tag darf nur in genau einer Dimension vorkommen).
- Kein Suffix oder Präfix wie "Thema:" — jeder Tag steht sauber für sich, weil die App ihn automatisch seiner Dimension zuordnet.
- Gib zusätzlich eine kurze, hilfreiche deutsche Begründung ("rationale", 2–4 Sätze) für deinen Strukturvorschlag.`

interface ProposeSchemaResult {
  dimensions?: {
    name?: string
    description?: string
    tags?: string[]
  }[]
  rationale?: string
}

/**
 * POST /api/admin/taxonomy/propose — Owner-only SSE endpoint that inspects the
 * entire nugget corpus and asks the chosen LLM (e.g. local LM Studio Gemma 4
 * over Tailscale, Claude, or Gemini Neon) to propose a clean 3-dimensional
 * canonical tag taxonomy. Does NOT modify the database.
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
        sendEvent({ type: 'progress', message: 'Lade alle Nuggets aus der Datenbank…' })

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
          take: 300,
        })

        if (nuggets.length === 0) {
          sendEvent({ type: 'error', error: 'Keine Nuggets in der Datenbank gefunden.' })
          cleanup()
          controller.close()
          return
        }

        const existingTagCounts = new Map<string, number>()
        const digestLines = nuggets.map((n, idx) => {
          const title = n.title || fallbackTitle(n.contentHtml)
          const isBible = n.contentHtml.includes('data-verse=')
          const isDossier = Boolean(n.dossierMeta && n.dossierMeta.trim())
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
          const snippet = n.contentPlain.replace(/\s+/g, ' ').trim().slice(0, 180)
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

        const userMessage = [
          `Bestandsübersicht (${nuggets.length} Nuggets):`,
          topTagsSummary ? `Bisherige häufige Tags (oft uneinheitlich): ${topTagsSummary}` : null,
          guidance ? `Zusätzlicher Wunsch des Nutzers (hoch priorisieren): ${guidance}` : null,
          '',
          digestLines.join('\n'),
        ]
          .filter((p): p is string => p !== null)
          .join('\n')

        sendEvent({
          type: 'progress',
          message: `Analysiere ${nuggets.length} Nuggets mit KI (kann bei erstem Modell-Load etwas dauern)…`,
        })

        const llmRes = await generateStructuredLlmReply<ProposeSchemaResult>({
          system: SYSTEM_PROMPT,
          userMessage,
          schemaName: 'propose_tag_taxonomy',
          schema: {
            type: 'object',
            properties: {
              dimensions: {
                type: 'array',
                description: '2 bis 3 klar unterscheidbare Strukturierungs-Dimensionen mit ihren kanonischen Tags.',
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
          },
          maxTokens: 2048,
          provider,
          localModel,
          anthropicModel: CLAUDE_MODEL,
          geminiThinkingLevel: 'LOW',
          timeoutMs: PROPOSE_TIMEOUT_MS,
          operation: 'Tag-Taxonomie vorschlagen',
        })

        const rawDimensions = Array.isArray(llmRes.data?.dimensions)
          ? llmRes.data.dimensions.map((d, i) => ({
              id: slugifyDimensionId(d?.name ?? '', i),
              name: d?.name ?? DEFAULT_DIMENSION_SKELETON[i]?.name ?? `Dimension ${i + 1}`,
              description: d?.description ?? '',
              tags: Array.isArray(d?.tags) ? d.tags : [],
            }))
          : []

        const taxonomy: TagTaxonomy = sanitizeTagTaxonomy({ dimensions: rawDimensions })
        const totalTags = taxonomy.dimensions.reduce((acc, d) => acc + d.tags.length, 0)

        if (totalTags === 0) {
          sendEvent({
            type: 'error',
            error: 'Die KI hat keine verwertbaren Tags vorgeschlagen. Bitte erneut versuchen oder Hinweis präzisieren.',
          })
        } else {
          sendEvent({
            type: 'result',
            taxonomy,
            rationale: typeof llmRes.data?.rationale === 'string' ? llmRes.data.rationale.trim() : '',
            nuggetCount: nuggets.length,
            aiUsage: llmRes.aiUsage,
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
