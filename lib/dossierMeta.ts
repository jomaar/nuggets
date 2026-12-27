/**
 * YAML frontmatter parsing and structured metadata for study dossiers
 * (e.g. `content/dossiers/01-paulus-und-schriftverstaendnis.md`).
 *
 * Stored on `Nugget.dossierMeta` as a compact JSON string (same pattern as
 * `Nugget.tags` and `Nugget.markScheme`). Frontmatter is stripped before the
 * body reaches `contentHtml`, so raw YAML never appears in the rendered nugget
 * or affects W3C text-quote anchors.
 */

export interface DossierMeta {
  /** Optional stable dossier slug/identifier (e.g. "01-paulus-und-schriftverstaendnis"). */
  id?: string
  /** Optional date string from frontmatter (e.g. "2026-12-27"). */
  date?: string
  /** Primary/secondary textual scope covered by this dossier. */
  corpusScope?: string[]
  /** Personal thought anchors highlighted in the dossier header/sidebar. */
  personalAnchors?: string[]
}

export interface ParsedFrontmatter {
  hasFrontmatter: boolean
  title: string
  tags: string[]
  meta: DossierMeta | null
  /** Markdown body with the leading YAML frontmatter block removed. */
  body: string
}

const FRONTMATTER_RE = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/** Strip matching single or double quotes around a YAML scalar value. */
function unquoteYaml(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .trim()
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'").trim()
  }
  return s
}

/** Parse a single-line YAML inline array like `["a", "b"]` or `[a, b]`. */
function parseInlineArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim()
  if (!inner) return []
  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        current += ch + inner[++i]
      } else if (ch === quote) {
        quote = null
        current += ch
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ',') {
      const cleaned = unquoteYaml(current)
      if (cleaned) items.push(cleaned)
      current = ''
    } else {
      current += ch
    }
  }
  const tail = unquoteYaml(current)
  if (tail) items.push(tail)
  return items
}

/**
 * Lightweight, dependency-free YAML frontmatter parser tailored to the dossier
 * schema (`id`, `title`, `date`, `corpus_scope`, `tags`, `personal_anchors`).
 * Handles block lists (`- "item"`), inline arrays (`[a, b]`), and quoted or
 * bare scalars, while ignoring comments and unknown keys safely.
 */
export function parseMarkdownFrontmatter(input: string): ParsedFrontmatter {
  const match = FRONTMATTER_RE.exec(input)
  if (!match) {
    return {
      hasFrontmatter: false,
      title: '',
      tags: [],
      meta: null,
      body: input,
    }
  }

  const yamlBlock = match[1]
  const rawBody = input.slice(match[0].length)

  const scalars: Record<string, string> = {}
  const lists: Record<string, string[]> = {}
  let currentListKey: string | null = null

  for (const line of yamlBlock.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    // Block list item under the active key (e.g. `  - "Paulus"`)
    const listItem = /^[ \t]*-[ \t]+(.*)$/.exec(line)
    if (listItem && currentListKey) {
      const val = unquoteYaml(listItem[1])
      if (val) {
        lists[currentListKey] ??= []
        lists[currentListKey].push(val)
      }
      continue
    }

    // Key-value pair (`key: value` or `key:`)
    const kv = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (!kv) {
      currentListKey = null
      continue
    }

    const key = kv[1].toLowerCase()
    const rest = kv[2].trim()
    if (!rest) {
      currentListKey = key
      lists[key] ??= []
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      currentListKey = null
      lists[key] = parseInlineArray(rest)
    } else {
      currentListKey = null
      scalars[key] = unquoteYaml(rest)
    }
  }

  const title = scalars.title ?? ''
  const tags = dedupeStrings(lists.tags ?? (scalars.tags ? scalars.tags.split(',').map(s => s.trim()) : []))
  const meta = sanitizeDossierMeta({
    id: scalars.id,
    date: scalars.date,
    corpusScope: lists.corpus_scope ?? lists.corpusscope,
    personalAnchors: lists.personal_anchors ?? lists.personalanchors,
  })

  // Strip a duplicate leading `# <same title>` H1 right after the frontmatter:
  // Nuggets already renders `nugget.title` as the page <h1> above the body, so
  // keeping an identical H1 at line 1 of the body would show the title twice.
  let body = rawBody.replace(/^\r?\n+/, '')
  if (title) {
    const h1 = /^#[ \t]+(.+?)[ \t]*(?:\r?\n|$)/.exec(body)
    if (h1 && normalizeHeadingCompare(h1[1]) === normalizeHeadingCompare(title)) {
      body = body.slice(h1[0].length).replace(/^\r?\n+/, '')
    }
  }

  return {
    hasFrontmatter: true,
    title,
    tags,
    meta,
    body,
  }
}

/** Strips YAML frontmatter from Markdown if present, returning only the body. */
export function stripMarkdownFrontmatter(input: string): string {
  const match = FRONTMATTER_RE.exec(input)
  return match ? input.slice(match[0].length).replace(/^\r?\n+/, '') : input
}

/** Quick check for UI banners (e.g. app/add paste detection). */
export function hasMarkdownFrontmatter(input: string): boolean {
  return FRONTMATTER_RE.test(input)
}

function normalizeHeadingCompare(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase()
}

function dedupeStrings(list: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of list) {
    const item = raw.trim()
    if (!item) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function cleanStringList(input: unknown, maxItems = 30, maxLen = 280): string[] | undefined {
  if (!Array.isArray(input)) return undefined
  const out: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().slice(0, maxLen)
    if (trimmed) out.push(trimmed)
    if (out.length >= maxItems) break
  }
  return out.length > 0 ? out : undefined
}

/**
 * Validates and normalizes an untrusted dossierMeta object (accepts both
 * camelCase and YAML snake_case keys). Returns null when no meaningful fields
 * remain, so empty objects don't pollute the database.
 */
export function sanitizeDossierMeta(input: unknown): DossierMeta | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const obj = input as Record<string, unknown>

  const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 120) : ''
  const date = typeof obj.date === 'string' ? obj.date.trim().slice(0, 40) : ''
  const corpusScope = cleanStringList(obj.corpusScope ?? obj.corpus_scope)
  const personalAnchors = cleanStringList(obj.personalAnchors ?? obj.personal_anchors)

  const out: DossierMeta = {}
  if (id) out.id = id
  if (date) out.date = date
  if (corpusScope) out.corpusScope = corpusScope
  if (personalAnchors) out.personalAnchors = personalAnchors

  return Object.keys(out).length > 0 ? out : null
}

/**
 * Tolerant parser for the stored `Nugget.dossierMeta` JSON string.
 * Returns null on null/empty/malformed JSON so one bad row never breaks a view.
 */
export function parseDossierMeta(raw: string | null | undefined): DossierMeta | null {
  if (!raw) return null
  try {
    return sanitizeDossierMeta(JSON.parse(raw))
  } catch {
    return null
  }
}
