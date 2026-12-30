/**
 * Shared types and defensive response parser for the contextual AI
 * "Markier-Coach" ("Training on the Job" for Nuggets' 6-colour × 2-level
 * marking grammar).
 *
 * Kept framework-free so both `/api/mark-coach`, `MarkCoachSheet`, and
 * standalone unit tests can import it cleanly.
 */
import {
  HIGHLIGHT_PALETTE,
  MARK_DIMENSIONS,
  markDimension,
  type MarkKind,
} from '@/lib/marking'

const VALID_COLORS = new Set<string>(HIGHLIGHT_PALETTE.map(c => c.name))

export interface MarkCoachSuggestion {
  /** Exact substring inside the user's selected passage. */
  quote: string
  /** 'hl' = pastel highlight (statement/thought) · 'ul' = thick underline (word/grammar). */
  kind: MarkKind
  /** Canonical palette name: yellow | orange | pink | green | blue | purple. */
  color: string
  /** Short slot label from the active/recommended template (e.g. "Zusage", "Logik"). */
  label: string
  /** Concrete 1–2 sentence explanation of WHY this colour + style fits here. */
  why: string
}

export interface MarkCoachAdvice {
  /** Recommended built-in template name ("Bibeltext" | "Exegese" | "Position") or active template. */
  recommendedTemplate: string
  /** Short reason why this template fits the current nugget. */
  templateReason: string
  /** Memorable "Training on the Job" takeaway rule for this type of passage. */
  ruleOfThumb: string
  /** Concrete anti-pattern / common mistake to avoid here (empty if none). */
  avoidTip: string
  /** 1–5 concrete, directly applicable marking proposals grounded in the selected text. */
  suggestions: MarkCoachSuggestion[]
}

/**
 * Locate `quote` inside `selectedText`, tolerating minor whitespace or casing
 * drift from an LLM and snapping back to the EXACT substring + offsets of
 * `selectedText` so 1-click ProseMirror application never misses.
 */
export function findQuoteOffsetInSelection(
  selectedText: string,
  rawQuote: string,
): { start: number; end: number; exact: string } | null {
  const quote = rawQuote.trim().replace(/^[„"‚'»«]+|[“"‘'«»]+$/g, '').trim()
  if (!quote || !selectedText) return null

  const exactIdx = selectedText.indexOf(quote)
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + quote.length, exact: quote }
  }

  const lowerSel = selectedText.toLowerCase()
  const lowerQuote = quote.toLowerCase()
  const ciIdx = lowerSel.indexOf(lowerQuote)
  if (ciIdx !== -1) {
    return {
      start: ciIdx,
      end: ciIdx + quote.length,
      exact: selectedText.slice(ciIdx, ciIdx + quote.length),
    }
  }

  // Collapse internal whitespace runs and build an index map back to selectedText.
  const normChars: string[] = []
  const origOffsets: number[] = []
  let prevSpace = true
  for (let i = 0; i < selectedText.length; i++) {
    const ch = selectedText[i]
    const isSpace = /\s/.test(ch)
    if (isSpace) {
      if (!prevSpace) {
        normChars.push(' ')
        origOffsets.push(i)
        prevSpace = true
      }
    } else {
      normChars.push(ch.toLowerCase())
      origOffsets.push(i)
      prevSpace = false
    }
  }
  const normSel = normChars.join('')
  const normQuote = quote.replace(/\s+/g, ' ').trim().toLowerCase()
  const normIdx = normSel.indexOf(normQuote)
  if (normIdx !== -1) {
    const start = origOffsets[normIdx]
    const lastNormIdx = normIdx + normQuote.length - 1
    const end = (origOffsets[lastNormIdx] ?? start) + 1
    return { start, end, exact: selectedText.slice(start, end) }
  }

  return null
}

/** Extract the first balanced JSON object from an LLM reply (handles fenced blocks). */
function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  try {
    const direct = JSON.parse(cleaned)
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>
    }
  } catch {
    /* fall through to brace scan */
  }

  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace <= firstBrace) return null
  try {
    const sliced = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1))
    if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
      return sliced as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

/**
 * Parse and sanitize an LLM JSON payload into a guaranteed-safe `MarkCoachAdvice`.
 * Drops hallucinations whose quote does not appear in `selectedText` and caps
 * the suggestion list at 5 items to prevent rainbow over-marking.
 */
export function parseMarkCoachResponse(
  raw: string,
  selectedText: string,
): MarkCoachAdvice | null {
  const obj = extractJsonObject(raw)
  if (!obj) return null

  const recommendedTemplate =
    typeof obj.recommendedTemplate === 'string' && obj.recommendedTemplate.trim()
      ? obj.recommendedTemplate.trim().slice(0, 40)
      : 'Bibeltext'

  const templateReason =
    typeof obj.templateReason === 'string' ? obj.templateReason.trim().slice(0, 320) : ''

  const ruleOfThumb =
    typeof obj.ruleOfThumb === 'string' ? obj.ruleOfThumb.trim().slice(0, 420) : ''

  const avoidTip =
    typeof obj.avoidTip === 'string' ? obj.avoidTip.trim().slice(0, 320) : ''

  const rawList = Array.isArray(obj.suggestions) ? obj.suggestions : []
  const suggestions: MarkCoachSuggestion[] = []
  const seen = new Set<string>()

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const kindRaw = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : ''
    const kind: MarkKind | null =
      kindRaw === 'hl' || kindRaw === 'highlight'
        ? 'hl'
        : kindRaw === 'ul' || kindRaw === 'underline'
          ? 'ul'
          : null
    if (!kind) continue

    const colorRaw = typeof rec.color === 'string' ? rec.color.trim().toLowerCase() : ''
    if (!VALID_COLORS.has(colorRaw)) continue

    const quoteRaw = typeof rec.quote === 'string' ? rec.quote : ''
    const located = findQuoteOffsetInSelection(selectedText, quoteRaw)
    if (!located) continue

    const dedupeKey = `${kind}:${colorRaw}:${located.start}:${located.end}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const dim = markDimension(colorRaw)
    const label =
      typeof rec.label === 'string' && rec.label.trim()
        ? rec.label.trim().slice(0, 30)
        : dim.name

    const why =
      typeof rec.why === 'string' && rec.why.trim()
        ? rec.why.trim().slice(0, 360)
        : kind === 'hl'
          ? dim.hlGloss
          : dim.ulGloss

    suggestions.push({
      quote: located.exact,
      kind,
      color: colorRaw,
      label,
      why,
    })

    if (suggestions.length >= 5) break
  }

  // Must have either at least one grounded suggestion or a meaningful ruleOfThumb
  if (suggestions.length === 0 && !ruleOfThumb) return null

  return {
    recommendedTemplate,
    templateReason,
    ruleOfThumb,
    avoidTip,
    suggestions,
  }
}

/** Compact system-prompt reference of Nuggets' 6 semantic dimensions. */
export function buildDimensionReferenceBlock(): string {
  return MARK_DIMENSIONS.map(
    d => `- ${d.color} (${d.name}): Highlight = ${d.hlGloss} | Unterstreichung = ${d.ulGloss}`,
  ).join('\n')
}
