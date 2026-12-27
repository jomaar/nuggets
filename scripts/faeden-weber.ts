/**
 * Local MacBook Max "Fäden-Weber" background worker (ChatBrain Phase C / Stufe 4).
 *
 * Pull-principle daemon/one-shot script designed to run on Apple Silicon
 * alongside LM Studio (36 GB Unified Memory, single loaded model — never
 * triggers automatic model swaps):
 *
 *   1. Pulls queued raw chat transcripts & voice monologues from Nuggets
 *      (`GET /api/worker/feed`, authenticated via `WORKER_API_TOKEN`) and
 *      distills them locally with LM Studio into structured Dossier drafts
 *      with YAML frontmatter in the Fäden-Inbox (`status: "ready"`).
 *   2. Optionally weaves cross-corpus threads (`--weave`): inspects recent
 *      nuggets + concepts and submits concrete proposals (`concept_link`,
 *      `bridge`, `tension`) into the Fäden-Inbox for 1-click adoption.
 *   3. Optionally distills a local raw Markdown file (`--raw=path/to/raw.md`).
 *
 * Usage:
 *   npx tsx scripts/faeden-weber.ts [--weave] [--raw=content/dossiers/01-paulus-und-schriftverstaendnis_raw.md] [--dry]
 *
 * Environment variables (keep in local .env or launchd plist — never commit!):
 *   NUGGETS_BASE_URL   Target Nuggets instance (default: http://127.0.0.1:3000)
 *   WORKER_API_TOKEN   Shared Bearer token matching the server's WORKER_API_TOKEN
 *   LLM_LOCAL_BASE_URL Local LM Studio URL (default: http://127.0.0.1:1234/v1)
 *   LLM_LOCAL_MODEL    Optional pinned model id (default: auto-detect currently loaded model)
 */
import 'dotenv/config'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, basename } from 'node:path'
import { generateLlmReply, getLlmStatus } from '../lib/llm'
import { distillRawToDossier, type InboxItemView } from '../lib/inbox'

interface FeedNugget {
  id: string
  title: string
  domainSlug: string | null
  tags: string[]
  personalAnchors: string[]
  excerpt: string
  linkedConceptIds: string[]
  updatedAt: string
}

interface FeedConcept {
  id: string
  primaryLabel: string
  labels: { language: string; term: string }[]
  description: string
}

interface WorkerFeedResponse {
  queuedItems: InboxItemView[]
  recentNuggets: FeedNugget[]
  concepts: FeedConcept[]
}

interface WeaveProposal {
  kind: 'concept_link' | 'bridge' | 'tension'
  title: string
  body: string
  nuggetId?: string
  conceptId?: string
  anchorConceptId?: string
  sourceNuggetIds?: string[]
}

const BASE_URL = (process.env.NUGGETS_BASE_URL?.trim() || 'http://127.0.0.1:3000').replace(/\/+$/, '')
const WORKER_TOKEN = process.env.WORKER_API_TOKEN?.trim() || ''
const WEAVE_STAMP_PATH = '/tmp/nuggets-faeden-last-weave.txt'

// Force local LM Studio by default inside the Mac worker so batch runs stay free.
if (!process.env.LLM_PROVIDER) {
  process.env.LLM_PROVIDER = 'local'
}
if (!process.env.LLM_LOCAL_BASE_URL) {
  process.env.LLM_LOCAL_BASE_URL = 'http://127.0.0.1:1234/v1'
}

function authHeaders(): Record<string, string> {
  return WORKER_TOKEN
    ? { Authorization: `Bearer ${WORKER_TOKEN}`, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' }
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status} on ${path}: ${body.slice(0, 200)}`)
  }
  return (await res.json()) as T
}

/**
 * Prompt-based JSON parser (preferred over strict `response_format` schema for
 * `gemma-4-26b-a4b-it-qat-mlx` and compatible with `qwen/qwen3.8-27b`).
 */
function parseJsonArrayFromText<T>(raw: string): T[] {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  const candidate = (fenced ? fenced[1] : raw).trim()
  const start = candidate.indexOf('[')
  const end = candidate.lastIndexOf(']')
  if (start === -1 || end <= start) return []
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1))
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

const WEAVE_SYSTEM_PROMPT = `Du bist der „Fäden-Weber“ für das persönliche Wissensnetz des Nutzers.
Du erhältst eine kompakte Liste aktueller Nuggets (mit IDs, Titeln, Ankern und Textauszügen) sowie existierender Konzepte (mit IDs, Namen und Beschreibungen).

Aufgabe: Finde 1 bis 2 ECHTE, substanzielle neue Verknüpfungen, Brücken oder Spannungen über die Nuggets hinweg (keine trivialen Wiederholungen; wenn es nichts Substanzvolles gibt, gib \`[]\` zurück). Halte deine internen Überlegungen kurz und fokussiert.

Gib AUSSCHLIESSLICH ein JSON-Array im folgenden Format zurück (kein Text davor oder danach):
[
  {
    "kind": "concept_link",
    "title": "Kurzer Titel der Verbindung",
    "body": "Thesenförmige Kanten-Notiz (was DIESES Nugget spezifisch zu diesem Konzept sagt)",
    "nuggetId": "<exakte Nugget-ID aus dem Input>",
    "conceptId": "<exakte Konzept-ID aus dem Input, die NOCH NICHT in linkedConceptIds steht>"
  },
  {
    "kind": "bridge" | "tension",
    "title": "Prägnante Provokation oder Brücken-These",
    "body": "Knappe Begründung auf Deutsch (Markdown, 2–4 Sätze, mit konkreten Belegen aus den Nuggets)",
    "anchorConceptId": "<exakte Konzept-ID aus dem Input>",
    "sourceNuggetIds": ["<Nugget-ID 1>", "<Nugget-ID 2>"]
  }
]

Regeln:
- Verwende AUSSCHLIESSLICH exakte IDs aus den mitgelieferten Listen — erfinde niemals IDs.
- Für \`concept_link\` schlage nur Konzepte vor, die im jeweiligen Nugget noch NICHT unter \`linkedConceptIds\` stehen.
- Bei griechischen/hebräischen Begriffen immer Originalschrift, Transliteration und deutsche Bedeutung nennen.`

async function processRawFile(fileArg: string, dry: boolean): Promise<void> {
  const fullPath = resolve(process.cwd(), fileArg)
  const rawText = readFileSync(fullPath, 'utf8')
  const titleHint = basename(fullPath).replace(/\.(md|txt)$/i, '').replace(/_raw$/i, '')

  console.log(`[faeden-weber] raw file: ${fileArg} (${rawText.length} chars)`)
  if (dry) {
    console.log('[faeden-weber] --dry active: skipping LLM call and inbox POST.')
    return
  }

  const distilled = await distillRawToDossier({
    title: titleHint,
    rawText,
    kind: 'raw_transcript',
  })

  console.log(`[faeden-weber] distilled "${distilled.title}" via ${distilled.modelLabel} (${distilled.markdown.length} chars)`)
  const created = await apiJson<InboxItemView>('/api/inbox', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'dossier_draft',
      status: 'ready',
      title: distilled.title,
      body: distilled.markdown,
      model: distilled.modelLabel,
      payload: {
        tags: distilled.tags,
        dossierMeta: distilled.dossierMeta,
      },
    }),
  })
  console.log(`[faeden-weber] created inbox proposal ${created.id}`)
}

async function processQueue(feed: WorkerFeedResponse, dry: boolean): Promise<void> {
  if (feed.queuedItems.length === 0) {
    console.log('[faeden-weber] queue empty (0 queued items).')
    return
  }
  console.log(`[faeden-weber] found ${feed.queuedItems.length} queued item(s).`)

  for (const item of feed.queuedItems) {
    if (dry) {
      console.log(`  [dry] would distill ${item.id} (${item.kind}: "${item.title}", ${item.body.length} chars)`)
      continue
    }

    await apiJson(`/api/inbox/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'processing' }),
    })

    try {
      const kind = item.kind === 'voice_memo' ? 'voice_memo' : 'raw_transcript'
      const distilled = await distillRawToDossier({
        title: item.title,
        rawText: item.body,
        kind,
      })

      await apiJson(`/api/inbox/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          kind: 'dossier_draft',
          status: 'ready',
          title: distilled.title,
          body: distilled.markdown,
          model: distilled.modelLabel,
          payload: {
            ...item.payload,
            tags: distilled.tags,
            dossierMeta: distilled.dossierMeta,
          },
        }),
      })
      console.log(`[faeden-weber] distilled queue item ${item.id} -> "${distilled.title}"`)
    } catch (err) {
      console.error(`[faeden-weber] failed on ${item.id}, returning to queued:`, err)
      await apiJson(`/api/inbox/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'queued' }),
      }).catch(() => {})
    }
  }
}

async function weaveThreads(feed: WorkerFeedResponse, dry: boolean, forceWeave: boolean): Promise<void> {
  if (feed.recentNuggets.length < 2 || feed.concepts.length === 0) {
    console.log('[faeden-weber] not enough nuggets/concepts to weave threads.')
    return
  }

  // Skip re-weaving when no nugget has changed since the last successful weave
  // run — avoids duplicate inbox proposals every 15 min AND keeps the Mac's
  // single GPU slot free for interactive /brain and /api/ask calls.
  const latestStamp = feed.recentNuggets[0]?.updatedAt ?? ''
  if (!forceWeave && !dry && latestStamp && existsSync(WEAVE_STAMP_PATH)) {
    const prevStamp = readFileSync(WEAVE_STAMP_PATH, 'utf8').trim()
    if (prevStamp === latestStamp) {
      console.log('[faeden-weber] no nuggets changed since last weave — skipping (pass --force-weave to override).')
      return
    }
  }

  const nuggetById = new Map(feed.recentNuggets.map(n => [n.id, n]))
  const conceptById = new Map(feed.concepts.map(c => [c.id, c]))

  const compactNuggets = feed.recentNuggets.slice(0, 5).map(n => ({
    id: n.id,
    title: n.title,
    tags: n.tags.slice(0, 6),
    personalAnchors: n.personalAnchors.slice(0, 4),
    linkedConceptIds: n.linkedConceptIds,
    excerpt: n.excerpt.slice(0, 260),
  }))

  // Prefer concepts whose label matches words in these nuggets, plus a few top
  // general concepts — keeps local reasoning models fast and focused (~25 nodes).
  const nuggetTextBag = compactNuggets
    .map(n => `${n.title} ${n.tags.join(' ')} ${n.personalAnchors.join(' ')} ${n.excerpt}`)
    .join(' ')
    .toLowerCase()
  const sortedConcepts = [...feed.concepts].sort((a, b) => {
    const aHit = a.primaryLabel.length >= 4 && nuggetTextBag.includes(a.primaryLabel.toLowerCase()) ? 1 : 0
    const bHit = b.primaryLabel.length >= 4 && nuggetTextBag.includes(b.primaryLabel.toLowerCase()) ? 1 : 0
    return bHit - aHit
  })
  const compactConcepts = sortedConcepts.slice(0, 25).map(c => ({
    id: c.id,
    label: c.primaryLabel,
    description: c.description.slice(0, 100),
  }))

  console.log(`[faeden-weber] weaving across ${compactNuggets.length} nuggets and ${compactConcepts.length} concepts...`)
  if (dry) {
    console.log('[faeden-weber] --dry active: skipping weave LLM call.')
    return
  }

  const reply = await generateLlmReply({
    system: WEAVE_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: `Nuggets:\n${JSON.stringify(compactNuggets, null, 2)}\n\nKonzepte:\n${JSON.stringify(compactConcepts, null, 2)}`,
      },
    ],
    // Disable unbounded thinking for structured JSON weaving on local reasoning models
    // (qwen/qwen3.8-27b responds cleanly in seconds with reasoning_effort="none").
    maxTokens: 2500,
    temperature: 0.3,
    timeoutMs: 120_000,
    reasoningEffort: 'none',
  })

  const proposals = parseJsonArrayFromText<WeaveProposal>(reply.text)
  const modelLabel = `${reply.providerLabel} · ${reply.model}`
  let submitted = 0

  for (const p of proposals.slice(0, 3)) {
    if (!p || !p.title || !p.body) continue

    if (p.kind === 'concept_link') {
      const nugget = p.nuggetId ? nuggetById.get(p.nuggetId) : undefined
      const concept = p.conceptId ? conceptById.get(p.conceptId) : undefined
      if (!nugget || !concept) continue
      if (nugget.linkedConceptIds.includes(concept.id)) continue

      await apiJson('/api/inbox', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'concept_link',
          status: 'ready',
          title: p.title,
          body: p.body,
          sourceNuggetId: nugget.id,
          model: modelLabel,
          payload: {
            nuggetId: nugget.id,
            nuggetTitle: nugget.title,
            conceptId: concept.id,
            conceptLabel: concept.primaryLabel,
          },
        }),
      })
      submitted++
    } else if (p.kind === 'bridge' || p.kind === 'tension') {
      const anchor = p.anchorConceptId ? conceptById.get(p.anchorConceptId) : undefined
      const validSources = (p.sourceNuggetIds ?? []).filter(id => nuggetById.has(id))
      await apiJson('/api/inbox', {
        method: 'POST',
        body: JSON.stringify({
          kind: p.kind,
          status: 'ready',
          title: p.title,
          body: p.body,
          model: modelLabel,
          payload: {
            anchorConceptId: anchor?.id,
            conceptLabel: anchor?.primaryLabel,
            sourceNuggetIds: validSources,
          },
        }),
      })
      submitted++
    }
  }

  console.log(`[faeden-weber] submitted ${submitted} weave proposal(s) via ${modelLabel}.`)
  if (latestStamp) {
    try { writeFileSync(WEAVE_STAMP_PATH, latestStamp, 'utf8') } catch { /* ignore */ }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const dry = args.includes('--dry')
  const forceWeave = args.includes('--force-weave')
  const doWeave = args.includes('--weave') || forceWeave
  const rawArg = args.find(a => a.startsWith('--raw='))?.slice('--raw='.length)

  const status = await getLlmStatus()
  console.log(
    `[faeden-weber] target=${BASE_URL} | local LM Studio=${status.local.reachable ? status.local.activeModel : 'offline'} | dry=${dry}`,
  )

  if (rawArg) {
    await processRawFile(rawArg, dry)
    return
  }

  if (!WORKER_TOKEN && !dry) {
    console.warn('[faeden-weber] WORKER_API_TOKEN is empty — API calls will fail with 401 unless set.')
  }

  const feed = await apiJson<WorkerFeedResponse>('/api/worker/feed?limit=20')
  await processQueue(feed, dry)
  if (doWeave) {
    await weaveThreads(feed, dry, forceWeave)
  }
}

main().catch(err => {
  console.error('[faeden-weber] fatal:', err instanceof Error ? err.message : err)
  process.exit(1)
})
