import { anthropic, CLAUDE_STUDY_MODEL, describeAiError, parseStructuredOutput } from '@/lib/anthropic'
import {
  buildAiUsageSummary,
  parseProviderChoice,
  type AiUsageSummary,
  type LlmProviderChoice,
  type LlmProviderName,
} from '@/lib/aiUsage'

export type { LlmProviderName, LlmProviderChoice, AiUsageSummary }
export { parseProviderChoice }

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
const LOCAL_PROBE_TIMEOUT_MS = 2000
// Interactive local calls fail over to Cloud before nginx's proxy_read_timeout
// can turn a stalled local GPU into a 504; batch/SSE callers pass a larger timeoutMs.
const LOCAL_CHAT_TIMEOUT_MS = 55_000
const GEMINI_TIMEOUT_MS = 90_000
export const DEFAULT_GEMINI_MODEL = 'gemini-4-neon'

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

/**
 * Probe the local LM Studio endpoint quickly to verify reachability and pick
 * an already-loaded chat model without triggering model swaps on 36 GB RAM.
 */
async function resolveLocalModel(baseUrl: string): Promise<string | null> {
  const configuredModel = process.env.LLM_LOCAL_MODEL?.trim()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOCAL_PROBE_TIMEOUT_MS)
  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: getLocalAuthHeaders(),
      signal: controller.signal,
    })
    if (!res.ok) return null
    if (configuredModel) return configuredModel

    const json = (await res.json()) as { data?: { id?: string }[] }
    const ids = (json.data ?? [])
      .map(m => m.id?.trim() ?? '')
      .filter(Boolean)
    // Skip embedding-only models when auto-picking a chat model.
    const chatModel = ids.find(id => !/embed|bge|nomic|e5-/i.test(id))
    return chatModel ?? ids[0] ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function estimatePromptChars(system: string, messages: LlmMessage[]): number {
  return system.length + messages.reduce((sum, m) => sum + m.content.length, 0)
}

async function callLocal(req: LlmChatRequest): Promise<LlmChatResponse> {
  const baseUrl = getLocalBaseUrl()
  if (!baseUrl) throw new Error('LM Studio (Mac/Tailscale) ist nicht konfiguriert.')

  const model = await resolveLocalModel(baseUrl)
  if (!model) {
    throw new Error('LM Studio auf dem Mac ist derzeit nicht erreichbar oder hat kein Modell geladen.')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? LOCAL_CHAT_TIMEOUT_MS)
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLocalAuthHeaders(),
      },
      body: JSON.stringify({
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
      }),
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

  const model = await resolveLocalModel(baseUrl)
  if (!model) {
    throw new Error('LM Studio auf dem Mac ist derzeit nicht erreichbar oder hat kein Modell geladen.')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? LOCAL_CHAT_TIMEOUT_MS)
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getLocalAuthHeaders(),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.userMessage },
        ],
        max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        temperature: 0.2,
        reasoning_effort:
          ((process.env.LLM_LOCAL_REASONING_EFFORT?.trim() as 'none' | 'low' | 'medium' | 'high') || 'none'),
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: req.schemaName,
            strict: true,
            schema: req.schema,
          },
        },
      }),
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
  const activeLocalModel = localBase ? await resolveLocalModel(localBase) : null

  return {
    preference: (process.env.LLM_PROVIDER ?? 'auto').trim().toLowerCase(),
    order: resolveProviderOrder(),
    local: {
      configured: Boolean(localBase),
      reachable: Boolean(activeLocalModel),
      activeModel: activeLocalModel,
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
