import { findBibleReferencesInText, type BibleRefSpan } from './bibleRefs'
import type { OverlayConceptItem } from './globalOverlays'

/**
 * Client-only non-destructive DOM Range matchers for Phase B inline reading
 * overlays:
 *   1. Bible references (`1 Thess 5,27`, `Röm 3,25`, `Gal 3,24–25`, …)
 *   2. First-mention corpus Concept links (at most once per concept, skipping
 *      headings, links, code, Mermaid, and any text already covered by a
 *      glossary term or Bible reference).
 *
 * Never mutates `contentHtml` or inserts any DOM nodes into `contentRef` —
 * ranges are painted via CSS Custom Highlight API (`::highlight(bible-ref)` /
 * `::highlight(concept-link)`) and hit-tested via `range.getClientRects()`.
 */

export interface BibleRefMatch {
  range: Range
  ref: BibleRefSpan
}

export interface ConceptLinkMatch {
  range: Range
  concept: OverlayConceptItem
}

function isSkippedForOverlay(node: Node, root: HTMLElement, skipHeadings: boolean): boolean {
  let el: HTMLElement | null = node.parentElement
  while (el && el !== root) {
    const tag = el.tagName
    if (tag === 'CODE' || tag === 'PRE' || tag === 'SUP' || tag === 'A') return true
    if (skipHeadings && (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'TH')) {
      return true
    }
    if (el.classList.contains('mermaid-diagram')) return true
    el = el.parentElement
  }
  return false
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function rangesOverlap(a: Range, b: Range): boolean {
  if (a.startContainer !== b.startContainer) return false
  return a.startOffset < b.endOffset && a.endOffset > b.startOffset
}

/** Find all Bible references in prose text nodes inside `root`. */
export function findBibleRefMatches(root: HTMLElement): BibleRefMatch[] {
  const matches: BibleRefMatch[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null

  while ((node = walker.nextNode())) {
    const raw = node.nodeValue ?? ''
    if (raw.length < 5 || !/\d/.test(raw)) continue
    if (isSkippedForOverlay(node, root, false)) continue

    const spans = findBibleReferencesInText(raw)
    for (const span of spans) {
      const range = document.createRange()
      range.setStart(node, span.start)
      range.setEnd(node, span.end)
      matches.push({ range, ref: span })
    }
  }
  return matches
}

/**
 * Find the FIRST mention of each corpus concept in prose text nodes inside
 * `root`, skipping headings, links, code, and any span already claimed by a
 * higher-priority overlay (glossary or Bible reference).
 */
export function findFirstConceptMatches(
  root: HTMLElement,
  concepts: OverlayConceptItem[],
  occupiedRanges: Range[] = [],
): ConceptLinkMatch[] {
  if (concepts.length === 0) return []

  // Build candidate (term → concept) entries sorted longest-term first so
  // specific concepts win over shorter substrings.
  const candidates: { term: string; re: RegExp; concept: OverlayConceptItem }[] = []
  for (const concept of concepts) {
    for (const rawTerm of concept.matchTerms) {
      const term = rawTerm.trim()
      if (term.length < 4) continue
      candidates.push({
        term,
        re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'iu'),
        concept,
      })
    }
  }
  candidates.sort((a, b) => b.term.length - a.term.length)

  const matchedConceptIds = new Set<string>()
  const matches: ConceptLinkMatch[] = []
  const occupiedByNode = new Map<Node, Range[]>()
  for (const r of occupiedRanges) {
    const arr = occupiedByNode.get(r.startContainer) ?? []
    arr.push(r)
    occupiedByNode.set(r.startContainer, arr)
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null

  while ((node = walker.nextNode())) {
    const raw = node.nodeValue ?? ''
    if (raw.trim().length < 4) continue
    if (isSkippedForOverlay(node, root, true)) continue

    const nodeOccupied = occupiedByNode.get(node) ?? []
    for (const cand of candidates) {
      if (matchedConceptIds.has(cand.concept.id)) continue
      const m = cand.re.exec(raw)
      if (!m) continue

      const range = document.createRange()
      range.setStart(node, m.index)
      range.setEnd(node, m.index + m[0].length)

      if (nodeOccupied.some(existing => rangesOverlap(existing, range))) continue

      matchedConceptIds.add(cand.concept.id)
      nodeOccupied.push(range)
      occupiedByNode.set(node, nodeOccupied)
      matches.push({ range, concept: cand.concept })
    }
  }

  return matches
}
