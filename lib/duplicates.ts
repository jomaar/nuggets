import { embedTexts } from './embeddings'
import { normalizeConceptTerm } from './conceptRag'
import { parseNuggetTags } from './tagTaxonomy'
import { fallbackTitle } from './content'

/**
 * Near-duplicate & copy detection for Nuggets.
 *
 * Combines three zero-LLM-cost signals to group similar/copied nuggets:
 *   1. Word 3-gram containment & Jaccard overlap (catches copied paragraphs and
 *      subset/superset versions where one note is a condensed/expanded copy)
 *   2. Normalized title similarity
 *   3. Semantic embedding cosine similarity via the local `nuggets-embed`
 *      daemon (catches heavily rephrased whole-nugget AI polishes; gracefully
 *      degrades when the daemon is offline)
 */

export interface DuplicateNuggetInput {
  id: string
  title: string
  contentHtml: string
  contentPlain: string
  tags: string
  sourceUrl: string | null
  sourceLabel: string | null
  aiChatUrl: string | null
  dossierMeta: string | null
  domainId: string | null
  domain: { id: string; name: string; slug: string; icon: string | null; color: string | null } | null
  createdAt: Date
  updatedAt: Date
  bookmarksCount: number
  annotationsCount: number
  conceptsCount: number
  shortLinksCount: number
}

export interface DuplicateNuggetSummary {
  id: string
  title: string
  tags: string[]
  domain: { id: string; name: string; slug: string; icon: string | null; color: string | null } | null
  isBible: boolean
  isDossier: boolean
  words: number
  chars: number
  headings: number
  mermaidBlocks: number
  tables: number
  marksCount: number
  bookmarksCount: number
  annotationsCount: number
  conceptsCount: number
  shortLinksCount: number
  hasSourceUrl: boolean
  hasAiChatUrl: boolean
  createdAt: string
  updatedAt: string
  /** Short plain-text preview for quick visual inspection. */
  excerpt: string
  /** Deterministic richness score used to sort the strongest candidate first. */
  richnessScore: number
}

export interface DuplicatePairScore {
  aId: string
  bId: string
  score: number
  semanticScore: number | null
  containmentScore: number
  jaccardScore: number
  titleScore: number
}

export interface DuplicateCluster {
  id: string
  maxScore: number
  avgScore: number
  maxSemantic: number | null
  maxContainment: number
  items: DuplicateNuggetSummary[]
  pairs: DuplicatePairScore[]
}

export interface DuplicateScanResult {
  clusters: DuplicateCluster[]
  totalNuggets: number
  semanticUsed: boolean
  threshold: number
}

const DEFAULT_THRESHOLD = 0.72
const MAX_CLUSTER_SIZE = 6
const EMBED_BATCH_SIZE = 64

interface CachedDocVectors {
  sig: string
  vectors: Float32Array[]
}

const globalForDupes = globalThis as unknown as {
  __nuggetsDupeVecCache?: Map<string, CachedDocVectors>
}
const docVecCache: Map<string, CachedDocVectors> =
  globalForDupes.__nuggetsDupeVecCache ??
  (globalForDupes.__nuggetsDupeVecCache = new Map<string, CachedDocVectors>())

/** Count inline highlights & colour underlines matching MARK_SELECTOR (`mark, u[data-color]`). */
export function countInlineMarks(html: string): number {
  const markTags = html.match(/<mark\b/gi)?.length ?? 0
  const ulTags = html.match(/<u\b[^>]*\bdata-color=/gi)?.length ?? 0
  return markTags + ulTags
}

export function extractNuggetMetrics(n: DuplicateNuggetInput): DuplicateNuggetSummary {
  const title = n.title || fallbackTitle(n.contentHtml)
  const plain = n.contentPlain.trim()
  const words = plain ? plain.split(/\s+/).length : 0
  const chars = plain.length
  const headings = n.contentHtml.match(/<h[1-6]\b/gi)?.length ?? 0
  const tables = n.contentHtml.match(/<table\b/gi)?.length ?? 0
  const mermaidBlocks =
    (n.contentHtml.match(/class="[^"]*language-mermaid[^"]*"/gi)?.length ?? 0) +
    (n.contentHtml.match(/data-mermaid=/gi)?.length ?? 0)
  const marksCount = countInlineMarks(n.contentHtml)
  const isBible = n.contentHtml.includes('data-verse=')
  const isDossier = Boolean(n.dossierMeta && n.dossierMeta.trim())
  const tags = parseNuggetTags(n.tags)

  // Transparent heuristic: user effort (marks/comments/bookmarks) + content richness + structure
  const richnessScore =
    marksCount * 12 +
    n.annotationsCount * 18 +
    n.bookmarksCount * 10 +
    Math.min(words, 4000) * 0.04 +
    headings * 6 +
    mermaidBlocks * 10 +
    tables * 6 +
    (n.sourceUrl ? 4 : 0) +
    (n.aiChatUrl ? 3 : 0)

  return {
    id: n.id,
    title,
    tags,
    domain: n.domain,
    isBible,
    isDossier,
    words,
    chars,
    headings,
    mermaidBlocks,
    tables,
    marksCount,
    bookmarksCount: n.bookmarksCount,
    annotationsCount: n.annotationsCount,
    conceptsCount: n.conceptsCount,
    shortLinksCount: n.shortLinksCount,
    hasSourceUrl: Boolean(n.sourceUrl),
    hasAiChatUrl: Boolean(n.aiChatUrl),
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
    excerpt: plain.replace(/\s+/g, ' ').slice(0, 220),
    richnessScore: Math.round(richnessScore),
  }
}

function tokenizeNormalized(text: string): string[] {
  const norm = normalizeConceptTerm(text)
  return norm.split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2)
}

/** Build word 3-gram shingles (capped for huge Bible books so comparison stays O(1) fast). */
function buildWordShingles(tokens: string[]): Set<string> {
  const set = new Set<string>()
  const limit = Math.min(tokens.length, 2_500)
  if (limit < 3) {
    for (let i = 0; i < limit; i++) set.add(tokens[i])
    return set
  }
  for (let i = 0; i <= limit - 3; i++) {
    set.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`)
  }
  return set
}

function shingleOverlap(a: Set<string>, b: Set<string>): { containment: number; jaccard: number } {
  if (a.size === 0 || b.size === 0) return { containment: 0, jaccard: 0 }
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let inter = 0
  for (const s of small) {
    if (large.has(s)) inter++
  }
  if (inter === 0) return { containment: 0, jaccard: 0 }
  const union = a.size + b.size - inter
  return {
    containment: inter / small.size,
    jaccard: union > 0 ? inter / union : 0,
  }
}

function titleSimilarity(aTitle: string, bTitle: string): number {
  const aNorm = normalizeConceptTerm(aTitle)
  const bNorm = normalizeConceptTerm(bTitle)
  if (!aNorm || !bNorm) return 0
  if (aNorm === bNorm) return 1
  if (aNorm.length >= 8 && bNorm.length >= 8 && (aNorm.includes(bNorm) || bNorm.includes(aNorm))) {
    return 0.88
  }
  const aToks = new Set(aNorm.split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3))
  const bToks = new Set(bNorm.split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3))
  if (aToks.size === 0 || bToks.size === 0) return 0
  let inter = 0
  for (const t of aToks) {
    if (bToks.has(t)) inter++
  }
  return (2 * inter) / (aToks.size + bToks.size)
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length)
  let sum = 0
  for (let i = 0; i < len; i++) sum += a[i] * b[i]
  return sum
}

/** Build up to 2 representative windows (title + start, and middle/tail) for semantic embedding. */
function buildEmbeddingWindows(title: string, plain: string): string[] {
  const clean = plain.replace(/\s+/g, ' ').trim()
  const head = `${title}. ${clean.slice(0, 900)}`.trim()
  if (clean.length <= 1_400) return [head]
  const midStart = Math.max(900, Math.floor(clean.length / 2) - 450)
  const second = `${title}. ${clean.slice(midStart, midStart + 900)}`.trim()
  return [head, second]
}

async function computeSemanticMatrix(
  inputs: DuplicateNuggetInput[],
  summaries: DuplicateNuggetSummary[],
): Promise<Map<string, Float32Array[]> | null> {
  if (inputs.length < 2) return null
  try {
    const missingItems: { id: string; sig: string; windows: string[] }[] = []

    inputs.forEach((n, idx) => {
      const sig = `${n.updatedAt.toISOString()}:${n.contentPlain.length}:${summaries[idx].title}`
      const cached = docVecCache.get(n.id)
      if (!cached || cached.sig !== sig) {
        missingItems.push({
          id: n.id,
          sig,
          windows: buildEmbeddingWindows(summaries[idx].title, n.contentPlain),
        })
      }
    })

    // Flatten missing windows into batched HTTP calls to the local e5 daemon
    const flatTexts: string[] = []
    const windowRanges: { id: string; sig: string; start: number; count: number }[] = []
    for (const item of missingItems) {
      windowRanges.push({
        id: item.id,
        sig: item.sig,
        start: flatTexts.length,
        count: item.windows.length,
      })
      flatTexts.push(...item.windows)
    }

    const allVecs: Float32Array[] = []
    for (let i = 0; i < flatTexts.length; i += EMBED_BATCH_SIZE) {
      const slice = flatTexts.slice(i, i + EMBED_BATCH_SIZE)
      const vecs = await embedTexts(slice, 'passage')
      allVecs.push(...vecs)
    }

    for (const r of windowRanges) {
      const vecs = allVecs.slice(r.start, r.start + r.count)
      if (vecs.length === r.count) {
        docVecCache.set(r.id, { sig: r.sig, vectors: vecs })
      }
    }

    // Prune deleted nuggets from cache
    if (docVecCache.size > inputs.length + 100) {
      const live = new Set(inputs.map(n => n.id))
      for (const id of docVecCache.keys()) {
        if (!live.has(id)) docVecCache.delete(id)
      }
    }

    const result = new Map<string, Float32Array[]>()
    for (const n of inputs) {
      const cached = docVecCache.get(n.id)
      if (cached) result.set(n.id, cached.vectors)
    }
    return result
  } catch {
    return null
  }
}

function semanticDocSimilarity(aVecs: Float32Array[] | undefined, bVecs: Float32Array[] | undefined): number | null {
  if (!aVecs?.length || !bVecs?.length) return null
  // Average best-matching similarity symmetrically across windows
  let sumA = 0
  for (const va of aVecs) {
    let best = 0
    for (const vb of bVecs) {
      const s = dotProduct(va, vb)
      if (s > best) best = s
    }
    sumA += best
  }
  let sumB = 0
  for (const vb of bVecs) {
    let best = 0
    for (const va of aVecs) {
      const s = dotProduct(va, vb)
      if (s > best) best = s
    }
    sumB += best
  }
  return Math.max(0, Math.min(1, (sumA / aVecs.length + sumB / bVecs.length) / 2))
}

/**
 * Scan all nuggets and group near-duplicates / overlapping versions into
 * ranked clusters. Uses embeddings when `nuggets-embed` is online and degrades
 * cleanly to lexical 3-gram containment + title overlap otherwise.
 */
export async function computeDuplicateClusters(
  inputs: DuplicateNuggetInput[],
  options: {
    threshold?: number
    useEmbeddings?: boolean
  } = {},
): Promise<DuplicateScanResult> {
  const threshold = Math.max(0.5, Math.min(0.95, options.threshold ?? DEFAULT_THRESHOLD))
  const summaries = inputs.map(extractNuggetMetrics)
  const shingles = inputs.map(n => buildWordShingles(tokenizeNormalized(n.contentPlain)))

  const vecMap =
    options.useEmbeddings === false
      ? null
      : await computeSemanticMatrix(inputs, summaries)
  const semanticUsed = vecMap !== null

  const edges: DuplicatePairScore[] = []

  for (let i = 0; i < inputs.length; i++) {
    const si = summaries[i]
    for (let j = i + 1; j < inputs.length; j++) {
      const sj = summaries[j]

      // Don't mix raw verse-marked Bible books with study notes (they share
      // biblical quotes/headings but are structurally distinct document kinds).
      if (si.isBible !== sj.isBible) continue

      const { containment, jaccard } = shingleOverlap(shingles[i], shingles[j])
      const titleScore = titleSimilarity(si.title, sj.title)
      const semanticScore = vecMap ? semanticDocSimilarity(vecMap.get(si.id), vecMap.get(sj.id)) : null

      // Combine signals:
      // - High textual containment alone catches subset/expanded copies
      // - High semantic similarity + moderate title/overlap catches full AI rewrites
      const lexicalComposite = 0.68 * containment + 0.20 * jaccard + 0.12 * titleScore
      let score: number
      if (semanticScore !== null) {
        // Note: multilingual-e5-small cosine scores for same-domain theological
        // texts sit around 0.80–0.85 even for distinct topics; rescale the
        // meaningful top band [0.78..0.98] -> [0..1] so only genuinely close
        // versions trigger semantic matches without false positives.
        const calibratedSem = Math.max(0, Math.min(1, (semanticScore - 0.78) / 0.19))
        const semanticComposite = 0.62 * calibratedSem + 0.20 * containment + 0.18 * titleScore
        score = Math.max(lexicalComposite, semanticComposite)
      } else {
        const titleBoosted = titleScore >= 0.7 ? 0.50 * titleScore + 0.50 * containment : 0
        score = Math.max(lexicalComposite, titleBoosted)
      }

      // Guard against tiny empty drafts matching by chance
      if (Math.min(si.words, sj.words) < 12 && titleScore < 0.85 && containment < 0.8) {
        continue
      }

      if (score >= threshold) {
        edges.push({
          aId: si.id,
          bId: sj.id,
          score: Number(score.toFixed(3)),
          semanticScore: semanticScore !== null ? Number(semanticScore.toFixed(3)) : null,
          containmentScore: Number(containment.toFixed(3)),
          jaccardScore: Number(jaccard.toFixed(3)),
          titleScore: Number(titleScore.toFixed(3)),
        })
      }
    }
  }

  // Greedy bounded clustering (strongest edges first, max 6 nuggets per cluster
  // so a loose threshold never collapses unrelated notes into one giant blob).
  edges.sort((a, b) => b.score - a.score)

  const clusterOf = new Map<string, number>()
  const membersOf = new Map<number, Set<string>>()
  let nextClusterId = 1

  for (const edge of edges) {
    const ca = clusterOf.get(edge.aId)
    const cb = clusterOf.get(edge.bId)

    if (ca === undefined && cb === undefined) {
      const cid = nextClusterId++
      clusterOf.set(edge.aId, cid)
      clusterOf.set(edge.bId, cid)
      membersOf.set(cid, new Set([edge.aId, edge.bId]))
    } else if (ca !== undefined && cb === undefined) {
      const setA = membersOf.get(ca)!
      if (setA.size < MAX_CLUSTER_SIZE) {
        setA.add(edge.bId)
        clusterOf.set(edge.bId, ca)
      }
    } else if (ca === undefined && cb !== undefined) {
      const setB = membersOf.get(cb)!
      if (setB.size < MAX_CLUSTER_SIZE) {
        setB.add(edge.aId)
        clusterOf.set(edge.aId, cb)
      }
    } else if (ca !== undefined && cb !== undefined && ca !== cb) {
      const setA = membersOf.get(ca)!
      const setB = membersOf.get(cb)!
      if (setA.size + setB.size <= MAX_CLUSTER_SIZE) {
        for (const id of setB) {
          setA.add(id)
          clusterOf.set(id, ca)
        }
        membersOf.delete(cb)
      }
    }
  }

  const summaryById = new Map(summaries.map(s => [s.id, s]))
  const clusters: DuplicateCluster[] = []

  for (const [cid, memberSet] of membersOf.entries()) {
    if (memberSet.size < 2) continue
    const clusterPairs = edges.filter(e => memberSet.has(e.aId) && memberSet.has(e.bId))
    if (clusterPairs.length === 0) continue

    const items = [...memberSet]
      .map(id => summaryById.get(id)!)
      .sort((a, b) => b.richnessScore - a.richnessScore || b.words - a.words)

    const maxScore = Math.max(...clusterPairs.map(p => p.score))
    const avgScore = Number(
      (clusterPairs.reduce((sum, p) => sum + p.score, 0) / clusterPairs.length).toFixed(3),
    )
    const semScores = clusterPairs.map(p => p.semanticScore).filter((s): s is number => s !== null)
    const maxSemantic = semScores.length > 0 ? Math.max(...semScores) : null
    const maxContainment = Math.max(...clusterPairs.map(p => p.containmentScore))

    clusters.push({
      id: `cluster-${cid}`,
      maxScore,
      avgScore,
      maxSemantic,
      maxContainment,
      items,
      pairs: clusterPairs,
    })
  }

  clusters.sort((a, b) => b.maxScore - a.maxScore || b.items.length - a.items.length)

  return {
    clusters,
    totalNuggets: inputs.length,
    semanticUsed,
    threshold,
  }
}

/** Merge tags and optional source metadata across a group of similar nuggets. */
export function mergeClusterMetadata(
  nuggets: {
    id: string
    title: string
    tags: string
    sourceUrl: string | null
    sourceLabel: string | null
    aiChatUrl: string | null
    domainId: string | null
    dossierMeta: string | null
  }[],
  baseId?: string,
): {
  title: string
  tags: string[]
  sourceUrl: string | null
  sourceLabel: string | null
  aiChatUrl: string | null
  domainId: string | null
  dossierMeta: string | null
} {
  const ordered = baseId
    ? [...nuggets].sort((a, b) => (a.id === baseId ? -1 : b.id === baseId ? 1 : 0))
    : nuggets

  const seenTags = new Set<string>()
  const mergedTags: string[] = []
  for (const n of ordered) {
    for (const t of parseNuggetTags(n.tags)) {
      const lower = t.toLowerCase()
      if (!seenTags.has(lower)) {
        seenTags.add(lower)
        mergedTags.push(t)
      }
    }
  }

  const pick = <K extends 'sourceUrl' | 'sourceLabel' | 'aiChatUrl' | 'domainId' | 'dossierMeta'>(key: K) => {
    for (const n of ordered) {
      if (n[key]) return n[key]
    }
    return null
  }

  return {
    title: ordered.find(n => n.title.trim())?.title.trim() ?? '',
    tags: mergedTags,
    sourceUrl: pick('sourceUrl'),
    sourceLabel: pick('sourceLabel'),
    aiChatUrl: pick('aiChatUrl'),
    domainId: pick('domainId'),
    dossierMeta: pick('dossierMeta'),
  }
}
