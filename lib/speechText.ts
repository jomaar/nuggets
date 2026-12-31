/**
 * Pure text helpers for "Vorlesen" (read-aloud) — no server dependencies, so
 * this file is safe to import from both lib/speech.ts (server, AI-backed
 * generation) and the client player component (fallback plain reading).
 */

export interface SpeechSegment {
  text: string
  lang: 'de' | 'en' | 'la'
}

const HEBREW_RE = /[֑-״]/
const GREEK_RE = /[Ͱ-Ͽἀ-῿]/

/**
 * Drops whole (whitespace-delimited) tokens that are majority Hebrew or Greek
 * script — the original-language quotes this app's Bible-study nuggets are
 * full of (e.g. "יָדַע שׁוֹר קֹנֵהוּ..."). iOS's speech synthesis has no
 * Biblical-Hebrew or Koine-Greek voice, only modern he-IL/el-GR, so reading
 * them aloud would mispronounce every word — skipping leaves the adjacent
 * German "wörtlich: …" gloss, which already carries the meaning. Deterministic
 * and free (Unicode ranges), unlike the German/English/Latin split below,
 * which needs real language understanding.
 */
export function stripOriginalLanguageQuotes(text: string): string {
  return text
    .split(/(\s+)/)
    .filter(token => {
      if (/^\s*$/.test(token)) return true // keep separators so words don't fuse
      const letters = Array.from(token).filter(ch => /\p{L}/u.test(ch))
      if (letters.length === 0) return true
      const foreign = letters.filter(ch => HEBREW_RE.test(ch) || GREEK_RE.test(ch)).length
      return foreign / letters.length < 0.5
    })
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * One verified non-German span, located by exact substring match. `translit`
 * covers romanized Hebrew/Greek pronunciation aids (e.g. "yādaʿ", "mē
 * kauchasthō ho sophos") — these are NOT Latin, they're the original-language
 * quote spelled in Latin letters, and get dropped like the quote itself
 * rather than read in any voice (see {@link buildSpeechSegments}).
 */
export interface ForeignSpan {
  quote: string
  lang: 'en' | 'la' | 'translit'
}

/**
 * Turns a (Hebrew/Greek-stripped) text plus a set of verified foreign-language
 * spans into an ordered, lang-tagged segment list ready for
 * SpeechSynthesisUtterance playback. Only each span's FIRST occurrence is used
 * (same "first match wins" convention as lib/insights.ts's buildAnchor) —
 * spans are located via `text.indexOf`, sorted, and overlaps dropped; gaps
 * between them default to German. `translit` spans are dropped entirely (not
 * read in any voice, same treatment as the Hebrew/Greek script they
 * transliterate). Adjacent same-language segments are merged so a run of
 * German paragraphs around one English sentence stays one utterance instead
 * of many small ones.
 */
export function buildSpeechSegments(text: string, spans: ForeignSpan[]): SpeechSegment[] {
  interface Hit { start: number; end: number; lang: 'en' | 'la' | 'translit' }
  const hits: Hit[] = []
  for (const span of spans) {
    const q = span.quote.trim()
    if (!q) continue
    const start = text.indexOf(q)
    if (start === -1) continue
    hits.push({ start, end: start + q.length, lang: span.lang })
  }
  hits.sort((a, b) => a.start - b.start)

  const kept: Hit[] = []
  let cursor = 0
  for (const hit of hits) {
    if (hit.start < cursor) continue // overlaps an earlier span — drop
    kept.push(hit)
    cursor = hit.end
  }

  const raw: SpeechSegment[] = []
  let pos = 0
  for (const hit of kept) {
    if (hit.start > pos) {
      const de = text.slice(pos, hit.start)
      if (de.trim()) raw.push({ text: de, lang: 'de' })
    }
    if (hit.lang !== 'translit') raw.push({ text: text.slice(hit.start, hit.end), lang: hit.lang })
    pos = hit.end
  }
  if (pos < text.length) {
    const de = text.slice(pos)
    if (de.trim()) raw.push({ text: de, lang: 'de' })
  }

  const merged: SpeechSegment[] = []
  for (const seg of raw) {
    const prev = merged[merged.length - 1]
    if (prev && prev.lang === seg.lang) prev.text += seg.text
    else merged.push({ ...seg })
  }
  return merged
}

const ALNUM_RE = /[\p{L}\p{N}]/u

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
}

function decodeHtmlEntity(body: string): string | null {
  if (body.startsWith('#x') || body.startsWith('#X')) {
    const cp = parseInt(body.slice(2), 16)
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : null
  }
  if (body.startsWith('#')) {
    const cp = parseInt(body.slice(1), 10)
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : null
  }
  return HTML_ENTITIES[body] ?? HTML_ENTITIES[body.toLowerCase()] ?? null
}

/**
 * Compacts text down to lowercase letters & digits (excluding Hebrew/Greek
 * script and decoding HTML entities), keeping a parallel map back to source
 * UTF-16 indices and marking word-start positions.
 *
 * Why alphanumeric-only: `contentPlain` (the server source of `SpeechSegment`s)
 * comes from `htmlToPlain`, which replaces every HTML tag with a space — so
 * `<em>Wort</em>, mehr` becomes `"Wort , mehr"`, `<p>A</p><p>B</p>` has a space
 * the DOM lacks, `<strong>betont</strong>e` becomes `"betont e"`, and entities
 * like `&amp;` stay raw. Compacting both sides to letters+digits makes the
 * scroll-position matcher immune to all of those formatting differences.
 */
function compactWithMap(text: string): { norm: string; map: number[]; wordStarts: boolean[] } {
  let norm = ''
  const map: number[] = []
  const wordStarts: boolean[] = []
  let prevWasSep = true
  let i = 0

  const emit = (raw: string, sourceIndex: number) => {
    const lower = raw.toLowerCase()
    for (let k = 0; k < lower.length; k++) {
      norm += lower[k]
      map.push(sourceIndex)
      wordStarts.push(k === 0 ? prevWasSep : false)
    }
    prevWasSep = false
  }

  while (i < text.length) {
    if (text[i] === '&') {
      const m = /^&(#x[0-9a-f]+|#\d+|[a-z]+);/i.exec(text.slice(i, i + 16))
      if (m) {
        const decoded = decodeHtmlEntity(m[1])
        if (decoded !== null) {
          let emitted = false
          for (const ch of decoded) {
            if (HEBREW_RE.test(ch) || GREEK_RE.test(ch)) {
              prevWasSep = true
            } else if (ALNUM_RE.test(ch)) {
              emit(ch, i)
              emitted = true
            } else {
              prevWasSep = true
            }
          }
          if (!emitted) prevWasSep = true
          i += m[0].length
          continue
        }
      }
    }

    const cp = text.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    if (HEBREW_RE.test(ch) || GREEK_RE.test(ch)) {
      prevWasSep = true
    } else if (ALNUM_RE.test(ch)) {
      emit(ch, i)
    } else {
      prevWasSep = true
    }
    i += ch.length
  }

  return { norm, map, wordStarts }
}

/**
 * Finds the occurrence of `needle` in `haystack` closest to `preferredIdx`,
 * strongly preferring matches that begin at a word boundary so short needles
 * cannot accidentally land inside a longer compound word.
 */
function findBestOccurrence(
  haystack: string,
  needle: string,
  preferredIdx: number,
  wordStarts: boolean[],
): number {
  if (!needle) return -1
  let bestBoundary = -1
  let bestBoundaryDist = Infinity
  let bestAny = -1
  let bestAnyDist = Infinity

  let pos = 0
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    const dist = Math.abs(pos - preferredIdx)
    if (wordStarts[pos]) {
      if (dist < bestBoundaryDist) {
        bestBoundaryDist = dist
        bestBoundary = pos
      }
    }
    if (dist < bestAnyDist) {
      bestAnyDist = dist
      bestAny = pos
    }
    pos += 1
  }

  return bestBoundary !== -1 ? bestBoundary : bestAny
}

/** Walks back to the start of a word so speech never starts mid-word. */
function snapToWordStart(text: string, idx: number): number {
  let pos = Math.min(Math.max(0, idx), text.length)
  while (pos > 0 && ALNUM_RE.test(text[pos - 1])) pos -= 1
  return pos
}

function candidateLengths(avail: number, targets: readonly number[], minLen: number): number[] {
  const seen = new Set<number>()
  const out: number[] = []
  for (const t of targets) {
    const len = Math.min(avail, t)
    if (len >= minLen && !seen.has(len)) {
      seen.add(len)
      out.push(len)
    }
  }
  return out
}

/**
 * Maps a text sample captured at the first visible line in the reading DOM to
 * the matching character offset in `full` (the concatenated spoken segments).
 *
 * Strategy:
 *  1. Match decreasing prefixes from the start of the visible sample against
 *     `full` (compacted to alphanumeric chars), disambiguating repeated phrases
 *     by proximity to `domRatio`.
 *  2. If the start of the line fails to match — e.g. because `buildSpeechSegments`
 *     dropped a `translit` span right at the line start — slide forward by word
 *     starts until the first spoken text matches, then backtrack over any
 *     surviving leading words immediately preceding the match.
 *  3. Fall back to `domRatio` snapped to a word boundary.
 */
export function locateSpeechOffset(full: string, probe: string, domRatio: number): number {
  if (!full) return 0
  const clampedRatio = Math.min(1, Math.max(0, Number.isFinite(domRatio) ? domRatio : 0))
  const fullComp = compactWithMap(full)
  if (!fullComp.norm) return 0

  const probeComp = compactWithMap(stripOriginalLanguageQuotes(probe))
  const expectedNormIdx = Math.round(clampedRatio * fullComp.norm.length)

  if (probeComp.norm.length > 0) {
    // Tier 1: direct prefix match starting at the first visible word.
    const tier1Lens = candidateLengths(probeComp.norm.length, [72, 44, 26, 16], 10)
    if (tier1Lens.length === 0 && probeComp.norm.length >= 6) {
      // Very end of a nugget where only a short phrase remains.
      tier1Lens.push(probeComp.norm.length)
    }
    for (const len of tier1Lens) {
      const hit = findBestOccurrence(
        fullComp.norm,
        probeComp.norm.slice(0, len),
        expectedNormIdx,
        fullComp.wordStarts,
      )
      if (hit !== -1) return snapToWordStart(full, fullComp.map[hit])
    }

    // Tier 2: recover when a dropped `translit` span sits in the leading words.
    const wordOffsets: number[] = []
    for (let i = 0; i < probeComp.norm.length; i++) {
      if (probeComp.wordStarts[i]) wordOffsets.push(i)
    }

    const maxWordIdx = Math.min(wordOffsets.length - 1, 16)
    for (let wi = 1; wi <= maxWordIdx; wi++) {
      const pStart = wordOffsets[wi]
      if (pStart > 120) break
      const avail = probeComp.norm.length - pStart
      const tier2Lens = candidateLengths(avail, [48, 28, 18], 12)
      if (tier2Lens.length === 0) break

      for (const len of tier2Lens) {
        const hit = findBestOccurrence(
          fullComp.norm,
          probeComp.norm.slice(pStart, pStart + len),
          expectedNormIdx,
          fullComp.wordStarts,
        )
        if (hit === -1) continue

        // Backtrack over leading words that survived in `full` before the skipped span.
        for (let k = wi - 1; k >= 1; k--) {
          const lead = probeComp.norm.slice(0, wordOffsets[k])
          if (!lead) continue
          const exactStart = hit - lead.length
          if (
            exactStart >= 0 &&
            fullComp.wordStarts[exactStart] &&
            fullComp.norm.slice(exactStart, hit) === lead
          ) {
            return snapToWordStart(full, fullComp.map[exactStart])
          }
          if (lead.length >= 4) {
            const winStart = Math.max(0, hit - pStart - 16)
            const winEnd = hit - lead.length
            for (let pos = winEnd; pos >= winStart; pos--) {
              if (fullComp.wordStarts[pos] && fullComp.norm.startsWith(lead, pos)) {
                return snapToWordStart(full, fullComp.map[pos])
              }
            }
          }
        }
        return snapToWordStart(full, fullComp.map[hit])
      }
    }
  }

  return snapToWordStart(full, Math.round(clampedRatio * full.length))
}
