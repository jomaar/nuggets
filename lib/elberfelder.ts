/**
 * Clean Elberfelder (ELB03) translator square brackets (`[` and `]`) from
 * German Bible book texts while keeping the supplied German words intact.
 *
 * Strictly skipped for Greek Bible texts (e.g. NA28), where square brackets
 * carry text-critical apparatus meaning (`⸀[καὶ]`, `o[σοι]`).
 *
 * Shared by:
 * - `lib/bible.ts` (`convertBibleText` on `/add` import)
 * - `app/api/nuggets/route.ts` (`POST /api/nuggets` safety net)
 * - `scripts/clean-elberfelder-brackets.ts` (bulk maintenance script)
 */
import { isGreekBibleNugget } from '@/lib/bibleRefs'

/**
 * Known ELB03 German compound stems where a closing `]` directly precedes the
 * second stem of the same word (must join WITHOUT inserting a space).
 */
const COMPOUND_PREFIX_PATTERNS: readonly [RegExp, string][] = [
  [/\[umher\]geführt/g, 'umhergeführt'],
  [/\[zurück\]zuempfangen/g, 'zurückzuempfangen'],
  [/\[Erb\]teiler/g, 'Erbteiler'],
  [/\[Speis\]opfer/g, 'Speisopfer'],
]

/**
 * Clean ELB03 square brackets in a plain text segment.
 *
 * 1. Preserve known German compound stems where `]` sits mid-word.
 * 2. Repair malformed ELB03 multi-word import artifacts where a space between
 *    two words became `]` (`[ist]es]` → `ist es`, `[den]Bruder]` → `den Bruder`).
 * 3. Remove all remaining `[` and `]` (preserving compound suffixes like
 *    `Menschen[weise]` → `Menschenweise`, `Öl[berg]` → `Ölberg`, `D[ie]` → `Die`).
 * 4. Collapse accidental horizontal double spaces while preserving newlines.
 */
export function cleanElbTextSegment(text: string): string {
  if (!text.includes('[') && !text.includes(']')) return text
  let out = text
  for (const [re, repl] of COMPOUND_PREFIX_PATTERNS) {
    out = out.replace(re, repl)
  }
  out = out
    .replace(/\]\[/g, ' ')
    .replace(/(\p{L})\](\p{L})/gu, '$1 $2')
    .replace(/[\[\]]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
  return out
}

/** Clean ELB03 brackets strictly inside HTML text nodes (never inside `<...>` tags). */
export function cleanElbHtml(html: string): string {
  if (!html.includes('[') && !html.includes(']')) return html
  return html
    .split(/(<[^>]+>)/g)
    .map(part => (part.startsWith('<') && part.endsWith('>') ? part : cleanElbTextSegment(part)))
    .join('')
}

/** Clean ELB03 brackets in Markdown while preserving genuine `[label](url)` links. */
export function cleanElbMarkdown(md: string): string {
  if (!md.includes('[') && !md.includes(']')) return md
  return md
    .split(/(\[[^\]]+\]\([^)]+\))/g)
    .map(part => (/^\[[^\]]+\]\([^)]+\)$/.test(part) ? part : cleanElbTextSegment(part)))
    .join('')
}

/**
 * Count bracketed spans (or individual bracket pairs) removed when cleaning
 * HTML text nodes — used for user-facing import feedback on `/add`.
 */
export function countElbBracketsInHtml(html: string): number {
  if (!html.includes('[') && !html.includes(']')) return 0
  let openCount = 0
  let closeCount = 0
  for (const part of html.split(/(<[^>]+>)/g)) {
    if (part.startsWith('<') && part.endsWith('>')) continue
    openCount += (part.match(/\[/g) ?? []).length
    closeCount += (part.match(/\]/g) ?? []).length
  }
  return Math.max(openCount, closeCount)
}

/**
 * Whether an imported Bible book should have Elberfelder translator brackets
 * automatically stripped (German / non-Greek Bible texts only).
 */
export function shouldCleanElbBible(
  title: string | null | undefined,
  sourceLabel: string | null | undefined,
  contentSample: string,
): boolean {
  if (!contentSample.includes('[') && !contentSample.includes(']')) return false
  return !isGreekBibleNugget(title ?? '', sourceLabel, contentSample)
}
