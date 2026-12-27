import { prisma } from '@/lib/prisma'
import { fallbackTitle } from '@/lib/content'
import { parseDossierMeta } from '@/lib/dossierMeta'
import { embedTexts } from '@/lib/embeddings'
import { getNearbyIndex } from '@/lib/nearbyIndex'
import { detectBookKeyFromTitle, extractVerseFromBibleHtml, parseBibleReference } from '@/lib/bibleRefs'
import type { AnchorToken } from '@/lib/bookmarkLink'

/**
 * Hybrid Knowledge Search (Phase B / Stufe 1 — `Cmd+K` Quick Search).
 *
 * Combines up to 6 retrieval signals in one fast, read-only GET call:
 *   1. Bible reference resolution (exact verse inside the user's Bible nuggets)
 *   2. Semantic `KnowledgeUnit` embeddings (paragraphs, marks, comments via local daemon)
 *   3. Concepts (`Concept.description` + `ConceptLabel.term` in all languages)
 *   4. Dossier `personalAnchors` & `corpusScope` (`Nugget.dossierMeta`)
 *   5. Margin comments (`Annotation.body` / `Annotation.quote` with stored anchors)
 *   6. Full-text nugget search (`title`, `tags`, `contentPlain`) with passage anchor
 *
 * Gracefully degrades when the local embedding daemon is offline or has no
 * indexed units yet — keyword/concept/anchor/comment/Bible hits still work 100%.
 */

export type SearchResultKind =
  | 'bible'
  | 'paragraph'
  | 'mark'
  | 'comment'
  | 'concept'
  | 'anchor'
  | 'nugget'

export interface HybridSearchResult {
  id: string
  kind: SearchResultKind
  title: string
  subtitle?: string
  snippet: string
  /** Score for sorting (higher is better). */
  score: number
  /** Target URL or nugget jump metadata. */
  href: string
  nuggetId?: string
  nuggetTitle?: string
  conceptId?: string
  anchor?: AnchorToken | null
  /** Optional mark badge metadata (for kind="mark"). */
  color?: string | null
  markStyle?: string | null
  /** Whether this hit came from semantic embedding similarity. */
  semantic?: boolean
}

export interface HybridSearchResponse {
  query: string
  semanticUsed: boolean
  results: HybridSearchResult[]
}

const MAX_RESULTS = 28
const MIN_SEMANTIC_SCORE = 0.42

const STOPWORDS = new Set([
  'aber', 'alle', 'allem', 'allen', 'aller', 'alles', 'also', 'andere', 'anderen',
  'anderer', 'antworte', 'auch', 'auf', 'aus', 'bei', 'beim', 'bestand', 'bin',
  'bis', 'bitte', 'dann', 'das', 'dass', 'dazu', 'dein', 'deine', 'deinen', 'dem',
  'den', 'denn', 'der', 'des', 'dessen', 'dich', 'die', 'dies', 'diese', 'diesem',
  'diesen', 'dieser', 'dieses', 'doch', 'dort', 'durch', 'ein', 'eine', 'einem',
  'einen', 'einer', 'eines', 'er', 'es', 'etwas', 'euch', 'euer', 'festgehalten',
  'frage', 'fur', 'gibt', 'habe', 'haben', 'hat', 'hatte', 'hier', 'ich', 'ihm',
  'ihn', 'ihr', 'ihre', 'im', 'in', 'ist', 'kann', 'kannst', 'kein', 'keine',
  'knapp', 'knappen', 'kurz', 'mal', 'man', 'mein', 'meine', 'meinem', 'meinen',
  'meiner', 'mich', 'mir', 'mit', 'nach', 'nicht', 'noch', 'notiert', 'notiz',
  'notizen', 'nur', 'oder', 'ohne', 'quellennummern', 'sag', 'sagen', 'satze',
  'satzen', 'sehr', 'sein', 'seine', 'seinen', 'sich', 'sie', 'sind', 'so', 'soll',
  'stehen', 'steht', 'thema', 'uber', 'und', 'uns', 'unter', 'vom', 'von', 'vor',
  'war', 'was', 'welche', 'welchem', 'welchen', 'welcher', 'welches', 'wenn', 'wer',
  'werden', 'wie', 'wieder', 'will', 'wir', 'wird', 'wissen', 'wo', 'zu', 'zum',
  'zur', 'zusammen',
])

function normalizeForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u0591-\u05C7]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
}

/** Extract content-bearing normalized tokens (stripping punctuation + German stopwords). */
function extractContentTokens(norm: string): string[] {
  const all = norm
    .split(/\s+/)
    .map(t => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(t => t.length >= 2)
  const filtered = all.filter(t => t.length >= 3 && !STOPWORDS.has(t))
  return filtered.length > 0 ? filtered : all
}

/**
 * Returns a 0..1 overlap ratio for multi-word queries:
 *   - 1–2 content tokens require all tokens to match (keeps Cmd+K keyword queries sharp)
 *   - 3+ content tokens (conversational Brain questions) allow proportional partial hits
 */
function tokenOverlapRatio(haystack: string, tokens: string[]): number {
  if (tokens.length === 0) return 0
  let hits = 0
  for (const t of tokens) {
    if (haystack.includes(t)) hits++
  }
  if (hits === 0) return 0
  if (tokens.length <= 2 && hits < tokens.length) return 0
  return hits / tokens.length
}

function buildPlainSnippetAndAnchor(
  plain: string,
  query: string,
): { snippet: string; anchor: AnchorToken | null } {
  const lowerPlain = plain.toLowerCase()
  const lowerQuery = query.toLowerCase()
  let idx = lowerPlain.indexOf(lowerQuery)

  // Fall back to first meaningful token if the multi-word phrase isn't contiguous
  let matchedLen = query.length
  if (idx === -1) {
    const tokens = query
      .split(/\s+/)
      .map(t => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter(t => t.length >= 3 && !STOPWORDS.has(normalizeForMatch(t)))
      .sort((a, b) => b.length - a.length)
    for (const tok of tokens) {
      const pos = lowerPlain.indexOf(tok.toLowerCase())
      if (pos !== -1) {
        idx = pos
        matchedLen = tok.length
        break
      }
    }
  }

  if (idx === -1) {
    return { snippet: plain.slice(0, 180).trim(), anchor: null }
  }

  const start = Math.max(0, idx - 65)
  const end = Math.min(plain.length, idx + matchedLen + 110)
  const prefixEllipsis = start > 0 ? '…' : ''
  const suffixEllipsis = end < plain.length ? '…' : ''
  const snippet = `${prefixEllipsis}${plain.slice(start, end).trim()}${suffixEllipsis}`

  // Extract a short, clean exact quote around the hit for `?bm=` jumping
  const quoteStart = Math.max(0, idx)
  const quoteEnd = Math.min(plain.length, idx + Math.max(matchedLen, 28))
  const quote = plain.slice(quoteStart, quoteEnd).trim()
  const anchor: AnchorToken | null = quote.length >= 2
    ? {
        quote,
        prefix: plain.slice(Math.max(0, quoteStart - 30), quoteStart),
        suffix: plain.slice(quoteEnd, Math.min(plain.length, quoteEnd + 30)),
      }
    : null

  return { snippet, anchor }
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

/** Execute hybrid search across all 6 knowledge layers. */
export async function runHybridSearch(rawQuery: string, limit: number = MAX_RESULTS): Promise<HybridSearchResponse> {
  const query = rawQuery.trim()
  if (!query) return { query: '', semanticUsed: false, results: [] }

  const normQuery = normalizeForMatch(query)
  const queryTokens = extractContentTokens(normQuery)
  const bibleRef = parseBibleReference(query)

  const [nuggets, concepts, annotations, semanticOutcome] = await Promise.all([
    prisma.nugget.findMany({
      select: {
        id: true,
        title: true,
        tags: true,
        dossierMeta: true,
        contentPlain: true,
        contentHtml: true,
        sourceLabel: true,
        domain: { select: { name: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    }),
    prisma.concept.findMany({
      include: {
        labels: true,
        _count: { select: { nuggets: true } },
      },
      take: 400,
    }),
    prisma.annotation.findMany({
      where: {
        body: { not: '' },
      },
      include: {
        nugget: { select: { id: true, title: true, contentHtml: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 300,
    }),
    // Optional semantic retrieval via local KnowledgeUnit embeddings — never throws
    (async () => {
      try {
        const units = await getNearbyIndex()
        if (units.length === 0) return { used: false, hits: [] as HybridSearchResult[] }
        const vectors = await embedTexts([query], 'query')
        const qv = vectors[0]
        if (!qv) return { used: false, hits: [] as HybridSearchResult[] }

        const scored = units
          .map(u => ({ u, score: dot(qv, u.vector) }))
          .filter(x => x.score >= MIN_SEMANTIC_SCORE)
          .sort((a, b) => b.score - a.score)
          .slice(0, 12)

        const hits: HybridSearchResult[] = scored.map(({ u, score }) => {
          const kind: SearchResultKind =
            u.kind === 'mark' ? 'mark' : u.kind === 'comment' ? 'comment' : 'paragraph'
          return {
            id: `ku-${u.id}`,
            kind,
            title: u.gloss || u.nuggetTitle,
            subtitle: u.gloss ? u.nuggetTitle : undefined,
            snippet: u.text.slice(0, 220),
            score: 70 + score * 40, // sits seamlessly alongside exact keyword hits
            href: `/nugget/${u.nuggetId}`,
            nuggetId: u.nuggetId,
            nuggetTitle: u.nuggetTitle,
            anchor: { quote: u.quote, prefix: u.prefix, suffix: u.suffix },
            color: u.color,
            markStyle: u.markStyle,
            semantic: true,
          }
        })
        return { used: true, hits }
      } catch {
        return { used: false, hits: [] as HybridSearchResult[] }
      }
    })(),
  ])

  const results: HybridSearchResult[] = []

  // 1. Exact Bible verse lookup across Bible nuggets
  if (bibleRef) {
    for (const n of nuggets) {
      if (!n.contentHtml.includes('data-verse=')) continue
      const title = n.title || fallbackTitle(n.contentHtml)
      const bookKey = detectBookKeyFromTitle(title)
      if (bookKey !== bibleRef.bookKey) continue
      const extracted = extractVerseFromBibleHtml(n.contentHtml, bibleRef.verseMarker, bibleRef.endVerse)
      if (!extracted) continue
      results.push({
        id: `bible-${n.id}-${bibleRef.verseMarker}`,
        kind: 'bible',
        title: `${bibleRef.display}${n.sourceLabel ? ` (${n.sourceLabel})` : ''}`,
        subtitle: title,
        snippet: extracted.text,
        score: 160,
        href: `/nugget/${n.id}`,
        nuggetId: n.id,
        nuggetTitle: title,
        anchor: extracted.anchor,
      })
    }
  }

  // 2. Concepts (matches DE/EN/Greek/Hebrew labels + description, diacritic-insensitive)
  for (const c of concepts) {
    const primary =
      c.labels.find(l => l.language === 'de')?.term ??
      c.labels.find(l => l.language === 'en')?.term ??
      c.labels[0]?.term ??
      '?'
    const ancient = c.labels.find(l => l.language === 'el' || l.language === 'he')?.term
    const normLabels = c.labels.map(l => normalizeForMatch(l.term))
    const normDesc = normalizeForMatch(c.description)

    let score = 0
    if (normLabels.some(l => l === normQuery)) score = 140
    else if (normLabels.some(l => l.startsWith(normQuery))) score = 122
    else if (normLabels.some(l => l.includes(normQuery))) score = 108
    else if (normDesc.includes(normQuery)) score = 88
    else {
      const ratio = tokenOverlapRatio(`${normLabels.join(' ')} ${normDesc}`, queryTokens)
      if (ratio > 0) score = 70 + ratio * 22
    }

    if (score > 0) {
      results.push({
        id: `concept-${c.id}`,
        kind: 'concept',
        title: primary,
        subtitle: [ancient, `${c._count.nuggets} ${c._count.nuggets === 1 ? 'Nugget' : 'Nuggets'}`]
          .filter(Boolean)
          .join(' · '),
        snippet: c.description.slice(0, 180),
        score,
        href: `/concepts/${c.id}`,
        conceptId: c.id,
      })
    }
  }

  // 3. Dossier personalAnchors & corpusScope + 4. Full-text nuggets/tags/titles
  for (const n of nuggets) {
    const title = n.title || fallbackTitle(n.contentHtml)
    const meta = parseDossierMeta(n.dossierMeta)

    if (meta?.personalAnchors) {
      for (let i = 0; i < meta.personalAnchors.length; i++) {
        const anchorText = meta.personalAnchors[i]
        const normAnchor = normalizeForMatch(anchorText)
        const overlap = tokenOverlapRatio(normAnchor, queryTokens)
        const hit = normAnchor.includes(normQuery) || overlap > 0
        if (hit) {
          results.push({
            id: `anchor-${n.id}-${i}`,
            kind: 'anchor',
            title: anchorText,
            subtitle: title,
            snippet: `Persönlicher Anker in „${title}“`,
            score: normAnchor.includes(normQuery) ? 125 : 92 + overlap * 26,
            href: `/nugget/${n.id}`,
            nuggetId: n.id,
            nuggetTitle: title,
            anchor: null,
          })
        }
      }
    }

    let tags: string[] = []
    try {
      const parsed = JSON.parse(n.tags || '[]')
      if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
    } catch { /* ignore */ }

    const normTitle = normalizeForMatch(title)
    const normTags = tags.map(t => normalizeForMatch(t))
    const normPlain = normalizeForMatch(n.contentPlain)

    let score = 0
    if (normTitle.includes(normQuery)) score = Math.max(score, 118)
    if (normTags.some(t => t === normQuery)) score = Math.max(score, 115)
    else if (normTags.some(t => t.includes(normQuery))) score = Math.max(score, 102)
    if (normPlain.includes(normQuery)) score = Math.max(score, 92)
    else {
      const ratio = tokenOverlapRatio(`${normTitle} ${normTags.join(' ')} ${normPlain}`, queryTokens)
      if (ratio > 0) score = Math.max(score, 66 + ratio * 24)
    }

    if (score > 0) {
      const { snippet, anchor } = buildPlainSnippetAndAnchor(n.contentPlain, query)
      results.push({
        id: `nugget-${n.id}`,
        kind: 'nugget',
        title,
        subtitle: [n.domain?.name, tags.slice(0, 3).join(' · ')].filter(Boolean).join(' — '),
        snippet,
        score,
        href: `/nugget/${n.id}`,
        nuggetId: n.id,
        nuggetTitle: title,
        anchor,
      })
    }
  }

  // 5. Comments (Annotation table — works even when embedding daemon is offline)
  for (const a of annotations) {
    const normBody = normalizeForMatch(a.body)
    const normQuote = normalizeForMatch(a.quote)
    const overlap = tokenOverlapRatio(`${normBody} ${normQuote}`, queryTokens)
    const hit = normBody.includes(normQuery) || normQuote.includes(normQuery) || overlap > 0
    if (!hit) continue

    const nuggetTitle = a.nugget.title || fallbackTitle(a.nugget.contentHtml)
    results.push({
      id: `ann-${a.id}`,
      kind: 'comment',
      title: a.quote.slice(0, 90),
      subtitle: nuggetTitle,
      snippet: a.body.slice(0, 200),
      score: normBody.includes(normQuery) || normQuote.includes(normQuery) ? 105 : 78 + overlap * 22,
      href: `/nugget/${a.nuggetId}`,
      nuggetId: a.nuggetId,
      nuggetTitle,
      anchor: { quote: a.quote, prefix: a.prefix, suffix: a.suffix },
    })
  }

  // 6. Merge semantic KnowledgeUnit hits (deduping identical comments/quotes)
  const seenCommentAnchors = new Set(
    results
      .filter(r => r.kind === 'comment' && r.nuggetId && r.anchor?.quote)
      .map(r => `${r.nuggetId}:${r.anchor!.quote.slice(0, 40)}`),
  )
  for (const hit of semanticOutcome.hits) {
    if (
      hit.kind === 'comment' &&
      hit.nuggetId &&
      hit.anchor?.quote &&
      seenCommentAnchors.has(`${hit.nuggetId}:${hit.anchor.quote.slice(0, 40)}`)
    ) {
      continue
    }
    results.push(hit)
  }

  results.sort((a, b) => b.score - a.score)

  return {
    query,
    semanticUsed: semanticOutcome.used,
    results: results.slice(0, Math.min(limit, 40)),
  }
}
