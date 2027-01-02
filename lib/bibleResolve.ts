import { prisma } from './prisma'
import { fallbackTitle } from './content'
import {
  BIBLE_BOOKS,
  detectBookKeyFromTitle,
  extractVerseFromBibleHtml,
  findBibleReferencesInText,
  isGreekBibleNugget,
  type BibleLangPreference,
  type ParsedBibleRef,
} from './bibleRefs'
import type { AnchorToken } from './bookmarkLink'

export interface ResolvedBibleEdition {
  nuggetId: string
  title: string
  sourceLabel: string | null
  language: 'de' | 'el'
  hasExactVerse: boolean
  verseText: string | null
  anchor: AnchorToken | null
  htmlLength: number
}

export interface RelatedStudyHit {
  id: string
  title: string
  snippet: string | null
  exactVerseMatch: boolean
}

export interface BibleResolveResult {
  parsed: ParsedBibleRef
  editions: ResolvedBibleEdition[]
  /** Winning edition for auto-redirect (null if no matching Bible nugget has the book). */
  bestMatch: ResolvedBibleEdition | null
  /** True when the preferred language itself wasn't available and we fell back to the other language. */
  fellBackToOtherLang: boolean
  /** Non-Bible study nuggets mentioning this passage (populated on demand for fallback/chooser views). */
  relatedStudyNuggets: RelatedStudyHit[]
}

export interface AvailableBibleBookSummary {
  bookKey: string
  bookName: string
  de: { id: string; title: string; sourceLabel: string | null } | null
  el: { id: string; title: string; sourceLabel: string | null } | null
}

/**
 * Resolve a parsed Bible reference against all Bible nuggets (`data-verse=`) in SQLite.
 * Ranks editions by:
 *   1. Exact verse presence (`hasExactVerse`),
 *   2. Requested language (`de` vs `el`),
 *   3. Completeness (`htmlLength` — full books beat partial excerpts).
 */
export async function resolveBibleReference(
  parsed: ParsedBibleRef,
  preferredLang: BibleLangPreference = 'de',
  options?: { includeRelated?: boolean },
): Promise<BibleResolveResult> {
  const bibleNuggets = await prisma.nugget.findMany({
    where: { contentHtml: { contains: 'data-verse=' } },
    select: {
      id: true,
      title: true,
      sourceLabel: true,
      contentHtml: true,
    },
    take: 250,
  })

  const matching: ResolvedBibleEdition[] = []
  for (const n of bibleNuggets) {
    const title = n.title || fallbackTitle(n.contentHtml)
    if (detectBookKeyFromTitle(title) !== parsed.bookKey) continue
    const isGreek = isGreekBibleNugget(title, n.sourceLabel, n.contentHtml)
    const extracted = extractVerseFromBibleHtml(n.contentHtml, parsed.verseMarker, parsed.endVerse)
    matching.push({
      nuggetId: n.id,
      title,
      sourceLabel: n.sourceLabel,
      language: isGreek ? 'el' : 'de',
      hasExactVerse: Boolean(extracted),
      verseText: extracted?.text ?? null,
      anchor: extracted?.anchor ?? null,
      htmlLength: n.contentHtml.length,
    })
  }

  // Sort editions: exact verse first, then fuller book (longer contentHtml)
  const rankWithinLang = (a: ResolvedBibleEdition, b: ResolvedBibleEdition) => {
    if (a.hasExactVerse !== b.hasExactVerse) return a.hasExactVerse ? -1 : 1
    return b.htmlLength - a.htmlLength
  }

  const deList = matching.filter(m => m.language === 'de').sort(rankWithinLang)
  const elList = matching.filter(m => m.language === 'el').sort(rankWithinLang)

  // Keep best edition per language first, then any extra excerpts/translations
  const editions: ResolvedBibleEdition[] = []
  if (preferredLang === 'el') {
    if (elList[0]) editions.push(elList[0])
    if (deList[0]) editions.push(deList[0])
    editions.push(...elList.slice(1), ...deList.slice(1))
  } else {
    if (deList[0]) editions.push(deList[0])
    if (elList[0]) editions.push(elList[0])
    editions.push(...deList.slice(1), ...elList.slice(1))
  }

  const targetLang: 'de' | 'el' = preferredLang === 'el' ? 'el' : 'de'
  const exactPreferred = editions.find(e => e.language === targetLang && e.hasExactVerse)
  const exactAny = editions.find(e => e.hasExactVerse)
  const fallbackBook = editions.find(e => e.language === targetLang) ?? editions[0] ?? null

  const bestMatch = exactPreferred ?? exactAny ?? fallbackBook
  const fellBackToOtherLang = Boolean(bestMatch && preferredLang !== 'ask' && bestMatch.language !== targetLang)

  let relatedStudyNuggets: RelatedStudyHit[] = []
  if (options?.includeRelated) {
    relatedStudyNuggets = await findStudyNuggetsForBibleRef(parsed)
  }

  return {
    parsed,
    editions,
    bestMatch,
    fellBackToOtherLang,
    relatedStudyNuggets,
  }
}

/**
 * Find non-Bible study nuggets mentioning the same book + chapter (and highlight
 * exact verse mentions first). Used on the `/bible` fallback & chooser views.
 */
async function findStudyNuggetsForBibleRef(parsed: ParsedBibleRef): Promise<RelatedStudyHit[]> {
  const studyNuggets = await prisma.nugget.findMany({
    where: {
      NOT: { contentHtml: { contains: 'data-verse=' } },
    },
    select: {
      id: true,
      title: true,
      contentPlain: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'desc' },
    take: 300,
  })

  const exactHits: RelatedStudyHit[] = []
  const chapterHits: RelatedStudyHit[] = []
  const bookSpec = BIBLE_BOOKS.find(b => b.key === parsed.bookKey)
  const chapterHints = bookSpec
    ? [
        `${bookSpec.name.toLowerCase()} ${parsed.chapter}`,
        ...bookSpec.aliases
          .filter(a => a.length >= 3 && !/[\u0370-\u03FF]/.test(a))
          .slice(0, 6)
          .map(a => `${a} ${parsed.chapter}`),
      ]
    : []

  for (const n of studyNuggets) {
    const title = n.title || 'Ohne Titel'
    const combined = `${title}\n${n.contentPlain}`
    const refs = findBibleReferencesInText(combined)
    const exact = refs.find(
      r =>
        r.bookKey === parsed.bookKey &&
        r.chapter === parsed.chapter &&
        (parsed.chapterOnly ||
          r.verse === parsed.verse ||
          (r.endVerse !== undefined && parsed.verse >= r.verse && parsed.verse <= r.endVerse)),
    )
    if (exact) {
      exactHits.push({
        id: n.id,
        title,
        snippet: extractContextSnippet(combined, exact.start, exact.end),
        exactVerseMatch: true,
      })
      continue
    }

    const sameChapterRef = refs.find(r => r.bookKey === parsed.bookKey && r.chapter === parsed.chapter)
    if (sameChapterRef) {
      chapterHits.push({
        id: n.id,
        title,
        snippet: extractContextSnippet(combined, sameChapterRef.start, sameChapterRef.end),
        exactVerseMatch: false,
      })
      continue
    }

    const lower = combined.toLowerCase()
    const hint = chapterHints.find(h => lower.includes(h))
    if (hint) {
      const idx = lower.indexOf(hint)
      chapterHits.push({
        id: n.id,
        title,
        snippet: extractContextSnippet(combined, idx, idx + hint.length),
        exactVerseMatch: false,
      })
    }
  }

  return [...exactHits, ...chapterHits].slice(0, 8)
}

function extractContextSnippet(text: string, start: number, end: number): string | null {
  const from = Math.max(0, start - 50)
  const to = Math.min(text.length, end + 90)
  const raw = text.slice(from, to).replace(/\s+/g, ' ').trim()
  if (!raw) return null
  return `${from > 0 ? '…' : ''}${raw}${to < text.length ? '…' : ''}`
}

/**
 * List all Bible books currently imported as Bible nuggets (grouped by canonical
 * biblical order, showing available DE and NA28 editions).
 */
export async function listAvailableBibleBooks(): Promise<AvailableBibleBookSummary[]> {
  const bibleNuggets = await prisma.nugget.findMany({
    where: { contentHtml: { contains: 'data-verse=' } },
    select: {
      id: true,
      title: true,
      sourceLabel: true,
      contentHtml: true,
    },
    take: 250,
  })

  const grouped = new Map<
    string,
    {
      de: { id: string; title: string; sourceLabel: string | null; len: number } | null
      el: { id: string; title: string; sourceLabel: string | null; len: number } | null
    }
  >()

  for (const n of bibleNuggets) {
    const title = n.title || fallbackTitle(n.contentHtml)
    const key = detectBookKeyFromTitle(title)
    if (!key) continue
    const isGreek = isGreekBibleNugget(title, n.sourceLabel, n.contentHtml)
    const entry = grouped.get(key) ?? { de: null, el: null }
    const candidate = { id: n.id, title, sourceLabel: n.sourceLabel, len: n.contentHtml.length }
    if (isGreek) {
      if (!entry.el || candidate.len > entry.el.len) entry.el = candidate
    } else {
      if (!entry.de || candidate.len > entry.de.len) entry.de = candidate
    }
    grouped.set(key, entry)
  }

  const out: AvailableBibleBookSummary[] = []
  for (const book of BIBLE_BOOKS) {
    const entry = grouped.get(book.key)
    if (!entry) continue
    out.push({
      bookKey: book.key,
      bookName: book.name,
      de: entry.de ? { id: entry.de.id, title: entry.de.title, sourceLabel: entry.de.sourceLabel } : null,
      el: entry.el ? { id: entry.el.id, title: entry.el.title, sourceLabel: entry.el.sourceLabel } : null,
    })
  }
  return out
}
