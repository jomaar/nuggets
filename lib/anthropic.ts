import Anthropic from '@anthropic-ai/sdk'

/** Singleton Anthropic client — only instantiated server-side. */
function createClient() {
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
}

const globalForAnthropic = globalThis as unknown as { anthropic: Anthropic | undefined }
export const anthropic = globalForAnthropic.anthropic ?? createClient()
if (process.env.NODE_ENV !== 'production') globalForAnthropic.anthropic = anthropic

/** Standard model for structured reasoning & synthesis (lib/concepts.ts, lib/insights.ts, app/api/rework, health check). */
export const CLAUDE_MODEL = 'claude-sonnet-5-6'

/** High-depth reasoning model for interactive dossier/brain study Q&A (lib/llm.ts, /api/ask, /api/brain/chat). */
export const CLAUDE_STUDY_MODEL = 'claude-opus-5-6'

/** Fast, low-cost model for mechanical background tasks (lib/speech.ts language tagging, lib/knowledgeUnits.ts paragraph segmentation). */
export const CLAUDE_FAST_MODEL = 'claude-haiku-5-5'

/**
 * Extract and parse JSON from an Anthropic message created with
 * `output_config: { format: { type: 'json_schema', schema } }`.
 * Claude 5.x models reject forced `tool_choice` (`type: 'tool'` / `'any'`)
 * with HTTP 400, so all structured-extraction call sites use native
 * `output_config.format` and parse the text block through this helper.
 * Returns `null` on refusal, empty text, or invalid JSON.
 */
export function parseStructuredOutput<T>(response: Anthropic.Messages.Message): T | null {
  if (response.stop_reason === 'refusal') return null
  const raw = response.content
    .filter((b): b is Anthropic.Messages.TextBlock => b.type === 'text')
    .map(b => b.text)
    .join('')
    .trim()
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * True if the SDK error is a 404 for the model itself (retired/unknown model ID),
 * as opposed to a 404 for some other resource. Anthropic never redirects a retired
 * model string to its replacement — a pinned ID keeps working until the retirement
 * date, then every call starts failing this way until the code is updated.
 */
export function isModelNotFoundError(error: unknown): boolean {
  return (
    error instanceof Anthropic.NotFoundError &&
    typeof error.message === 'string' &&
    (error.message.includes(CLAUDE_MODEL) ||
      error.message.includes(CLAUDE_STUDY_MODEL) ||
      error.message.includes(CLAUDE_FAST_MODEL))
  )
}

/** Extract a short, safe human-readable detail from an Anthropic APIError without leaking raw JSON or secrets. */
function extractAnthropicDetail(error: InstanceType<typeof Anthropic.APIError>): string {
  const payload = error.error as { error?: { message?: unknown }; message?: unknown } | undefined
  const raw =
    (typeof payload?.error?.message === 'string' && payload.error.message) ||
    (typeof payload?.message === 'string' && payload.message) ||
    ''
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > 140 ? `${cleaned.slice(0, 137)}…` : cleaned
}

/**
 * User-facing (German) summary of an AI call failure. Anthropic disables the
 * API key itself when a workspace spend limit is hit — that surfaces as a
 * plain 401 "API key is invalid", indistinguishable from a truly bad key, so
 * both get the same actionable hint rather than a generic message.
 *
 * Also handles HTTP 400 (e.g. empty prepaid credit balance or context limit),
 * 529 overloaded, connection/timeout failures, and non-Anthropic DB errors so
 * the UI surfaces the real cause instead of an opaque fallback.
 */
export function describeAiError(error: unknown): string {
  if (isModelNotFoundError(error)) {
    return 'KI-Modell nicht mehr verfügbar (evtl. von Anthropic zurückgezogen).'
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return 'API-Key ungültig oder gesperrt — evtl. Spend-Limit in der Anthropic Console erreicht.'
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return 'Zugriff verweigert — API-Key ohne Berechtigung für dieses Modell.'
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'Rate-Limit erreicht — bitte in ein paar Minuten erneut versuchen.'
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return 'Zeitüberschreitung bei der KI-Anfrage — bitte erneut versuchen.'
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return 'Verbindung zur Anthropic-API fehlgeschlagen (Netzwerkfehler).'
  }
  if (error instanceof Anthropic.BadRequestError) {
    const detail = extractAnthropicDetail(error)
    if (/credit balance is too low|insufficient.?credit|billing/i.test(detail)) {
      return 'Anthropic-Guthaben aufgebraucht — bitte Credits in der Anthropic Console aufladen.'
    }
    if (/prompt is too long|too many tokens|maximum context length/i.test(detail)) {
      return 'Der Text (inkl. Konzept-Liste) überschreitet das Kontext-Limit des KI-Modells.'
    }
    return detail
      ? `KI-Anfrage abgelehnt (HTTP 400: ${detail}).`
      : 'KI-Anfrage abgelehnt (HTTP 400).'
  }
  if (error instanceof Anthropic.APIError) {
    const detail = extractAnthropicDetail(error)
    if (error.status === 529 || /overloaded/i.test(detail)) {
      return 'Anthropic ist gerade überlastet (529) — bitte in Kürze erneut versuchen.'
    }
    if (typeof error.status === 'number' && error.status >= 500) {
      return `Anthropic-Serverfehler (HTTP ${error.status}) — bitte erneut versuchen.`
    }
    return detail
      ? `KI-Anfrage fehlgeschlagen (HTTP ${error.status ?? '?'}: ${detail}).`
      : `KI-Anfrage fehlgeschlagen (HTTP ${error.status ?? '?'}).`
  }
  if (error instanceof Error && error.name.startsWith('Prisma')) {
    return 'KI-Antwort konnte nicht in der Datenbank gespeichert werden (siehe Server-Log).'
  }
  return 'KI-Anfrage fehlgeschlagen.'
}
