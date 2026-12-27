/**
 * Non-destructive glossary extraction & matching for study dossiers.
 *
 * Extracts glossary terms from:
 *   1. Glossary tables inside the rendered nugget DOM (e.g. "Modul 5: Griechisch-Glossar"
 *      with columns Griechisch | Transliteration | Bedeutung | Kontext / Beleg).
 *   2. ConceptLabel entries with language "el" or "he" linked to the nugget.
 *
 * Matching builds live DOM Ranges over text nodes WITHOUT mutating `contentHtml`
 * or inserting any nodes into ProseMirror. Callers paint those Ranges via the
 * CSS Custom Highlight API (`::highlight(glossary)`) and hit-test pointer/tap
 * coordinates against `range.getClientRects()`.
 */

export interface GlossaryConceptInput {
  concept: {
    id: string
    description: string
    labels: { language: string; term: string }[]
  }
  note: string | null
}

export interface GlossaryEntry {
  id: string
  /** Display headword (e.g. "ἀναγινώσκω" or "ἱλασμός / ἱλαστήριον"). */
  term: string
  /** Optional transliteration (e.g. "anaginōskō"). */
  transliteration: string
  /** Short German meaning / definition. */
  meaning: string
  /** Biblical reference or context column. */
  context: string
  source: 'table' | 'concept'
  conceptId?: string
  sourceNuggetId?: string
  sourceNuggetTitle?: string
  /** Normalized Greek/Hebrew tokens used for matching prose occurrences. */
  greekTokens: string[]
  /** Normalized Latin transliteration tokens used for matching prose occurrences. */
  latinTokens: string[]
}

export interface GlobalGlossaryInput {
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

export interface GlossaryMatch {
  range: Range
  entry: GlossaryEntry
}

const GREEK_CHAR_RE = /[\u0370-\u03FF\u1F00-\u1FFF]/
const HEBREW_CHAR_RE = /[\u0590-\u05FF]/
const NON_WORD_LATIN_RE = /[^a-z0-9]/i

/** Normalize polytonic Greek: strip accents/breathings, lowercase, unify final sigma. */
export function normalizeGreek(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .trim()
}

/** Normalize Hebrew: strip niqqud/cantillation marks. */
export function normalizeHebrew(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0591-\u05C7]/g, '')
    .trim()
}

/** Normalize Latin transliterations (strip macrons/diacritics, lowercase). */
export function normalizeLatin(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/**
 * Split compound glossary cells like `ἱλασμός / ἱλαστήριον`, `καινός (vs. νέος)`,
 * or `ῥῆμα / ἀκοή` into individual searchable variants.
 */
function splitTermVariants(raw: string): string[] {
  const cleaned = raw
    .replace(/\(\s*vs\.?\s*/gi, ' / ')
    .replace(/[()]/g, ' ')
  return cleaned
    .split(/[/,;·]+/)
    .map(s => s.trim())
    .filter(s => s.length >= 2)
}

/**
 * Derive a conservative Greek stem for inflected matching when a glossary
 * headword is a dictionary form (e.g. `ἀναγινώσκω` → `ἀναγινωσκ`, `ἀναγνωσ`,
 * `παρουσία` → `παρουσι`, `θεόπνευστος` → `θεοπνευστ`, `κοινωνία` → `κοινωνι`).
 * Only emits stems of length >= 5 (or >= 4 for short 4-5 char stems) to prevent
 * accidental false positives on unrelated words.
 */
function expandGreekStems(normalized: string): string[] {
  const out = new Set<string>([normalized])
  // Multi-word phrase like "δικαιοσυνη θεου" — keep phrase + any long component
  const words = normalized.split(/\s+/).filter(Boolean)
  if (words.length > 1) {
    for (const w of words) {
      if (w.length >= 5) out.add(w)
    }
    return [...out]
  }

  const w = words[0] ?? ''
  if (w.length < 4) return [...out]

  // Strip common Greek inflectional endings (longest first)
  const suffixes = ['ομενοσ', 'ωμενοσ', 'ηριον', 'ωσκω', 'οσ', 'ησ', 'ασ', 'ισ', 'ον', 'ια', 'ημα', 'μα', 'ω']
  for (const suf of suffixes) {
    if (w.endsWith(suf) && w.length - suf.length >= 4) {
      out.add(w.slice(0, -suf.length))
      break
    }
  }
  // Known irregular Koine stem: anaginōskō ↔ anagnōst-/anagnōsth-
  if (w === 'αναγινωσκω') {
    out.add('αναγνωσ')
  }
  // rhēma ↔ rhēmat- (already covered by `ρημ` if we allow 3-char stem? keep `ρημα`)
  if (w === 'ρημα') {
    out.add('ρηματ')
  }
  // akoē ↔ akoēs
  if (w === 'ακοη') {
    out.add('ακοη')
    out.add('ακοησ')
  }
  return [...out]
}

interface GlossaryTableColumns {
  termIdx: number
  transIdx: number
  meaningIdx: number
  contextIdx: number
}

function detectGlossaryColumns(table: HTMLTableElement): GlossaryTableColumns | null {
  const headerRow =
    table.querySelector('thead tr') ??
    table.querySelector('tr')
  if (!headerRow) return null
  const cells = Array.from(headerRow.children).map(c => (c.textContent ?? '').trim().toLowerCase())
  if (cells.length < 2) return null

  const termIdx = cells.findIndex(h =>
    /griech|hebr|urtext|lemma|begriff|wort|original/.test(h),
  )
  const meaningIdx = cells.findIndex(h =>
    /bedeutung|übersetz|definit|erklär|sinn/.test(h),
  )
  if (termIdx === -1 || meaningIdx === -1 || termIdx === meaningIdx) return null

  const transIdx = cells.findIndex(h => /translit|umschrift|aussprache/.test(h))
  const contextIdx = cells.findIndex(h => /kontext|beleg|stelle|kommentar|hinweis/.test(h))
  return { termIdx, transIdx, meaningIdx, contextIdx }
}

/**
 * Extract glossary entries from tables inside `root` plus linked `el`/`he` concepts.
 * Also returns the Set of glossary `<table>` elements so the highlighter skips them.
 */
export function extractGlossaryFromElement(
  root: HTMLElement,
  concepts: GlossaryConceptInput[] = [],
): { entries: GlossaryEntry[]; glossaryTables: Set<HTMLTableElement> } {
  const entries: GlossaryEntry[] = []
  const glossaryTables = new Set<HTMLTableElement>()
  const seenKeys = new Set<string>()

  const tables = Array.from(root.querySelectorAll('table'))
  for (const table of tables) {
    const cols = detectGlossaryColumns(table)
    if (!cols) continue

    const allRows = Array.from(table.querySelectorAll('tr'))
    const bodyRows = allRows.slice(1)
    let addedFromTable = 0

    for (const row of bodyRows) {
      const cells = Array.from(row.children)
      const term = (cells[cols.termIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
      const meaning = (cells[cols.meaningIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!term || !meaning) continue

      const transliteration = cols.transIdx >= 0
        ? (cells[cols.transIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
        : ''
      const context = cols.contextIdx >= 0
        ? (cells[cols.contextIdx]?.textContent ?? '').replace(/\s+/g, ' ').trim()
        : ''

      const greekTokens: string[] = []
      const latinTokens: string[] = []

      for (const variant of splitTermVariants(term)) {
        if (GREEK_CHAR_RE.test(variant)) {
          for (const stem of expandGreekStems(normalizeGreek(variant))) {
            if (stem.length >= 3) greekTokens.push(stem)
          }
        } else if (HEBREW_CHAR_RE.test(variant)) {
          const h = normalizeHebrew(variant)
          if (h.length >= 2) greekTokens.push(h)
        } else {
          const lat = normalizeLatin(variant)
          if (lat.length >= 4) latinTokens.push(lat)
        }
      }

      if (transliteration) {
        for (const variant of splitTermVariants(transliteration)) {
          const lat = normalizeLatin(variant)
          if (lat.length >= 4) latinTokens.push(lat)
        }
      }

      if (greekTokens.length === 0 && latinTokens.length === 0) continue

      const dedupeKey = normalizeGreek(term) || normalizeLatin(term)
      if (seenKeys.has(dedupeKey)) continue
      seenKeys.add(dedupeKey)

      entries.push({
        id: `tbl-${entries.length}`,
        term,
        transliteration,
        meaning,
        context,
        source: 'table',
        greekTokens: [...new Set(greekTokens)],
        latinTokens: [...new Set(latinTokens)],
      })
      addedFromTable++
    }

    if (addedFromTable > 0) glossaryTables.add(table)
  }

  // Merge Greek/Hebrew ConceptLabels linked to this nugget (if not already in a glossary table)
  for (const { concept, note } of concepts) {
    const ancientLabels = concept.labels.filter(l => l.language === 'el' || l.language === 'he')
    if (ancientLabels.length === 0) continue

    const deLabel =
      concept.labels.find(l => l.language === 'de')?.term ??
      concept.labels.find(l => l.language === 'en')?.term ??
      ''
    for (const lbl of ancientLabels) {
      const term = lbl.term.trim()
      if (!term) continue
      const key = lbl.language === 'el' ? normalizeGreek(term) : normalizeHebrew(term)
      if (!key || seenKeys.has(key)) continue
      seenKeys.add(key)

      const greekTokens: string[] = []
      const latinTokens: string[] = []
      if (GREEK_CHAR_RE.test(term)) {
        for (const stem of expandGreekStems(normalizeGreek(term))) {
          if (stem.length >= 3) greekTokens.push(stem)
        }
      } else if (HEBREW_CHAR_RE.test(term)) {
        const h = normalizeHebrew(term)
        if (h.length >= 2) greekTokens.push(h)
      } else {
        const lat = normalizeLatin(term)
        if (lat.length >= 4) latinTokens.push(lat)
      }

      if (greekTokens.length === 0 && latinTokens.length === 0) continue

      entries.push({
        id: `concept-${concept.id}-${lbl.term}`,
        term,
        transliteration: deLabel && deLabel !== term ? deLabel : '',
        meaning: concept.description || deLabel,
        context: note || '',
        source: 'concept',
        conceptId: concept.id,
        greekTokens: [...new Set(greekTokens)],
        latinTokens: [...new Set(latinTokens)],
      })
    }
  }

  return { entries, glossaryTables }
}

/**
 * Merge corpus-wide global glossary entries (from other dossiers' glossary
 * tables + all el/he ConceptLabels across the DB) into this nugget's local
 * glossary list without duplicating terms already defined locally.
 */
export function mergeGlobalGlossaryEntries(
  localEntries: GlossaryEntry[],
  globalRecords: GlobalGlossaryInput[],
): GlossaryEntry[] {
  if (globalRecords.length === 0) return localEntries

  const seenKeys = new Set<string>(
    localEntries.map(e => normalizeGreek(e.term) || normalizeHebrew(e.term) || normalizeLatin(e.term)),
  )
  const merged = [...localEntries]

  for (const rec of globalRecords) {
    const key = normalizeGreek(rec.term) || normalizeHebrew(rec.term) || normalizeLatin(rec.term)
    if (!key || seenKeys.has(key)) continue
    seenKeys.add(key)

    const greekTokens: string[] = []
    const latinTokens: string[] = []

    for (const variant of splitTermVariants(rec.term)) {
      if (GREEK_CHAR_RE.test(variant)) {
        for (const stem of expandGreekStems(normalizeGreek(variant))) {
          if (stem.length >= 3) greekTokens.push(stem)
        }
      } else if (HEBREW_CHAR_RE.test(variant)) {
        const h = normalizeHebrew(variant)
        if (h.length >= 2) greekTokens.push(h)
      } else {
        const lat = normalizeLatin(variant)
        if (lat.length >= 4) latinTokens.push(lat)
      }
    }

    if (rec.transliteration && rec.source === 'table') {
      for (const variant of splitTermVariants(rec.transliteration)) {
        const lat = normalizeLatin(variant)
        if (lat.length >= 4) latinTokens.push(lat)
      }
    }

    if (greekTokens.length === 0 && latinTokens.length === 0) continue

    merged.push({
      id: rec.id,
      term: rec.term,
      transliteration: rec.transliteration,
      meaning: rec.meaning,
      context: rec.context,
      source: rec.source,
      conceptId: rec.conceptId,
      sourceNuggetId: rec.sourceNuggetId,
      sourceNuggetTitle: rec.sourceNuggetTitle,
      greekTokens: [...new Set(greekTokens)],
      latinTokens: [...new Set(latinTokens)],
    })
  }

  return merged
}

/**
 * Build a character-index mapping from a normalized string back to UTF-16 code
 * unit offsets in the original text node, so combining diacritics (polytonic
 * accents, breathing marks, macrons) never shift the DOM Range offsets!
 */
function buildNormalizedMap(
  raw: string,
  normalizeChar: (ch: string) => string,
): { norm: string; origStarts: number[]; origEnds: number[] } {
  let norm = ''
  const origStarts: number[] = []
  const origEnds: number[] = []

  // Group base character + any following combining marks into one grapheme cluster
  let i = 0
  while (i < raw.length) {
    const start = i
    i++
    while (i < raw.length && /[\u0300-\u036f\u0591-\u05C7\u1ab0-\u1aff\u1dc0-\u1dff]/.test(raw[i])) {
      i++
    }
    const cluster = raw.slice(start, i)
    const mapped = normalizeChar(cluster)
    for (let k = 0; k < mapped.length; k++) {
      norm += mapped[k]
      origStarts.push(start)
      origEnds.push(i)
    }
  }
  return { norm, origStarts, origEnds }
}

function isWordBoundary(str: string, idx: number): boolean {
  if (idx <= 0 || idx >= str.length) return true
  const ch = str[idx]
  return NON_WORD_LATIN_RE.test(ch) && !GREEK_CHAR_RE.test(ch) && !HEBREW_CHAR_RE.test(ch)
}

function isInsideSkippedElement(node: Node, root: HTMLElement, skipTables: Set<HTMLTableElement>): boolean {
  let el: HTMLElement | null = node.parentElement
  while (el && el !== root) {
    const tag = el.tagName
    if (tag === 'CODE' || tag === 'PRE' || tag === 'SUP') return true
    if (el.classList.contains('mermaid-diagram')) return true
    if (tag === 'TABLE' && skipTables.has(el as HTMLTableElement)) return true
    el = el.parentElement
  }
  return false
}

/**
 * Scan all prose text nodes inside `root` and return non-overlapping DOM Ranges
 * for every occurrence of a glossary entry (Greek/Hebrew stems + transliterations).
 */
export function findGlossaryMatches(
  root: HTMLElement,
  entries: GlossaryEntry[],
  skipTables: Set<HTMLTableElement>,
): GlossaryMatch[] {
  if (entries.length === 0) return []

  // Pre-sort tokens longest-first so phrases like "δικαιοσυνη θεου" win over shorter tokens.
  const greekPatterns: { token: string; entry: GlossaryEntry; isHebrew: boolean }[] = []
  const latinPatterns: { token: string; entry: GlossaryEntry }[] = []

  for (const entry of entries) {
    for (const token of entry.greekTokens) {
      greekPatterns.push({ token, entry, isHebrew: HEBREW_CHAR_RE.test(token) })
    }
    for (const token of entry.latinTokens) {
      latinPatterns.push({ token, entry })
    }
  }
  greekPatterns.sort((a, b) => b.token.length - a.token.length)
  latinPatterns.sort((a, b) => b.token.length - a.token.length)

  const matches: GlossaryMatch[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null

  while ((node = walker.nextNode())) {
    const raw = node.nodeValue ?? ''
    if (raw.trim().length < 2) continue
    if (isInsideSkippedElement(node, root, skipTables)) continue

    const hasGreek = GREEK_CHAR_RE.test(raw)
    const hasHebrew = HEBREW_CHAR_RE.test(raw)
    const nodeSpans: { start: number; end: number; entry: GlossaryEntry }[] = []

    // 1. Greek / Hebrew matching (diacritic-insensitive + word-start anchored;
    //    extends end to the full inflected Greek word so the whole word highlights cleanly).
    if ((hasGreek || hasHebrew) && greekPatterns.length > 0) {
      const map = buildNormalizedMap(raw, ch =>
        GREEK_CHAR_RE.test(ch) ? normalizeGreek(ch) : HEBREW_CHAR_RE.test(ch) ? normalizeHebrew(ch) : ch.toLowerCase(),
      )
      for (const { token, entry } of greekPatterns) {
        let pos = map.norm.indexOf(token)
        while (pos !== -1) {
          const beforeOk = pos === 0 || isWordBoundary(map.norm, pos - 1)
          if (beforeOk) {
            // Extend to the end of the Greek word so inflected forms highlight completely
            let endNorm = pos + token.length
            while (endNorm < map.norm.length && (GREEK_CHAR_RE.test(map.norm[endNorm]) || HEBREW_CHAR_RE.test(map.norm[endNorm]))) {
              endNorm++
            }
            // Guard against overly long unrelated compounds: allow up to 6 inflectional chars beyond stem
            const extraChars = endNorm - (pos + token.length)
            if (extraChars <= 6) {
              const origStart = map.origStarts[pos]
              const origEnd = map.origEnds[endNorm - 1]
              if (!nodeSpans.some(s => origStart < s.end && origEnd > s.start)) {
                nodeSpans.push({ start: origStart, end: origEnd, entry })
              }
            }
          }
          pos = map.norm.indexOf(token, pos + token.length)
        }
      }
    }

    // 2. Latin transliteration matching (whole-word, macron/case-insensitive).
    if (latinPatterns.length > 0 && /[A-Za-z]/.test(raw)) {
      const map = buildNormalizedMap(raw, ch =>
        ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(),
      )
      for (const { token, entry } of latinPatterns) {
        let pos = map.norm.indexOf(token)
        while (pos !== -1) {
          const endPos = pos + token.length
          const beforeOk = pos === 0 || isWordBoundary(map.norm, pos - 1)
          const afterOk = endPos >= map.norm.length || isWordBoundary(map.norm, endPos)
          if (beforeOk && afterOk) {
            const origStart = map.origStarts[pos]
            const origEnd = map.origEnds[endPos - 1]
            if (!nodeSpans.some(s => origStart < s.end && origEnd > s.start)) {
              nodeSpans.push({ start: origStart, end: origEnd, entry })
            }
          }
          pos = map.norm.indexOf(token, endPos)
        }
      }
    }

    nodeSpans.sort((a, b) => a.start - b.start)
    for (const span of nodeSpans) {
      const range = document.createRange()
      range.setStart(node, span.start)
      range.setEnd(node, span.end)
      matches.push({ range, entry: span.entry })
    }
  }

  return matches
}
