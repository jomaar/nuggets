import { prisma } from '@/lib/prisma'
import { fallbackTitle } from '@/lib/content'
import { encodeAnchorToken, type AnchorToken } from '@/lib/bookmarkLink'
import { runHybridSearch, type SearchResultKind } from '@/lib/hybridSearch'
import { generateLlmReply, type AiUsageSummary, type LlmMessage, type LlmProviderChoice } from '@/lib/llm'

/**
 * Global "Frag dein Brain" RAG engine (ChatBrain Phase C / Stufe 3).
 *
 * Retrieves across the ENTIRE corpus without touching `contentHtml`:
 *   1. Hybrid search (`KnowledgeUnit` embeddings + full-text + annotations +
 *      personal anchors + Bible verses + concepts)
 *   2. Concept definitions & per-nugget edge readings (`NuggetConcept.note`)
 *   3. Persisted `Insight`s (`tension`, `question`, `bridge`, `theme`)
 *
 * Every cited source is returned with a clickable jump URL (`?bm=` when an
 * exact passage anchor exists) so answers stay verifiable and 1-click savable.
 */

export interface BrainSource {
  index: number
  kind: SearchResultKind | 'insight'
  title: string
  subtitle?: string
  snippet: string
  href: string
  nuggetId?: string
  conceptId?: string
  anchor?: AnchorToken | null
}

export interface BrainChatReply {
  answer: string
  provider: string
  providerLabel: string
  model: string
  semanticUsed: boolean
  sources: BrainSource[]
  aiUsage: AiUsageSummary
}

const BRAIN_SYSTEM_PROMPT = `Du bist das persönliche Studien- und Denk-Brain des Nutzers („Frag dein Brain“).
Dir werden relevante Auszüge aus dem persönlichen Wissensbestand des Nutzers (Absatz-Gedanken, Markierungen, Kommentare, persönliche Anker, Konzept-Lesarten, Denkanstöße und Bibelstellen) als nummerierte Quellen [1], [2], … mitgegeben.

Verbindliche Regeln:
1. Stütze deine Antwort ZUERST auf die mitgelieferten Quellen [1], [2], … und zitiere sie im Fließtext inline als [1], [2] usw., damit jede Aussage direkt an die Textstelle zurückführbar ist.
2. Wenn du historisches, exegetisches oder allgemeines Hintergrundwissen ergänzt, das NICHT in den Quellen steht, kennzeichne es klar (z. B. „Ergänzend aus der Forschung: …“).
3. Übersetzungspflicht: Nenne bei jedem griechischen oder hebräischen Begriff immer Originalschrift, Transliteration und knappe deutsche Bedeutung.
4. Wenn die Quellen Spannungen oder verschiedene Perspektiven im eigenen Bestand zeigen, benenne sie ausdrücklich statt sie wegzuglätten.
5. Antworte klar, ruhig und präzise auf Deutsch in kompaktem Markdown (keine leeren Floskeln).`

function buildSourceHref(
  kind: SearchResultKind | 'insight',
  fallbackHref: string,
  nuggetId?: string,
  anchor?: AnchorToken | null,
): string {
  if (kind === 'concept' || !nuggetId) return fallbackHref
  if (anchor?.quote) return `/nugget/${nuggetId}?bm=${encodeAnchorToken(anchor)}`
  return `/nugget/${nuggetId}`
}

/**
 * Assemble the numbered RAG source pack and prompt context for a user query.
 */
export async function gatherBrainContext(query: string): Promise<{
  sources: BrainSource[]
  contextBlock: string
  semanticUsed: boolean
}> {
  const search = await runHybridSearch(query, 14)

  const sources: BrainSource[] = []
  const seenKeys = new Set<string>()
  const matchedConceptIds: string[] = []
  const matchedNuggetIds: string[] = []

  for (const r of search.results) {
    if (sources.length >= 10) break
    const key = r.conceptId
      ? `c:${r.conceptId}`
      : r.nuggetId && r.anchor?.quote
        ? `n:${r.nuggetId}:${r.anchor.quote.slice(0, 32)}`
        : r.id
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    if (r.conceptId) matchedConceptIds.push(r.conceptId)
    if (r.nuggetId) matchedNuggetIds.push(r.nuggetId)

    sources.push({
      index: sources.length + 1,
      kind: r.kind,
      title: r.title,
      subtitle: r.subtitle,
      snippet: r.snippet,
      href: buildSourceHref(r.kind, r.href, r.nuggetId, r.anchor),
      nuggetId: r.nuggetId,
      conceptId: r.conceptId,
      anchor: r.anchor ?? null,
    })
  }

  // Enrich with Concept edge readings (`NuggetConcept.note`) + persisted Insights
  const extraLines: string[] = []

  if (matchedConceptIds.length > 0) {
    const [conceptEdges, insights] = await Promise.all([
      prisma.nuggetConcept.findMany({
        where: { conceptId: { in: matchedConceptIds.slice(0, 5) }, note: { not: null } },
        include: {
          concept: { include: { labels: true } },
          nugget: { select: { id: true, title: true, contentHtml: true } },
        },
        orderBy: { relevance: 'desc' },
        take: 10,
      }),
      prisma.insight.findMany({
        where: {
          status: { not: 'dismissed' },
          anchorConceptId: { in: matchedConceptIds.slice(0, 5) },
        },
        orderBy: { createdAt: 'desc' },
        take: 4,
      }),
    ])

    for (const edge of conceptEdges) {
      if (!edge.note) continue
      const cLabel =
        edge.concept.labels.find(l => l.language === 'de')?.term ??
        edge.concept.labels[0]?.term ??
        'Konzept'
      const nTitle = edge.nugget.title || fallbackTitle(edge.nugget.contentHtml)
      extraLines.push(`- Konzept „${cLabel}“ in „${nTitle}“: ${edge.note}`)
    }

    for (const ins of insights) {
      if (sources.length >= 14) break
      sources.push({
        index: sources.length + 1,
        kind: 'insight',
        title: ins.title,
        subtitle: `Denkanstoß (${ins.kind})`,
        snippet: ins.body.slice(0, 220),
        href: ins.anchorConceptId ? `/concepts/${ins.anchorConceptId}` : '/concepts',
        conceptId: ins.anchorConceptId ?? undefined,
      })
    }
  } else {
    // Also surface any Insights whose title/body matches key tokens of the query
    const tokens = query
      .trim()
      .split(/\s+/)
      .filter(t => t.length >= 4)
      .slice(0, 3)
    if (tokens.length > 0) {
      const insights = await prisma.insight.findMany({
        where: {
          status: { not: 'dismissed' },
          OR: tokens.flatMap(t => [
            { title: { contains: t } },
            { body: { contains: t } },
          ]),
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
      })
      for (const ins of insights) {
        if (sources.length >= 14) break
        sources.push({
          index: sources.length + 1,
          kind: 'insight',
          title: ins.title,
          subtitle: `Denkanstoß (${ins.kind})`,
          snippet: ins.body.slice(0, 220),
          href: ins.anchorConceptId ? `/concepts/${ins.anchorConceptId}` : '/concepts',
          conceptId: ins.anchorConceptId ?? undefined,
        })
      }
    }
  }

  // Pull a few longer body excerpts for top matched nuggets if total context is sparse
  if (matchedNuggetIds.length > 0) {
    const topNuggets = await prisma.nugget.findMany({
      where: { id: { in: [...new Set(matchedNuggetIds)].slice(0, 3) } },
      select: { id: true, title: true, contentPlain: true },
    })
    for (const n of topNuggets) {
      const src = sources.find(s => s.nuggetId === n.id)
      if (src && n.contentPlain.length > src.snippet.length + 120) {
        extraLines.push(
          `Auszug aus [${src.index}] „${n.title}“: ${n.contentPlain.slice(0, 1200)}`,
        )
      }
    }
  }

  const numberedSources = sources.map(s => {
    const header = `[${s.index}] (${s.kind}) ${s.title}${s.subtitle ? ` — ${s.subtitle}` : ''}`
    return `${header}\n${s.snippet}`
  })

  const contextParts: string[] = []
  if (numberedSources.length > 0) {
    contextParts.push(`--- Gefundene Quellen aus deinem Bestand ---\n${numberedSources.join('\n\n')}`)
  } else {
    contextParts.push('--- Keine direkten Treffer im Wissensbestand gefunden ---')
  }
  if (extraLines.length > 0) {
    contextParts.push(`--- Zusätzliche Konzept-Lesarten & Kontext ---\n${extraLines.join('\n')}`)
  }

  return {
    sources,
    contextBlock: contextParts.join('\n\n'),
    semanticUsed: search.semanticUsed,
  }
}

/** Run a full "Frag dein Brain" conversational turn. */
export async function askBrain(args: {
  question: string
  history?: LlmMessage[]
  provider?: LlmProviderChoice
  localModel?: string
}): Promise<BrainChatReply> {
  const { sources, contextBlock, semanticUsed } = await gatherBrainContext(args.question)
  const history = (args.history ?? []).slice(-10)

  const reply = await generateLlmReply({
    system: `${BRAIN_SYSTEM_PROMPT}\n\n${contextBlock}`,
    messages: [...history, { role: 'user', content: args.question }],
    maxTokens: 1800,
    temperature: 0.35,
    provider: args.provider,
    localModel: args.localModel,
    geminiThinkingLevel: 'MEDIUM',
    operation: 'Frag dein Brain',
  })

  return {
    answer: reply.text,
    provider: reply.provider,
    providerLabel: reply.providerLabel,
    model: reply.model,
    semanticUsed,
    sources,
    aiUsage: reply.aiUsage,
  }
}
