/**
 * Multi-dimensional canonical tag taxonomy for Nuggets.
 *
 * Stored as JSON on `AppSettings.tagTaxonomy` (singleton row id = "global").
 * Individual `Nugget.tags` continue to store plain, human-readable string
 * arrays (e.g. `["Wortstudie", "Johannes", "Christologie"]`), so every existing
 * consumer (search, info sheet, print, editor, ask) works seamlessly without
 * ugly prefix syntax. Meanwhile `/all` and `/admin` use `TagTaxonomy` to group
 * tags cleanly into 2–3 recognizable dimensions (e.g. "Art des Textes",
 * "Schriftbereich", "Thema").
 */

export interface TagDimension {
  /** Stable slug-like identifier, e.g. "textart", "schriftbereich", "thema". */
  id: string
  /** German display heading shown in `/all` and `/admin`. */
  name: string
  /** Short German explanation guiding both the user and the LLM. */
  description?: string
  /** Canonical tags belonging to this dimension (globally unique case-insensitively). */
  tags: string[]
}

export interface TagTaxonomy {
  dimensions: TagDimension[]
  updatedAt?: string
}

export interface ResolvedTagEntry {
  tag: string
  dimensionId: string
  dimensionName: string
  dimensionIndex: number
}

export const EMPTY_TAXONOMY: TagTaxonomy = { dimensions: [] }

export const DEFAULT_DIMENSION_SKELETON: TagDimension[] = [
  {
    id: 'textart',
    name: 'Art des Textes',
    description: 'Dokument- bzw. Arbeitsform (z. B. Bibeltext, Wortstudie, Auslegung, Predigtkritik, Dossier, Systematik)',
    tags: [],
  },
  {
    id: 'schriftbereich',
    name: 'Schriftbereich',
    description: 'Biblischer Bereich oder Buchgruppe, falls im Zentrum des Textes (z. B. Johannes, Paulus, Römerbrief, Evangelien, AT)',
    tags: [],
  },
  {
    id: 'thema',
    name: 'Thema',
    description: 'Übergeordnetes theologisches oder geistliches Leitthema (z. B. Christologie, Kreuz & Sühne, Hermeneutik, Nachfolge)',
    tags: [],
  },
]

const MAX_DIMENSIONS = 6
const MAX_TAGS_PER_DIMENSION = 40
const MAX_TAG_LENGTH = 48
const MAX_DIM_NAME_LENGTH = 48
const MAX_DIM_DESC_LENGTH = 200

/** Normalize a dimension title into a clean ASCII slug identifier. */
export function slugifyDimensionId(name: string, fallbackIndex: number): string {
  const slug = name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return slug || `dim-${fallbackIndex + 1}`
}

/** Clean a single tag label (trim, collapse internal whitespace, cap length). */
export function cleanTagLabel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH)
}

/**
 * Defensive parser for `Nugget.tags` (JSON string array).
 * Never throws on malformed JSON.
 */
export function parseNuggetTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const item of parsed) {
      const cleaned = cleanTagLabel(item)
      if (!cleaned) continue
      const key = cleaned.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(cleaned)
    }
    return out
  } catch {
    return []
  }
}

/**
 * Validate and normalize an arbitrary taxonomy payload (from DB JSON, LLM
 * output, or `/api/admin/taxonomy` PATCH). Deduplicates dimension IDs and ensures
 * every canonical tag appears in at most one dimension (case-insensitively).
 */
export function sanitizeTagTaxonomy(input: unknown): TagTaxonomy {
  if (!input || typeof input !== 'object') return { dimensions: [] }
  const obj = input as { dimensions?: unknown; updatedAt?: unknown }
  if (!Array.isArray(obj.dimensions)) return { dimensions: [] }

  const usedDimIds = new Set<string>()
  const usedTagsLower = new Set<string>()
  const dimensions: TagDimension[] = []

  for (const rawDim of obj.dimensions) {
    if (dimensions.length >= MAX_DIMENSIONS) break
    if (!rawDim || typeof rawDim !== 'object') continue
    const d = rawDim as { id?: unknown; name?: unknown; description?: unknown; tags?: unknown }
    const name = typeof d.name === 'string' ? d.name.replace(/\s+/g, ' ').trim().slice(0, MAX_DIM_NAME_LENGTH) : ''
    if (!name) continue

    const baseId =
      typeof d.id === 'string' && d.id.trim()
        ? slugifyDimensionId(d.id, dimensions.length)
        : slugifyDimensionId(name, dimensions.length)
    let id = baseId
    let suffix = 2
    while (usedDimIds.has(id)) {
      id = `${baseId}-${suffix++}`
    }
    usedDimIds.add(id)

    const description =
      typeof d.description === 'string'
        ? d.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DIM_DESC_LENGTH)
        : undefined

    const tags: string[] = []
    if (Array.isArray(d.tags)) {
      for (const rawTag of d.tags) {
        if (tags.length >= MAX_TAGS_PER_DIMENSION) break
        const tag = cleanTagLabel(rawTag)
        if (!tag) continue
        const lower = tag.toLowerCase()
        if (usedTagsLower.has(lower)) continue
        usedTagsLower.add(lower)
        tags.push(tag)
      }
    }

    dimensions.push({
      id,
      name,
      ...(description ? { description } : {}),
      tags,
    })
  }

  return {
    dimensions,
    ...(typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? { updatedAt: obj.updatedAt.trim() } : {}),
  }
}

/** Defensive JSON parser for `AppSettings.tagTaxonomy`. */
export function parseTagTaxonomy(raw: string | null | undefined): TagTaxonomy {
  if (!raw) return { dimensions: [] }
  try {
    return sanitizeTagTaxonomy(JSON.parse(raw))
  } catch {
    return { dimensions: [] }
  }
}

/** Returns all canonical tags in dimension order. */
export function flattenTaxonomyTags(taxonomy: TagTaxonomy): string[] {
  return taxonomy.dimensions.flatMap(d => d.tags)
}

/** True when the taxonomy contains at least one dimension with at least one tag. */
export function hasActiveTaxonomy(taxonomy: TagTaxonomy): boolean {
  return taxonomy.dimensions.some(d => d.tags.length > 0)
}

/** Case-insensitive lookup map from tag label → canonical spelling + dimension. */
export function buildTagLookup(taxonomy: TagTaxonomy): Map<string, ResolvedTagEntry> {
  const map = new Map<string, ResolvedTagEntry>()
  taxonomy.dimensions.forEach((dim, dimIdx) => {
    for (const tag of dim.tags) {
      map.set(tag.toLowerCase(), {
        tag,
        dimensionId: dim.id,
        dimensionName: dim.name,
        dimensionIndex: dimIdx,
      })
    }
  })
  return map
}

/**
 * Normalize a list of tags against `taxonomy`:
 * - Maps case-insensitively to canonical spelling.
 * - When `strict = true` (batch retagging), drops any tag not in `taxonomy`.
 * - When `strict = false` (incremental new-nugget extraction), preserves non-taxonomy
 *   tags after canonical ones so genuine new topics aren't silently lost.
 * - Orders canonical tags by dimension order and deduplicates.
 */
export function canonicalizeTags(
  tags: string[],
  taxonomy: TagTaxonomy,
  strict: boolean,
): string[] {
  const lookup = buildTagLookup(taxonomy)
  const seen = new Set<string>()
  const matched: { entry: ResolvedTagEntry; order: number }[] = []
  const extra: string[] = []

  tags.forEach((raw, idx) => {
    const cleaned = cleanTagLabel(raw)
    if (!cleaned) return
    const lower = cleaned.toLowerCase()
    const hit = lookup.get(lower)
    if (hit) {
      const canonicalLower = hit.tag.toLowerCase()
      if (!seen.has(canonicalLower)) {
        seen.add(canonicalLower)
        matched.push({ entry: hit, order: idx })
      }
    } else if (!strict) {
      if (!seen.has(lower)) {
        seen.add(lower)
        extra.push(cleaned)
      }
    }
  })

  matched.sort((a, b) => a.entry.dimensionIndex - b.entry.dimensionIndex || a.order - b.order)
  return [...matched.map(m => m.entry.tag), ...extra]
}

/**
 * Format the approved multi-dimensional taxonomy as a concise prompt section
 * for `lib/concepts.ts` so every future nugget uses the same controlled vocabulary.
 */
export function formatTaxonomyForPrompt(taxonomy: TagTaxonomy): string {
  const activeDims = taxonomy.dimensions.filter(d => d.tags.length > 0)
  if (activeDims.length === 0) return ''

  const lines = activeDims.map(d => {
    const desc = d.description ? ` (${d.description})` : ''
    return `- ${d.name}${desc}: ${d.tags.join(', ')}`
  })

  return (
    `CANONICAL TAG TAXONOMY (use these exact spellings for the "tags" field):\n` +
    `${lines.join('\n')}\n` +
    `Tagging rules:\n` +
    `- Pick 2–4 tags total, choosing from the dimensions above wherever applicable (typically 1 from "${activeDims[0].name}"` +
    (activeDims.length > 1 ? `, plus relevant tags from the other dimensions` : '') +
    `).\n` +
    `- ALWAYS reuse the exact canonical tag spelling from the list above. Do NOT invent synonyms, plurals, or spelling variants.\n` +
    `- Only add a tag outside this list if the note clearly belongs to a completely new subject not covered at all above.`
  )
}

/** Compare two tag arrays as sets (order-insensitive, exact spelling). */
export function tagsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const sortedA = [...a].sort()
  const sortedB = [...b].sort()
  return sortedA.every((v, i) => v === sortedB[i])
}
