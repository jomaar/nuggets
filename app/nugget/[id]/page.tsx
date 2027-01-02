'use client'

import { useState, useEffect, useCallback, useRef, type CSSProperties } from 'react'
import { useRouter, useParams } from 'next/navigation'
import Link from 'next/link'
import NuggetReader from '@/components/NuggetReader'
import NearbyTabView from '@/components/NearbyTabView'
import PeekTabView from '@/components/PeekTabView'
import { useTabs } from '@/components/TabsContext'
import AnnotationSheet, { type NuggetAnnotation } from '@/components/AnnotationSheet'
import ScrollJumpButton from '@/components/ScrollJumpButton'
import NuggetSettingsSheet from '@/components/NuggetSettingsSheet'
import NuggetInfoSheet, { type InfoNuggetConceptEntry } from '@/components/NuggetInfoSheet'
import NuggetGlossaryModal from '@/components/NuggetGlossaryModal'
import NuggetMarksSheet, { type DocumentMarkEntry } from '@/components/NuggetMarksSheet'
import { useSpeech } from '@/components/useSpeech'
import { FloatingSpeechToggle } from '@/components/SpeechPlayer'
import { getSavedLocalModel, recordAiUsage } from '@/lib/aiTelemetry'
import type { LlmProviderChoice } from '@/lib/aiUsage'
import { useSelectionRange } from '@/components/useSelectionRange'
import { useNearbySourceHighlight } from '@/components/useNearbySourceHighlight'
import DomainIcon from '@/components/DomainIcon'
import TextStatsBar from '@/components/TextStatsBar'
import { countHtml } from '@/lib/textStats'
import { encodeAnchorToken, decodeAnchorToken, copyDeepLink, copyExternalDeepLink, shortLinkUrl, type AnchorToken, type LinkKind } from '@/lib/bookmarkLink'
import {
  findRanges, resolveAnchor, buildRangeAnchor, buildSelectionQueryText, scrollRangeIntoView, squashWhitespace,
  ANCHOR_CONTEXT_LEN,
} from '@/lib/textQuoteAnchor'
import { recordRecentNugget, removeRecentNugget, updateRecentScroll, getRecentScroll, SCROLL_RESTORE_KEY } from '@/lib/recentNuggets'
import {
  MARK_LABEL_MAX, markKey, parseMarkScheme,
  type MarkKind, type MarkScheme,
} from '@/lib/marking'
import type { MarkTemplateView } from '@/lib/markTemplates'
import { useOwner } from '@/components/OwnerContext'
import { getNuggetFontSize, setNuggetFontSize, DEFAULT_FONT_SIZE } from '@/lib/nuggetFontSize'
import DossierToc, { type DossierTocHeading } from '@/components/DossierToc'
import BibleNavigator, { type BibleChapterIndex, type BibleVersePos, type BibleParallelInfo } from '@/components/BibleNavigator'
import DossierStudyOverlays, { type ActiveGlossaryPopover, type ActiveBiblePopover, type ActiveConceptPopover } from '@/components/DossierStudyOverlays'
import SectionAskSheet, { type AskSectionTarget } from '@/components/SectionAskSheet'
import MarkCoachSheet from '@/components/MarkCoachSheet'
import type { MarkCoachTarget } from '@/components/NuggetEditor'
import { openQuickSearch } from '@/components/QuickSearchModal'
import { parseDossierMeta } from '@/lib/dossierMeta'
import { extractGlossaryFromElement, findGlossaryMatches, mergeGlobalGlossaryEntries, type GlossaryEntry, type GlossaryMatch } from '@/lib/glossary'
import { findBibleRefMatches, findFirstConceptMatches, type BibleRefMatch, type ConceptLinkMatch } from '@/lib/inlineOverlays'
import { parseVerseParam } from '@/lib/bibleRefs'
import type { ReadingOverlaysPayload } from '@/lib/globalOverlays'
import { Info, Highlighter, Search, ChevronUp, ChevronDown, X, Bookmark, Check, Pencil, ArrowLeft, MessageSquareText, Settings, Type, ListTree, BookOpen, Languages } from 'lucide-react'

interface Domain {
  id: string
  name: string
  slug: string
  icon: string | null
  color: string | null
}

interface Nugget {
  id: string
  title: string
  contentHtml: string
  sourceUrl: string | null
  sourceLabel: string | null
  aiChatUrl: string | null
  tags: string
  markScheme: string
  markTemplateId: string | null
  dossierMeta: string | null
  domain: Domain | null
  concepts: InfoNuggetConceptEntry[]
  createdAt: string
  analyzedAt: string | null // null = saved in Sammelmodus, concept analysis not run yet
}

/** One proximity result from /api/nuggets/:id/related (derived via shared concepts). */
interface RelatedNugget {
  id: string
  title: string
  score: number
  sharedConcepts: { id: string; term: string }[]
}

/**
 * Selector matching every reader marking in the rendered content: highlight
 * marks and coloured underlines. collectDocumentMarks/scrollToMark/copyMarkLink
 * must all use THIS selector so an entry's index resolves to the same element
 * everywhere (querySelectorAll returns document order regardless of tag).
 */
const MARK_SELECTOR = 'mark, u[data-color]'

/**
 * Collect reader markings (highlights + coloured underlines) from a rendered
 * root, merging consecutive elements of the same style + colour separated only
 * by whitespace/block boundaries (ProseMirror splits multi-paragraph marks).
 * Shared by both the sticky-bar badge counter and the Markierungen popup so
 * the count always matches the popup's rows.
 */
function collectDocumentMarks(root: HTMLElement): DocumentMarkEntry[] {
  const nodes = Array.from(root.querySelectorAll(MARK_SELECTOR))
  const groups: (DocumentMarkEntry & { lastEl: Element })[] = []

  nodes.forEach((el, i) => {
    const kind: MarkKind = el.tagName === 'MARK' ? 'hl' : 'ul'
    const color = el.getAttribute('data-color') ?? 'yellow'
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    const prev = groups[groups.length - 1]

    let contiguous = false
    if (prev && prev.color === color && prev.kind === kind) {
      const between = document.createRange()
      between.setStartAfter(prev.lastEl)
      between.setEndBefore(el)
      contiguous = between.toString().replace(/\s+/g, '') === ''
    }

    if (prev && contiguous) {
      prev.text = `${prev.text} ${text}`.trim()
      prev.lastEl = el
    } else {
      groups.push({ text, color, kind, markIndex: i, lastEl: el })
    }
  })

  return groups.map(({ text, color, kind, markIndex }) => ({ text, color, kind, markIndex }))
}

/**
 * Below this much scrollable height the reading-progress hairline is hidden —
 * on a nugget that barely scrolls it would jump from empty to full and mean
 * nothing.
 */
const MIN_PROGRESS_SCROLL_PX = 600

/**
 * Equal fixed box for every sticky-bar action button — sizing via padding only
 * left the coloured buttons looking slightly larger than their neighbours.
 *
 * ⚠️ WIDTH BUDGET — the bar is ONE flat row spread edge to edge, so every button
 * added has to come out of this sum. Worst case is the owner's 8-button row on a
 * 375px iPhone; the container's `px-4` leaves 343px:
 *     8 × 36px (w-9) + 7 × 6px (gap-1.5) = 330px  ≤ 343px   (~13px spare)
 * Do NOT add a ninth button or widen these boxes without redoing this sum —
 * rare actions belong in the settings row (PDF, delete) instead.
 */
const ACTION_BTN = 'relative flex items-center justify-center w-9 h-9 rounded-lg transition-colors shrink-0'

/**
 * Look of the sticky-bar action buttons: each action carries its own colour
 * (CSS var --act-*) as a soft wash behind the saturated icon so the icons are
 * distinguishable at a glance; `active` flips to a solid fill with a white
 * icon. Without a colour the button keeps the neutral muted/border look.
 */
function actionStyle(color?: string, active?: boolean): CSSProperties {
  if (!color) return { color: 'var(--muted)', border: '1px solid var(--border)' }
  if (active) return { color: '#fff', background: color, border: `1px solid ${color}` }
  return {
    color,
    background: `color-mix(in srgb, ${color} 12%, transparent)`,
    border: `1px solid color-mix(in srgb, ${color} 30%, transparent)`,
  }
}

/**
 * Walk the reading content and build a Range for every case-insensitive
 * occurrence of `query` within a single text node. Matches that straddle
 * element boundaries are intentionally ignored (rare for search terms).
 */
/** A query that is nothing but a verse reference: "6,2" / "6.2" / "6:2". */
const VERSE_QUERY_RE = /^\s*(\d{1,3})\s*[.,:]\s*(\d{1,3})\s*$/

/**
 * Normalize a pure verse-reference query to the `data-verse` format ("6.2"),
 * or null if the query isn't one. All three separators are accepted because the
 * marker stores "C.V" while German Bible references are written "C,V".
 */
function parseVerseQuery(query: string): string | null {
  const m = VERSE_QUERY_RE.exec(query)
  return m ? `${Number(m[1])}.${Number(m[2])}` : null
}

/**
 * Find the verse markers matching `verse` and return a range over the FIRST
 * WORD of each verse. The marker itself (`<sup data-verse>`) is an empty atom
 * whose "[6.2]" is CSS-generated, so it carries no text to match and no box to
 * scroll to while verse numbers are hidden — the following word does, and it is
 * glued to the marker by construction (lib/bible.ts), so it is exactly the
 * start of that verse either way.
 *
 * One pass over elements AND text nodes keeps everything in document order: a
 * matching marker is remembered and consumed by the next non-blank text node.
 */
function findVerseRanges(root: HTMLElement, verse: string): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let pending = false
  let node: Node | null
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (el.tagName === 'SUP' && el.getAttribute('data-verse') === verse) pending = true
      continue
    }
    if (!pending) continue
    const text = node.nodeValue ?? ''
    const start = text.search(/\S/)
    if (start === -1) continue // whitespace-only node — keep looking
    const rest = text.slice(start).search(/\s/)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, rest === -1 ? text.length : start + rest)
    ranges.push(range)
    pending = false
  }
  return ranges
}

/** Merge two already-ordered range lists into one document-ordered list. */
function mergeRanges(a: Range[], b: Range[]): Range[] {
  if (!a.length) return b
  if (!b.length) return a
  return [...a, ...b].sort((x, y) => x.compareBoundaryPoints(Range.START_TO_START, y))
}

/** The CSS Custom Highlight registry, or null where unsupported (e.g. old iOS). */
function highlightRegistry(): Map<string, unknown> | null {
  return typeof CSS !== 'undefined' && 'highlights' in CSS
    ? (CSS as unknown as { highlights: Map<string, unknown> }).highlights
    : null
}

/**
 * Paint search matches via the CSS Custom Highlight API — no DOM mutation, so
 * the Tiptap reader (and its highlight-save baseline) stays untouched. The
 * current match is registered separately at higher priority to sit on top.
 */
function setSearchHighlights(ranges: Range[], current: number): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('search-all')
  reg.delete('search-current')
  if (ranges.length === 0) return
  const all = new HighlightCtor(...ranges.filter((_, i) => i !== current))
  all.priority = 0
  reg.set('search-all', all)
  if (current >= 0 && ranges[current]) {
    const cur = new HighlightCtor(ranges[current])
    cur.priority = 1
    reg.set('search-current', cur)
  }
}

/** Remove both search highlight layers. */
function clearSearchHighlights(): void {
  const reg = highlightRegistry()
  reg?.delete('search-all')
  reg?.delete('search-current')
}

/**
 * Paint every comment anchor via the CSS Custom Highlight API — same
 * no-DOM-mutation approach as the search painting, so the Tiptap reader (and
 * its highlight-save baseline) stays untouched. Styles live in layout.tsx
 * (`::highlight(annotation)` — subtle wash + dotted underline).
 */
function setAnnotationHighlights(ranges: Range[]): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('annotation')
  if (ranges.length === 0) return
  const all = new HighlightCtor(...ranges)
  all.priority = 0
  reg.set('annotation', all)
}

/** Stronger wash on the active comment while the sheet is open (null = off). */
function setActiveAnnotationHighlight(range: Range | null): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('annotation-active')
  if (!range) return
  const active = new HighlightCtor(range)
  active.priority = 2
  reg.set('annotation-active', active)
}

/** Remove both comment highlight layers. */
function clearAnnotationHighlights(): void {
  const reg = highlightRegistry()
  reg?.delete('annotation')
  reg?.delete('annotation-active')
}

/** Paint matched Greek/Hebrew glossary terms via CSS Custom Highlight API (no DOM mutation). */
function setGlossaryHighlights(ranges: Range[]): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('glossary')
  if (ranges.length === 0) return
  const hl = new HighlightCtor(...ranges)
  hl.priority = 0
  reg.set('glossary', hl)
}

function setActiveGlossaryHighlight(range: Range | null): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('glossary-active')
  if (!range) return
  const hl = new HighlightCtor(range)
  hl.priority = 2
  reg.set('glossary-active', hl)
}

function clearGlossaryHighlights(): void {
  const reg = highlightRegistry()
  reg?.delete('glossary')
  reg?.delete('glossary-active')
}

function setBibleRefHighlights(ranges: Range[]): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('bible-ref')
  if (ranges.length === 0) return
  const hl = new HighlightCtor(...ranges)
  hl.priority = 0
  reg.set('bible-ref', hl)
}

function setActiveBibleRefHighlight(range: Range | null): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('bible-ref-active')
  if (!range) return
  const hl = new HighlightCtor(range)
  hl.priority = 2
  reg.set('bible-ref-active', hl)
}

function clearBibleRefHighlights(): void {
  const reg = highlightRegistry()
  reg?.delete('bible-ref')
  reg?.delete('bible-ref-active')
}

function setVerseJumpHighlight(range: Range | null): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('verse-jump')
  if (!range) return
  const hl = new HighlightCtor(range)
  hl.priority = 3
  reg.set('verse-jump', hl)
}

function clearVerseJumpHighlight(): void {
  highlightRegistry()?.delete('verse-jump')
}

interface IndexedBibleVerse {
  chapter: number
  verse: number
  /** Range over the opening phrase of the verse (always visible even when `.verses-hidden` hides `<sup data-verse>`). */
  range: Range
}

/**
 * Single TreeWalker pass indexing every `<sup data-verse="C.V">` marker in a
 * Bible nugget alongside a live DOM Range on its immediately following visible
 * text node. Powers both the 2-tap chapter/verse picker AND O(log N) scroll-spy
 * while keeping the prose 100% free of visible verse markers.
 */
function indexBibleVerses(root: HTMLElement): {
  entries: IndexedBibleVerse[]
  chapters: BibleChapterIndex[]
} {
  const entries: IndexedBibleVerse[] = []
  const chapterMap = new Map<number, number[]>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let pending: { chapter: number; verse: number } | null = null
  let node: Node | null

  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (el.tagName === 'SUP') {
        const attr = el.getAttribute('data-verse')
        if (attr) {
          const m = /^(\d{1,3})\.(\d{1,3})$/.exec(attr)
          if (m) pending = { chapter: Number(m[1]), verse: Number(m[2]) }
        }
      }
      continue
    }
    if (!pending) continue
    const text = node.nodeValue ?? ''
    const start = text.search(/\S/)
    if (start === -1) continue
    // Highlight up to the first ~48 chars (ending at a word boundary) for a calm jump flash
    let end = Math.min(text.length, start + 48)
    if (end < text.length) {
      const spaceAfter = text.indexOf(' ', end)
      if (spaceAfter !== -1 && spaceAfter - start <= 64) end = spaceAfter
    }
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)

    entries.push({ chapter: pending.chapter, verse: pending.verse, range })
    let list = chapterMap.get(pending.chapter)
    if (!list) {
      list = []
      chapterMap.set(pending.chapter, list)
    }
    if (!list.includes(pending.verse)) list.push(pending.verse)
    pending = null
  }

  const chapters: BibleChapterIndex[] = [...chapterMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([chapter, verses]) => ({ chapter, verses: verses.sort((a, b) => a - b) }))

  return { entries, chapters }
}

function setConceptLinkHighlights(ranges: Range[]): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('concept-link')
  if (ranges.length === 0) return
  const hl = new HighlightCtor(...ranges)
  hl.priority = 0
  reg.set('concept-link', hl)
}

function setActiveConceptLinkHighlight(range: Range | null): void {
  const reg = highlightRegistry()
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight
  if (!reg || !HighlightCtor) return
  reg.delete('concept-link-active')
  if (!range) return
  const hl = new HighlightCtor(range)
  hl.priority = 2
  reg.set('concept-link-active', hl)
}

function clearConceptLinkHighlights(): void {
  const reg = highlightRegistry()
  reg?.delete('concept-link')
  reg?.delete('concept-link-active')
}

/**
 * Smooth-scroll a range into view. By default it lands roughly at the vertical
 * centre; pass `topOffset` (a viewport-relative y in px) to instead align the
 * range's top edge to that offset — used by the bookmark jump so the line
 * reappears just below the sticky bar, exactly where it was when captured.
 */
/** Computed line-height (px) of a range's text, falling back to a sane default. */
function lineHeightOf(range: Range): number {
  const el = range.startContainer.parentElement
  const lh = el ? parseFloat(getComputedStyle(el).lineHeight) : NaN
  return Number.isFinite(lh) ? lh : 24
}

// --- Bookmark text-quote anchors (W3C Web Annotation style) -----------------
// A bookmark stores the quoted line plus a little surrounding context so it can
// be re-located later by *meaning* rather than by a fragile scroll offset or
// document index — and resolved to the right spot even when the quote repeats.
// findRanges/resolveAnchor/buildRangeAnchor/scrollRangeIntoView/squashWhitespace/
// ANCHOR_CONTEXT_LEN/NEARBY_QUERY_LEN now live in lib/textQuoteAnchor.ts, shared
// with the Peek-Tab reader (Spinnennetz Stufe 2).

/** Max length of the human-readable line shown in the bookmark list. */
const ANCHOR_LINE_LEN = 120
/** Block-level tags whose text forms one readable "line" for the list display. */
const BLOCK_TAGS = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'FIGCAPTION'])

/** The text node at a viewport point, across the standard and WebKit caret APIs. */
function caretTextNodeAtPoint(x: number, y: number): Text | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  let node: Node | null = null
  if (typeof doc.caretPositionFromPoint === 'function') {
    node = doc.caretPositionFromPoint(x, y)?.offsetNode ?? null
  }
  if (!node && typeof doc.caretRangeFromPoint === 'function') {
    node = doc.caretRangeFromPoint(x, y)?.startContainer ?? null
  }
  if (!node) return null
  if (node.nodeType === Node.TEXT_NODE) return node as Text
  // Landed on an element — descend to its first text node with real content.
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  let t = walker.nextNode() as Text | null
  while (t && (t.nodeValue ?? '').trim() === '') t = walker.nextNode() as Text | null
  return t
}

/**
 * A readable "line" for the bookmark list, starting AT the captured node.
 *
 * We take the text from the captured node's start to the end of its nearest
 * block ancestor (or `root` when there is none), squashed and capped. Starting
 * at the node — rather than at the block's beginning — matters when a whole
 * document lives in a single block (e.g. an entire chapter in one `<p>`, verses
 * split only by inline markers): the old "block text from the top" then made
 * every bookmark show the document's opening line. Anchoring at the node makes
 * the label begin with the bookmarked spot and stay local.
 */
function nearestBlockText(node: Node, root: HTMLElement): string {
  let block: Node = root
  let el: Node | null = node
  while (el && el !== root) {
    if (el.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((el as Element).tagName)) {
      block = el
      break
    }
    el = el.parentNode
  }
  const range = document.createRange()
  range.setStartBefore(node)
  range.setEnd(block, block.childNodes.length)
  return squashWhitespace(range.toString()).trim().slice(0, ANCHOR_LINE_LEN)
}

/** Capture-time context: the text immediately before/after a whole text node. */
function nodeAnchorContext(root: HTMLElement, node: Text): { prefix: string; suffix: string } {
  const before = document.createRange()
  before.setStart(root, 0)
  before.setEndBefore(node)
  const after = document.createRange()
  after.setStartAfter(node)
  after.setEnd(root, root.childNodes.length)
  return {
    prefix: squashWhitespace(before.toString()).slice(-ANCHOR_CONTEXT_LEN),
    suffix: squashWhitespace(after.toString()).slice(0, ANCHOR_CONTEXT_LEN),
  }
}

/**
 * Build a portable text-quote anchor for a marking element (`<mark>` highlight
 * or `<u data-color>` underline) so it can be deep-linked from another nugget.
 * The marked text is itself the quote; the surrounding text gives the
 * prefix/suffix context that disambiguates repeats.
 */
function anchorForMark(root: HTMLElement, mark: Element): AnchorToken {
  const before = document.createRange()
  before.setStart(root, 0)
  before.setEndBefore(mark)
  const after = document.createRange()
  after.setStartAfter(mark)
  after.setEnd(root, root.childNodes.length)
  return {
    quote:  squashWhitespace(mark.textContent ?? '').trim(),
    prefix: squashWhitespace(before.toString()).slice(-ANCHOR_CONTEXT_LEN),
    suffix: squashWhitespace(after.toString()).slice(0, ANCHOR_CONTEXT_LEN),
  }
}

/** sessionStorage key carrying a bookmark target across navigation to the nugget. */
const BOOKMARK_JUMP_KEY = 'nugget-bookmark-jump'

export default function NuggetDetailPage() {
  const router = useRouter()
  const { id } = useParams<{ id: string }>()
  const tabs = useTabs()

  const [nugget, setNugget]   = useState<Nugget | null>(null)
  const [relatedNuggets, setRelatedNuggets] = useState<RelatedNugget[]>([])
  const [loading, setLoading] = useState(true)
  const { isOwner } = useOwner()
  const [infoOpen, setInfoOpen]       = useState(false)
  // View-settings row in the sticky bar (font size + verse markers): reachable
  // at any scroll depth, unlike the info panel above the content.
  const [viewOpen, setViewOpen]       = useState(false)
  // Reading font size for nugget text (px). Default first to match SSR, then
  // read the per-device preference on mount to avoid a hydration mismatch.
  const [fontSize, setFontSize]       = useState(DEFAULT_FONT_SIZE)
  // Bible verse markers ([chapter.verse]) visibility — default hidden
  // (scroll-style flow text), kept per nugget in sessionStorage so the edit
  // round-trip (this view unmounts) doesn't silently switch markers off again.
  const [showVerses, setShowVerses]   = useState(false)
  // Comment indicators (dotted underline + wash) visibility — default shown,
  // per nugget in sessionStorage like the verse toggle. Hiding only skips
  // painting the 'annotation' highlight layer; the anchors keep resolving, so
  // the sheet, its ordering and jumps still work (the active-comment wash
  // stays visible while the sheet is open — it is functional, not decoration).
  const [showAnnotationMarks, setShowAnnotationMarks] = useState(true)
  // Hidden marking styles — markKeys ("hl:yellow", "ul:red") whose styling is
  // switched off in the reading view (plain text; contentHtml untouched).
  // Viewing preference like the verse toggle: per nugget in sessionStorage,
  // toggled via the eye buttons in the marks popup's legend.
  const [hiddenMarks, setHiddenMarks] = useState<string[]>([])
  // "Nur Text" master switch: reads the document completely unannotated (verse
  // markers, marking styles AND comment indicators off at once). A pure
  // OVERRIDE — the three individual settings above keep their stored values,
  // so switching back restores the exact fine-grained state. Per nugget in
  // sessionStorage like its siblings.
  const [pureText, setPureText] = useState(false)
  const [marksOpen, setMarksOpen]     = useState(false)
  const [marks, setMarks]             = useState<DocumentMarkEntry[]>([])
  // Live count of merged reader markings (drives the subtle sticky-bar badge).
  const [markCount, setMarkCount]     = useState(0)
  // Per-nugget colour meanings (legend), parsed from nugget.markScheme and kept
  // as live state so legend edits reflect immediately in swatches + popup rows.
  const [scheme, setScheme]           = useState<MarkScheme>({})
  // Curated templates (null = not loaded yet). Loaded on mount so the
  // Markierungen sheet's header pill and glossary texts are ready immediately.
  const [templates, setTemplates]         = useState<MarkTemplateView[] | null>(null)
  const [templateId, setTemplateId]       = useState<string | null>(null)
  // On-demand concept analysis (Sammelmodus nuggets + re-analysis after edits).
  const [analyzing, setAnalyzing]               = useState(false)
  const [analyzeError, setAnalyzeError]         = useState('')
  // Which mark row's deep link was just copied, and in which flavour — the row
  // carries one button per flavour, so the index alone would check-mark both.
  const [copiedMark, setCopiedMark] = useState<{ index: number; kind: LinkKind } | null>(null)
  // Margin comments (annotations): anchored the same way as bookmarks
  // (text-quote anchor), stored as metadata — contentHtml is never touched.
  const [annotations, setAnnotations] = useState<NuggetAnnotation[]>([])
  const [annotationsOpen, setAnnotationsOpen] = useState(false)
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null)
  // Comment ids in document order (anchors resolved against the rendered
  // content; orphaned ones last). Drives the sheet's prev/next stepping.
  const [annotationOrder, setAnnotationOrder] = useState<string[]>([])
  // Live Range per comment id — a ref, not state: ranges are re-resolved after
  // content mutations and read by scroll-sync/tap hit-testing, none of which
  // should re-render the reading view.
  const annotationRanges = useRef<Map<string, Range>>(new Map())
  // Ids currently holding a resolved Range — state, NOT derived from the ref
  // above at render time (React refs must not be read during render; nothing
  // guarantees a re-render when only `.current` changes). Set together with
  // annotationOrder in the same resolve effect. Drives the sheet's "nicht mehr
  // auffindbar" orphan hint.
  const [resolvedAnnotationIds, setResolvedAnnotationIds] = useState<string[]>([])
  // Bumped (debounced) when the reader DOM mutates, to re-resolve anchors.
  const [annotationResolveTick, setAnnotationResolveTick] = useState(0)
  // Debounce timers for comment PATCHes, one per comment id.
  const annotationSaveTimers = useRef<Map<string, number>>(new Map())
  const [searchOpen, setSearchOpen]   = useState(false)
  const [query, setQuery]             = useState('')
  const [matchCount, setMatchCount]   = useState(0)
  const [currentMatch, setCurrentMatch] = useState(-1)
  // Wraps the reading content; used to record how far into it the user scrolled
  // so the edit view can restore the same position, and to locate highlight marks.
  const contentRef = useRef<HTMLDivElement>(null)
  // Outer positioned container wrapping BOTH contentRef and DossierStudyOverlays
  // so interactive overlays (table filter, section AI button) live strictly outside contentRef.
  const studyContainerRef = useRef<HTMLDivElement>(null)
  // Dossier study mode (Phase A): TOC headings, scroll-spy, glossary overlay, section AI dialog.
  const [tocHeadings, setTocHeadings] = useState<DossierTocHeading[]>([])
  const [activeHeadingIdx, setActiveHeadingIdx] = useState<number>(0)
  const [tocDrawerOpen, setTocDrawerOpen] = useState(false)
  const [tocSidebarCollapsed, setTocSidebarCollapsed] = useState(false)
  const [showGlossary, setShowGlossary] = useState(true)
  const [glossaryEntries, setGlossaryEntries] = useState<GlossaryEntry[]>([])
  const glossaryMatchesRef = useRef<GlossaryMatch[]>([])
  const [activeGlossary, setActiveGlossary] = useState<ActiveGlossaryPopover | null>(null)
  const [glossaryModalOpen, setGlossaryModalOpen] = useState(false)
  const glossaryHoverTimerRef = useRef<number>(0)
  const glossaryHideTimerRef = useRef<number>(0)
  const [askTarget, setAskTarget] = useState<AskSectionTarget | null>(null)
  // Phase B non-destructive overlays: global glossary, inline Bible references, first-mention concept links.
  const [readingOverlays, setReadingOverlays] = useState<ReadingOverlaysPayload | null>(null)
  const [showBibleRefs, setShowBibleRefs] = useState(true)
  const [showConceptLinks, setShowConceptLinks] = useState(true)
  const [bibleRefCount, setBibleRefCount] = useState(0)
  const [conceptLinkCount, setConceptLinkCount] = useState(0)
  const bibleRefMatchesRef = useRef<BibleRefMatch[]>([])
  const conceptLinkMatchesRef = useRef<ConceptLinkMatch[]>([])
  const [activeBibleRef, setActiveBibleRef] = useState<ActiveBiblePopover | null>(null)
  const [activeConcept, setActiveConcept] = useState<ActiveConceptPopover | null>(null)
  // Bible book navigator (chapter/verse 2-tap popup + live scroll-spy + parallel NA28/DE sheet)
  const [bibleChapters, setBibleChapters] = useState<BibleChapterIndex[]>([])
  const [currentBiblePos, setCurrentBiblePos] = useState<BibleVersePos | null>(null)
  const [biblePickerOpen, setBiblePickerOpen] = useState(false)
  const [bibleParallelState, setBibleParallelState] = useState<{
    nuggetId: string
    parallel: BibleParallelInfo | null
  } | null>(null)
  const bibleParallel =
    nugget && bibleParallelState?.nuggetId === nugget.id ? bibleParallelState.parallel : null
  const [bibleParallelOpen, setBibleParallelOpen] = useState(false)
  const [markCoachTarget, setMarkCoachTarget] = useState<MarkCoachTarget | null>(null)
  const bibleVerseAnchorsRef = useRef<IndexedBibleVerse[]>([])
  const verseJumpTimerRef = useRef<number>(0)
  // Last non-collapsed DOM selection inside the content — the raw material
  // for the comment button, the link/Naheliegendes selection actions.
  const selectionRangeRef = useSelectionRange(contentRef)
  // Persistently marks the passage a currently-open Naheliegendes search came
  // from, whenever THIS nugget is that search's source — so scrolling back
  // to it (or returning from another tab) still shows what's being referenced.
  useNearbySourceHighlight(contentRef, id)
  // The sticky action bar; its bottom edge marks where the visible reading area
  // starts, i.e. the point a bookmark samples as the user's current line.
  const stickyRef = useRef<HTMLDivElement>(null)
  // Brief confirmation that a bookmark was saved (icon flips to a check).
  const [bookmarkSaved, setBookmarkSaved] = useState(false)
  // How far through the nugget the reader is (0…1), or null while the document
  // is too short for that to be worth showing. Drives the hairline on the
  // sticky bar's bottom edge.
  const [readProgress, setReadProgress] = useState<number | null>(null)
  // Which flavour of deep link the selection menu just copied (flips that entry
  // to a check inside the BubbleMenu — see copySelectionLink).
  const [selectionLinkCopied, setSelectionLinkCopied] = useState<LinkKind | null>(null)
  // Live Range objects for the current query, kept out of state so stepping
  // through matches doesn't trigger a re-render of the whole reading view.
  const matchRanges = useRef<Range[]>([])
  // Read-aloud state. Held HERE, not in the button inside the settings panel:
  // closing the panel to see the text again must not stop the reading.
  const speech = useSpeech({ nuggetId: id, contentRef, stickyRef, isOwner })

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/nuggets/${id}`)
      // Gone for good (deleted, possibly on another device): drop the stale
      // entry from this device's recent list so it stops offering a dead link.
      if (res.status === 404) removeRecentNugget(id)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setNugget(await res.json())
    } catch (e) {
      console.error('Fehler beim Laden:', e)
    } finally {
      setLoading(false)
    }
  }, [id])

  // Proximity neighbours for the "Verwandte Nuggets" block below the content.
  // Fetched separately from the detail: it is non-critical, so a failure (or an
  // empty graph) just hides the block. Re-runs when a related link navigates to
  // another nugget (same route, new id).
  useEffect(() => {
    setRelatedNuggets([])
    fetch(`/api/nuggets/${id}/related`)
      .then(r => (r.ok ? r.json() : []))
      .then((list: RelatedNugget[]) => setRelatedNuggets(list))
      .catch(() => {})
  }, [id])

  useEffect(() => {
    load()
  }, [load])

  // Registers this nugget as "Haupt" with the tab system (Spinnennetz Stufe
  // 2) — used only for open-result dedup (a Naheliegendes result pointing
  // back at Haupt switches there instead of opening a redundant peek tab).
  useEffect(() => {
    tabs.setHauptId(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tabs.setHauptId is a raw useState setter (referentially stable); depending on the whole `tabs` object would re-run this on every unrelated tab-state change
  }, [id, tabs.setHauptId])

  // Load this nugget's comments. A same-segment hop to another nugget resets
  // the whole comment state — the sheet must never show the previous nugget's.
  useEffect(() => {
    setAnnotations([])
    setAnnotationOrder([])
    setResolvedAnnotationIds([])
    setActiveAnnotationId(null)
    setAnnotationsOpen(false)
    annotationRanges.current = new Map()
    clearAnnotationHighlights()
    fetch(`/api/annotations?nuggetId=${id}`)
      .then(r => (r.ok ? r.json() : []))
      .then((list: NuggetAnnotation[]) => setAnnotations(list))
      .catch(() => {})
  }, [id])

  // Re-resolve comment anchors (debounced) whenever the reader DOM changes:
  // Tiptap renders async, and adding/removing highlights redraws nodes, which
  // silently orphans previously resolved Ranges.
  useEffect(() => {
    if (!nugget) return
    const root = contentRef.current
    if (!root) return
    let timer = 0
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = window.setTimeout(() => setAnnotationResolveTick(t => t + 1), 300)
    })
    observer.observe(root, { childList: true, characterData: true, subtree: true })
    return () => { observer.disconnect(); clearTimeout(timer) }
  }, [nugget])

  // Resolve every comment anchor against the rendered content, establish the
  // document order, and paint the in-text indicators (CSS Custom Highlight
  // API — no DOM mutation). Retries across frames while Tiptap is still
  // rendering, same pattern as the bookmark jump.
  useEffect(() => {
    if (!nugget) return
    let attempts = 0
    let raf = 0
    const resolveAll = () => {
      const root = contentRef.current
      const ready = !!root && (root.textContent ?? '').trim().length > 0
      if (!ready && attempts++ < 40) {
        raf = requestAnimationFrame(resolveAll)
        return
      }
      setMarkCount(root ? collectDocumentMarks(root).length : 0)
      const map = new Map<string, Range>()
      if (root) {
        for (const a of annotations) {
          const range = resolveAnchor(root, a.quote, a.prefix, a.suffix)
          if (range) map.set(a.id, range)
        }
      }
      annotationRanges.current = map
      const resolvedIds = annotations
        .filter(a => map.has(a.id))
        .sort((a, b) => map.get(a.id)!.compareBoundaryPoints(Range.START_TO_START, map.get(b.id)!))
        .map(a => a.id)
      const orphanIds = annotations.filter(a => !map.has(a.id)).map(a => a.id)
      setAnnotationOrder([...resolvedIds, ...orphanIds])
      setResolvedAnnotationIds(resolvedIds)
      // Ranges are always resolved (sheet order/jumps need them); only the
      // painted indicator layer follows the visibility toggle — or the
      // "Nur Text" master switch, which overrides it.
      setAnnotationHighlights(showAnnotationMarks && !pureText ? [...map.values()] : [])
    }
    raf = requestAnimationFrame(resolveAll)
    return () => cancelAnimationFrame(raf)
  }, [annotations, nugget, annotationResolveTick, showAnnotationMarks, pureText])

  // Stronger wash on the active comment while the sheet is open. The order
  // dependency re-runs this after a re-resolution, replacing a stale Range.
  useEffect(() => {
    const range = annotationsOpen && activeAnnotationId
      ? annotationRanges.current.get(activeAnnotationId) ?? null
      : null
    setActiveAnnotationHighlight(range)
  }, [annotationsOpen, activeAnnotationId, annotationOrder])

  // While the sheet is open, scrolling the text switches the active comment
  // to the topmost one visible in the reading area (sticky bar → sheet edge) —
  // "scroll to a spot and the sheet shows what you noted there".
  useEffect(() => {
    if (!annotationsOpen) return
    let timer = 0
    const onScroll = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
        const viewBottom = window.innerHeight * 0.56 // the sheet covers ~42dvh
        let best: string | null = null
        let bestTop = Infinity
        annotationRanges.current.forEach((range, aid) => {
          const rect = range.getBoundingClientRect()
          if (rect.height === 0 && rect.width === 0) return
          if (rect.bottom < stickyBottom || rect.top > viewBottom) return
          if (rect.top < bestTop) { bestTop = rect.top; best = aid }
        })
        if (best) setActiveAnnotationId(best)
      }, 150)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { window.removeEventListener('scroll', onScroll); clearTimeout(timer) }
  }, [annotationsOpen])

  // Remember this nugget as recently opened (per-device, localStorage), so the
  // bookmarks home tab can list current work without an explicit bookmark.
  useEffect(() => {
    if (nugget) recordRecentNugget(nugget.id, nugget.title)
  }, [nugget])

  // Sync the control to the stored reading size on mount (the CSS var itself is
  // already applied flash-free by the boot script in layout.tsx).
  useEffect(() => { setFontSize(getNuggetFontSize()) }, [])

  // Restore the per-nugget verse-marker visibility (keyed on id: a same-segment
  // hop to another nugget must pick up THAT nugget's stored state).
  useEffect(() => {
    setShowVerses(sessionStorage.getItem(`nugget-verses-${id}`) === '1')
  }, [id])

  /** Toggle the verse markers and remember the choice for this nugget. */
  const toggleVerses = () => {
    const next = !showVerses
    setShowVerses(next)
    sessionStorage.setItem(`nugget-verses-${id}`, next ? '1' : '0')
  }

  // Restore the per-nugget "Nur Text" master switch (default off).
  useEffect(() => {
    setPureText(sessionStorage.getItem(`nugget-pure-${id}`) === '1')
  }, [id])

  /** Toggle the "Nur Text" master switch and remember the choice. */
  const togglePureText = () => {
    const next = !pureText
    setPureText(next)
    sessionStorage.setItem(`nugget-pure-${id}`, next ? '1' : '0')
  }

  // Restore the per-nugget comment-indicator visibility (default shown).
  useEffect(() => {
    setShowAnnotationMarks(sessionStorage.getItem(`nugget-annotation-marks-${id}`) !== '0')
  }, [id])

  // Restore the per-nugget glossary/bible/concept overlay preferences (default shown)
  // and fetch the corpus-wide overlay index (global glossary, concepts, Bible books).
  useEffect(() => {
    setShowGlossary(sessionStorage.getItem(`nugget-glossary-${id}`) !== '0')
    setShowBibleRefs(sessionStorage.getItem(`nugget-bible-refs-${id}`) !== '0')
    setShowConceptLinks(sessionStorage.getItem(`nugget-concept-links-${id}`) !== '0')
    try {
      setTocSidebarCollapsed(localStorage.getItem('nugget-toc-collapsed') === '1')
    } catch { /* ignore storage errors */ }

    const controller = new AbortController()
    fetch(`/api/reading-overlays?nuggetId=${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(r => (r.ok ? r.json() : null))
      .then((data: ReadingOverlaysPayload | null) => {
        if (data && !controller.signal.aborted) setReadingOverlays(data)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [id])

  const toggleGlossary = () => {
    const next = !showGlossary
    setShowGlossary(next)
    sessionStorage.setItem(`nugget-glossary-${id}`, next ? '1' : '0')
    if (!next) {
      setActiveGlossary(null)
      setActiveGlossaryHighlight(null)
    }
  }

  const toggleBibleRefs = () => {
    const next = !showBibleRefs
    setShowBibleRefs(next)
    sessionStorage.setItem(`nugget-bible-refs-${id}`, next ? '1' : '0')
    if (!next) {
      setActiveBibleRef(null)
      setActiveBibleRefHighlight(null)
    }
  }

  const toggleConceptLinks = () => {
    const next = !showConceptLinks
    setShowConceptLinks(next)
    sessionStorage.setItem(`nugget-concept-links-${id}`, next ? '1' : '0')
    if (!next) {
      setActiveConcept(null)
      setActiveConceptLinkHighlight(null)
    }
  }

  const toggleTocSidebar = () => {
    setTocSidebarCollapsed(prev => {
      const next = !prev
      try { localStorage.setItem('nugget-toc-collapsed', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }

  // Extract H2/H3 headings for TOC + match Global Glossary, Bible references,
  // and first-mention Concept links without mutating contentHtml or contentRef.
  useEffect(() => {
    if (!nugget) return
    let attempts = 0
    let raf = 0
    const scan = () => {
      const root = contentRef.current
      const ready = !!root && (root.textContent ?? '').trim().length > 0
      if (!ready && attempts++ < 40) {
        raf = requestAnimationFrame(scan)
        return
      }
      if (!root) return

      const headingEls = Array.from(root.querySelectorAll('h2, h3')) as HTMLElement[]
      setTocHeadings(
        headingEls.map((el, index) => ({
          index,
          level: el.tagName === 'H2' ? 2 : 3,
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
        })),
      )

      const { entries: localEntries, glossaryTables } = extractGlossaryFromElement(root, nugget.concepts)
      const mergedGlossary = mergeGlobalGlossaryEntries(localEntries, readingOverlays?.globalGlossary ?? [])
      const glossaryMatches = findGlossaryMatches(root, mergedGlossary, glossaryTables)
      // Surface all local dossier entries PLUS any global entries that actually appear in this text
      const matchedEntryIds = new Set(glossaryMatches.map(m => m.entry.id))
      const localIds = new Set(localEntries.map(e => e.id))
      setGlossaryEntries(mergedGlossary.filter(e => localIds.has(e.id) || matchedEntryIds.has(e.id)))
      glossaryMatchesRef.current = glossaryMatches
      setGlossaryHighlights(showGlossary && !pureText ? glossaryMatches.map(m => m.range) : [])

      // Phase B: Bible references (skip on raw Bible text nuggets themselves)
      const isBibleNugget = nugget.contentHtml.includes('data-verse=')
      if (isBibleNugget) {
        const indexed = indexBibleVerses(root)
        bibleVerseAnchorsRef.current = indexed.entries
        setBibleChapters(indexed.chapters)
      } else {
        bibleVerseAnchorsRef.current = []
        setBibleChapters([])
      }
      const bibleMatches = isBibleNugget ? [] : findBibleRefMatches(root)
      bibleRefMatchesRef.current = bibleMatches
      setBibleRefCount(bibleMatches.length)
      setBibleRefHighlights(showBibleRefs && !pureText ? bibleMatches.map(m => m.range) : [])

      // Phase B: First-mention corpus Concept links (skip spans already claimed by glossary or Bible refs)
      const occupiedRanges = [
        ...glossaryMatches.map(m => m.range),
        ...bibleMatches.map(m => m.range),
      ]
      const conceptMatches = findFirstConceptMatches(root, readingOverlays?.concepts ?? [], occupiedRanges)
      conceptLinkMatchesRef.current = conceptMatches
      setConceptLinkCount(conceptMatches.length)
      setConceptLinkHighlights(showConceptLinks && !pureText ? conceptMatches.map(m => m.range) : [])
    }
    raf = requestAnimationFrame(scan)
    return () => cancelAnimationFrame(raf)
  }, [nugget, annotationResolveTick, showGlossary, showBibleRefs, showConceptLinks, pureText, readingOverlays])

  // Discover an optional parallel Bible nugget for the same canonical book
  // (e.g. `1. Timotheus` ↔ `ΠΡΟΣ ΤΙΜΟΘΕΟΝ Α´ (NA28)`).
  useEffect(() => {
    if (!nugget || !nugget.contentHtml.includes('data-verse=')) return
    let cancelled = false
    const currentId = nugget.id
    fetch(`/api/bible-parallel?nuggetId=${encodeURIComponent(currentId)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!cancelled) {
          setBibleParallelState({ nuggetId: currentId, parallel: data?.parallel ?? null })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      setBibleParallelOpen(false)
      setBiblePickerOpen(false)
      setMarkCoachTarget(null)
    }
  }, [nugget])

  // O(log N) Scroll-Spy for Bible nuggets: finds the verse currently at the top
  // of the reading area even while `<sup data-verse>` markers are display:none.
  useEffect(() => {
    if (bibleChapters.length === 0) return
    let timer = 0
    const updateCurrentVerse = () => {
      const list = bibleVerseAnchorsRef.current
      if (list.length === 0) return
      const threshold = (stickyRef.current?.getBoundingClientRect().bottom ?? 0) + 44
      let lo = 0
      let hi = list.length - 1
      let best = 0
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const rect = list[mid].range.getBoundingClientRect()
        if (rect.top <= threshold) {
          best = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      const hit = list[best]
      setCurrentBiblePos(prev =>
        prev && prev.chapter === hit.chapter && prev.verse === hit.verse
          ? prev
          : { chapter: hit.chapter, verse: hit.verse },
      )
    }
    const onScroll = () => {
      clearTimeout(timer)
      timer = window.setTimeout(updateCurrentVerse, 80)
    }
    updateCurrentVerse()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', updateCurrentVerse)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', updateCurrentVerse)
    }
  }, [bibleChapters])

  /**
   * Jump to a specific Bible chapter & verse inside pure flow text (without
   * showing verse numbers) and briefly highlight its opening words (~2.2s).
   */
  const jumpToBibleVerse = useCallback((chapter: number, verse: number) => {
    const root = contentRef.current
    if (!root) return
    const indexed = bibleVerseAnchorsRef.current.find(
      e => e.chapter === chapter && e.verse === verse,
    )
    const range = indexed?.range ?? findVerseRanges(root, `${chapter}.${verse}`)[0] ?? null
    if (!range) return
    const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
    scrollRangeIntoView(range, stickyBottom + 24)
    setCurrentBiblePos({ chapter, verse })

    clearTimeout(verseJumpTimerRef.current)
    setVerseJumpHighlight(range)
    verseJumpTimerRef.current = window.setTimeout(() => {
      clearVerseJumpHighlight()
    }, 2200)
  }, [])

  /**
   * Open the contextual AI study dialog (`SectionAskSheet`) pre-loaded with the
   * current Bible verse + its parallel Greek/German text so the owner can run
   * a quick exegetical word study and pin the reply as a comment on that verse.
   */
  const askAboutBibleVerse = (chapter: number, verse: number, parallelText?: string) => {
    const root = contentRef.current
    if (!root || !nugget) return
    const indexed = bibleVerseAnchorsRef.current.find(
      e => e.chapter === chapter && e.verse === verse,
    )
    // Extract the current verse's full text from the DOM up to the next <sup data-verse>
    const markerEl = root.querySelector(`sup[data-verse="${chapter}.${verse}"]`)
    let localVerseText = ''
    if (markerEl) {
      const parts: string[] = []
      let cur: Node | null = markerEl.nextSibling
      while (cur) {
        if (cur.nodeType === Node.ELEMENT_NODE && (cur as Element).tagName === 'SUP' && (cur as Element).hasAttribute('data-verse')) {
          break
        }
        parts.push(cur.textContent ?? '')
        cur = cur.nextSibling
      }
      localVerseText = squashWhitespace(parts.join('')).trim()
    }
    const anchor = indexed ? buildRangeAnchor(root, indexed.range) : null
    const combinedText = [
      localVerseText ? `${nugget.title} ${chapter},${verse}:\n${localVerseText}` : '',
      parallelText && bibleParallel ? `${bibleParallel.sourceLabel || bibleParallel.title} ${chapter},${verse}:\n${parallelText}` : '',
    ].filter(Boolean).join('\n\n')

    setAskTarget({
      heading: `${nugget.title} ${chapter},${verse}`,
      text: combinedText || `${nugget.title} ${chapter},${verse}`,
      anchor,
    })
  }

  // Scroll-Spy: track which H2/H3 section is currently active at the top of the reading area.
  useEffect(() => {
    if (tocHeadings.length < 2) return
    const updateActive = () => {
      const root = contentRef.current
      if (!root) return
      const els = Array.from(root.querySelectorAll('h2, h3')) as HTMLElement[]
      if (els.length === 0) return
      const threshold = (stickyRef.current?.getBoundingClientRect().bottom ?? 0) + 40
      let current = 0
      for (let i = 0; i < els.length; i++) {
        if (els[i].getBoundingClientRect().top <= threshold) current = i
        else break
      }
      setActiveHeadingIdx(current)
    }
    updateActive()
    window.addEventListener('scroll', updateActive, { passive: true })
    window.addEventListener('resize', updateActive)
    return () => {
      window.removeEventListener('scroll', updateActive)
      window.removeEventListener('resize', updateActive)
    }
  }, [tocHeadings])

  /** Smooth-scroll to the index-th H2/H3 heading below the sticky bar. */
  const scrollToHeading = (headingIndex: number) => {
    const el = contentRef.current?.querySelectorAll('h2, h3')[headingIndex] as HTMLElement | undefined
    if (!el) return
    const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
    const top = window.scrollY + el.getBoundingClientRect().top - stickyBottom - 16
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    setActiveHeadingIdx(headingIndex)
  }

  /**
   * Open the contextual section AI dialog for the index-th H2/H3 heading.
   * Extracts that section's text up to the next heading of equal or higher level
   * and builds a W3C text-quote anchor on the heading so answers can be pinned
   * with 1 click as a persistent Annotation.
   */
  const openAskForHeading = (headingIndex: number) => {
    const root = contentRef.current
    if (!root) return
    const headings = Array.from(root.querySelectorAll('h2, h3')) as HTMLElement[]
    const headingEl = headings[headingIndex]
    if (!headingEl) return

    const level = headingEl.tagName === 'H2' ? 2 : 3
    const headingText = (headingEl.textContent ?? '').replace(/\s+/g, ' ').trim()

    const parts: string[] = [headingText]
    let sibling = headingEl.nextElementSibling
    while (sibling) {
      const tag = sibling.tagName
      if (tag === 'H1' || tag === 'H2' || (level === 3 && tag === 'H3')) break
      const txt = (sibling.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (txt) parts.push(txt)
      sibling = sibling.nextElementSibling
    }

    const headingRange = document.createRange()
    headingRange.selectNodeContents(headingEl)
    const anchor = buildRangeAnchor(root, headingRange)

    setActiveGlossary(null)
    setActiveGlossaryHighlight(null)
    setAskTarget({
      heading: headingText,
      text: parts.join('\n\n'),
      anchor,
    })
  }

  /** Persist an AI answer as a standard Annotation anchored to the section heading. */
  const pinAiAnswerAsAnnotation = async (anchor: AnchorToken, markdownBody: string): Promise<string | null> => {
    const res = await fetch('/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nuggetId: id, ...anchor, body: markdownBody }),
    })
    if (!res.ok) return null
    const created: NuggetAnnotation = await res.json()
    setAnnotations(prev => [...prev, created])
    return created.id
  }

  /** Hit-test a viewport coordinate against all matched glossary Ranges. */
  const hitTestGlossary = (x: number, y: number): { match: GlossaryMatch; rect: DOMRect } | null => {
    if (!showGlossary || pureText) return null
    const SLOP = 3
    for (const match of glossaryMatchesRef.current) {
      for (const rect of Array.from(match.range.getClientRects())) {
        if (rect.width === 0 && rect.height === 0) continue
        if (x >= rect.left - SLOP && x <= rect.right + SLOP && y >= rect.top - SLOP && y <= rect.bottom + SLOP) {
          return { match, rect }
        }
      }
    }
    return null
  }

  const closeGlossaryPopover = useCallback(() => {
    clearTimeout(glossaryHoverTimerRef.current)
    clearTimeout(glossaryHideTimerRef.current)
    setActiveGlossary(null)
    setActiveGlossaryHighlight(null)
  }, [])

  const closeBiblePopover = useCallback(() => {
    setActiveBibleRef(null)
    setActiveBibleRefHighlight(null)
  }, [])

  const closeConceptPopover = useCallback(() => {
    setActiveConcept(null)
    setActiveConceptLinkHighlight(null)
  }, [])

  const hitTestBibleRef = (x: number, y: number): { match: BibleRefMatch; rect: DOMRect } | null => {
    if (!showBibleRefs || pureText) return null
    const SLOP = 4
    for (const match of bibleRefMatchesRef.current) {
      for (const rect of Array.from(match.range.getClientRects())) {
        if (rect.width === 0 && rect.height === 0) continue
        if (x >= rect.left - SLOP && x <= rect.right + SLOP && y >= rect.top - SLOP && y <= rect.bottom + SLOP) {
          return { match, rect }
        }
      }
    }
    return null
  }

  const hitTestConceptLink = (x: number, y: number): { match: ConceptLinkMatch; rect: DOMRect } | null => {
    if (!showConceptLinks || pureText) return null
    const SLOP = 4
    for (const match of conceptLinkMatchesRef.current) {
      for (const rect of Array.from(match.range.getClientRects())) {
        if (rect.width === 0 && rect.height === 0) continue
        if (x >= rect.left - SLOP && x <= rect.right + SLOP && y >= rect.top - SLOP && y <= rect.bottom + SLOP) {
          return { match, rect }
        }
      }
    }
    return null
  }

  const handleContentPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || !showGlossary || pureText || glossaryMatchesRef.current.length === 0) return
    const x = event.clientX
    const y = event.clientY
    clearTimeout(glossaryHoverTimerRef.current)
    glossaryHoverTimerRef.current = window.setTimeout(() => {
      const hit = hitTestGlossary(x, y)
      if (hit) {
        clearTimeout(glossaryHideTimerRef.current)
        setActiveGlossaryHighlight(hit.match.range)
        setActiveGlossary({
          entry: hit.match.entry,
          rect: { left: hit.rect.left, top: hit.rect.top, bottom: hit.rect.bottom, width: hit.rect.width },
        })
      } else if (activeGlossary) {
        clearTimeout(glossaryHideTimerRef.current)
        glossaryHideTimerRef.current = window.setTimeout(() => {
          setActiveGlossary(null)
          setActiveGlossaryHighlight(null)
        }, 220)
      }
    }, 65)
  }

  /** Toggle the in-text comment indicators and remember the choice. */
  const toggleAnnotationMarks = () => {
    const next = !showAnnotationMarks
    setShowAnnotationMarks(next)
    sessionStorage.setItem(`nugget-annotation-marks-${id}`, next ? '1' : '0')
  }

  // Restore the per-nugget hidden marking styles (keyed on id like the verse
  // toggle — a same-segment hop must pick up THAT nugget's stored state).
  useEffect(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(`nugget-hidden-marks-${id}`) ?? '[]')
      setHiddenMarks(Array.isArray(stored) ? stored.filter(k => typeof k === 'string') : [])
    } catch {
      setHiddenMarks([])
    }
  }, [id])

  /** Apply a new hidden-markings set and remember it for this nugget. */
  const applyHiddenMarks = (next: string[]) => {
    setHiddenMarks(next)
    sessionStorage.setItem(`nugget-hidden-marks-${id}`, JSON.stringify(next))
  }

  /** Show/hide one (style, colour) pair's styling in the reading view. */
  const toggleMarkHidden = (kind: MarkKind, color: string) => {
    const key = markKey(kind, color)
    applyHiddenMarks(hiddenMarks.includes(key)
      ? hiddenMarks.filter(k => k !== key)
      : [...hiddenMarks, key])
  }

  /** Hide/show ALL marking styles of the legend at once. */
  const setAllMarksHidden = (hidden: boolean, keys: string[]) => {
    applyHiddenMarks(hidden ? keys : [])
  }

  // Seed the live colour-meaning scheme whenever a (new) nugget arrives.
  useEffect(() => {
    if (nugget) {
      setScheme(parseMarkScheme(nugget.markScheme))
      setTemplateId(nugget.markTemplateId)
    }
  }, [nugget])

  // Templates back the Markierungen sheet's header pill and glossary texts.
  useEffect(() => {
    fetch('/api/mark-templates')
      .then(r => (r.ok ? r.json() : []))
      .then(setTemplates)
      .catch(() => setTemplates([]))
  }, [])

  /**
   * Rename a (style, colour) combination in the legend: update the live scheme
   * and persist it. Metadata only — contentHtml is never touched, so this can't
   * collide with the debounced highlight save.
   */
  const commitMarkLabel = async (kind: MarkKind, color: string, value: string) => {
    const key = markKey(kind, color)
    const label = value.trim().slice(0, MARK_LABEL_MAX)
    if ((scheme[key] ?? '') === label) return
    const next = { ...scheme }
    if (label) next[key] = label
    else delete next[key]
    setScheme(next)
    await fetch(`/api/nuggets/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markScheme: next }),
    })
  }

  /**
   * Persist an imported scheme — metadata copy only, contentHtml untouched.
   * `nextTemplateId` records which template the labels came from (null for a
   * nugget source), which is what the sheet header and glossary key off.
   */
  const applyImport = async (next: MarkScheme, nextTemplateId: string | null) => {
    setScheme(next)
    setTemplateId(nextTemplateId)
    await fetch(`/api/nuggets/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markScheme: next, markTemplateId: nextTemplateId }),
    })
  }

  /** Record a newly saved reusable template and link this nugget to it. */
  const handleTemplateCreated = async (created: MarkTemplateView) => {
    setTemplates(prev => [...(prev ?? []), created])
    setTemplateId(created.id)
    await fetch(`/api/nuggets/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markTemplateId: created.id }),
    })
  }

  /**
   * Run the concept analysis now (owner-only, costs tokens). A re-analysis
   * replaces only the AI edges — hand-made links survive — so it is confirmed
   * first; a never-analysed nugget starts straight away.
   */
  const analyzeNugget = async (provider?: LlmProviderChoice) => {
    if (!nugget || analyzing) return
    if (nugget.analyzedAt && !confirm('KI-Analyse erneut ausführen? Die KI-Konzepte werden neu bestimmt, manuelle Verknüpfungen bleiben.')) return
    setAnalyzing(true)
    setAnalyzeError('')
    try {
      const res = await fetch(`/api/nuggets/${id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: provider ?? 'auto',
          localModel: getSavedLocalModel() || undefined,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) setAnalyzeError(body.error ?? `Analyse fehlgeschlagen (HTTP ${res.status}).`)
      else {
        if (body.aiUsage) recordAiUsage(body.aiUsage, 'Konzept-Analyse')
        if (body.warning) setAnalyzeError(body.warning)
      }
      await load()
    } catch {
      setAnalyzeError('Analyse fehlgeschlagen (Netzwerk).')
    } finally {
      setAnalyzing(false)
    }
  }

  /** Remove one concept edge (the concept node itself is left untouched). */
  const unlinkConcept = async (conceptId: string) => {
    await fetch(`/api/nuggets/${id}/concepts/${conceptId}`, { method: 'DELETE' })
    await load()
  }

  /** Step the reading font size by `delta` px (clamped + persisted + applied). */
  const changeFontSize = (delta: number) => setFontSize(setNuggetFontSize(fontSize + delta))
  /** Reset the reading font size to the default. */
  const resetFontSize = () => setFontSize(setNuggetFontSize(DEFAULT_FONT_SIZE))

  // One scroll listener serving two readers of the same position:
  //
  // 1. Persistence — the reading position for this nugget, from any entry point,
  //    so the recent list can return here. A periodic save during a long scroll
  //    plus a trailing save when scrolling settles captures the resting
  //    position. We deliberately do NOT save on cleanup: leaving via an in-app
  //    link scrolls the page to the top first, so a cleanup read of
  //    window.scrollY would clobber the good value with 0 (this is exactly why
  //    it failed on iOS but not in a hard-reload test).
  // 2. The progress hairline under the sticky bar — updated on every event
  //    (the throttling above applies only to the storage write).
  useEffect(() => {
    if (!nugget) return
    const id = nugget.id
    let lastSave = 0
    let trailing = 0
    const save = () => { lastSave = Date.now(); updateRecentScroll(id, window.scrollY) }
    const updateProgress = () => {
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight
      setReadProgress(
        maxScroll < MIN_PROGRESS_SCROLL_PX
          ? null
          : Math.min(1, Math.max(0, window.scrollY / maxScroll)),
      )
    }
    const onScroll = () => {
      updateProgress()
      if (Date.now() - lastSave > 400) save()       // periodic during continuous scroll
      clearTimeout(trailing)
      trailing = window.setTimeout(save, 200)         // resting position after scrolling stops
    }
    updateProgress()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', updateProgress)
    // The Tiptap reader renders async and grows the page after mount — without
    // watching the document size the bar would read 100 % until the first scroll.
    const observer = new ResizeObserver(updateProgress)
    observer.observe(document.documentElement)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', updateProgress)
      observer.disconnect()
      clearTimeout(trailing)
    }
  }, [nugget])

  // Tracks which nugget's saved scroll we've already restored (survives the
  // same-segment re-render that related links cause without a remount).
  const restoredScrollFor = useRef<string | null>(null)

  /**
   * Restore the saved scroll position when the recent list asked for it (absolute
   * window offset from localStorage) OR when the user returns from the edit view
   * (position stashed by the editor's Schließen as a FRACTION of the content
   * height — the two pages have different chrome above the text and a different
   * text-column width, i.e. different line wrapping, so pixel offsets don't
   * transfer). A bookmark target (URL `?bm=` or a stashed jump) takes precedence,
   * so a deliberate jump always wins. Tiptap renders async and grows the page, so
   * we re-apply the target across animation frames until it fits (or time out).
   */
  useEffect(() => {
    if (!nugget || restoredScrollFor.current === nugget.id) return
    const urlParams = new URLSearchParams(window.location.search)
    if (urlParams.get('bm') || urlParams.get('verse')) return
    if (sessionStorage.getItem(BOOKMARK_JUMP_KEY)) return

    const editReturnRaw = sessionStorage.getItem(`nugget-read-pos-${nugget.id}`)
    const fromRecent = sessionStorage.getItem(SCROLL_RESTORE_KEY) === nugget.id
    if (editReturnRaw === null && !fromRecent) return

    restoredScrollFor.current = nugget.id
    sessionStorage.removeItem(`nugget-read-pos-${nugget.id}`)
    if (fromRecent) sessionStorage.removeItem(SCROLL_RESTORE_KEY)

    // Edit return wins over the recent-list target: it is the fresher position.
    const contentRatio = editReturnRaw !== null ? Number(editReturnRaw) : NaN
    const absoluteTarget = Number.isNaN(contentRatio) ? getRecentScroll(nugget.id) : undefined
    if (Number.isNaN(contentRatio) && !absoluteTarget) return

    // Re-apply the target each frame until we reach it and hold briefly, or a
    // safety cap elapses. Tiptap renders async and grows the page (so the target
    // may be unreachable for a while on a slow device), and a late scroll-to-top
    // can strand us at 0 — holding past first contact beats both. The ratio is
    // re-applied to the CURRENT content height each frame for the same reason.
    const start = performance.now()
    let reachedAt = 0
    let raf = 0
    const tick = () => {
      let target = absoluteTarget ?? 0
      if (!Number.isNaN(contentRatio)) {
        const content = contentRef.current
        if (!content) {
          if (performance.now() - start < 2500) raf = requestAnimationFrame(tick)
          return
        }
        const contentTop = content.getBoundingClientRect().top + window.scrollY
        target = contentTop + contentRatio * content.offsetHeight
      }
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight
      const goal = Math.min(Math.max(0, target), Math.max(0, maxScroll))
      window.scrollTo({ top: goal })
      const reached = Math.abs(window.scrollY - goal) <= 2
      reachedAt = reached ? (reachedAt || performance.now()) : 0
      const held = reachedAt && performance.now() - reachedAt > 150
      if (held || performance.now() - start > 2500) return
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [nugget])

  /**
   * Delete for good. Confirmation is the GESTURE, not a second tap: the button
   * in the settings row only calls this once its hold has completed (see
   * HoldToDeleteButton), so there is no confirm state to track here.
   */
  const handleDelete = async () => {
    await fetch(`/api/nuggets/${id}`, { method: 'DELETE' })
    // This device just opened the nugget to delete it, so it sits at the top
    // of the recent list — remove it or the list offers a dead link.
    removeRecentNugget(id)
    router.push('/all')
  }

  /**
   * Open the editor, remembering the current scroll depth *within the content*
   * as a FRACTION of the content height (not the absolute page offset): the edit
   * page has different chrome above the text AND a narrower text column (editor
   * padding + border), so the same spot sits at a different pixel offset there —
   * a proportional position transfers across the differing line wrapping.
   */
  const goEdit = () => {
    const content = contentRef.current
    if (content) {
      const contentTop = content.getBoundingClientRect().top + window.scrollY
      const ratio = (window.scrollY - contentTop) / Math.max(1, content.offsetHeight)
      sessionStorage.setItem(`nugget-edit-pos-${id}`, String(ratio))
    }
    router.push(`/edit/${id}`)
  }

  /** Collect reader markings and open the Markierungen popup. */
  const openMarks = () => {
    const collected = contentRef.current ? collectDocumentMarks(contentRef.current) : []
    setMarks(collected)
    setMarkCount(collected.length)
    setMarksOpen(true)
  }

  /** Scroll the marking at the given MARK_SELECTOR index into view and close the popup. */
  const scrollToMark = (markIndex: number) => {
    const el = contentRef.current?.querySelectorAll(MARK_SELECTOR)[markIndex]
    setMarksOpen(false)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  /**
   * Write a deep link to this nugget's spot into the clipboard, in the flavour
   * asked for. The single funnel every copy entry point goes through (marks
   * popup rows, selection menu), so the two flavours can never drift apart:
   *
   *  - internal: the path stays SITE-RELATIVE inside the `<a href>`, so a link
   *    stored in another nugget's contentHtml survives a domain/server move.
   *  - external: the path is minted into a short `/s/<code>` URL first, so the
   *    plain-text paste into Reminders/Kalender stays short and readable.
   *
   * Returns whether the clipboard write succeeded, so callers can show (or skip)
   * their confirmation.
   */
  const copyAnchorLink = async (anchor: AnchorToken, kind: LinkKind): Promise<boolean> => {
    const path = `/nugget/${id}?bm=${encodeAnchorToken(anchor)}`
    // Visible link text = the quoted passage itself; the URL stays hidden.
    if (kind === 'internal') return copyDeepLink(path, anchor.quote)
    return copyExternalDeepLink(await shortLinkUrl(id, path), anchor.quote)
  }

  /**
   * Copy a deep link to a marking. The marked text becomes a `?bm=` anchor:
   * pasted into another nugget it turns into a clickable cross-reference that
   * branches straight to this spot, and shared externally it points a recipient
   * at the same passage. The popup stays open so the row's check mark is visible.
   */
  const copyMarkLink = async (markIndex: number, kind: LinkKind) => {
    const root = contentRef.current
    const mark = root?.querySelectorAll(MARK_SELECTOR)[markIndex]
    if (!root || !mark) return
    if (await copyAnchorLink(anchorForMark(root, mark), kind)) {
      setCopiedMark({ index: markIndex, kind })
      setTimeout(() => setCopiedMark(null), 1200)
    }
  }

  /**
   * Bookmark the line currently at the top of the reading area. We sample the
   * text just below the sticky bar (nudging downward past any inter-line gap)
   * and store it as a text-quote anchor — the quote plus a little surrounding
   * context — so it survives reflow/edits and resolves the right spot on return.
   */
  const addBookmark = async () => {
    const root = contentRef.current
    if (!root) return
    const contentLeft  = root.getBoundingClientRect().left + 24
    const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0

    let node: Text | null = null
    for (const dy of [8, 28, 48, 80, 120]) {
      const hit = caretTextNodeAtPoint(contentLeft, stickyBottom + dy)
      if (hit && (hit.nodeValue ?? '').trim().length >= 2) { node = hit; break }
    }
    if (!node) return

    const quote = (node.nodeValue ?? '').trim()
    const { prefix, suffix } = nodeAnchorContext(root, node)
    const lineText = nearestBlockText(node, root)

    await fetch('/api/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nuggetId: id, quote, prefix, suffix, lineText }),
    })
    setBookmarkSaved(true)
    setTimeout(() => setBookmarkSaved(false), 1200)
  }

  /**
   * "Naheliegendes" (Spinnennetz Stufe 2): the selection-based trigger,
   * replacing the old scroll-position sampling — precise, WYSIWYG, same
   * mechanism as addAnnotation/copySelectionLink below. The query text is
   * sel.toString() (the FULL multi-node selection), not buildRangeAnchor's
   * quote (clamped to the first text node — right for a jump-back anchor,
   * wrong for a multi-paragraph search query). Opens/refreshes the shared
   * Naheliegendes tab and switches to it.
   */
  const triggerNearbySearch = () => {
    const root = contentRef.current
    const sel = selectionRangeRef.current
    if (!root || !sel || !nugget) return
    const queryText = buildSelectionQueryText(sel)
    if (!queryText) return
    const anchor = buildRangeAnchor(root, sel)
    tabs.triggerNearby({
      sourceNuggetId: id,
      sourceNuggetTitle: nugget.title,
      queryText,
      anchor,
    })
  }

  /**
   * Create a comment from the captured selection and open the sheet on it.
   * The anchor is clamped to the selection's first text node — findRanges/
   * resolveAnchor match within single text nodes, mirroring the bookmark
   * anchors — so a selection spanning paragraphs anchors at its start.
   */
  const addAnnotation = async () => {
    const root = contentRef.current
    const sel = selectionRangeRef.current
    if (!root || !sel) return
    const anchor = buildRangeAnchor(root, sel)
    if (!anchor) return

    const res = await fetch('/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nuggetId: id, ...anchor, body: '' }),
    })
    if (!res.ok) return
    const created: NuggetAnnotation = await res.json()
    setAnnotations(prev => [...prev, created])
    setActiveAnnotationId(created.id)
    setAnnotationsOpen(true)
  }

  /**
   * Copy a deep link to the CURRENT SELECTION — the entry point that needs no
   * highlight and no bookmark first, which is what makes branching one nugget
   * off another cheap. Reuses the exact anchor mechanic behind
   * bookmarks/comments/mark links, just built from an arbitrary selection
   * instead of a `<mark>` or a sampled line.
   *
   * The selection is left intact (unlike the comment button, which collapses
   * it) so the check-mark confirmation is visible in place before the menu
   * closes.
   */
  const copySelectionLink = async (kind: LinkKind) => {
    const root = contentRef.current
    const sel = selectionRangeRef.current
    if (!root || !sel) return
    const anchor = buildRangeAnchor(root, sel)
    if (!anchor) return
    if (await copyAnchorLink(anchor, kind)) {
      setSelectionLinkCopied(kind)
      setTimeout(() => setSelectionLinkCopied(null), 1200)
    }
  }

  /** Live-edit a comment: state immediately, PATCH debounced per comment. */
  const updateAnnotationBody = (annotationId: string, body: string) => {
    setAnnotations(prev => prev.map(a => (a.id === annotationId ? { ...a, body } : a)))
    const timers = annotationSaveTimers.current
    clearTimeout(timers.get(annotationId))
    timers.set(annotationId, window.setTimeout(() => {
      timers.delete(annotationId)
      fetch(`/api/annotations/${annotationId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      }).catch(() => {})
    }, 600))
  }

  /** Persist a pending comment edit immediately (textarea blur). */
  const flushAnnotationSave = (annotationId: string) => {
    const timers = annotationSaveTimers.current
    const timer = timers.get(annotationId)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(annotationId)
    const body = annotations.find(a => a.id === annotationId)?.body ?? ''
    fetch(`/api/annotations/${annotationId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    }).catch(() => {})
  }

  /** Delete a comment; the active one hands over to its document-order neighbour. */
  const deleteAnnotation = async (annotationId: string) => {
    clearTimeout(annotationSaveTimers.current.get(annotationId))
    annotationSaveTimers.current.delete(annotationId)
    setAnnotations(prev => prev.filter(a => a.id !== annotationId))
    if (activeAnnotationId === annotationId) {
      const idx = annotationOrder.indexOf(annotationId)
      const rest = annotationOrder.filter(x => x !== annotationId)
      setActiveAnnotationId(rest[idx] ?? rest[idx - 1] ?? null)
    }
    await fetch(`/api/annotations/${annotationId}`, { method: 'DELETE' })
  }

  /**
   * Close the sheet. Comments left empty are junk (created but never written),
   * so they are deleted — no orphaned indicators linger in the text.
   */
  const closeAnnotations = () => {
    setAnnotationsOpen(false)
    if (!isOwner) return
    annotations.filter(a => a.body.trim() === '').forEach(a => deleteAnnotation(a.id))
  }

  /** Open the sheet from the toolbar (first comment active unless one already is). */
  const openAnnotations = () => {
    if (!activeAnnotationId || !annotations.some(a => a.id === activeAnnotationId)) {
      setActiveAnnotationId(annotationOrder[0] ?? null)
    }
    setAnnotationsOpen(true)
  }

  /** Make a comment active and scroll its anchored spot into the reading area. */
  const jumpToAnnotation = (annotationId: string) => {
    setActiveAnnotationId(annotationId)
    const range = annotationRanges.current.get(annotationId)
    if (!range) return
    const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
    scrollRangeIntoView(range, stickyBottom + 24)
  }

  /** Step through comments in document order (wrapping), scrolling the text along. */
  const stepAnnotation = (dir: 1 | -1) => {
    if (annotationOrder.length === 0) return
    const idx = annotationOrder.indexOf(activeAnnotationId ?? '')
    const next = annotationOrder[(idx + dir + annotationOrder.length) % annotationOrder.length]
    jumpToAnnotation(next)
  }

  /**
   * Open the sheet when a tap lands on a commented passage. Hit-testing uses
   * the resolved Ranges' client rects (with a little slop): no DOM markers
   * exist — the indicator is painted via the CSS Custom Highlight API.
   */
  const handleAnnotationTap = (event: React.MouseEvent) => {
    // Hidden indicators are invisible tap targets — taps must not surprise-
    // open the sheet (the toolbar button still does).
    if (!showAnnotationMarks || pureText) return
    // A drag-selection's trailing click must not open the sheet.
    const sel = document.getSelection()
    if (sel && !sel.isCollapsed) return
    const x = event.clientX
    const y = event.clientY
    const SLOP = 6
    let hit: string | null = null
    annotationRanges.current.forEach((range, aid) => {
      if (hit) return
      for (const rect of Array.from(range.getClientRects())) {
        if (x >= rect.left - SLOP && x <= rect.right + SLOP &&
            y >= rect.top - SLOP && y <= rect.bottom + SLOP) {
          hit = aid
          return
        }
      }
    })
    if (!hit) return
    setActiveAnnotationId(hit)
    setAnnotationsOpen(true)
  }

  /**
   * Rebuild match ranges for `q`, paint them, and jump to the first hit.
   * Returns whether any match was found. Shared by the live search box and the
   * auto-search seeded from the all-list (`?q=`).
   */
  const applySearch = (q: string): boolean => {
    const root = contentRef.current
    const term = q.trim()
    // A pure verse reference ("6,2") also matches the Bible verse markers —
    // they carry no text, so plain text search alone can never find them, and
    // that holds whether or not verse numbers are currently displayed.
    const verse = parseVerseQuery(term)
    const ranges = !root
      ? []
      : verse
        ? mergeRanges(findRanges(root, term), findVerseRanges(root, verse))
        : findRanges(root, term)
    matchRanges.current = ranges
    setMatchCount(ranges.length)
    const idx = ranges.length ? 0 : -1
    setCurrentMatch(idx)
    setSearchHighlights(ranges, idx)
    if (idx >= 0) {
      const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
      scrollRangeIntoView(ranges[idx], stickyBottom + lineHeightOf(ranges[idx]))
    }
    return ranges.length > 0
  }

  /** Re-run the in-text search on every keystroke. */
  const runSearch = (q: string) => {
    setQuery(q)
    applySearch(q)
  }

  /** Move to the next (dir=1) or previous (dir=-1) match, wrapping around. */
  const stepMatch = (dir: 1 | -1) => {
    const ranges = matchRanges.current
    if (!ranges.length) return
    const next = (currentMatch + dir + ranges.length) % ranges.length
    setCurrentMatch(next)
    setSearchHighlights(ranges, next)
    const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
    scrollRangeIntoView(ranges[next], stickyBottom + lineHeightOf(ranges[next]))
  }

  /** Close the search bar and clear its state and highlights. */
  const closeSearch = () => {
    setSearchOpen(false)
    setQuery('')
    matchRanges.current = []
    setMatchCount(0)
    setCurrentMatch(-1)
    clearSearchHighlights()
  }

  // Drop any lingering search/comment/overlay highlights when leaving the page.
  useEffect(() => clearSearchHighlights, [])
  useEffect(() => clearAnnotationHighlights, [])
  useEffect(() => clearGlossaryHighlights, [])
  useEffect(() => clearBibleRefHighlights, [])
  useEffect(() => clearConceptLinkHighlights, [])
  useEffect(() => () => {
    clearTimeout(verseJumpTimerRef.current)
    clearVerseJumpHighlight()
  }, [])

  // Spinnennetz Stufe 2: switching away from Haupt to another tab closes any
  // open panel/search first — the SAME "transient UI state doesn't survive
  // an underlying identity change" pattern this page already applies when
  // `id` itself changes (the annotation-loading effect resets on a new id,
  // above). Necessary, not just tidy: search/comment highlighting uses the
  // CSS Custom Highlight API, registered GLOBALLY per document — leaving a
  // stale registration behind while a Peek/Naheliegendes tab is shown risks
  // it bleeding into whatever that tab renders once Haupt's own DOM unmounts.
  useEffect(() => {
    if (tabs.activeTab.kind === 'haupt') return
    closeSearch()
    closeAnnotations()
    setMarksOpen(false)
    setInfoOpen(false)
    setViewOpen(false)
    setTocDrawerOpen(false)
    setBiblePickerOpen(false)
    setBibleParallelOpen(false)
    clearVerseJumpHighlight()
    setAskTarget(null)
    setMarkCoachTarget(null)
    setGlossaryModalOpen(false)
    closeGlossaryPopover()
    closeBiblePopover()
    closeConceptPopover()
    clearGlossaryHighlights()
    clearBibleRefHighlights()
    clearConceptLinkHighlights()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately only reacts to the tab kind, not the (unmemoized) close functions' identity
  }, [tabs.activeTab.kind])

  // Restores roughly where the reader left off when switching BACK to Haupt
  // from another tab: Haupt's own DOM was unmounted while a Peek/Naheliegendes
  // tab was shown, so window.scrollY currently reflects THAT tab's (usually
  // much shorter) content, not Haupt's. Instant, not smooth — same reasoning
  // as ScrollJumpButton's long jumps.
  const wasHauptRef = useRef(true)
  useEffect(() => {
    const isHaupt = tabs.activeTab.kind === 'haupt'
    if (isHaupt && !wasHauptRef.current && nugget) {
      const target = getRecentScroll(nugget.id)
      if (target !== undefined) window.scrollTo({ top: target })
    }
    wasHauptRef.current = isHaupt
  }, [tabs.activeTab.kind, nugget])

  // Guards the one-shot auto-search seeded from the all-list (`?q=`).
  const didInitSearch = useRef(false)

  /**
   * If the page was opened from the all-list search (`?q=`), pre-fill the
   * in-text search and jump to the first hit. The Tiptap reader renders its
   * content asynchronously, so retry across animation frames until the content
   * DOM is populated (or give up, leaving the bar open at 0/0).
   */
  useEffect(() => {
    if (!nugget || didInitSearch.current) return
    const q = new URLSearchParams(window.location.search).get('q')?.trim()
    if (!q) return
    didInitSearch.current = true
    setSearchOpen(true)
    setQuery(q)

    let attempts = 0
    let raf = 0
    const tryRun = () => {
      if (applySearch(q) || attempts++ >= 30) return
      raf = requestAnimationFrame(tryRun)
    }
    raf = requestAnimationFrame(tryRun)
    return () => cancelAnimationFrame(raf)
  }, [nugget])

  // Guards the one-shot bookmark/verse jump handed over on first load.
  const didJumpToBookmark = useRef<string | null>(null)

  /**
   * Resolve a Bible verse marker (`<sup data-verse="C.V">`) against the
   * rendered content and scroll to it, retrying across animation frames until
   * Tiptap has mounted the DOM. Powers `/nugget/<id>?verse=3.16` deep links.
   */
  const jumpToBibleVerseDeferred = useCallback((chapter: number, verse: number) => {
    let attempts = 0
    let raf = 0
    const tryJump = () => {
      const root = contentRef.current
      if (root) {
        const hasVerse =
          bibleVerseAnchorsRef.current.some(e => e.chapter === chapter && e.verse === verse) ||
          findVerseRanges(root, `${chapter}.${verse}`).length > 0
        if (hasVerse) {
          jumpToBibleVerse(chapter, verse)
          return
        }
      }
      if (attempts++ >= 60) return
      raf = requestAnimationFrame(tryJump)
    }
    raf = requestAnimationFrame(tryJump)
    return () => cancelAnimationFrame(raf)
  }, [jumpToBibleVerse])

  /**
   * Resolve a text-quote anchor against the rendered content and scroll to it,
   * retrying across animation frames until Tiptap has populated the DOM. Returns
   * a canceller for the pending frame. Shared by the on-load jump and the
   * cross-nugget link handler.
   */
  const jumpToAnchor = useCallback((target: { quote: string; prefix: string; suffix: string }) => {
    let attempts = 0
    let raf = 0
    const tryJump = () => {
      const root = contentRef.current
      const range = root ? resolveAnchor(root, target.quote, target.prefix, target.suffix) : null
      if (range) {
        // Align the anchored line to the top of the reading area (just below the
        // sticky bar), matching where addBookmark() sampled it.
        const stickyBottom = stickyRef.current?.getBoundingClientRect().bottom ?? 0
        scrollRangeIntoView(range, stickyBottom)
        return
      }
      if (attempts++ >= 40) return
      raf = requestAnimationFrame(tryJump)
    }
    raf = requestAnimationFrame(tryJump)
    return () => cancelAnimationFrame(raf)
  }, [])

  /**
   * On first load, jump to a target spot if one was handed over. Three sources:
   * a `?verse=C.V` Bible deep-link, a `?bm=` text-quote token in the URL, or an
   * anchor stashed in sessionStorage by the bookmark list. URL params win.
   */
  useEffect(() => {
    if (!nugget) return
    const jumpKey = `${id}|${window.location.search}`
    if (didJumpToBookmark.current === jumpKey) return

    const urlParams = new URLSearchParams(window.location.search)
    const verseTarget = parseVerseParam(urlParams.get('verse'))
    if (verseTarget) {
      didJumpToBookmark.current = jumpKey
      sessionStorage.removeItem(BOOKMARK_JUMP_KEY)
      return jumpToBibleVerseDeferred(verseTarget.chapter, verseTarget.verse)
    }

    let target: { quote: string; prefix: string; suffix: string } | null = null

    const token = urlParams.get('bm')
    if (token) target = decodeAnchorToken(token)

    if (!target) {
      const raw = sessionStorage.getItem(BOOKMARK_JUMP_KEY)
      if (raw) {
        try {
          const stashed = JSON.parse(raw)
          if (stashed?.id === id) {
            target = { quote: stashed.quote, prefix: stashed.prefix, suffix: stashed.suffix }
          }
        } catch { /* ignore malformed stash */ }
      }
    }
    if (!target) return

    didJumpToBookmark.current = jumpKey
    sessionStorage.removeItem(BOOKMARK_JUMP_KEY)
    return jumpToAnchor(target)
  }, [nugget, id, jumpToAnchor, jumpToBibleVerseDeferred])

  /**
   * Follow a same-origin `/nugget/<id>?bm=…` or `?verse=…` deep-link in app:
   * a link to another nugget navigates, while a link within THIS nugget jumps
   * directly — no remount would re-run the load-jump effect.
   * Returns true when the link was handled (caller must preventDefault);
   * external / non-nugget links return false and stay with the browser.
   */
  const followNuggetLink = useCallback((href: string): boolean => {
    let url: URL
    try { url = new URL(href, window.location.origin) } catch { return false }
    if (url.origin !== window.location.origin) return false

    const match = url.pathname.match(/^\/nugget\/([^/]+)\/?$/)
    if (!match) return false

    const targetId = match[1]
    if (targetId === id) {
      const verseTarget = parseVerseParam(url.searchParams.get('verse'))
      if (verseTarget) {
        jumpToBibleVerseDeferred(verseTarget.chapter, verseTarget.verse)
        return true
      }
      const token = url.searchParams.get('bm')
      const target = token ? decodeAnchorToken(token) : null
      if (target) jumpToAnchor(target)
      return true
    }
    router.push(url.pathname + url.search)
    return true
  }, [id, jumpToAnchor, jumpToBibleVerseDeferred, router])

  /**
   * Intercept clicks on cross-nugget deep-links inside the reading content.
   * Tiptap renders pasted links as plain `<a>` (openOnClick is off), so the DOM
   * click bubbles up here and is routed through followNuggetLink.
   */
  const handleContentClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a')
    const href = anchor?.getAttribute('href')
    if (!href) {
      // Not a link — hit-test Phase B/A inline overlays (Bible ref → Glossary → Concept)
      // before falling through to annotation taps.
      const sel = document.getSelection()
      if (!sel || sel.isCollapsed) {
        const bibleHit = hitTestBibleRef(event.clientX, event.clientY)
        if (bibleHit) {
          closeGlossaryPopover()
          closeConceptPopover()
          setActiveBibleRefHighlight(bibleHit.match.range)
          setActiveBibleRef({
            ref: bibleHit.match.ref,
            rect: { left: bibleHit.rect.left, top: bibleHit.rect.top, bottom: bibleHit.rect.bottom, width: bibleHit.rect.width },
          })
          return
        }
        const hit = hitTestGlossary(event.clientX, event.clientY)
        if (hit) {
          closeBiblePopover()
          closeConceptPopover()
          setActiveGlossaryHighlight(hit.match.range)
          setActiveGlossary({
            entry: hit.match.entry,
            rect: { left: hit.rect.left, top: hit.rect.top, bottom: hit.rect.bottom, width: hit.rect.width },
          })
          return
        }
        const conceptHit = hitTestConceptLink(event.clientX, event.clientY)
        if (conceptHit) {
          closeBiblePopover()
          closeGlossaryPopover()
          setActiveConceptLinkHighlight(conceptHit.match.range)
          setActiveConcept({
            concept: conceptHit.match.concept,
            rect: { left: conceptHit.rect.left, top: conceptHit.rect.top, bottom: conceptHit.rect.bottom, width: conceptHit.rect.width },
          })
          return
        }
        if (activeGlossary) closeGlossaryPopover()
        if (activeBibleRef) closeBiblePopover()
        if (activeConcept) closeConceptPopover()
      }
      handleAnnotationTap(event)
      return
    }
    if (followNuggetLink(href)) event.preventDefault()
  }

  // Spinnennetz Stufe 2 — "swap, not stack": only ONE tab's content is ever
  // mounted. Checked BEFORE Haupt's own loading/not-found states, since a
  // Peek/Naheliegendes tab is independent of whether Haupt's nugget has
  // (re-)loaded yet — e.g. after a hard navigation to a different /nugget/
  // URL while a peek tab was still active. NuggetDetailPage itself is never
  // unmounted by this branch (same component instance, same effects/state
  // above) — only ITS OWN content stops being rendered while another tab is
  // shown; the tab-away cleanup effect above handles the resulting stale
  // search/panel state.
  if (tabs.activeTab.kind === 'nearby') return <NearbyTabView />
  if (tabs.activeTab.kind === 'peek') {
    const slot = tabs.activeTab.slot
    // Keyed by BOTH slot and its current occupant: switching between already-
    // open peek pills changes only the `slot` PROP on the same component type
    // at this position, which React reuses rather than remounts by default —
    // and useHighlightSave (inside NuggetReader) seeds its content state only
    // ONCE at mount, exactly the same "key={nugget.id}" gotcha this file's own
    // Haupt reader already has to observe (see the NuggetReader usage below).
    // Without this key, switching slot 0 → slot 1 → slot 2 kept showing
    // whichever nugget was loaded at the LAST real mount, not the active slot's.
    return <PeekTabView key={`${slot}-${tabs.peeks[slot]?.nuggetId ?? ''}`} slot={slot} />
  }

  if (loading) {
    return (
      <div className="pt-3">
        <p className="text-sm" style={{ color: 'var(--muted)' }}>Lädt…</p>
      </div>
    )
  }

  if (!nugget) {
    return (
      <div className="pt-3">
        <p className="text-sm" style={{ color: 'var(--muted)' }}>Nugget nicht gefunden.</p>
        <Link href="/all" className="text-sm" style={{ color: 'var(--accent)' }}>← Zurück</Link>
      </div>
    )
  }

  const tags = JSON.parse(nugget.tags || '[]') as string[]
  const dossierMeta = parseDossierMeta(nugget.dossierMeta)
  const activeHeading = tocHeadings[activeHeadingIdx] ?? tocHeadings[0] ?? null
  // Most-connected concepts first (how many other nuggets share each concept).
  const concepts = [...nugget.concepts].sort(
    (a, b) => b.concept._count.nuggets - a.concept._count.nuggets,
  )
  // Bible imports carry <sup data-verse> atoms — only they get the verse toggle.
  const hasVerses = nugget.contentHtml.includes('data-verse=')

  // Sheet order: resolved anchors in document order, orphans behind them, plus
  // any comment so fresh the resolve effect hasn't caught up yet, at the end.
  const orderedAnnotations = [
    ...annotationOrder
      .map(aid => annotations.find(a => a.id === aid))
      .filter((a): a is NuggetAnnotation => a !== undefined),
    ...annotations.filter(a => !annotationOrder.includes(a.id)),
  ]

  return (
    <>
      {/* Sticky action bar — every READING action reachable at any scroll
          position, so working through a long nugget never means scrolling up.
          Rare document-level actions (PDF, delete) deliberately do NOT live
          here; they sit in the settings row below, which keeps this row short
          enough for comfortable targets. */}
      <div
        ref={stickyRef}
        // No `relative` here: it would fight `sticky` for the position property,
        // and a sticky box is already a containing block for the absolutely
        // positioned progress hairline below.
        className="sticky z-30 -mx-4 px-4 pt-3 pb-3 win-controls-inset"
        style={{ top: 'var(--tabbar-h, 0px)', background: 'var(--bg)', borderBottom: '1px solid var(--border)' }}
      >
        {/* All actions as equal-sized icon buttons in ONE flat row, spread
            evenly across the full bar width (justify-between) — a right-packed
            group left dead space next to the back arrow and made the tight
            targets easy to mistap. See ACTION_BTN for the width budget. */}
        <div className="flex items-center justify-between gap-1.5">
          <button
            onClick={() => router.back()}
            aria-label="Zurück"
            className={ACTION_BTN}
            style={actionStyle()}
          >
            <ArrowLeft size={16} />
          </button>

          {isOwner && (
            <button
              onClick={addBookmark}
              aria-label="Lesezeichen setzen"
              className={ACTION_BTN}
              style={actionStyle('var(--act-bookmark)', bookmarkSaved)}
            >
              {bookmarkSaved ? <Check size={16} /> : <Bookmark size={16} />}
            </button>
          )}
          <button
            onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
            aria-label="Im Text suchen"
            className={ACTION_BTN}
            style={actionStyle('var(--act-search)', searchOpen)}
          >
            <Search size={16} />
          </button>
          <button
            onClick={openMarks}
            aria-label={markCount > 0 ? `Markierungen (${markCount})` : 'Markierungen'}
            className={ACTION_BTN}
            style={actionStyle('var(--act-marks)', marksOpen)}
          >
            <Highlighter size={16} />
            {markCount > 0 && (
              <span className="action-badge" aria-hidden="true">
                {markCount > 99 ? '99+' : markCount}
              </span>
            )}
          </button>
          {(isOwner || annotations.length > 0) && (
            <button
              onClick={() => (annotationsOpen ? closeAnnotations() : openAnnotations())}
              aria-label={annotations.length > 0 ? `Kommentare (${annotations.length})` : 'Kommentare'}
              className={ACTION_BTN}
              style={actionStyle('var(--act-comments)', annotationsOpen)}
            >
              <MessageSquareText size={16} />
              {annotations.length > 0 && (
                <span className="action-badge" aria-hidden="true">
                  {annotations.length > 99 ? '99+' : annotations.length}
                </span>
              )}
            </button>
          )}
          {/* Opens the "Einstellungen & Aktionen" bottom sheet (Leseschichten,
              Darstellung, Aktionen) without pushing the reading text away. */}
          <button
            onClick={() => setViewOpen(o => !o)}
            aria-label="Einstellungen & Aktionen"
            className={ACTION_BTN}
            style={actionStyle(
              'var(--act-view)',
              viewOpen || speech.status === 'playing' || speech.status === 'paused',
            )}
          >
            <Settings size={16} />
          </button>
          {/* Opens the "Details & Konzepte" sheet at any scroll position. */}
          <button
            onClick={() => setInfoOpen(o => !o)}
            aria-label="Details & Konzepte"
            className={ACTION_BTN}
            style={infoOpen ? actionStyle('var(--accent)', true) : actionStyle()}
          >
            <Info size={16} />
          </button>
          {isOwner && (
            <button
              onClick={goEdit}
              aria-label="Bearbeiten"
              className={ACTION_BTN}
              style={actionStyle('var(--accent)')}
            >
              <Pencil size={16} />
            </button>
          )}
        </div>

        {/* Visible 1-tap reminder while "Nur Text" hides all marks & overlays
            so readers never wonder why highlights/comments vanished. */}
        {pureText && (
          <div
            className="mt-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs"
            style={{
              background: 'var(--warm)',
              border: '1px solid var(--border)',
              color: 'var(--ink)',
            }}
          >
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Type size={13} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
              <span className="truncate">Nur Text aktiv · Markierungen ausgeblendet</span>
            </span>
            <button
              type="button"
              onClick={togglePureText}
              className="text-xs font-medium px-2 py-0.5 rounded-md flex-shrink-0"
              style={{
                color: 'var(--accent)',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
              }}
            >
              Einblenden
            </button>
          </div>
        )}

        {/* Compact TOC trigger strip below the 8-icon bar: keeps the 8-icon
            375px budget untouched while giving iPhone / iPad / collapsed-sidebar
            readers 1-tap chapter navigation + live scroll-spy orientation. */}
        {tocHeadings.length >= 2 && (
          <div className={tocSidebarCollapsed ? 'mt-2' : 'mt-2 dossier-toc-strip-mobile-only'}>
            <button
              type="button"
              onClick={() => setTocDrawerOpen(true)}
              aria-label="Inhaltsverzeichnis öffnen"
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors"
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--ink)',
              }}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <ListTree size={13} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
                <span className="truncate font-medium">
                  {activeHeading?.text ?? 'Inhaltsverzeichnis'}
                </span>
              </span>
              <span className="text-[11px] tabular-nums flex-shrink-0" style={{ color: 'var(--muted)' }}>
                {activeHeadingIdx + 1}/{tocHeadings.length}
              </span>
            </button>
          </div>
        )}

        {/* Quiet Bible chapter/verse navigator strip (pure flow-text mode: keeps
            prose 100% free of headings & verse numbers while showing the live
            position and opening the 2-tap jump grid + optional parallel NA28). */}
        {hasVerses && tocHeadings.length < 2 && bibleChapters.length > 0 && (
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setBiblePickerOpen(true)}
              aria-label="Kapitel und Vers wählen"
              className="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors"
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                color: 'var(--ink)',
              }}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <BookOpen size={13} style={{ color: 'var(--accent)' }} className="flex-shrink-0" />
                <span className="truncate font-medium tabular-nums">
                  {currentBiblePos
                    ? `Kap. ${currentBiblePos.chapter} · Vers ${currentBiblePos.verse}`
                    : `${bibleChapters.length} Kapitel · Stelle wählen`}
                </span>
              </span>
              <span className="text-[11px] flex-shrink-0" style={{ color: 'var(--muted)' }}>
                Springen ▾
              </span>
            </button>

            {bibleParallel && (
              <button
                type="button"
                onClick={() => setBibleParallelOpen(o => !o)}
                aria-pressed={bibleParallelOpen}
                aria-label={bibleParallel.language === 'el' ? 'Griechischen Urtext einblenden' : 'Deutschen Paralleltext einblenden'}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium flex-shrink-0 transition-colors"
                style={
                  bibleParallelOpen
                    ? { background: 'var(--accent)', color: '#fff', border: '1px solid var(--accent)' }
                    : { background: 'var(--surface)', color: 'var(--accent)', border: '1px solid var(--border)' }
                }
              >
                <Languages size={13} />
                <span>{bibleParallel.language === 'el' ? 'Ελ Griechisch' : 'DE Deutsch'}</span>
              </button>
            )}
          </div>
        )}

        {/* Reading progress — a hairline sitting ON the bar's bottom border, so
            it reads as a property of the bar rather than another widget. */}
        {readProgress !== null && (
          <div
            aria-hidden
            className="absolute left-0 bottom-[-1px] h-0.5"
            style={{
              width: `${readProgress * 100}%`,
              background: 'var(--accent)',
              transition: 'width 120ms linear',
            }}
          />
        )}

        {/* In-text search bar — kept inside the sticky bar so it (and the match
            counter) stays reachable while stepping through a long nugget. */}
        {searchOpen && (
          <div className="mt-3 flex items-center gap-2">
            <input
              autoFocus
              value={query}
              onChange={e => runSearch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter')  { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1) }
                if (e.key === 'Escape') closeSearch()
              }}
              placeholder="Im Nugget suchen…"
              className="flex-1 text-sm px-3 py-1.5 rounded-lg outline-none"
              style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}
            />
            <span
              className="text-xs tabular-nums whitespace-nowrap min-w-[2.5rem] text-center"
              style={{ color: 'var(--muted)' }}
            >
              {query ? `${matchCount ? currentMatch + 1 : 0}/${matchCount}` : ''}
            </span>
            <button
              onClick={() => stepMatch(-1)}
              disabled={!matchCount}
              aria-label="Vorheriger Treffer"
              className="flex items-center justify-center p-1 rounded-lg disabled:opacity-40"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
            >
              <ChevronUp size={16} />
            </button>
            <button
              onClick={() => stepMatch(1)}
              disabled={!matchCount}
              aria-label="Nächster Treffer"
              className="flex items-center justify-center p-1 rounded-lg disabled:opacity-40"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
            >
              <ChevronDown size={16} />
            </button>
            <button
              onClick={() => {
                const q = query
                closeSearch()
                openQuickSearch(q)
              }}
              aria-label="Im gesamten Wissensbestand suchen (Cmd+K)"
              title="Im gesamten Wissensbestand suchen (⌘K)"
              className="text-[11px] px-2 py-1 rounded-lg whitespace-nowrap"
              style={{ color: 'var(--accent)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              Alle
            </button>
            <button
              onClick={closeSearch}
              aria-label="Suche schließen"
              className="flex items-center justify-center p-1 rounded-lg"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)' }}
            >
              <X size={16} />
            </button>
          </div>
        )}

        {/* Settings & actions now live in NuggetSettingsSheet (bottom sheet)
            so opening them never pushes the reading text out of the viewport. */}
      </div>

      <header className="pt-4 pb-2">
        <div className="flex items-center gap-2">
          {nugget.domain && (
            <span
              className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-full flex-shrink-0"
              style={{ background: 'var(--warm)', color: 'var(--muted)' }}
            >
              <DomainIcon slug={nugget.domain.slug} icon={nugget.domain.icon} color={nugget.domain.color} size={13} colored />
              {nugget.domain.name}
            </span>
          )}
        </div>
        {nugget.title && (
          <h1 className="text-2xl mt-2" style={{ color: 'var(--ink)' }}>
            {nugget.title}
          </h1>
        )}
      </header>

      {/* Length read-out above the text — characters · words · paragraphs. */}
      <TextStatsBar stats={countHtml(nugget.contentHtml)} className="pb-3" />

      {/* Automatic chapter navigation (desktop collapsible sidebar + mobile drawer) */}
      <DossierToc
        headings={tocHeadings}
        activeIndex={activeHeadingIdx}
        glossaryCount={glossaryEntries.length}
        sidebarCollapsed={tocSidebarCollapsed}
        onToggleSidebar={toggleTocSidebar}
        drawerOpen={tocDrawerOpen}
        onCloseDrawer={() => setTocDrawerOpen(false)}
        onSelectHeading={scrollToHeading}
        onOpenGlossaryList={glossaryEntries.length > 0 ? () => setGlossaryModalOpen(true) : undefined}
        isOwner={isOwner}
        onAskHeading={isOwner ? openAskForHeading : undefined}
      />

      {/* Content in focus + strictly outside-contentRef interactive study overlays.
          contentRef wraps ONLY NuggetReader so W3C text-quote anchors and
          MARK_SELECTOR remain 100% unpolluted. */}
      <div
        ref={studyContainerRef}
        className={[
          'relative',
          !pureText ? 'dossier-study-mode' : '',
          isOwner && !pureText ? 'dossier-study-owner' : '',
        ].filter(Boolean).join(' ')}
      >
        <div
          ref={contentRef}
          onClick={handleContentClick}
          onPointerMove={handleContentPointerMove}
          // Verse markers are hidden by default (scroll-style reading); hidden
          // marking styles map to .mark-hidden-<kind>-<colour> classes (rules in
          // globals.css). "Nur Text" overrides both: it forces verses-hidden and
          // blankets ALL marking styles via marks-hidden-all, without touching
          // the individual settings. The edit view never gets these classes, so
          // markers and markings stay visible while editing.
          className={[
            showVerses && !pureText ? '' : 'verses-hidden',
            pureText ? 'marks-hidden-all' : '',
            ...hiddenMarks.map(k => `mark-hidden-${k.replace(':', '-')}`),
          ].filter(Boolean).join(' ') || undefined}
        >
          <NuggetReader
            key={nugget.id}
            id={nugget.id}
            contentHtml={nugget.contentHtml}
            markScheme={scheme}
            onComment={isOwner ? addAnnotation : undefined}
            onCopyInternalLink={() => copySelectionLink('internal')}
            onCopyExternalLink={() => copySelectionLink('external')}
            linkCopiedKind={selectionLinkCopied}
            onNearby={triggerNearbySearch}
            onMarkCoach={isOwner ? target => {
              setAskTarget(null)
              setBibleParallelOpen(false)
              setMarkCoachTarget(target)
            } : undefined}
          />
        </div>

        <DossierStudyOverlays
          containerRef={studyContainerRef}
          contentRef={contentRef}
          layoutTick={annotationResolveTick}
          isOwner={isOwner}
          pureText={pureText}
          onAskSection={openAskForHeading}
          activeGlossary={activeGlossary}
          onCloseGlossary={closeGlossaryPopover}
          onPopoverPointerEnter={() => clearTimeout(glossaryHideTimerRef.current)}
          onPopoverPointerLeave={() => {
            clearTimeout(glossaryHideTimerRef.current)
            glossaryHideTimerRef.current = window.setTimeout(closeGlossaryPopover, 180)
          }}
          activeBibleRef={activeBibleRef}
          onCloseBibleRef={closeBiblePopover}
          activeConcept={activeConcept}
          onCloseConcept={closeConceptPopover}
          onOpenPeek={(targetNuggetId, title, anchor) => {
            tabs.openNuggetId(
              targetNuggetId,
              title,
              anchor ? { anchor, commentText: null } : null,
            )
          }}
        />
      </div>

      {/* Contextual per-section AI study dialog ("Nachfragen zu diesem Abschnitt") */}
      {isOwner && askTarget && (
        <SectionAskSheet
          key={askTarget.heading}
          nuggetId={nugget.id}
          target={askTarget}
          onClose={() => setAskTarget(null)}
          onPinAsAnnotation={pinAiAnswerAsAnnotation}
          onOpenPinnedAnnotation={annotationId => {
            setAskTarget(null)
            setActiveAnnotationId(annotationId)
            setAnnotationsOpen(true)
            jumpToAnnotation(annotationId)
          }}
        />
      )}

      {/* Contextual AI Markier-Coach ("Training on the Job" for colour/underline marking) */}
      {isOwner && markCoachTarget && (
        <MarkCoachSheet
          key={`${nugget.id}:${markCoachTarget.from}:${markCoachTarget.to}`}
          nuggetId={nugget.id}
          target={markCoachTarget}
          templates={templates}
          activeTemplateId={templateId}
          onApplyTemplate={async (nextScheme, nextTemplateId) => {
            await applyImport(nextScheme, nextTemplateId)
          }}
          onClose={() => setMarkCoachTarget(null)}
        />
      )}

      {/* Bible chapter/verse jump modal + optional live-synced parallel Greek/DE sheet */}
      {hasVerses && bibleChapters.length > 0 && (
        <BibleNavigator
          nuggetId={nugget.id}
          bookTitle={nugget.title || 'Bibeltext'}
          chapters={bibleChapters}
          currentPos={currentBiblePos}
          parallel={bibleParallel}
          pickerOpen={biblePickerOpen}
          onClosePicker={() => setBiblePickerOpen(false)}
          parallelOpen={bibleParallelOpen}
          onCloseParallel={() => setBibleParallelOpen(false)}
          onJumpToVerse={jumpToBibleVerse}
          onOpenParallelInPeek={anchor => {
            if (!bibleParallel) return
            setBibleParallelOpen(false)
            tabs.openNuggetId(
              bibleParallel.id,
              bibleParallel.title,
              anchor ? { anchor, commentText: null } : null,
            )
          }}
          isOwner={isOwner}
          onAskAboutVerse={isOwner ? askAboutBibleVerse : undefined}
        />
      )}

      {/* Settings & actions bottom sheet (Leseschichten, Darstellung, Aktionen) */}
      <NuggetSettingsSheet
        open={viewOpen}
        onClose={() => setViewOpen(false)}
        nuggetId={nugget.id}
        isOwner={isOwner}
        pureText={pureText}
        onTogglePureText={togglePureText}
        hasVerses={hasVerses}
        showVerses={showVerses}
        onToggleVerses={toggleVerses}
        annotationCount={annotations.length}
        showAnnotationMarks={showAnnotationMarks}
        onToggleAnnotationMarks={toggleAnnotationMarks}
        glossaryCount={glossaryEntries.length}
        showGlossary={showGlossary}
        onToggleGlossary={toggleGlossary}
        onOpenGlossaryModal={() => setGlossaryModalOpen(true)}
        bibleRefCount={bibleRefCount}
        showBibleRefs={showBibleRefs}
        onToggleBibleRefs={toggleBibleRefs}
        conceptLinkCount={conceptLinkCount}
        showConceptLinks={showConceptLinks}
        onToggleConceptLinks={toggleConceptLinks}
        fontSize={fontSize}
        onChangeFontSize={changeFontSize}
        onResetFontSize={resetFontSize}
        speech={speech}
        onDelete={handleDelete}
      />

      {/* Details & Konzepte sheet (reachable from anywhere in the text) */}
      <NuggetInfoSheet
        open={infoOpen}
        onClose={() => setInfoOpen(false)}
        nuggetId={nugget.id}
        createdAt={nugget.createdAt}
        analyzedAt={nugget.analyzedAt}
        sourceUrl={nugget.sourceUrl}
        sourceLabel={nugget.sourceLabel}
        aiChatUrl={nugget.aiChatUrl}
        tags={tags}
        dossierMeta={dossierMeta}
        concepts={concepts}
        isOwner={isOwner}
        analyzing={analyzing}
        analyzeError={analyzeError}
        onAnalyze={analyzeNugget}
        onUnlinkConcept={unlinkConcept}
        onConceptLinked={load}
      />

      {/* Full glossary quick-browse modal (opened from Settings or TOC) */}
      <NuggetGlossaryModal
        open={glossaryModalOpen}
        onClose={() => setGlossaryModalOpen(false)}
        entries={glossaryEntries}
      />

      {/* Floating bottom-center pause/resume toggle while Vorlesen is active,
          centered between KnowledgeCompass (bottom-left) and ScrollJumpButton (bottom-right). */}
      <FloatingSpeechToggle status={speech.status} toggle={speech.toggle} />

      {/* Floating jump-to-end / jump-back button (keyed like the reader so a
          same-segment hop to another nugget resets any pending return jump). */}
      <ScrollJumpButton key={`jump-${nugget.id}`} />

      {/* Margin comments — bottom half sheet, no backdrop: the text above
          stays scrollable, and scrolling switches the active comment. */}
      {annotationsOpen && (
        <AnnotationSheet
          annotations={orderedAnnotations}
          resolvedIds={resolvedAnnotationIds}
          activeId={activeAnnotationId}
          isOwner={isOwner}
          onStep={stepAnnotation}
          onJump={jumpToAnnotation}
          onChangeBody={updateAnnotationBody}
          onFlush={flushAnnotationSave}
          onDelete={deleteAnnotation}
          onClose={closeAnnotations}
          onNuggetLink={followNuggetLink}
        />
      )}

      {/* Related nuggets — proximity over shared abstract concepts (lib/graph.ts).
          Each row names the shared concepts: the reason the two nuggets are close. */}
      {relatedNuggets.length > 0 && (
        <section className="mt-10">
          <h2 className="text-xs tracking-widest uppercase mb-4" style={{ color: 'var(--muted)' }}>
            Verwandte Nuggets
          </h2>
          <div className="flex flex-col gap-2">
            {relatedNuggets.map(r => (
              <Link
                key={r.id}
                href={`/nugget/${r.id}`}
                className="flex flex-col gap-1 px-5 py-2.5 rounded-2xl border transition-all active:scale-[0.99]"
                style={{
                  background: 'var(--surface)',
                  borderColor: 'var(--border)',
                  boxShadow: '0 2px 12px rgba(26,23,20,0.06)',
                }}
              >
                <span className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
                  {r.title}
                </span>
                <span className="text-xs truncate" style={{ color: 'var(--muted)' }}>
                  gemeinsam: {r.sharedConcepts.map(c => c.term).join(' · ')}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Markierungen & Schema-Übernahme sheet (native modal <dialog>) */}
      <NuggetMarksSheet
        open={marksOpen}
        onClose={() => setMarksOpen(false)}
        nuggetId={nugget.id}
        isOwner={isOwner}
        marks={marks}
        scheme={scheme}
        templates={templates}
        templateId={templateId}
        hiddenMarks={hiddenMarks}
        pureText={pureText}
        copiedMark={copiedMark}
        onScrollToMark={scrollToMark}
        onCopyMarkLink={copyMarkLink}
        onToggleMarkHidden={toggleMarkHidden}
        onSetAllMarksHidden={setAllMarksHidden}
        onCommitMarkLabel={commitMarkLabel}
        onApplyImport={applyImport}
        onTemplateCreated={handleTemplateCreated}
      />

    </>
  )
}
