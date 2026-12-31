import { embedTexts } from './embeddings'

export interface ConceptCandidateInput {
  id: string
  description: string
  labels: { language: string; term: string }[]
  /** Number of nuggets currently linked to this concept (graph hub prior). */
  degree?: number
}

export interface ConceptSelectionResult {
  candidates: ConceptCandidateInput[]
  totalConcepts: number
  semanticUsed: boolean
}

const DEFAULT_MAX_CANDIDATES = 60
const DEFAULT_HUB_RESERVE = 8
const EMBED_BATCH_SIZE = 128
const MAX_EXTRACTION_CHARS_WITHOUT_REVISION = 22_000

interface CachedConceptVector {
  sig: string
  vector: Float32Array
}

// Keep concept embeddings warm across requests (and Next.js HMR reloads) so
// incremental concept extraction only embeds newly created/edited concepts.
const globalForConceptRag = globalThis as unknown as {
  __nuggetsConceptVecCache?: Map<string, CachedConceptVector>
}
const conceptVecCache: Map<string, CachedConceptVector> =
  globalForConceptRag.__nuggetsConceptVecCache ??
  (globalForConceptRag.__nuggetsConceptVecCache = new Map<string, CachedConceptVector>())

const STOPWORDS = new Set([
  'aber', 'alle', 'allem', 'allen', 'aller', 'alles', 'also', 'andere', 'anderen',
  'anderer', 'auch', 'auf', 'aus', 'bei', 'beim', 'bin', 'bis', 'dann', 'das',
  'dass', 'dazu', 'dem', 'den', 'denn', 'der', 'des', 'dessen', 'dich', 'die',
  'dies', 'diese', 'diesem', 'diesen', 'dieser', 'dieses', 'doch', 'dort', 'durch',
  'ein', 'eine', 'einem', 'einen', 'einer', 'eines', 'er', 'es', 'etwas', 'euch',
  'für', 'fur', 'gibt', 'habe', 'haben', 'hat', 'hatte', 'hier', 'ich', 'ihm',
  'ihn', 'ihr', 'ihre', 'im', 'in', 'ist', 'kann', 'kein', 'keine', 'man', 'mehr',
  'mein', 'mich', 'mir', 'mit', 'nach', 'nicht', 'noch', 'nur', 'oder', 'ohne',
  'sehr', 'sein', 'seine', 'seinen', 'sich', 'sie', 'sind', 'so', 'soll', 'uber',
  'über', 'und', 'uns', 'unter', 'vom', 'von', 'vor', 'war', 'was', 'welche',
  'wenn', 'wer', 'werden', 'wie', 'wieder', 'will', 'wir', 'wird', 'wo', 'zu',
  'zum', 'zur', 'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'not',
])

/**
 * Diacritic- and case-insensitive normalization covering German, English,
 * Greek (normalizing final sigma `ς → σ` and polytonic accents), and Hebrew
 * (stripping niqqud/cantillation marks).
 */
export function normalizeConceptTerm(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u0591-\u05C7]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function extractNoteKeywordSet(normText: string): Set<string> {
  const counts = new Map<string, number>()
  for (const raw of normText.split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue
    counts.set(raw, (counts.get(raw) ?? 0) + 1)
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 120)
    .map(([token]) => token)
  return new Set(top)
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length)
  let sum = 0
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/** Sample up to 3 representative ~800-char windows (start, middle, end) for query embedding. */
function buildNoteQueryWindows(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  if (clean.length <= 1_000) return [clean]

  const windows: string[] = [clean.slice(0, 850)]
  if (clean.length > 2_200) {
    const midStart = Math.max(850, Math.floor(clean.length / 2) - 400)
    windows.push(clean.slice(midStart, midStart + 800))
  }
  const tailStart = Math.max(clean.length - 800, 850)
  if (tailStart > 850) {
    windows.push(clean.slice(tailStart))
  }
  return windows
}

function conceptSignature(c: ConceptCandidateInput): string {
  const labelPart = c.labels.map(l => l.term).join(' / ')
  return `${labelPart} — ${c.description}`.slice(0, 320)
}

async function computeSemanticScores(
  text: string,
  concepts: ConceptCandidateInput[],
): Promise<Map<string, number> | null> {
  const queryWindows = buildNoteQueryWindows(text)
  if (queryWindows.length === 0 || concepts.length === 0) return null

  try {
    // Identify concepts missing from cache or whose labels/description changed
    const missing: { id: string; sig: string }[] = []
    for (const c of concepts) {
      const sig = conceptSignature(c)
      const cached = conceptVecCache.get(c.id)
      if (!cached || cached.sig !== sig) {
        missing.push({ id: c.id, sig })
      }
    }

    // Batch-embed missing concepts as passages
    for (let i = 0; i < missing.length; i += EMBED_BATCH_SIZE) {
      const chunk = missing.slice(i, i + EMBED_BATCH_SIZE)
      const vecs = await embedTexts(
        chunk.map(item => item.sig),
        'passage',
      )
      chunk.forEach((item, idx) => {
        if (vecs[idx]) {
          conceptVecCache.set(item.id, { sig: item.sig, vector: vecs[idx] })
        }
      })
    }

    // Prune deleted concepts from cache so memory stays bounded
    if (conceptVecCache.size > concepts.length + 100) {
      const liveIds = new Set(concepts.map(c => c.id))
      for (const id of conceptVecCache.keys()) {
        if (!liveIds.has(id)) conceptVecCache.delete(id)
      }
    }

    // Embed the note's query windows in a single daemon round trip
    const queryVecs = await embedTexts(queryWindows, 'query')
    if (queryVecs.length === 0) return null

    const scores = new Map<string, number>()
    for (const c of concepts) {
      const entry = conceptVecCache.get(c.id)
      if (!entry) continue
      let best = 0
      for (const qv of queryVecs) {
        const sim = dotProduct(qv, entry.vector)
        if (sim > best) best = sim
      }
      scores.set(c.id, best)
    }
    return scores
  } catch {
    // Local embedding daemon offline or unavailable — caller degrades cleanly to lexical + hub scoring
    return null
  }
}

/**
 * Hybrid RAG pre-selection of existing knowledge-graph concepts for a note.
 *
 * Instead of dumping hundreds of concepts as pretty-printed JSON into every
 * extraction prompt (which blows up local Gemma 4 26B/31B context windows and
 * adds heavy cloud token cost), selects the top ~60 most relevant candidates
 * by combining:
 *   1. Exact / substring lexical matches (German, English, Greek, Hebrew)
 *   2. Semantic similarity via the local `nuggets-embed` daemon (cached)
 *   3. A light hub-degree prior + reserved top-hub slots for recurring themes
 *
 * Gracefully degrades to lexical + hub scoring when `nuggets-embed` is offline.
 */
export async function selectCandidateConcepts(
  text: string,
  allConcepts: ConceptCandidateInput[],
  options: {
    maxCandidates?: number
    hubReserve?: number
    useEmbeddings?: boolean
  } = {},
): Promise<ConceptSelectionResult> {
  const maxCandidates = Math.max(10, options.maxCandidates ?? DEFAULT_MAX_CANDIDATES)
  const hubReserve = Math.min(options.hubReserve ?? DEFAULT_HUB_RESERVE, Math.floor(maxCandidates / 4))
  const totalConcepts = allConcepts.length

  if (totalConcepts <= maxCandidates) {
    return {
      candidates: allConcepts,
      totalConcepts,
      semanticUsed: false,
    }
  }

  const normText = normalizeConceptTerm(text)
  const noteKeywords = extractNoteKeywordSet(normText)
  const semanticScores =
    options.useEmbeddings === false ? null : await computeSemanticScores(text, allConcepts)
  const semanticUsed = semanticScores !== null

  const scored = allConcepts.map(c => {
    let lexicalScore = 0

    for (const label of c.labels) {
      const normLabel = normalizeConceptTerm(label.term)
      if (normLabel.length < 2) continue
      if (normText.includes(normLabel)) {
        // Distinguish exact word-boundary hit from compound substring hit
        const boundaryRe = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(normLabel)}($|[^\\p{L}\\p{N}])`, 'u')
        if (boundaryRe.test(normText)) {
          lexicalScore = Math.max(lexicalScore, 1.25)
        } else if (normLabel.length >= 4) {
          lexicalScore = Math.max(lexicalScore, 0.75)
        }
      }
    }

    // Token overlap against labels + description (catches paraphrases/inflections)
    if (noteKeywords.size > 0) {
      const conceptTokens = normalizeConceptTerm(
        `${c.labels.map(l => l.term).join(' ')} ${c.description}`,
      )
        .split(/[^\p{L}\p{N}]+/u)
        .filter(t => t.length >= 3 && !STOPWORDS.has(t))

      if (conceptTokens.length > 0) {
        let hits = 0
        for (const t of conceptTokens) {
          if (noteKeywords.has(t)) hits++
        }
        if (hits > 0) {
          lexicalScore += Math.min(0.4, (hits / Math.min(conceptTokens.length, 6)) * 0.4)
        }
      }
    }

    const semanticScore = semanticScores?.get(c.id) ?? 0
    const hubPrior = 0.04 * Math.log1p(Math.max(0, c.degree ?? 0))
    const totalScore = lexicalScore + semanticScore + hubPrior

    return { concept: c, totalScore, degree: c.degree ?? 0 }
  })

  scored.sort((a, b) => b.totalScore - a.totalScore || b.degree - a.degree)

  const chosen = new Map<string, ConceptCandidateInput>()
  const primaryLimit = Math.max(1, maxCandidates - hubReserve)

  for (const item of scored.slice(0, primaryLimit)) {
    chosen.set(item.concept.id, item.concept)
  }

  // Reserve a few slots for the graph's most central hub concepts so overarching
  // themes stay visible even when phrased indirectly.
  if (hubReserve > 0) {
    const byHub = [...scored].sort((a, b) => b.degree - a.degree || b.totalScore - a.totalScore)
    let addedHubs = 0
    for (const item of byHub) {
      if (addedHubs >= hubReserve || chosen.size >= maxCandidates) break
      if (item.degree <= 0) break
      if (!chosen.has(item.concept.id)) {
        chosen.set(item.concept.id, item.concept)
        addedHubs++
      }
    }
  }

  // Fill any remaining slots (if fewer than hubReserve hubs existed) with next best scored
  for (const item of scored.slice(primaryLimit)) {
    if (chosen.size >= maxCandidates) break
    if (!chosen.has(item.concept.id)) {
      chosen.set(item.concept.id, item.concept)
    }
  }

  return {
    candidates: [...chosen.values()],
    totalConcepts,
    semanticUsed,
  }
}

/**
 * Compact 1-line-per-concept serialization (~3–4× fewer tokens than indented
 * JSON while keeping exact concept IDs unmistakable for local and cloud LLMs).
 */
export function formatConceptsCompact(concepts: ConceptCandidateInput[]): string {
  return concepts
    .map(c => {
      const labels = c.labels.map(l => `${l.term} (${l.language})`).join(', ')
      const desc = c.description.replace(/\s+/g, ' ').trim().slice(0, 140)
      return `- [${c.id}] ${labels}: ${desc}`
    })
    .join('\n')
}

/**
 * Guards local models (e.g. Gemma 4 26B/31B) against oversized raw documents
 * (such as an entire Bible book) during pure concept/tag extraction. When
 * `reviseContent` is true, returns the full text untouched.
 */
export function prepareNoteTextForExtraction(text: string, reviseContent: boolean): string {
  if (reviseContent || text.length <= MAX_EXTRACTION_CHARS_WITHOUT_REVISION) {
    return text
  }
  const head = text.slice(0, 12_000)
  const midStart = Math.max(12_000, Math.floor(text.length / 2) - 2_500)
  const mid = text.slice(midStart, midStart + 5_000)
  const tail = text.slice(text.length - 5_000)
  return (
    `${head}\n\n[… Mittelteil gekürzt (${text.length.toLocaleString('de-DE')} Zeichen gesamt) …]\n\n` +
    `${mid}\n\n[… weiterer Abschnitt gekürzt …]\n\n${tail}`
  )
}

/**
 * Exact normalized-label deduplication against the FULL concept table.
 *
 * Even if an existing concept was outside the top-60 RAG candidates and the LLM
 * proposed it under `newConcepts`, this catches exact label collisions before a
 * duplicate node is created. Preserves distinct Greek lemmas (`el` terms only
 * match identical normalized Greek spellings).
 */
export function findExactConceptMatch(
  newLabels: { language: string; term: string }[],
  allConcepts: ConceptCandidateInput[],
): ConceptCandidateInput | null {
  if (newLabels.length === 0 || allConcepts.length === 0) return null

  const wanted = new Set<string>()
  for (const l of newLabels) {
    const norm = normalizeConceptTerm(l.term)
    if (norm.length >= 2) wanted.add(norm)
  }
  if (wanted.size === 0) return null

  for (const concept of allConcepts) {
    for (const label of concept.labels) {
      const norm = normalizeConceptTerm(label.term)
      if (wanted.has(norm)) {
        return concept
      }
    }
  }
  return null
}
