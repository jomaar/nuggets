import { anthropic, CLAUDE_STUDY_MODEL, describeAiError } from '@/lib/anthropic'

/**
 * Provider-independent chat completion layer for ChatBrain × Nuggets.
 *
 * Supports three backends without requiring OpenAI:
 *   1. Local LM Studio (OpenAI-compatible API, e.g. http://127.0.0.1:1234/v1
 *      locally or over Tailscale HTTPS). Never switches between two large
 *      local models automatically (avoids 16 GB model thrashing on 36 GB RAM);
 *      uses `LLM_LOCAL_MODEL` when set or the currently loaded model reported
 *      by `GET /models`.
 *   2. Anthropic Claude (`ANTHROPIC_API_KEY`, default `CLAUDE_STUDY_MODEL` = Opus 5.6;
 *      override via `LLM_ANTHROPIC_MODEL`).
 *   3. Google Gemini (`GEMINI_API_KEY`, default `gemini-3.8-flash` via REST).
 *
 * Selection is controlled by `LLM_PROVIDER` (`auto` | `local` | `anthropic` |
 * `gemini`; default `auto`: local → anthropic → gemini). Offline resilience:
 * a short health/connect probe on the local endpoint falls through cleanly to
 * the first available cloud provider when the Mac is asleep or unreachable.
 */

export type LlmProviderName = 'local' | 'anthropic' | 'gemini'

export interface LlmMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface LlmChatRequest {
  system: string
  messages: LlmMessage[]
  maxTokens?: number
  temperature?: number
  /** Optional per-call timeout override (ms) for slower local batch jobs (e.g. Fäden-Weber). */
  timeoutMs?: number
  /** Optional Anthropic model override (defaults to `CLAUDE_STUDY_MODEL` when `LLM_ANTHROPIC_MODEL` is unset). */
  anthropicModel?: string
  /** Optional reasoning effort for local LM Studio reasoning models (e.g. qwen3.8-27b). */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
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
}

const DEFAULT_MAX_TOKENS = 4096
const DEFAULT_TEMPERATURE = 0.35
const LOCAL_PROBE_TIMEOUT_MS = 2000
// Interactive local calls fail over to Cloud before nginx's proxy_read_timeout
// can turn a stalled local GPU into a 504; batch workers pass a larger timeoutMs.
const LOCAL_CHAT_TIMEOUT_MS = 55_000
const GEMINI_TIMEOUT_MS = 45_000
const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash'

/** Remove `<think>…</think>` reasoning blocks emitted by local reasoning models. */
function stripReasoningBlocks(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '').trim()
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

async function callLocal(req: LlmChatRequest): Promise<LlmChatResponse> {
  const baseUrl = getLocalBaseUrl()
  if (!baseUrl) throw new Error('Lokales LLM nicht konfiguriert.')

  const model = await resolveLocalModel(baseUrl)
  if (!model) throw new Error('Lokales LLM (LM Studio) ist derzeit nicht erreichbar oder hat kein Modell geladen.')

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

    return {
      text,
      provider: 'local',
      providerLabel: 'LM Studio',
      model: json.model || model,
      usage: {
        inputTokens: json.usage?.prompt_tokens,
        outputTokens: json.usage?.completion_tokens,
      },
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
    // with HTTP 400 ("`temperature` is deprecated for this model."), matching
    // lib/concepts.ts, lib/insights.ts, and app/api/rework/route.ts.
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

    return {
      text,
      provider: 'anthropic',
      providerLabel: 'Claude',
      model,
      usage: {
        inputTokens: response.usage?.input_tokens,
        outputTokens: response.usage?.output_tokens,
      },
    }
  } catch (err) {
    console.error('[llm/anthropic] failed:', err)
    throw new Error(describeAiError(err))
  }
}

async function callGemini(req: LlmChatRequest): Promise<LlmChatResponse> {
  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) throw new Error('Gemini API-Key nicht konfiguriert.')

  const model = process.env.LLM_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? GEMINI_TIMEOUT_MS)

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
        generationConfig: {
          maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          temperature: req.temperature ?? DEFAULT_TEMPERATURE,
        },
      }),
      signal: controller.signal,
    })

    if (!res.ok) {
      throw new Error(`Gemini antwortete mit HTTP ${res.status}.`)
    }

    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[]
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
    }
    const text = (json.candidates?.[0]?.content?.parts ?? [])
      .map(p => p.text ?? '')
      .join('')
      .trim()
    if (!text) throw new Error('Gemini lieferte eine leere Antwort.')

    return {
      text,
      provider: 'gemini',
      providerLabel: 'Gemini',
      model,
      usage: {
        inputTokens: json.usageMetadata?.promptTokenCount,
        outputTokens: json.usageMetadata?.candidatesTokenCount,
      },
    }
  } finally {
    clearTimeout(timer)
  }
}

function resolveProviderOrder(): LlmProviderName[] {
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
 * Execute a chat completion across the configured provider chain with automatic
 * failover from an unreachable local endpoint to available cloud providers.
 */
export async function generateLlmReply(req: LlmChatRequest): Promise<LlmChatResponse> {
  const order = resolveProviderOrder()
  if (order.length === 0) {
    throw new Error('Kein KI-Anbieter konfiguriert (LM Studio, Anthropic oder Gemini).')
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
      errors.push(`${provider}: ${msg}`)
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
 * Non-sensitive health/configuration summary for `/admin` and `/brain`.
 * Never exposes API keys, tokens, or private Tailscale/LAN hostnames.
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
      model: process.env.LLM_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    },
    workerTokenConfigured: Boolean(process.env.WORKER_API_TOKEN?.trim()),
  }
}
