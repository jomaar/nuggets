import { JSDOM } from 'jsdom'
import { prisma } from '@/lib/prisma'
import { fallbackTitle } from '@/lib/content'
import { detectBookKeyFromTitle } from '@/lib/bibleRefs'

/**
 * Server-side corpus index for Phase B non-destructive inline reading overlays:
 *   1. Bible nuggets index (bookKey → nuggetId/title/sourceLabel)
 *   2. Concept index (for subtle first-mention inline concept links + peek preview)
 *   3. Global glossary (union of all dossier glossary tables + all el/he ConceptLabels)
 *
 * Cached in memory with a short TTL + explicit invalidation hook so reading a
 * nugget never triggers repeated full-corpus scans.
 */

export interface OverlayBibleBook {
  nuggetId: string
  title: string
  bookKey: string
  sourceLabel: string | null
}

export interface OverlayConceptItem {
  id: string
  primaryLabel: string
  ancientLabel: string | null
  /** Matchable labels (DE/EN terms >= 4 chars, avoiding noisy 1-3 char words). */
  matchTerms: string[]
  description: string
  nuggetCount: number
  /** Edge reading on the currently viewed nugget, if already linked. */
  currentNuggetNote?: string | null
  relatedNuggets: { id: string; title: string; note: string | null }[]
}

export interface GlobalGlossaryRecord {
  id: string
  term: string
  transliteration: string
  meaning: string
  context: string
  source: 'table' | 'concept'
  conceptId?: string
  sourceNuggetId?: string
  sourceNuggetTitle?: string
}

export interface ReadingOverlaysPayload {
  bibleBooks: OverlayBibleBook[]
  concepts: OverlayConceptItem[]
  globalGlossary: GlobalGlossaryRecord[]
}

interface CachedBase {
  loadedAt: number
  bibleBooks: OverlayBibleBook[]
  rawConcepts: {
    id: string
    primaryLabel: string
    ancientLabel: string | null
    matchTerms: string[]
    description: string
    nuggetCount: number
    edges: { nuggetId: string; nuggetTitle: string; note: string | null; relevance: number }[]
  }[]
  globalGlossary: GlobalGlossaryRecord[]
}

const CACHE_TTL_MS = 30_000
let baseCache: CachedBase | null = null

export function invalidateOverlaysCache(): void {
  baseCache = null
}

function normalizeDedupeKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u0591-\u05C7]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Derive clean, prose-matchable terms from a concept's DE/EN labels.
 * Handles both abstract single-word/short labels ("Rechtfertigung", "Kreuz")
 * and parenthetical glosses ("Sabbatruhe (κατάπαυσις)", "δόξα (Herrlichkeit)").
 */
function extractConceptMatchTerms(labels: { language: string; term: string }[]): string[] {
  const out = new Set<string>()
  const addIfValid = (raw: string) => {
    const t = raw.replace(/\s+/g, ' ').trim()
    if (t.length >= 4 && t.length <= 42 && !/[?!]/.test(t) && !/\d/.test(t)) {
      out.add(t)
    }
  }
  for (const lbl of labels) {
    if (lbl.language !== 'de' && lbl.language !== 'en') continue
    const term = lbl.term.trim()
    addIfValid(term)
    // Strip trailing parenthetical gloss/citation: "Sabbatruhe (κατάπαυσις)" → "Sabbatruhe"
    const withoutParen = term.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim()
    if (withoutParen && withoutParen !== term) {
      addIfValid(withoutParen)
    }
    // Extract clean single/two-word gloss inside parens (e.g. "δόξα (Herrlichkeit)" → "Herrlichkeit")
    const parenMatch = /\(([^)]+)\)/.exec(term)
    if (parenMatch) {
      const inner = parenMatch[1].trim()
      if (!/[\u0370-\u03FF\u1F00-\u1FFF\u0590-\u05FF]/.test(inner) && inner.split(/\s+/).length <= 2) {
        addIfValid(inner)
      }
    }
  }
  return [...out]
}

/**
 * Extract glossary rows from any nugget whose HTML contains a glossary table
 * (matching the same column-header heuristic as client-side `lib/glossary.ts`).
 */
function extractTableGlossaryServer(
  nuggetId: string,
  nuggetTitle: string,
  contentHtml: string,
): GlobalGlossaryRecord[] {
  if (!contentHtml.includes('<table')) return []
  // Quick pre-filter so we only spin up jsdom for nuggets that plausibly contain a glossary table
  if (!/griech|hebr|urtext|glossar|translit|bedeutung/i.test(contentHtml)) return []

  const dom = new JSDOM(`<body>${contentHtml}</body>`)
  const tables = Array.from(dom.window.document.querySelectorAll('table'))
  const out: GlobalGlossaryRecord[] = []

  for (const table of tables) {
    const headerRow = table.querySelector('thead tr') ?? table.querySelector('tr')
    if (!headerRow) continue
    const headers = Array.from(headerRow.children).map(c => (c.textContent ?? '').trim().toLowerCase())
    if (headers.length < 2) continue

    const termIdx = headers.findIndex(h => /griech|hebr|urtext|lemma|begriff|wort|original/.test(h))
    const meaningIdx = headers.findIndex(h => /bedeutung|übersetz|definit|erklär|sinn/.test(h))
    if (termIdx === -1 || meaningIdx === -1 || termIdx === meaningIdx) continue

    const transIdx = headers.findIndex(h => /translit|umschrift|aussprache/.test(h))
    const contextIdx = headers.findIndex(h => /kontext|beleg|stelle|kommentar|hinweis/.test(h))

    const rows = Array.from(table.querySelectorAll('tr')).slice(1)
    for (const row of rows) {
      const cells = Array.from(row.children)
      const term = (cells[termIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
      const meaning = (cells[meaningIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!term || !meaning) continue
      const transliteration = transIdx >= 0
        ? (cells[transIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
        : ''
      const context = contextIdx >= 0
        ? (cells[contextIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
        : ''
      out.push({
        id: `gtbl-${nuggetId}-${out.length}`,
        term,
        transliteration,
        meaning,
        context,
        source: 'table',
        sourceNuggetId: nuggetId,
        sourceNuggetTitle: nuggetTitle,
      })
    }
  }
  return out
}

async function loadBase(): Promise<CachedBase> {
  if (baseCache && Date.now() - baseCache.loadedAt < CACHE_TTL_MS) {
    return baseCache
  }

  const [nuggets, concepts] = await Promise.all([
    prisma.nugget.findMany({
      select: {
        id: true,
        title: true,
        sourceLabel: true,
        contentHtml: true,
      },
      take: 500,
    }),
    prisma.concept.findMany({
      include: {
        labels: true,
        nuggets: {
          orderBy: { relevance: 'desc' },
          include: {
            nugget: { select: { id: true, title: true, contentHtml: true } },
          },
        },
      },
    }),
  ])

  const bibleBooks: OverlayBibleBook[] = []
  const glossaryList: GlobalGlossaryRecord[] = []
  const seenGlossaryKeys = new Set<string>()

  for (const n of nuggets) {
    const title = n.title || fallbackTitle(n.contentHtml)
    if (n.contentHtml.includes('data-verse=')) {
      const bookKey = detectBookKeyFromTitle(title)
      if (bookKey) {
        bibleBooks.push({
          nuggetId: n.id,
          title,
          bookKey,
          sourceLabel: n.sourceLabel,
        })
      }
    }

    const tableEntries = extractTableGlossaryServer(n.id, title, n.contentHtml)
    for (const entry of tableEntries) {
      const key = normalizeDedupeKey(entry.term)
      if (!key || seenGlossaryKeys.has(key)) continue
      seenGlossaryKeys.add(key)
      glossaryList.push(entry)
    }
  }

  const rawConcepts: CachedBase['rawConcepts'] = []
  for (const c of concepts) {
    const primaryLabel =
      c.labels.find(l => l.language === 'de')?.term ??
      c.labels.find(l => l.language === 'en')?.term ??
      c.labels[0]?.term ??
      ''
    if (!primaryLabel) continue

    const ancient = c.labels.find(l => l.language === 'el' || l.language === 'he')
    const matchTerms = extractConceptMatchTerms(c.labels)

    rawConcepts.push({
      id: c.id,
      primaryLabel,
      ancientLabel: ancient?.term ?? null,
      matchTerms,
      description: c.description,
      nuggetCount: c.nuggets.length,
      edges: c.nuggets.map(nc => ({
        nuggetId: nc.nugget.id,
        nuggetTitle: nc.nugget.title || fallbackTitle(nc.nugget.contentHtml),
        note: nc.note,
        relevance: nc.relevance,
      })),
    })

    // Add el/he ConceptLabels to the global glossary (skipping overly long full-verse quotes > 38 chars)
    for (const lbl of c.labels) {
      if (lbl.language !== 'el' && lbl.language !== 'he') continue
      const term = lbl.term.trim()
      if (!term || term.length > 38) continue
      const key = normalizeDedupeKey(term)
      if (!key || seenGlossaryKeys.has(key)) continue
      seenGlossaryKeys.add(key)
      glossaryList.push({
        id: `gconcept-${c.id}-${lbl.id}`,
        term,
        transliteration: primaryLabel !== term ? primaryLabel : '',
        meaning: c.description || primaryLabel,
        context: c.nuggets[0]?.note || '',
        source: 'concept',
        conceptId: c.id,
      })
    }
  }

  baseCache = {
    loadedAt: Date.now(),
    bibleBooks,
    rawConcepts,
    globalGlossary: glossaryList,
  }
  return baseCache
}

/**
 * Assemble the reading-overlay payload tailored to an optional `currentNuggetId`
 * (populates `currentNuggetNote` and excludes the current nugget from each
 * concept's `relatedNuggets` preview list).
 */
export async function getReadingOverlays(currentNuggetId?: string | null): Promise<ReadingOverlaysPayload> {
  const base = await loadBase()

  const concepts: OverlayConceptItem[] = base.rawConcepts
    .filter(c => c.matchTerms.length > 0)
    .map(c => {
      const ownEdge = currentNuggetId
        ? c.edges.find(e => e.nuggetId === currentNuggetId)
        : undefined
      const relatedNuggets = c.edges
        .filter(e => e.nuggetId !== currentNuggetId)
        .slice(0, 4)
        .map(e => ({ id: e.nuggetId, title: e.nuggetTitle, note: e.note }))
      return {
        id: c.id,
        primaryLabel: c.primaryLabel,
        ancientLabel: c.ancientLabel,
        matchTerms: c.matchTerms,
        description: c.description,
        nuggetCount: c.nuggetCount,
        currentNuggetNote: ownEdge?.note ?? null,
        relatedNuggets,
      }
    })

  return {
    bibleBooks: base.bibleBooks,
    concepts,
    globalGlossary: base.globalGlossary,
  }
}
