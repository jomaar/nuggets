import type { AnchorToken } from './bookmarkLink'

/**
 * German & English Bible reference parser, matcher, and verse-snippet extractor.
 *
 * Powers two Phase B capabilities:
 *   1. Hybrid quick search (`Cmd+K`): typing `Röm 3,25` or `1 Thess 5,27`
 *      jumps straight to the matching `<sup data-verse="C.V">` spot inside the
 *      user's own Bible nuggets (and also surfaces mentions across other notes).
 *   2. Non-destructive inline Bible-reference overlays in the reading view:
 *      detects references in prose without mutating `contentHtml` and resolves
 *      live verse previews + `?bm=` / Peek-Tab anchors on demand.
 */

export interface BibleBookSpec {
  key: string
  /** Display name in German. */
  name: string
  /** Aliases (German + English full names and standard abbreviations, lowercase). */
  aliases: string[]
}

export const BIBLE_BOOKS: BibleBookSpec[] = [
  // Old Testament
  { key: 'gen', name: '1. Mose', aliases: ['1. mose', '1 mose', '1mose', '1. mo', '1 mo', 'gen', 'genesis'] },
  { key: 'ex', name: '2. Mose', aliases: ['2. mose', '2 mose', '2mose', '2. mo', '2 mo', 'ex', 'exodus'] },
  { key: 'lev', name: '3. Mose', aliases: ['3. mose', '3 mose', '3mose', '3. mo', '3 mo', 'lev', 'levitikus', 'leviticus'] },
  { key: 'num', name: '4. Mose', aliases: ['4. mose', '4 mose', '4mose', '4. mo', '4 mo', 'num', 'numeri', 'numbers'] },
  { key: 'dtn', name: '5. Mose', aliases: ['5. mose', '5 mose', '5mose', '5. mo', '5 mo', 'dtn', 'deut', 'deuteronomium', 'deuteronomy'] },
  { key: 'jos', name: 'Josua', aliases: ['jos', 'josua', 'josh', 'joshua'] },
  { key: 'ri', name: 'Richter', aliases: ['ri', 'richter', 'judg', 'judges'] },
  { key: 'rut', name: 'Rut', aliases: ['rut', 'ruth'] },
  { key: '1sam', name: '1. Samuel', aliases: ['1. samuel', '1 samuel', '1. sam', '1 sam', '1sam'] },
  { key: '2sam', name: '2. Samuel', aliases: ['2. samuel', '2 samuel', '2. sam', '2 sam', '2sam'] },
  { key: '1koen', name: '1. Könige', aliases: ['1. könige', '1 könige', '1. kön', '1 kön', '1kön', '1 kings', '1kgs'] },
  { key: '2koen', name: '2. Könige', aliases: ['2. könige', '2 könige', '2. kön', '2 kön', '2kön', '2 kings', '2kgs'] },
  { key: '1chr', name: '1. Chronik', aliases: ['1. chronik', '1 chronik', '1. chr', '1 chr', '1chr', '1 chronicles'] },
  { key: '2chr', name: '2. Chronik', aliases: ['2. chronik', '2 chronik', '2. chr', '2 chr', '2chr', '2 chronicles'] },
  { key: 'esr', name: 'Esra', aliases: ['esr', 'esra', 'ezra'] },
  { key: 'neh', name: 'Nehemia', aliases: ['neh', 'nehemia', 'nehemiah'] },
  { key: 'est', name: 'Ester', aliases: ['est', 'ester', 'esther'] },
  { key: 'hiob', name: 'Hiob', aliases: ['hiob', 'ijob', 'job'] },
  { key: 'ps', name: 'Psalmen', aliases: ['ps', 'psalm', 'psalmen', 'psalms'] },
  { key: 'spr', name: 'Sprüche', aliases: ['spr', 'sprüche', 'prov', 'proverbs'] },
  { key: 'pred', name: 'Prediger', aliases: ['pred', 'prediger', 'koh', 'kohelet', 'eccl', 'ecclesiastes'] },
  { key: 'hld', name: 'Hoheslied', aliases: ['hld', 'hoheslied', 'hohelied', 'song'] },
  { key: 'jes', name: 'Jesaja', aliases: ['jes', 'jesaja', 'isa', 'isaiah'] },
  { key: 'jer', name: 'Jeremia', aliases: ['jer', 'jeremia', 'jeremiah'] },
  { key: 'klgl', name: 'Klagelieder', aliases: ['klgl', 'klagelieder', 'lam', 'lamentations'] },
  { key: 'ez', name: 'Hesekiel', aliases: ['ez', 'hes', 'hesekiel', 'ezechiel', 'ezek', 'ezekiel'] },
  { key: 'dan', name: 'Daniel', aliases: ['dan', 'daniel'] },
  { key: 'hos', name: 'Hosea', aliases: ['hos', 'hosea'] },
  { key: 'joel', name: 'Joel', aliases: ['joel'] },
  { key: 'am', name: 'Amos', aliases: ['am', 'amos'] },
  { key: 'obd', name: 'Obadja', aliases: ['obd', 'obadja', 'obadiah'] },
  { key: 'jona', name: 'Jona', aliases: ['jona', 'jonah'] },
  { key: 'mi', name: 'Micha', aliases: ['mi', 'micha', 'mic', 'micah'] },
  { key: 'nah', name: 'Nahum', aliases: ['nah', 'nahum'] },
  { key: 'hab', name: 'Habakuk', aliases: ['hab', 'habakuk', 'habakkuk'] },
  { key: 'zef', name: 'Zefanja', aliases: ['zef', 'zefanja', 'zeph', 'zephaniah'] },
  { key: 'hag', name: 'Haggai', aliases: ['hag', 'haggai'] },
  { key: 'sach', name: 'Sacharja', aliases: ['sach', 'sacharja', 'zech', 'zechariah'] },
  { key: 'mal', name: 'Maleachi', aliases: ['mal', 'maleachi', 'malachi'] },
  // New Testament (German, English, and authentic Greek Nestle-Aland titles)
  { key: 'mt', name: 'Matthäus', aliases: ['mt', 'matth', 'matthäus', 'matt', 'matthew', 'κατα μαθθαιον', 'κατα ματθαιον'] },
  { key: 'mk', name: 'Markus', aliases: ['mk', 'mark', 'markus', 'mrk', 'κατα μαρκον'] },
  { key: 'lk', name: 'Lukas', aliases: ['lk', 'luk', 'lukas', 'luke', 'κατα λουκαν'] },
  { key: 'joh', name: 'Johannes', aliases: ['joh', 'johannes', 'john', 'jn', 'κατα ιωαννην'] },
  { key: 'apg', name: 'Apostelgeschichte', aliases: ['apg', 'apostelgeschichte', 'acts', 'πραξεισ αποστολων', 'πραξεισ'] },
  { key: 'roem', name: 'Römer', aliases: ['röm', 'roem', 'römer', 'römerbrief', 'rom', 'romans', 'προσ ρωμαιουσ'] },
  { key: '1kor', name: '1. Korinther', aliases: ['1. korinther', '1 korinther', '1. kor', '1 kor', '1kor', '1 cor', '1 corinthians', '1cor', 'προσ κορινθιουσ α', 'προσ κορινθιουσ 1'] },
  { key: '2kor', name: '2. Korinther', aliases: ['2. korinther', '2 korinther', '2. kor', '2 kor', '2kor', '2 cor', '2 corinthians', '2cor', 'προσ κορινθιουσ β', 'προσ κορινθιουσ 2'] },
  { key: 'gal', name: 'Galater', aliases: ['gal', 'galater', 'galaterbrief', 'galatians', 'προσ γαλατασ'] },
  { key: 'eph', name: 'Epheser', aliases: ['eph', 'epheser', 'epheserbrief', 'ephesians', 'προσ εφεσιουσ'] },
  { key: 'phil', name: 'Philipper', aliases: ['phil', 'philipper', 'philipperbrief', 'philippians', 'προσ φιλιππησιουσ'] },
  { key: 'kol', name: 'Kolosser', aliases: ['kol', 'kolosser', 'kolosserbrief', 'col', 'colossians', 'προσ κολοσσαεισ'] },
  { key: '1thess', name: '1. Thessalonicher', aliases: ['1. thessalonicher', '1 thessalonicher', '1. thess', '1 thess', '1thess', '1 th', '1 th.', '1 thessalonians', 'προσ θεσσαλονικεισ α', 'προσ θεσσαλονικεισ 1'] },
  { key: '2thess', name: '2. Thessalonicher', aliases: ['2. thessalonicher', '2 thessalonicher', '2. thess', '2 thess', '2thess', '2 th', '2 th.', '2 thessalonians', 'προσ θεσσαλονικεισ β', 'προσ θεσσαλονικεισ 2'] },
  { key: '1tim', name: '1. Timotheus', aliases: ['1. timotheus', '1 timotheus', '1. tim', '1 tim', '1tim', '1 timothy', 'προσ τιμοθεον α', 'προσ τιμοθεον 1'] },
  { key: '2tim', name: '2. Timotheus', aliases: ['2. timotheus', '2 timotheus', '2. tim', '2 tim', '2tim', '2 timothy', 'προσ τιμοθεον β', 'προσ τιμοθεον 2'] },
  { key: 'tit', name: 'Titus', aliases: ['tit', 'titus', 'προσ τιτον'] },
  { key: 'phlm', name: 'Philemon', aliases: ['phlm', 'philemon', 'phm', 'προσ φιλημονα'] },
  { key: 'hebr', name: 'Hebräer', aliases: ['hebr', 'hebräer', 'hebräerbrief', 'heb', 'hebrews', 'προσ εβραιουσ'] },
  { key: 'jak', name: 'Jakobus', aliases: ['jak', 'jakobus', 'jakobusbrief', 'jas', 'james', 'ιακωβου'] },
  { key: '1petr', name: '1. Petrus', aliases: ['1. petrus', '1 petrus', '1. petr', '1 petr', '1petr', '1 pet', '1 peter', 'πετρου α', 'πετρου 1'] },
  { key: '2petr', name: '2. Petrus', aliases: ['2. petrus', '2 petrus', '2. petr', '2 petr', '2petr', '2 pet', '2 peter', 'πετρου β', 'πετρου 2'] },
  { key: '1joh', name: '1. Johannes', aliases: ['1. johannes', '1 johannes', '1. johannesbrief', '1 johannesbrief', '1. joh', '1 joh', '1joh', '1 john', '1 jn', 'ιωαννου α', 'ιωαννου 1'] },
  { key: '2joh', name: '2. Johannes', aliases: ['2. johannes', '2 johannes', '2. johannesbrief', '2 johannesbrief', '2. joh', '2 joh', '2joh', '2 john', '2 jn', 'ιωαννου β', 'ιωαννου 2'] },
  { key: '3joh', name: '3. Johannes', aliases: ['3. johannes', '3 johannes', '3. johannesbrief', '3 johannesbrief', '3. joh', '3 joh', '3joh', '3 john', '3 jn', 'ιωαννου γ', 'ιωαννου 3'] },
  { key: 'jud', name: 'Judas', aliases: ['jud', 'judas', 'jude', 'ιουδα'] },
  { key: 'apk', name: 'Offenbarung', aliases: ['apk', 'offb', 'offenbarung', 'rev', 'revelation', 'αποκαλυψισ ιωαννου', 'αποκαλυψισ'] },
]

export interface ParsedBibleRef {
  bookKey: string
  bookName: string
  chapter: number
  verse: number
  endVerse?: number
  /** Stored `data-verse` attribute format: `"C.V"`. */
  verseMarker: string
  /** Clean display form, e.g. `"1. Thessalonicher 5,27"`. */
  display: string
  /** Matched raw substring from input. */
  raw: string
}

export interface BibleRefSpan extends ParsedBibleRef {
  start: number
  end: number
}

const ALIAS_TO_BOOK = new Map<string, BibleBookSpec>()
for (const book of BIBLE_BOOKS) {
  for (const alias of book.aliases) {
    ALIAS_TO_BOOK.set(normalizeBookToken(alias), book)
  }
}

function normalizeBookToken(raw: string): string {
  // Preserve German umlauts for Latin matching while stripping Greek polytonic
  // diacritics, final sigma, and Greek numeral signs (e.g. `ΠΡΟΣ ΤΙΜΟΘΕΟΝ Α´`).
  const hasGreek = /[\u0370-\u03FF\u1F00-\u1FFF]/.test(raw)
  const base = hasGreek
    ? raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f\u1FBD\u1FBF\u1FFD\u0374\u0375\u02B9\u2019'`]/g, '')
        .toLowerCase()
        .replace(/ς/g, 'σ')
    : raw.toLowerCase()
  return base
    .replace(/\u00A0/g, ' ')
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Heuristic: whether a Bible nugget contains Greek text (e.g. Nestle-Aland NA28,
 * SBLGNT) rather than a German/English translation.
 */
export function isGreekBibleNugget(
  title: string,
  sourceLabel?: string | null,
  contentSample?: string,
): boolean {
  if (/[\u0370-\u03FF\u1F00-\u1FFF]{3,}/.test(title)) return true
  if (sourceLabel && /\b(?:NA2[78]|SBLGNT|GNT|Nestle|UBS[45]|BGT)\b/i.test(sourceLabel)) return true
  if (contentSample) {
    const plain = contentSample.replace(/<[^>]+>/g, '').slice(0, 400)
    const greekChars = (plain.match(/[\u0370-\u03FF\u1F00-\u1FFF]/g) ?? []).length
    if (greekChars >= 40) return true
  }
  return false
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Build ONE compiled regex sorted by alias length descending so "1 Thess" beats "Thess"
// and "2 Kor" beats "Kor". Requires a chapter+verse pair (comma or colon: `5,27` or `5:27`)
// so bare chapter numbers or years ("1982") never false-positive.
const ALL_ALIASES_SORTED = BIBLE_BOOKS.flatMap(b => b.aliases)
  .sort((a, b) => b.length - a.length)
  .map(a => escapeRegExp(a).replace(/\\ /g, '\\s+'))

// Match `<book> <chapter>,<verse>([–-]<endVerse>)?` or `<book> <chapter>:<verse>`
// Negative lookbehind prevents matching mid-word (e.g. "am" inside "Gemeinsam 3,1").
const BIBLE_REF_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(${ALL_ALIASES_SORTED.join('|')})\\.?\\s+(\\d{1,3})\\s*[,:]\\s*(\\d{1,3})(?:\\s*[–\\-]\\s*(\\d{1,3}))?(?:\\.\\d{1,3})*`,
  'giu',
)

/**
 * Identify which canonical Bible book a nugget title represents (e.g.
 * `"Römer"`, `"1. Thessalonicher"`, `"Luke 14:33 - 16:4"`, `"Der Brief an die Galater"`).
 * Returns `bookKey` or null if unrecognized.
 */
export function detectBookKeyFromTitle(title: string): string | null {
  const norm = normalizeBookToken(title)
  if (!norm) return null
  // Exact match first
  const exact = ALIAS_TO_BOOK.get(norm)
  if (exact) return exact.key

  // Prefix match (e.g. "luke 14:33 - 16:4", "1 korinther (elb03)")
  const sortedEntries = [...ALIAS_TO_BOOK.entries()].sort((a, b) => b[0].length - a[0].length)
  for (const [alias, book] of sortedEntries) {
    if (norm === alias || norm.startsWith(`${alias} `) || norm.startsWith(`${alias}:`)) {
      return book.key
    }
  }
  // Substring word-boundary match for longer book names (len >= 4, e.g. "Brief an die Römer")
  for (const [alias, book] of sortedEntries) {
    if (alias.length < 4) continue
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(alias)}(?![\\p{L}\\p{N}])`, 'iu')
    if (re.test(norm)) return book.key
  }
  return null
}

/** Find all Bible references inside a text string with UTF-16 character spans. */
export function findBibleReferencesInText(text: string): BibleRefSpan[] {
  const spans: BibleRefSpan[] = []
  BIBLE_REF_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = BIBLE_REF_RE.exec(text)) !== null) {
    const book = ALIAS_TO_BOOK.get(normalizeBookToken(match[1]))
    if (!book) continue
    const chapter = Number(match[2])
    const verse = Number(match[3])
    const endVerse = match[4] ? Number(match[4]) : undefined
    if (chapter <= 0 || chapter > 150 || verse <= 0 || verse > 176) continue
    const verseMarker = `${chapter}.${verse}`
    const rangeSuffix = endVerse && endVerse > verse ? `–${endVerse}` : ''
    spans.push({
      bookKey: book.key,
      bookName: book.name,
      chapter,
      verse,
      endVerse,
      verseMarker,
      display: `${book.name} ${chapter},${verse}${rangeSuffix}`,
      raw: match[0],
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return spans
}

/** Parse a search query as a single Bible reference (if the query is or begins with one). */
export function parseBibleReference(query: string): ParsedBibleRef | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  const hits = findBibleReferencesInText(trimmed)
  if (hits.length === 0) return null
  const first = hits[0]
  // Accept if the reference accounts for most of the query (e.g. "Röm 3,25" or "1 Thess 5,27")
  if (first.raw.length >= trimmed.length * 0.6) return first
  return null
}

/** Strip HTML tags and collapse whitespace to plain text. */
function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
}

/**
 * Extract the text of a verse (`data-verse="C.V"`) from a Bible nugget's
 * `contentHtml` PLUS a W3C text-quote `AnchorToken` covering the verse's
 * opening words (matching `findVerseRanges` in `app/nugget/[id]/page.tsx`, so
 * `?bm=` and Peek-Tab jumps land right on the exact verse whether verse markers
 * are shown or hidden).
 */
export function extractVerseFromBibleHtml(
  contentHtml: string,
  verseMarker: string,
  endVerse?: number,
): { text: string; anchor: AnchorToken } | null {
  const markerRe = new RegExp(`<sup\\b[^>]*data-verse=["']${escapeRegExp(verseMarker)}["'][^>]*>(?:\\s*<\\/sup>)?`, 'i')
  const match = markerRe.exec(contentHtml)
  if (!match) return null

  const afterIdx = match.index + match[0].length
  const rest = contentHtml.slice(afterIdx)

  // Determine how many verses to include in the preview (up to 4 verses for a range)
  const [chapStr, startVStr] = verseMarker.split('.')
  const startV = Number(startVStr)
  const verseCount = endVerse && endVerse > startV ? Math.min(4, endVerse - startV + 1) : 1

  let collectedHtml = ''
  if (verseCount === 1) {
    const nextSup = rest.search(/<sup\b[^>]*data-verse=|<\/p>/i)
    collectedHtml = nextSup === -1 ? rest.slice(0, 600) : rest.slice(0, nextSup)
  } else {
    const stopMarker = `${chapStr}.${startV + verseCount}`
    const stopRe = new RegExp(`<sup\\b[^>]*data-verse=["']${escapeRegExp(stopMarker)}["']|<\\/p>`, 'i')
    const stopIdx = rest.search(stopRe)
    collectedHtml = stopIdx === -1 ? rest.slice(0, 900) : rest.slice(0, stopIdx)
  }

  const verseText = stripTags(collectedHtml).trim()
  if (!verseText) return null

  // First verse's single text node (before any inline mark/sup) for a guaranteed resolvable W3C anchor
  const firstNodeEnd = rest.search(/<[^>]+>/)
  const firstNodeRaw = firstNodeEnd === -1 ? rest : rest.slice(0, firstNodeEnd)
  const firstNodePlain = stripTags(firstNodeRaw).trim()
  const quote = firstNodePlain.slice(0, 72).trim() || verseText.slice(0, 48).trim()
  if (!quote) return null

  const beforePlain = stripTags(contentHtml.slice(Math.max(0, match.index - 240), match.index)).trim()
  const afterPlain = stripTags(rest.slice(Math.min(rest.length, quote.length), Math.min(rest.length, quote.length + 240))).trim()

  return {
    text: verseText.slice(0, 800),
    anchor: {
      quote,
      prefix: beforePlain.slice(-30),
      suffix: afterPlain.slice(0, 30),
    },
  }
}
