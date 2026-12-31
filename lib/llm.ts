import { anthropic, CLAUDE_STUDY_MODEL, describeAiError, parseStructuredOutput } from '@/lib/anthropic'
import {
  buildAiUsageSummary,
  parseLocalModel,
  parseProviderChoice,
  type AiUsageSummary,
  type LlmProviderChoice,
  type LlmProviderName,
} from '@/lib/aiUsage'

export type { LlmProviderName, LlmProviderChoice, AiUsageSummary }
export { parseProviderChoice, parseLocalModel }

export interface LocalModelInfo {
  id: string
  state: 'loaded' | 'not-loaded' | 'unknown'
  /** Active LM Studio instance ID(s) when loaded (used by POST /api/v1/models/unload). */
  instanceIds?: string[]
  quantization?: string
  maxContextLength?: number
}

/**
 * Provider-independent chat & structured-JSON completion layer for Nuggets.
 *
 * Supports three backends without requiring OpenAI:
 *   1. Local LM Studio (OpenAI-compatible API, e.g. http://127.0.0.1:1234/v1
 *      locally or on the user's Mac over Tailscale HTTPS). Never switches
 *      between large local models automatically (avoids 16 GB model thrashing
 *      on 36 GB RAM); uses `LLM_LOCAL_MODEL` when set or the currently loaded
 *      model reported by `GET /models`.
 *   2. Anthropic Claude (`ANTHROPIC_API_KEY`, default `CLAUDE_STUDY_MODEL` = Opus 5.6;
 *      callers may pass `anthropicModel` such as `CLAUDE_MODEL` = Sonnet 5.6;
 *      global override via `LLM_ANTHROPIC_MODEL`).
 *   3. Google Gemini (`GEMINI_API_KEY`, default `gemini-4-neon` — "Gemini 4 Neon" —
 *      via Gemini REST v1beta; override via `LLM_GEMINI_MODEL`).
 *
 * Selection:
 *   - Explicit per-operation `provider` (`'local' | 'anthropic' | 'gemini'`)
 *     routes strictly to that backend so the user gets honest feedback if it is
 *     offline or unconfigured.
 *   - `'auto'` (default) follows `LLM_PROVIDER` (`auto` → local → anthropic → gemini)
 *     with automatic failover when the Mac is asleep or unreachable.
 */

export interface LlmMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface LlmChatRequest {
  system: string
  messages: LlmMessage[]
  maxTokens?: number
  temperature?: number
  /** Optional per-operation provider override ('auto' | 'local' | 'anthropic' | 'gemini'). */
  provider?: LlmProviderChoice
  /** Optional explicit LM Studio model ID on the Mac (auto-loaded via /api/v1/models/load if needed). */
  localModel?: string
  /** Optional per-call timeout override (ms) for slower local/Gemini jobs. */
  timeoutMs?: number
  /** Optional Anthropic model override (defaults to `CLAUDE_STUDY_MODEL` when `LLM_ANTHROPIC_MODEL` is unset). */
  anthropicModel?: string
  /** Optional Gemini thinking depth for Gemini 4 Neon (defaults to 'LOW' for fast interactive latency). */
  geminiThinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH'
  /** Optional reasoning effort for local LM Studio reasoning models (e.g. qwen3.8-27b). */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
  /** Optional German operation label carried onto `aiUsage`. */
  operation?: string
}

export interface LlmChatResponse {
  text: string
  provider: LlmProviderName
  providerLabel: string
  model: string
  usage?: {
    inputTokens?: number
    outputTokens?: number
  }
  aiUsage: AiUsageSummary
}

export interface LlmStructuredRequest {
  system: string
  userMessage: string
  /** Short identifier used for LM Studio `json_schema.name`. */
  schemaName: string
  /** JSON Schema object with `additionalProperties: false` on every object (Claude 5.x + Gemini + LM Studio). */
  schema: Record<string, unknown>
  maxTokens?: number
  provider?: LlmProviderChoice
  localModel?: string
  anthropicModel?: string
  geminiThinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH'
  timeoutMs?: number
  operation?: string
}

export interface LlmStructuredResponse<T> {
  data: T
  provider: LlmProviderName
  providerLabel: string
  model: string
  usage: {
    inputTokens: number
    outputTokens: number
  }
  aiUsage: AiUsageSummary
}

const DEFAULT_MAX_TOKENS = 4096
const DEFAULT_TEMPERATURE = 0.35
const LOCAL_PROBE_TIMEOUT_MS = 3500
const LOCAL_LOAD_TIMEOUT_MS = 60_000
/** Extra timeout headroom when LM Studio JIT-loads an unloaded model on demand. */
const LOCAL_JIT_LOAD_BUFFER_MS = 45_000
/** Default idle TTL (seconds) for JIT-loaded models so RAM is freed automatically after 5 min. */
const DEFAULT_LOCAL_TTL_SECONDS = 300
// Interactive local calls fail over to Cloud before nginx's proxy_read_timeout
// can turn a stalled local GPU into a 504; batch/SSE callers pass a larger timeoutMs.
const LOCAL_CHAT_TIMEOUT_MS = 55_000
const GEMINI_TIMEOUT_MS = 90_000
export const DEFAULT_GEMINI_MODEL = 'gemini-4-neon'

function resolveLocalTtlSeconds(): number | undefined {
  const raw = process.env.LLM_LOCAL_TTL_SECONDS?.trim()
  if (!raw) return DEFAULT_LOCAL_TTL_SECONDS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return Math.round(parsed)
}

/** Remove `<think>…</think>` reasoning blocks emitted by local reasoning models. */
function stripReasoningBlocks(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '').trim()
}

function getGeminiModel(): string {
  return process.env.LLM_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL
}

function geminiLabel(model: string): string {
  return model.toLowerCase().includes('neon') ? 'Gemini Neon' : 'Gemini'
}

/** Resolve the configured local base URL (never leaks to clients). */
function getLocalBaseUrl(): string | null {
  const configured = process.env.LLM_LOCAL_BASE_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')
  // In local development, auto-probe LM Studio's default localhost endpoint
  // so local study features work out of the box when LM Studio is running.
  if (process.env.NODE_ENV === 'development') return 'http://127.0.0.1:1234/v1'
  return null
}

function getLocalAuthHeaders(): Record<string, string> {
  const token = process.env.LLM_LOCAL_API_KEY?.trim() || process.env.LM_API_TOKEN?.trim()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/** True if at least one LLM backend (LM Studio, Anthropic, or Gemini) is configured. */
export function hasAnyLlmConfigured(): boolean {
  return Boolean(
    getLocalBaseUrl() ||
      process.env.ANTHROPIC_API_KEY?.trim() ||
      process.env.GEMINI_API_KEY?.trim(),
  )
}

/** Extract JSON defensively from raw text (handles accidental ```json fences or surrounding text). */
function parseJsonPayload<T>(raw: string): T | null {
  const cleaned = stripReasoningBlocks(raw)
  if (!cleaned) return null
  try {
    return JSON.parse(cleaned) as T
  } catch {
    const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/i.exec(cleaned)
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim()) as T
      } catch {
        /* continue */
      }
    }
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T
      } catch {
        return null
      }
    }
    return null
  }
}

/** Extract a concise German-safe error message from a failed Gemini REST response. */
async function readGeminiError(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { error?: { message?: unknown } }
    const detail = typeof json?.error?.message === 'string'
      ? json.error.message.replace(/\s+/g, ' ').trim()
      : ''
    if (detail) {
      const clipped = detail.length > 140 ? `${detail.slice(0, 137)}…` : detail
      return `Gemini antwortete mit HTTP ${res.status} (${clipped}).`
    }
  } catch {
    /* ignore body parse failure */
  }
  return `Gemini antwortete mit HTTP ${res.status}.`
}

/** Derive the LM Studio server root URL (without `/v1`) for `/api/v0/models` & `/api/v1/models/load`. */
function getLocalRootUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1\/?$/i, '').replace(/\/+$/, '')
}

function isEmbeddingModel(id: string, type?: string): boolean {
  if (type && /embed/i.test(type)) return true
  return /embed|bge|nomic|e5-/i.test(id)
}

interface LocalProbeResult {
  reachable: boolean
  models: LocalModelInfo[]
  activeModel: string | null
  error: string | null
}

/**
 * Probe the remote LM Studio server (e.g. Mac reachable from netcup VPS over
 * Tailscale) for ALL downloaded chat/LLM models, distinguishing currently
 * loaded models from on-demand downloadable/loadable ones.
 *
 * Probes LM Studio's REST API (`/api/v0/models` → `/api/v1/models`) first so
 * unloaded models are visible and loadable on demand, falling back to
 * OpenAI-compatible `/v1/models`.
 */
async function probeLocalModels(baseUrl: string): Promise<LocalProbeResult> {
  const rootUrl = getLocalRootUrl(baseUrl)
  const headers = getLocalAuthHeaders()
  const configuredModel = process.env.LLM_LOCAL_MODEL?.trim() || null

  const fetchJson = async (url: string): Promise<{ status: number; json: unknown } | null> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), LOCAL_PROBE_TIMEOUT_MS)
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal })
      if (res.status === 401 || res.status === 403) {
        return { status: res.status, json: null }
      }
      if (!res.ok) return { status: res.status, json: null }
      const json = await res.json().catch(() => null)
      return { status: res.status, json }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  const finalize = (rawList: LocalModelInfo[]): LocalProbeResult => {
    const dedup = new Map<string, LocalModelInfo>()
    for (const item of rawList) {
      if (!item.id) continue
      const existing = dedup.get(item.id)
      // Prefer 'loaded' entry if a model appears twice
      if (!existing || (existing.state !== 'loaded' && item.state === 'loaded')) {
        dedup.set(item.id, item)
      }
    }
    const models = [...dedup.values()].sort((a, b) => {
      if (a.state === 'loaded' && b.state !== 'loaded') return -1
      if (b.state === 'loaded' && a.state !== 'loaded') return 1
      if (configuredModel && a.id === configuredModel) return -1
      if (configuredModel && b.id === configuredModel) return 1
      return a.id.localeCompare(b.id)
    })
    const loaded = models.find(m => m.state === 'loaded')
    const preferred = configuredModel ? models.find(m => m.id === configuredModel) : undefined
    const activeModel = loaded?.id ?? preferred?.id ?? models[0]?.id ?? configuredModel
    return { reachable: true, models, activeModel, error: null }
  }

  // 1. LM Studio v1 REST API (`GET /api/v1/models`) — preferred because it includes exact `loaded_instances[].id` for unloading
  const v1Api = await fetchJson(`${rootUrl}/api/v1/models`)
  if (v1Api === null) {
    return { reachable: false, models: [], activeModel: null, error: 'Offline / nicht erreichbar' }
  }
  if (v1Api.status === 401 || v1Api.status === 403) {
    return { reachable: false, models: [], activeModel: null, error: 'Auth-Fehler (LM_API_TOKEN prüfen)' }
  }
  if (v1Api.status === 200 && v1Api.json && typeof v1Api.json === 'object') {
    const body = v1Api.json as { models?: unknown[]; data?: unknown[] }
    const list = Array.isArray(body.models) ? body.models : Array.isArray(body.data) ? body.data : null
    if (list) {
      const parsed: LocalModelInfo[] = []
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue
        const rec = entry as Record<string, unknown>
        const id =
          (typeof rec.key === 'string' && rec.key.trim()) ||
          (typeof rec.id === 'string' && rec.id.trim()) ||
          ''
        const type = typeof rec.type === 'string' ? rec.type : undefined
        if (!id || isEmbeddingModel(id, type)) continue
        const loadedInstances = Array.isArray(rec.loaded_instances) ? rec.loaded_instances : null
        const instanceIds = loadedInstances
          ? loadedInstances
              .map(inst => {
                if (typeof inst === 'string') return inst.trim()
                if (inst && typeof inst === 'object') {
                  const obj = inst as Record<string, unknown>
                  if (typeof obj.id === 'string') return obj.id.trim()
                  if (typeof obj.instance_id === 'string') return obj.instance_id.trim()
                }
                return ''
              })
              .filter(Boolean)
          : undefined
        const state =
          rec.state === 'loaded' || (loadedInstances && loadedInstances.length > 0)
            ? 'loaded'
            : rec.state === 'not-loaded' || (loadedInstances && loadedInstances.length === 0)
              ? 'not-loaded'
              : 'unknown'
        parsed.push({
          id,
          state,
          ...(instanceIds && instanceIds.length > 0 ? { instanceIds } : {}),
          quantization:
            typeof rec.quantization === 'string'
              ? rec.quantization
              : typeof (rec.quantization as { name?: unknown } | undefined)?.name === 'string'
                ? String((rec.quantization as { name: string }).name)
                : undefined,
          maxContextLength: typeof rec.max_context_length === 'number' ? rec.max_context_length : undefined,
        })
      }
      return finalize(parsed)
    }
  }

  // 2. LM Studio v0 REST API (`GET /api/v0/models`)
  const v0 = await fetchJson(`${rootUrl}/api/v0/models`)
  if (v0 && (v0.status === 401 || v0.status === 403)) {
    return { reachable: false, models: [], activeModel: null, error: 'Auth-Fehler (LM_API_TOKEN prüfen)' }
  }
  if (v0 && v0.status === 200 && v0.json && typeof v0.json === 'object') {
    const data = (v0.json as { data?: unknown[] }).data
    if (Array.isArray(data)) {
      const parsed: LocalModelInfo[] = []
      for (const entry of data) {
        if (!entry || typeof entry !== 'object') continue
        const rec = entry as Record<string, unknown>
        const id = typeof rec.id === 'string' ? rec.id.trim() : ''
        const type = typeof rec.type === 'string' ? rec.type : undefined
        if (!id || isEmbeddingModel(id, type)) continue
        const state =
          rec.state === 'loaded' ? 'loaded'
          : rec.state === 'not-loaded' ? 'not-loaded'
          : 'unknown'
        parsed.push({
          id,
          state,
          quantization: typeof rec.quantization === 'string' ? rec.quantization : undefined,
          maxContextLength: typeof rec.max_context_length === 'number' ? rec.max_context_length : undefined,
        })
      }
      return finalize(parsed)
    }
  }

  // 3. Fallback: OpenAI-compatible `GET /v1/models`
  const oai = await fetchJson(`${baseUrl}/models`)
  if (!oai) {
    return { reachable: false, models: [], activeModel: null, error: 'Offline / nicht erreichbar' }
  }
  if (oai.status === 401 || oai.status === 403) {
    return { reachable: false, models: [], activeModel: null, error: 'Auth-Fehler (LM_API_TOKEN prüfen)' }
  }
  if (oai.status !== 200 || !oai.json || typeof oai.json !== 'object') {
    return { reachable: false, models: [], activeModel: null, error: `HTTP ${oai.status}` }
  }
  const data = (oai.json as { data?: { id?: string }[] }).data ?? []
  const parsed: LocalModelInfo[] = data
    .map(m => (typeof m?.id === 'string' ? m.id.trim() : ''))
    .filter(id => Boolean(id) && !isEmbeddingModel(id))
    .map(id => ({ id, state: 'unknown' as const }))
  return finalize(parsed)
}

/**
 * Load a specific model in LM Studio on the Mac via `POST /api/v1/models/load`
 * (or rely on LM Studio's JIT loading if the server does not expose the v1 load
 * endpoint). Safe to call even if the model is already loaded (no-op).
 */
export async function loadLocalModel(
  modelId: string,
): Promise<{ ok: true; model: string; alreadyLoaded?: boolean; loadTimeSeconds?: number; jitFallback?: boolean } | { ok: false; error: string }> {
  const baseUrl = getLocalBaseUrl()
  if (!baseUrl) {
    return { ok: false, error: 'LM Studio (LLM_LOCAL_BASE_URL) ist nicht konfiguriert.' }
  }
  const cleanModel = parseLocalModel(modelId)
  if (!cleanModel) {
    return { ok: false, error: 'Kein gültiger Modellname angegeben.' }
  }

  const probe = await probeLocalModels(baseUrl)
  if (!probe.reachable) {
    return { ok: false, error: probe.error || 'LM Studio auf dem Mac ist derzeit nicht erreichbar.' }
  }

  const match = probe.models.find(m => m.id === cleanModel)
  if (match?.state === 'loaded') {
    return { ok: true, model: cleanModel, alreadyLoaded: true }
  }

  const rootUrl = getLocalRootUrl(baseUrl)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOCAL_LOAD_TIMEOUT_MS)
  try {
    const payload: Record<string, unknown> = { model: cleanModel }
    const ctxRaw = Number(process.env.LLM_LOCAL_CONTEXT_LENGTH)
    if (Number.isFinite(ctxRaw) && ctxRaw >= 2048) {
      payload.context_length = Math.round(ctxRaw)
    }

    const res = await fetch(`${rootUrl}/api/v1/models/load`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLocalAuthHeaders(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    if (res.status === 404 || res.status === 405) {
      // Older LM Studio server without /api/v1/models/load — JIT loading on /v1/chat/completions handles it.
      return { ok: true, model: cleanModel, jitFallback: true }
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: 'LM Studio Auth-Fehler (LM_API_TOKEN prüfen).' }
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160)
      return {
        ok: false,
        error: detail
          ? `LM Studio konnte Modell nicht laden (HTTP ${res.status}: ${detail}).`
          : `LM Studio konnte Modell nicht laden (HTTP ${res.status}).`,
      }
    }

    const json = (await res.json().catch(() => ({}))) as { load_time_seconds?: unknown }
    const loadTimeSeconds = typeof json.load_time_seconds === 'number' ? json.load_time_seconds : undefined
    return { ok: true, model: cleanModel, loadTimeSeconds }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      error: isAbort
        ? 'Zeitüberschreitung beim Laden des Modells in LM Studio (> 60 s).'
        : 'Verbindung zu LM Studio beim Laden des Modells fehlgeschlagen.',
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Explicitly unload a loaded model instance in LM Studio on the Mac via
 * `POST /api/v1/models/unload` so RAM is freed immediately on demand.
 */
export async function unloadLocalModel(
  modelId: string,
): Promise<{ ok: true; model: string; alreadyUnloaded?: boolean; unloadedCount: number } | { ok: false; error: string }> {
  const baseUrl = getLocalBaseUrl()
  if (!baseUrl) {
    return { ok: false, error: 'LM Studio (LLM_LOCAL_BASE_URL) ist nicht konfiguriert.' }
  }
  const cleanModel = parseLocalModel(modelId)
  if (!cleanModel) {
    return { ok: false, error: 'Kein gültiger Modellname angegeben.' }
  }

  const probe = await probeLocalModels(baseUrl)
  if (!probe.reachable) {
    return { ok: false, error: probe.error || 'LM Studio auf dem Mac ist derzeit nicht erreichbar.' }
  }

  const match = probe.models.find(m => m.id === cleanModel)
  if (match?.state === 'not-loaded') {
    return { ok: true, model: cleanModel, alreadyUnloaded: true, unloadedCount: 0 }
  }

  const instanceIds = match?.instanceIds && match.instanceIds.length > 0
    ? match.instanceIds
    : [cleanModel]

  const rootUrl = getLocalRootUrl(baseUrl)
  let unloadedCount = 0

  for (const instanceId of instanceIds) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const res = await fetch(`${rootUrl}/api/v1/models/unload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getLocalAuthHeaders(),
        },
        body: JSON.stringify({ instance_id: instanceId }),
        signal: controller.signal,
      })

      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'LM Studio Auth-Fehler (LM_API_TOKEN prüfen).' }
      }
      if (res.status === 404 || res.status === 405) {
        return { ok: false, error: 'LM Studio unterstützt /api/v1/models/unload auf diesem Server nicht (bitte LM Studio 0.4+ prüfen).' }
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160)
        return {
          ok: false,
          error: detail
            ? `LM Studio konnte Modell nicht entladen (HTTP ${res.status}: ${detail}).`
            : `LM Studio konnte Modell nicht entladen (HTTP ${res.status}).`,
        }
      }
      unloadedCount += 1
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError'
      return {
        ok: false,
        error: isAbort
          ? 'Zeitüberschreitung beim Entladen des Modells in LM Studio.'
          : 'Verbindung zu LM Studio beim Entladen fehlgeschlagen.',
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return { ok: true, model: cleanModel, unloadedCount }
}

/**
 * Pick the target LM Studio model (explicit user choice → LLM_LOCAL_MODEL →
 * already-loaded model → first available model) WITHOUT calling persistent
 * `/api/v1/models/load`. Instead, `/v1/chat/completions` triggers LM Studio's
 * JIT loading with an idle `ttl` (default 5 min), keeping Auto-Evict active so
 * other apps like `jafinorg` can seamlessly claim the Mac's 36 GB RAM.
 */
async function resolveLocalTargetModel(
  baseUrl: string,
  requestedModel?: string,
): Promise<{ model: string; wasLoaded: boolean }> {
  const probe = await probeLocalModels(baseUrl)
  if (!probe.reachable) {
    throw new Error(
      probe.error && probe.error !== 'Offline / nicht erreichbar'
        ? `LM Studio (Mac): ${probe.error}`
        : 'LM Studio auf dem Mac ist derzeit nicht erreichbar (Mac schläft oder LM Studio Server gestoppt).',
    )
  }

  const explicit = parseLocalModel(requestedModel)
  const target = explicit || probe.activeModel
  if (!target) {
    throw new Error('LM Studio auf dem Mac hat kein passendes LLM-Modell verfügbar.')
  }

  const info = probe.models.find(m => m.id === target)
  return { model: target, wasLoaded: info?.state === 'loaded' }
}

function estimatePromptChars(system: string, messages: LlmMessage[]): number {
  return system.length + messages.reduce((sum, m) => sum + m.content.length, 0)
}

async function callLocal(req: LlmChatRequest): Promise<LlmChatResponse> {
  const baseUrl = getLocalBaseUrl()
  if (!baseUrl) throw new Error('LM Studio (Mac/Tailscale) ist nicht konfiguriert.')

  const { model, wasLoaded } = await resolveLocalTargetModel(baseUrl, req.localModel)
  const ttl = resolveLocalTtlSeconds()
  const baseTimeout = req.timeoutMs ?? LOCAL_CHAT_TIMEOUT_MS
  const effectiveTimeout = wasLoaded ? baseTimeout : baseTimeout + LOCAL_JIT_LOAD_BUFFER_MS

  const payload: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: req.system },
      ...req.messages,
    ],
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    temperature: req.temperature ?? DEFAULT_TEMPERATURE,
    // Default to 'none' on local thinking models (e.g. qwen/qwen3.8-27b):
    // even 'low' burns ~1,000 reasoning_tokens (~60s) before emitting the
    // first answer token, which triggers nginx 504 on interactive /brain
    // and /api/ask calls. Override via LLM_LOCAL_REASONING_EFFORT if desired.
    reasoning_effort:
      req.reasoningEffort ??
      ((process.env.LLM_LOCAL_REASONING_EFFORT?.trim() as 'none' | 'low' | 'medium' | 'high') || 'none'),
  }
  if (ttl !== undefined) {
    // JIT idle TTL (seconds): LM Studio auto-evicts when idle or when another app requests another model.
    payload.ttl = ttl
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), effectiveTimeout)
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLocalAuthHeaders(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    if (!res.ok) {
      throw new Error(`Lokales LLM antwortete mit HTTP ${res.status}.`)
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string; reasoning_content?: string }; finish_reason?: string }[]
      model?: string
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const choice = json.choices?.[0]
    const rawText = choice?.message?.content ?? ''
    const text = stripReasoningBlocks(rawText)
    if (!text) {
      if (choice?.finish_reason === 'length' && choice?.message?.reasoning_content) {
        throw new Error('Lokales LLM hat sein Token-Budget komplett im Reasoning verbraucht (maxTokens erhöhen oder Prompt kürzen).')
      }
      throw new Error('Lokales LLM lieferte eine leere Antwort.')
    }

    const resolvedModel = json.model || model
    const aiUsage = buildAiUsageSummary({
      operation: req.operation,
      provider: 'local',
      providerLabel: 'LM Studio',
      model: resolvedModel,
      inputTokens: json.usage?.prompt_tokens,
      outputTokens: json.usage?.completion_tokens,
      fallbackInputChars: estimatePromptChars(req.system, req.messages),
      fallbackOutputChars: text.length,
    })

    return {
      text,
      provider: 'local',
      providerLabel: 'LM Studio',
      model: resolvedModel,
      usage: {
        inputTokens: aiUsage.inputTokens,
        outputTokens: aiUsage.outputTokens,
      },
      aiUsage,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function callAnthropic(req: LlmChatRequest): Promise<LlmChatResponse> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('Anthropic API-Key nicht konfiguriert.')
  }
  const model = process.env.LLM_ANTHROPIC_MODEL?.trim() || req.anthropicModel || CLAUDE_STUDY_MODEL
  try {
    // Deliberately omit `temperature`: Claude 5.x models reject `temperature`
    // with HTTP 400 ("`temperature` is deprecated for this model.").
    const response = await anthropic.messages.create({
      model,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      system: req.system,
      messages: req.messages.map(m => ({ role: m.role, content: m.content })),
    })
    const text = response.content
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim()
    if (!text) throw new Error('Anthropic lieferte eine leere Antwort.')

    const aiUsage = buildAiUsageSummary({
      operation: req.operation,
      provider: 'anthropic',
      providerLabel: 'Claude',
      model,
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
      fallbackInputChars: estimatePromptChars(req.system, req.messages),
      fallbackOutputChars: text.length,
    })

    return {
      text,
      provider: 'anthropic',
      providerLabel: 'Claude',
      model,
      usage: {
        inputTokens: aiUsage.inputTokens,
        outputTokens: aiUsage.outputTokens,
      },
      aiUsage,
    }
  } catch (err) {
    console.error('[llm/anthropic] failed:', err)
    throw new Error(describeAiError(err))
  }
}

interface GeminiResponseJson {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] }
    finishReason?: string
  }[]
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    thoughtsTokenCount?: number
  }
}

async function callGemini(req: LlmChatRequest): Promise<LlmChatResponse> {
  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) throw new Error('Gemini API-Key (GEMINI_API_KEY) nicht konfiguriert.')

  const model = getGeminiModel()
  const label = geminiLabel(model)
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? GEMINI_TIMEOUT_MS)

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    temperature: req.temperature ?? DEFAULT_TEMPERATURE,
  }
  if (model.toLowerCase().includes('neon')) {
    generationConfig.thinkingConfig = {
      thinkingLevel: req.geminiThinkingLevel ?? 'LOW',
    }
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: req.messages.map(m => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
        generationConfig,
      }),
      signal: controller.signal,
    })

    if (!res.ok) {
      throw new Error(await readGeminiError(res))
    }

    const json = (await res.json()) as GeminiResponseJson
    const parts = json.candidates?.[0]?.content?.parts ?? []
    // Gemini 4 Neon may emit thought parts with `thought: true` — exclude them from the answer.
    const text = parts
      .filter(p => !p.thought && typeof p.text === 'string')
      .map(p => p.text ?? '')
      .join('')
      .trim()
    if (!text) throw new Error(`${label} lieferte eine leere Antwort.`)

    // Gemini 4 Neon bills reasoning/thinking tokens at the output token rate.
    const outputTokens =
      typeof json.usageMetadata?.candidatesTokenCount === 'number'
        ? json.usageMetadata.candidatesTokenCount + (json.usageMetadata?.thoughtsTokenCount ?? 0)
        : undefined

    const aiUsage = buildAiUsageSummary({
      operation: req.operation,
      provider: 'gemini',
      providerLabel: label,
      model,
      inputTokens: json.usageMetadata?.promptTokenCount,
      outputTokens,
      fallbackInputChars: estimatePromptChars(req.system, req.messages),
      fallbackOutputChars: text.length,
    })

    return {
      text,
      provider: 'gemini',
      providerLabel: label,
      model,
      usage: {
        inputTokens: aiUsage.inputTokens,
        outputTokens: aiUsage.outputTokens,
      },
      aiUsage,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function callLocalStructured<T>(req: LlmStructuredRequest): Promise<LlmStructuredResponse<T>> {
  const baseUrl = getLocalBaseUrl()
  if (!baseUrl) throw new Error('LM Studio (Mac/Tailscale) ist nicht konfiguriert.')

  const { model, wasLoaded } = await resolveLocalTargetModel(baseUrl, req.localModel)
  const ttl = resolveLocalTtlSeconds()
  const baseTimeout = req.timeoutMs ?? LOCAL_CHAT_TIMEOUT_MS
  const effectiveTimeout = wasLoaded ? baseTimeout : baseTimeout + LOCAL_JIT_LOAD_BUFFER_MS

  // Mirror jafinorg's LocalLlmClient (`json_schema_modus = "prompt"`):
  // embedding the JSON schema in the system prompt is ~5x faster on Gemma 4
  // and avoids grammar-sampler lockups on Qwen/thinking models in LM Studio.
  // Opt into strict response_format via `LLM_LOCAL_JSON_MODE=schema` if desired.
  const useStrictSchema = process.env.LLM_LOCAL_JSON_MODE?.trim().toLowerCase() === 'schema'
  const effectiveSystem = useStrictSchema
    ? req.system
    : `${req.system}\n\nAntworte ausschließlich mit einem einzelnen validen JSON-Objekt ohne Erklärtext und ohne Markdown-Code-Zäune, das exakt diesem JSON-Schema entspricht:\n${JSON.stringify(req.schema)}`

  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: effectiveSystem },
      { role: 'user', content: req.userMessage },
    ],
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    temperature: 0.1,
    reasoning_effort:
      ((process.env.LLM_LOCAL_REASONING_EFFORT?.trim() as 'none' | 'low' | 'medium' | 'high') || 'none'),
  }
  if (ttl !== undefined) {
    body.ttl = ttl
  }
  if (useStrictSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: req.schemaName,
        strict: true,
        schema: req.schema,
      },
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), effectiveTimeout)
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLocalAuthHeaders(),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!res.ok) {
      throw new Error(`Lokales LLM antwortete mit HTTP ${res.status}.`)
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[]
      model?: string
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const choice = json.choices?.[0]
    if (choice?.finish_reason === 'length') {
      throw new Error('KI-Antwort wurde abgeschnitten (max_tokens erreicht) — bitte erneut versuchen.')
    }
    const rawText = choice?.message?.content ?? ''
    const data = parseJsonPayload<T>(rawText)
    if (!data) {
      throw new Error('LM Studio lieferte kein gültiges strukturiertes JSON.')
    }

    const resolvedModel = json.model || model
    const aiUsage = buildAiUsageSummary({
      operation: req.operation,
      provider: 'local',
      providerLabel: 'LM Studio',
      model: resolvedModel,
      inputTokens: json.usage?.prompt_tokens,
      outputTokens: json.usage?.completion_tokens,
      fallbackInputChars: req.system.length + req.userMessage.length,
      fallbackOutputChars: rawText.length,
    })

    return {
      data,
      provider: 'local',
      providerLabel: 'LM Studio',
      model: resolvedModel,
      usage: {
        inputTokens: aiUsage.inputTokens,
        outputTokens: aiUsage.outputTokens,
      },
      aiUsage,
    }
  } finally {
    clearTimeout(timer)
  }
}

async function callAnthropicStructured<T>(req: LlmStructuredRequest): Promise<LlmStructuredResponse<T>> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('Anthropic API-Key nicht konfiguriert.')
  }
  const model = req.anthropicModel || process.env.LLM_ANTHROPIC_MODEL?.trim() || CLAUDE_STUDY_MODEL
  try {
    const response = await anthropic.messages.create({
      model,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      system: req.system,
      output_config: {
        format: {
          type: 'json_schema',
          schema: req.schema,
        },
      },
      messages: [{ role: 'user', content: req.userMessage }],
    })

    if (response.stop_reason === 'max_tokens') {
      throw new Error('KI-Antwort wurde abgeschnitten (max_tokens erreicht) — bitte erneut versuchen.')
    }
    const data = parseStructuredOutput<T>(response)
    if (!data) {
      throw new Error('KI-Anfrage fehlgeschlagen (unerwartete Antwort).')
    }

    const aiUsage = buildAiUsageSummary({
      operation: req.operation,
      provider: 'anthropic',
      providerLabel: 'Claude',
      model,
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
      fallbackInputChars: req.system.length + req.userMessage.length,
    })

    return {
      data,
      provider: 'anthropic',
      providerLabel: 'Claude',
      model,
      usage: {
        inputTokens: aiUsage.inputTokens,
        outputTokens: aiUsage.outputTokens,
      },
      aiUsage,
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('KI-Antwort wurde abgeschnitten')) throw err
    if (err instanceof Error && err.message.startsWith('KI-Anfrage fehlgeschlagen')) throw err
    console.error('[llm/anthropic-structured] failed:', err)
    throw new Error(describeAiError(err))
  }
}

async function callGeminiStructured<T>(req: LlmStructuredRequest): Promise<LlmStructuredResponse<T>> {
  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) throw new Error('Gemini API-Key (GEMINI_API_KEY) nicht konfiguriert.')

  const model = getGeminiModel()
  const label = geminiLabel(model)
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? GEMINI_TIMEOUT_MS)

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    temperature: 0.2,
    responseMimeType: 'application/json',
    responseJsonSchema: req.schema,
  }
  if (model.toLowerCase().includes('neon')) {
    generationConfig.thinkingConfig = {
      thinkingLevel: req.geminiThinkingLevel ?? 'LOW',
    }
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.userMessage }] }],
        generationConfig,
      }),
      signal: controller.signal,
    })

    if (!res.ok) {
      throw new Error(await readGeminiError(res))
    }

    const json = (await res.json()) as GeminiResponseJson
    const candidate = json.candidates?.[0]
    if (candidate?.finishReason === 'MAX_TOKENS') {
      throw new Error('KI-Antwort wurde abgeschnitten (max_tokens erreicht) — bitte erneut versuchen.')
    }
    const parts = candidate?.content?.parts ?? []
    const rawText = parts
      .filter(p => !p.thought && typeof p.text === 'string')
      .map(p => p.text ?? '')
      .join('')
      .trim()
    const data = parseJsonPayload<T>(rawText)
    if (!data) {
      throw new Error(`${label} lieferte kein gültiges strukturiertes JSON.`)
    }

    const outputTokens =
      typeof json.usageMetadata?.candidatesTokenCount === 'number'
        ? json.usageMetadata.candidatesTokenCount + (json.usageMetadata?.thoughtsTokenCount ?? 0)
        : undefined

    const aiUsage = buildAiUsageSummary({
      operation: req.operation,
      provider: 'gemini',
      providerLabel: label,
      model,
      inputTokens: json.usageMetadata?.promptTokenCount,
      outputTokens,
      fallbackInputChars: req.system.length + req.userMessage.length,
      fallbackOutputChars: rawText.length,
    })

    return {
      data,
      provider: 'gemini',
      providerLabel: label,
      model,
      usage: {
        inputTokens: aiUsage.inputTokens,
        outputTokens: aiUsage.outputTokens,
      },
      aiUsage,
    }
  } finally {
    clearTimeout(timer)
  }
}

function resolveProviderOrder(requested?: LlmProviderChoice): LlmProviderName[] {
  const explicit = parseProviderChoice(requested)
  if (explicit === 'local') return ['local']
  if (explicit === 'anthropic') return ['anthropic']
  if (explicit === 'gemini') return ['gemini']

  const pref = (process.env.LLM_PROVIDER ?? 'auto').trim().toLowerCase()
  if (pref === 'local') return ['local']
  if (pref === 'anthropic') return ['anthropic']
  if (pref === 'gemini') return ['gemini']

  // Default "auto": prefer local LM Studio if configured (or in dev),
  // then fall back cleanly to configured cloud providers.
  const order: LlmProviderName[] = []
  if (getLocalBaseUrl()) order.push('local')
  if (process.env.ANTHROPIC_API_KEY) order.push('anthropic')
  if (process.env.GEMINI_API_KEY) order.push('gemini')
  return order
}

/**
 * Execute a chat completion across either the explicitly chosen provider or the
 * configured auto-failover chain (local LM Studio → Anthropic → Gemini 4 Neon).
 */
export async function generateLlmReply(req: LlmChatRequest): Promise<LlmChatResponse> {
  const order = resolveProviderOrder(req.provider)
  if (order.length === 0) {
    throw new Error('Kein KI-Anbieter konfiguriert (LM Studio, Claude oder Gemini Neon).')
  }

  const errors: string[] = []
  for (const provider of order) {
    try {
      if (provider === 'local') return await callLocal(req)
      if (provider === 'anthropic') return await callAnthropic(req)
      if (provider === 'gemini') return await callGemini(req)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unbekannter Fehler'
      console.warn(`[llm] provider "${provider}" failed: ${msg}`)
      errors.push(order.length === 1 ? msg : `${provider}: ${msg}`)
    }
  }

  throw new Error(
    errors.length === 1
      ? errors[0]
      : `Kein KI-Anbieter konnte antworten (${errors.join(' · ')}).`,
  )
}

/**
 * Execute a schema-constrained structured JSON completion across LM Studio,
 * Claude 5.x (`output_config.format`), or Gemini 4 Neon (`responseJsonSchema`).
 */
export async function generateStructuredLlmReply<T>(
  req: LlmStructuredRequest,
): Promise<LlmStructuredResponse<T>> {
  const order = resolveProviderOrder(req.provider)
  if (order.length === 0) {
    throw new Error('Kein KI-Anbieter konfiguriert (LM Studio, Claude oder Gemini Neon).')
  }

  const errors: string[] = []
  for (const provider of order) {
    try {
      if (provider === 'local') return await callLocalStructured<T>(req)
      if (provider === 'anthropic') return await callAnthropicStructured<T>(req)
      if (provider === 'gemini') return await callGeminiStructured<T>(req)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unbekannter Fehler'
      console.warn(`[llm/structured] provider "${provider}" failed: ${msg}`)
      errors.push(order.length === 1 ? msg : `${provider}: ${msg}`)
    }
  }

  throw new Error(
    errors.length === 1
      ? errors[0]
      : `Kein KI-Anbieter konnte antworten (${errors.join(' · ')}).`,
  )
}

export interface LlmStatusReport {
  preference: string
  order: LlmProviderName[]
  local: {
    configured: boolean
    reachable: boolean
    activeModel: string | null
    models: LocalModelInfo[]
    error?: string | null
  }
  anthropic: {
    configured: boolean
    model: string
  }
  gemini: {
    configured: boolean
    model: string
  }
  workerTokenConfigured: boolean
}

/**
 * Non-sensitive health/configuration summary for `/admin`, `/brain`, and the
 * inline `LlmProviderPicker`. Never exposes API keys, tokens, or private
 * Tailscale/LAN hostnames.
 */
export async function getLlmStatus(): Promise<LlmStatusReport> {
  const localBase = getLocalBaseUrl()
  const localProbe = localBase ? await probeLocalModels(localBase) : null

  return {
    preference: (process.env.LLM_PROVIDER ?? 'auto').trim().toLowerCase(),
    order: resolveProviderOrder(),
    local: {
      configured: Boolean(localBase),
      reachable: Boolean(localProbe?.reachable),
      activeModel: localProbe?.activeModel ?? null,
      models: localProbe?.models ?? [],
      error: localProbe?.error ?? null,
    },
    anthropic: {
      configured: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
      model: process.env.LLM_ANTHROPIC_MODEL?.trim() || CLAUDE_STUDY_MODEL,
    },
    gemini: {
      configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      model: getGeminiModel(),
    },
    workerTokenConfigured: Boolean(process.env.WORKER_API_TOKEN?.trim()),
  }
}
