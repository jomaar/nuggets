import { prisma } from './prisma'
import { CLAUDE_MODEL } from './anthropic'
import {
  generateStructuredLlmReply,
  hasAnyLlmConfigured,
  type AiUsageSummary,
  type LlmProviderChoice,
} from './llm'
import { normalizeToHtml, htmlToPlain } from './content'
import {
  findExactConceptMatch,
  formatConceptsCompact,
  prepareNoteTextForExtraction,
  selectCandidateConcepts,
  type ConceptCandidateInput,
} from './conceptRag'
import {
  canonicalizeTags,
  formatTaxonomyForPrompt,
  hasActiveTaxonomy,
  parseTagTaxonomy,
} from './tagTaxonomy'

const SYSTEM_PROMPT = `You are a knowledge graph assistant for a personal knowledge management app.
The user writes notes in German, English, or sometimes includes Greek/Hebrew theological terms.

Your task: analyze a new note, give it a title, link it to concepts, suggest tags, and extract URLs if present.

THE CORE PRINCIPLE — concepts are ABSTRACT, REUSABLE NODES, not statements about the note:
- A concept is a single, general, reusable idea that could plausibly recur across MANY unrelated notes.
- A concept is essentially a noun or named entity: "Logos", "Glaube", "Kreuzestheologie", "Hebräerbrief", "Demut". Authors, thinkers, and other persons are ordinary named-entity concepts too when central to the note — e.g. "Kafka", "Fromm", "Kierkegaard" — exactly like "Hebräerbrief" or "Platon" below.
- A concept is NEVER an interpretation, claim, or sentence about this note. It must not contain the note's specific spin.
  - WRONG (too specific, a statement): "Logos als Sprach- und Ausdrucksfähigkeit", "Glaube als Voraussetzung für Gotteserkenntnis"
  - RIGHT (abstract node): "Logos", "Glaube"
- Ask yourself: "Could a completely different note, on a different day, about a different source, legitimately point to this exact same node?" If no, it is too specific — generalize it.
- What THIS note specifically says about a concept does NOT belong in the concept. It belongs in the connection's "note" field (see below).

KNOWN ANTI-PATTERNS — recurring mistakes; never produce these as concepts:
- "X als Y" / "X as Y" (a reading): the concept is X alone; the reading "as Y" belongs in the connection note.
- "X vs. Y" / "X und Y" (a contrast or pairing): link X and Y as two SEPARATE concepts; the contrast belongs in their notes.
- Anything scoped to this text or its source ("X in Hebräer 12", "X bei Platon"): the concept is X; the scoping belongs in the note. (The source itself — "Hebräerbrief", "Platon" — may be its own concept if central.)
- "X (Autor)" / "X (Werk)" attribution suffix (e.g. "Despair (Kierkegaard)", "Der Process (Kafka)"): the concept is X alone ("Verzweiflung"/"Despair", "Der Process"). If the author/thinker is central enough to recur across notes, link them as their OWN separate concept ("Kierkegaard", "Kafka") instead of folding the name into the idea's label — never a parenthetical suffix on a different concept.
- Concept labels are typically 1–3 words. A longer label is almost always a statement in disguise — generalize it.
- For a well-known proper noun (book/work title, name) with more than one accepted spelling, use the WIDELY RECOGNIZED standard form rather than copying this note's specific orthography verbatim — so future notes about the same entity naturally reuse the same node instead of minting a spelling-variant duplicate.

NAMED-ENTITY-LINKING — strongly prefer reusing existing concepts:
- You receive the list of concepts already in the graph. Default to MATCHING an existing concept.
- Only mint a NEW concept when no existing node genuinely covers the idea. When unsure, match rather than create.
- Every NEW concept requires "whyNoExistingMatch": one short sentence on why no existing node covers it. If you cannot give a real reason, match an existing concept instead.
- Match across languages (ἀγάπη = Liebe = Love = the same concept node).
- Greek terms ἀγάπη, φιλία, ἔρως are DISTINCT concepts — never merge different Greek words.

The connection "note" field (REQUIRED for every concept, matched or new):
- The note's specific CLAIM or STANCE on the concept — the position this note takes, phrased so that a different note could AGREE with it or CONTRADICT it. Not a topic label ("erwähnt Demut"), but a proposition ("Demut ist Voraussetzung, nicht Folge des Gebets").
- Example: concept "Logos" + note "gelesen als menschliche Fähigkeit zu Sprache und Selbstausdruck" (a reading one could dispute), NOT "kommt im Text vor" (a topic).
- This is where ALL the specificity goes, and it is the raw material the app later reasons over to surface TENSIONS and OPEN QUESTIONS between notes — so make it a real assertion, not a restatement of the concept's definition.
- Same language as the note. One clause, not a paragraph. Always provide it, even when the reading feels obvious.

Other rules:
- Title: one short line (max 80 chars), in the same language as the note, capturing the core idea
- Tags: 2–4 short keywords in the note's language (e.g. "Gebet", "Motivation", "Leadership")
- sourceUrl: extract only if a URL is explicitly present in the note text — otherwise omit
- sourceLabel: short human-readable name for the source (e.g. "YouTube", "Wikipedia", "Buch", domain name)
- Only link concepts CENTRAL to the text — not briefly mentioned (minimum relevance: 0.3)
- Relevance scale: 1.0 = main topic, 0.7 = important supporting idea, 0.3 = briefly mentioned
- A note covering several distinct topics should link to several distinct abstract concepts, each with its own note
- Description (new concepts only): one concise, language-neutral sentence defining the concept itself (NOT this note's take) — also disambiguates homonyms
- Labels: detect the language of each term and tag it ("de", "en", "el" for Greek, "he" for Hebrew)`

const REVISION_PROMPT = `

Additionally, revise the note's content and return it as "revisedContent" (Markdown, same language as the note):
- Eliminate redundancy and conversational artifacts (questions, repetitions) without losing information
- Restructure for clarity (headings, paragraphs, lists where helpful)
- Shorten without information loss
- Preserve technical terms, direct quotes, and source references verbatim
- Preserve fenced code blocks (\`\`\` … \`\`\`) EXACTLY as they are, including their language tag — never rewrite, reformat, shorten or drop them. This applies especially to \`\`\`mermaid diagram blocks: the app renders them as diagrams, and any change to the code changes or breaks the diagram`

interface ExtractionOptions {
  domainId?: string | null
  reviseContent?: boolean
  /**
   * Optional per-note instruction from the user (Phase 5c). Steers how Claude
   * revises/condenses/filters THIS note (e.g. length limits, keep only certain
   * points). Passed as a high-priority system-prompt addition, never stored.
   */
  aiHint?: string
  /** Optional per-operation LLM provider ('auto' | 'local' | 'anthropic' | 'gemini'). */
  provider?: LlmProviderChoice
  /** Optional explicit LM Studio model ID on the Mac (auto-loaded over Tailscale if needed). */
  localModel?: string
}

interface ClauseResult {
  title: string
  tags: string[]
  sourceUrl?: string
  sourceLabel?: string
  revisedContent?: string
  existingConcepts: { id: string; relevance: number; note?: string }[]
  newConcepts: {
    description: string
    labels: { language: string; term: string }[]
    relevance: number
    note?: string
    whyNoExistingMatch?: string
  }[]
}

/**
 * Concept budget for one note, derived from its length: short notes get 3
 * concepts, long ones up to 8, and at most half the budget may be NEW nodes.
 * The numbers are injected into the prompt AND enforced on the response —
 * the model otherwise over-links (~8 edges per note, hardly any node reuse),
 * and without reused nodes no graph emerges.
 */
function conceptBudget(text: string): { maxTotal: number; maxNew: number } {
  const words = text.trim().split(/\s+/).length
  const maxTotal = Math.min(8, Math.max(3, 3 + Math.floor(words / 800)))
  return { maxTotal, maxNew: Math.ceil(maxTotal / 2) }
}

/**
 * Caps the model's selection to the budget: at most maxNew new concepts and
 * maxTotal edges overall, keeping the highest-relevance ones. Existing
 * concepts win ties — reuse beats minting new nodes.
 */
function enforceConceptBudget(result: ClauseResult, maxTotal: number, maxNew: number): {
  existingToLink: ClauseResult['existingConcepts']
  newToCreate: ClauseResult['newConcepts']
} {
  const candidates = [
    ...(result.existingConcepts ?? []).map(c => ({ isNew: false, relevance: c.relevance, concept: c })),
    ...[...(result.newConcepts ?? [])]
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, maxNew)
      .map(c => ({ isNew: true, relevance: c.relevance, concept: c })),
  ]
  candidates.sort((a, b) => (b.relevance - a.relevance) || (Number(a.isNew) - Number(b.isNew)))
  const kept = candidates.slice(0, maxTotal)
  return {
    existingToLink: kept.filter(c => !c.isNew).map(c => c.concept) as ClauseResult['existingConcepts'],
    newToCreate:    kept.filter(c => c.isNew).map(c => c.concept) as ClauseResult['newConcepts'],
  }
}

/**
 * Trailing " (CapitalizedWord)" attribution suffix — e.g. "Der Process (Kafka)".
 * Requires a single token of letters only (no digits, no internal space)
 * starting with an uppercase letter, anchored at the end. Deliberately does
 * NOT match lowercase transliteration glosses ("Prophet (prophētēs)") or
 * Bible references with a digit/space inside the parens ("... (Phil 1,21)").
 */
const ATTRIBUTION_SUFFIX_RE = /\s\((\p{Lu}[\p{L}'-]*)\)$/u

/** "X vs. Y" / "X versus Y" contrast — already forbidden, case-insensitive. */
const CONTRAST_RE = /\bvs\.?\b|\bversus\b/i

/**
 * Cheap, deterministic structural check over newly-minted concept labels —
 * NOT a second LLM call. Flags labels that slipped past the prompt rules.
 * Never throws; an empty result means no violations. Warning signal only —
 * must not block concept creation (extractAndLinkConcepts never throws,
 * always reports back).
 */
export function detectAntiPatternLabels(labels: string[]): string[] {
  const seen = new Set<string>()
  for (const label of labels) {
    if (ATTRIBUTION_SUFFIX_RE.test(label) || CONTRAST_RE.test(label)) seen.add(label)
  }
  return [...seen]
}

/**
 * Calls Claude to generate a title, extract concepts, optionally revise the content,
 * and link concepts to the nugget. Never throws — the nugget itself is already saved
 * by the time this runs, so a failure here must not fail the whole request. Instead
 * it's reported back so the caller can warn the user (silent failures used to leave
 * a nugget saved but unlinked from the knowledge graph with no indication why).
 */
export async function extractAndLinkConcepts(
  nuggetId: string,
  text: string,
  options: ExtractionOptions = {}
): Promise<{ ok: true; warning?: string; aiUsage?: AiUsageSummary } | { ok: false; error: string }> {
  if (!hasAnyLlmConfigured()) {
    console.warn('[concepts] No LLM provider configured — skipping extraction')
    return { ok: false, error: 'KI nicht konfiguriert (kein Anbieter hinterlegt).' }
  }
  if (!text.trim()) return { ok: true }

  const { domainId, reviseContent, aiHint, provider, localModel } = options

  try {
    // Cross-domain NEL (2026-07-25): every concept in the graph is offered for
    // matching, regardless of which domain(s) its existing edges are in. Domain
    // scoping used to isolate concepts into separate per-domain subgraphs (a
    // concept known only in another domain was invisible and got re-minted) —
    // that was actively harmful for genuinely cross-cutting ideas (e.g. a
    // literary reading and a biblical one both about "Schuld"/"Gewissen").
    // domainId is still used below to select the note's domain-specific prompt.
    const [existing, domain, settings] = await Promise.all([
      prisma.concept.findMany({
        include: {
          labels: { select: { language: true, term: true } },
          _count: { select: { nuggets: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      domainId
        ? prisma.domain.findUnique({ where: { id: domainId }, select: { domainPrompt: true } })
        : Promise.resolve(null),
      prisma.appSettings.findUnique({
        where: { id: 'global' },
        select: { globalPromptAddition: true, tagTaxonomy: true },
      }),
    ])

    const taxonomy = parseTagTaxonomy(settings?.tagTaxonomy)

    const allConceptInputs: ConceptCandidateInput[] = existing.map(c => ({
      id: c.id,
      description: c.description,
      labels: c.labels,
      degree: c._count.nuggets,
    }))

    // Hybrid RAG pre-selection (lexical + local e5 embeddings + hub prior):
    // keeps prompts compact (~1.2K tokens instead of 30K+ pretty-printed JSON)
    // so local Gemma 4 26B/31B runs reliably and cloud costs drop sharply.
    const { candidates, totalConcepts, semanticUsed } = await selectCandidateConcepts(
      text,
      allConceptInputs,
    )

    const noteForPrompt = prepareNoteTextForExtraction(text, Boolean(reviseContent))

    const candidateHeader =
      totalConcepts > candidates.length
        ? `Relevant existing concepts in the knowledge graph (${candidates.length} pre-selected from ${totalConcepts} total — use the exact ID inside [brackets]):`
        : `Existing concepts in the knowledge graph (${candidates.length} total — use the exact ID inside [brackets]):`

    const userMessage = candidates.length > 0
      ? `${candidateHeader}\n${formatConceptsCompact(candidates)}\n\nNew note to analyze:\n"${noteForPrompt}"`
      : `No existing concepts yet.\n\nNew note to analyze:\n"${noteForPrompt}"`

    // Concrete per-note budget numbers beat an abstract "be sparing" rule.
    const { maxTotal, maxNew } = conceptBudget(text)
    let systemPrompt = SYSTEM_PROMPT
    systemPrompt += `\n\nCONCEPT BUDGET for this note (hard limits, enforced after your response):
- Link at MOST ${maxTotal} concepts in total (existing + new combined).
- At MOST ${maxNew} of them may be NEW concepts.
- Fewer is better: pick only concepts central enough that a future, unrelated note could realistically link to the same node.`
    if (hasActiveTaxonomy(taxonomy)) {
      systemPrompt += `\n\n${formatTaxonomyForPrompt(taxonomy)}`
    }
    if (settings?.globalPromptAddition) systemPrompt += `\n\n${settings.globalPromptAddition}`
    if (domain?.domainPrompt) systemPrompt += `\n\n${domain.domainPrompt}`
    if (reviseContent) systemPrompt += REVISION_PROMPT
    // Per-note user instruction (Phase 5c) — appended last and framed as the
    // top-priority directive. Models otherwise tend to treat it as just one
    // more hint among the revision/domain/global rules and under-apply it, so
    // we state the override explicitly. The one thing it must NOT override is
    // the structural output contract (the JSON schema + its required fields) —
    // that interface has to stay stable regardless of what the user writes,
    // otherwise the response can't be parsed.
    if (aiHint?.trim())
      systemPrompt += `\n\nADDITIONAL INSTRUCTION FROM THE USER for THIS specific note. This instruction has the HIGHEST PRIORITY: it OVERRIDES every other content instruction above (the revision rules, the domain prompt and the global addition) wherever they conflict. Treat it as the primary directive when revising, condensing or filtering the content, and strictly honor any length or content limits it states — even if that contradicts the generic rules. The ONLY thing it may NOT change is the structural output contract: you must still return your result as valid JSON matching the required output schema with all of its required fields. User instruction: ${aiHint.trim()}`

    const llmRes = await generateStructuredLlmReply<Partial<ClauseResult>>({
      system: systemPrompt,
      userMessage,
      schemaName: 'save_concepts',
      schema: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: 'Short title summarizing the note (max 80 chars, same language as note)',
          },
          tags: {
            type: 'array',
            description: '2–4 short keyword tags in the note\'s language',
            items: { type: 'string' },
          },
          sourceUrl: {
            type: 'string',
            description: 'URL found verbatim in the note text — omit if no URL present',
          },
          sourceLabel: {
            type: 'string',
            description: 'Short human-readable source name (YouTube, Wikipedia, domain, …)',
          },
          revisedContent: {
            type: 'string',
            description: 'Revised, restructured Markdown version of the note — only include if content revision was requested in the instructions',
          },
          existingConcepts: {
            type: 'array',
            description: 'Existing concepts from the list that apply to this note.',
            items: {
              type: 'object',
              properties: {
                id:        { type: 'string', description: 'Exact ID from the existing list' },
                relevance: { type: 'number', description: '0.3–1.0' },
                note:      { type: 'string', description: "The note's specific claim/stance on the concept — a proposition that could agree or conflict with another note's reading, NOT a topic label (same language as note)" },
              },
              required: ['id', 'relevance', 'note'],
              additionalProperties: false,
            },
          },
          newConcepts: {
            type: 'array',
            description: 'New concepts not yet in the graph.',
            items: {
              type: 'object',
              properties: {
                description: { type: 'string', description: 'One concise language-neutral sentence' },
                labels: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      language: { type: 'string', description: 'ISO code: de, en, el, he, …' },
                      term:     { type: 'string' },
                    },
                    required: ['language', 'term'],
                    additionalProperties: false,
                  },
                },
                relevance: { type: 'number', description: '0.3–1.0' },
                note:      { type: 'string', description: "The note's specific claim/stance on the concept — a proposition that could agree or conflict with another note's reading, NOT a topic label (same language as note)" },
                whyNoExistingMatch: { type: 'string', description: 'One short sentence: why none of the existing concepts covers this idea' },
              },
              required: ['description', 'labels', 'relevance', 'note', 'whyNoExistingMatch'],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'tags', 'existingConcepts', 'newConcepts'],
        additionalProperties: false,
      },
      maxTokens: reviseContent ? 8192 : 4096,
      provider,
      localModel,
      anthropicModel: CLAUDE_MODEL,
      ...(provider === 'local' ? { timeoutMs: 120_000 } : {}),
      operation: reviseContent ? 'Analyse & Überarbeitung' : 'Konzept-Analyse',
    })

    const rawResult = llmRes.data
    const clampRelevance = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : 0.5

    // Normalize defensively: models occasionally emit duplicate (language, term)
    // labels within one new concept (which trips Prisma's @@unique constraint),
    // omit `description`, or duplicate an existing concept ID.
    const seenExistingIds = new Set<string>()
    const normalizedExisting: ClauseResult['existingConcepts'] = []
    if (Array.isArray(rawResult.existingConcepts)) {
      for (const ec of rawResult.existingConcepts) {
        if (!ec || typeof ec.id !== 'string' || !ec.id.trim() || seenExistingIds.has(ec.id)) continue
        seenExistingIds.add(ec.id)
        normalizedExisting.push({
          id: ec.id,
          relevance: clampRelevance(ec.relevance),
          note: typeof ec.note === 'string' && ec.note.trim() ? ec.note.trim() : undefined,
        })
      }
    }

    const normalizedNew: ClauseResult['newConcepts'] = []
    if (Array.isArray(rawResult.newConcepts)) {
      for (const nc of rawResult.newConcepts) {
        if (!nc || !Array.isArray(nc.labels)) continue
        const seenLabels = new Set<string>()
        const cleanLabels: { language: string; term: string }[] = []
        for (const l of nc.labels) {
          if (!l || typeof l.term !== 'string') continue
          const term = l.term.trim()
          const language = (typeof l.language === 'string' && l.language.trim() ? l.language.trim() : 'de').toLowerCase()
          if (!term) continue
          const dedupeKey = `${language}\u0000${term}`
          if (seenLabels.has(dedupeKey)) continue
          seenLabels.add(dedupeKey)
          cleanLabels.push({ language, term })
        }
        if (cleanLabels.length === 0) continue
        const description =
          typeof nc.description === 'string' && nc.description.trim()
            ? nc.description.trim()
            : cleanLabels[0].term
        normalizedNew.push({
          description,
          labels: cleanLabels,
          relevance: clampRelevance(nc.relevance),
          note: typeof nc.note === 'string' && nc.note.trim() ? nc.note.trim() : undefined,
          whyNoExistingMatch: typeof nc.whyNoExistingMatch === 'string' ? nc.whyNoExistingMatch.trim() : undefined,
        })
      }
    }

    const rawTags = Array.isArray(rawResult.tags)
      ? rawResult.tags.filter((t): t is string => typeof t === 'string')
      : []
    const result: ClauseResult = {
      title: typeof rawResult.title === 'string' ? rawResult.title : '',
      tags: hasActiveTaxonomy(taxonomy) ? canonicalizeTags(rawTags, taxonomy, false) : rawTags,
      sourceUrl: typeof rawResult.sourceUrl === 'string' ? rawResult.sourceUrl : undefined,
      sourceLabel: typeof rawResult.sourceLabel === 'string' ? rawResult.sourceLabel : undefined,
      revisedContent: typeof rawResult.revisedContent === 'string' ? rawResult.revisedContent : undefined,
      existingConcepts: normalizedExisting,
      newConcepts: normalizedNew,
    }

    // Persist paid cloud token usage (skip local LM Studio so cumulative USD stats stay accurate)
    if (llmRes.provider !== 'local') {
      await prisma.nugget.update({
        where: { id: nuggetId },
        data: {
          aiInputTokens:  { increment: llmRes.usage.inputTokens },
          aiOutputTokens: { increment: llmRes.usage.outputTokens },
        },
      })
    }

    // Update title, tags, and source URL (only fields not already set by the user)
    const nugget = await prisma.nugget.findUnique({
      where: { id: nuggetId },
      select: { title: true, tags: true, sourceUrl: true },
    })
    if (nugget) {
      const patch: Record<string, unknown> = {}
      if (result.title && !nugget.title)
        patch.title = result.title
      if (result.tags?.length && nugget.tags === '[]')
        patch.tags = JSON.stringify(result.tags)
      if (result.sourceUrl && !nugget.sourceUrl) {
        patch.sourceUrl = result.sourceUrl
        if (result.sourceLabel) patch.sourceLabel = result.sourceLabel
      }
      if (reviseContent && result.revisedContent?.trim()) {
        const contentHtml = normalizeToHtml(result.revisedContent)
        patch.contentMarkdown = result.revisedContent
        patch.contentHtml     = contentHtml
        patch.contentPlain    = htmlToPlain(contentHtml)
      }
      if (Object.keys(patch).length > 0)
        await prisma.nugget.update({ where: { id: nuggetId }, data: patch })
    }

    const { existingToLink, newToCreate } = enforceConceptBudget(result, maxTotal, maxNew)

    const flaggedLabels = detectAntiPatternLabels(
      newToCreate.flatMap(nc => nc.labels.map(l => l.term))
    )
    if (flaggedLabels.length > 0)
      console.warn(`[concepts] nugget ${nuggetId}: anti-pattern label(s) detected despite prompt rules: ${flaggedLabels.join(', ')}`)

    // Hand-made links (source "manual") are the owner's decision — the AI may
    // re-find the same concept, but must never overwrite that edge's note.
    const manualConceptIds = new Set(
      (await prisma.nuggetConcept.findMany({
        where: { nuggetId, source: 'manual' },
        select: { conceptId: true },
      })).map(link => link.conceptId)
    )

    // Link existing concepts
    const linkedIds = new Set<string>()
    for (const { id, relevance, note } of existingToLink) {
      if (!existing.find(c => c.id === id)) continue
      if (manualConceptIds.has(id)) continue
      await prisma.nuggetConcept.upsert({
        where: { nuggetId_conceptId: { nuggetId, conceptId: id } },
        update: { relevance, note: note ?? null },
        create: { nuggetId, conceptId: id, relevance, note: note ?? null },
      })
      linkedIds.add(id)
    }

    // Create new concepts and link them — deduplicating against the FULL
    // concept table first so a concept outside the RAG pre-selection slice is
    // reused instead of minted as a duplicate.
    let dedupedCount = 0
    for (const nc of newToCreate) {
      const exactMatch = findExactConceptMatch(nc.labels, allConceptInputs)
      if (exactMatch) {
        dedupedCount++
        if (!manualConceptIds.has(exactMatch.id) && !linkedIds.has(exactMatch.id)) {
          await prisma.nuggetConcept.upsert({
            where: { nuggetId_conceptId: { nuggetId, conceptId: exactMatch.id } },
            update: { relevance: nc.relevance, note: nc.note ?? null },
            create: { nuggetId, conceptId: exactMatch.id, relevance: nc.relevance, note: nc.note ?? null },
          })
          linkedIds.add(exactMatch.id)
        }
        continue
      }

      const concept = await prisma.concept.create({
        data: {
          description: nc.description,
          labels: {
            create: nc.labels.map(l => ({ language: l.language, term: l.term })),
          },
        },
      })
      await prisma.nuggetConcept.create({
        data: { nuggetId, conceptId: concept.id, relevance: nc.relevance, note: nc.note ?? null },
      })
      linkedIds.add(concept.id)
    }

    await prisma.nugget.update({ where: { id: nuggetId }, data: { analyzedAt: new Date() } })

    console.log(`[concepts] nugget ${nuggetId} (${llmRes.providerLabel}/${llmRes.model}): RAG ${candidates.length}/${totalConcepts} (semantic=${semanticUsed}), title="${result.title}", tags=${JSON.stringify(result.tags)}, ${existingToLink.length} matched, ${newToCreate.length - dedupedCount} new (${dedupedCount} deduped)`)
    return {
      ok: true,
      aiUsage: llmRes.aiUsage,
      ...(flaggedLabels.length > 0 && {
        warning: `Möglicher Namenskonflikt in neuen Konzepten: ${flaggedLabels.join(', ')}. Bitte in „Konzepte" prüfen.`,
      }),
    }
  } catch (err) {
    console.error('[concepts] extraction failed:', err)
    return { ok: false, error: err instanceof Error ? err.message : 'KI-Anfrage fehlgeschlagen.' }
  }
}
