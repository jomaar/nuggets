/**
 * Shared LLM provider types, per-model USD pricing, and token/cost summary
 * formatting. Safe to import from both Server Components / API routes and
 * Client Components.
 */

export type LlmProviderName = 'local' | 'anthropic' | 'gemini'
export type LlmProviderChoice = 'auto' | LlmProviderName

export interface AiUsageSummary {
  /** Short German label describing the AI operation (e.g. "Konzept-Analyse"). */
  operation?: string
  provider: LlmProviderName
  providerLabel: string
  model: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  estimatedCostUsd: number
  /** True when token counts were approximated from text length (provider omitted usage). */
  estimated?: boolean
  /** True when the result came from cache without an LLM call. */
  cached?: boolean
  /** Client/server epoch ms timestamp. */
  timestamp: number
}

export function parseProviderChoice(value: unknown): LlmProviderChoice {
  if (value === 'local' || value === 'anthropic' || value === 'gemini' || value === 'auto') {
    return value
  }
  return 'auto'
}

/** Sanitize an optional LM Studio model identifier passed from the UI picker. */
export function parseLocalModel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 200) return undefined
  return trimmed
}

interface ModelRates {
  /** USD per 1,000,000 input tokens */
  inputPerM: number
  /** USD per 1,000,000 output tokens (including thinking/reasoning tokens) */
  outputPerM: number
}

/**
 * Official per-1M-token USD pricing table (standard paid tier).
 * Local LM Studio runs on the user's Mac over Tailscale → $0 API cost.
 */
function resolveModelRates(
  provider: LlmProviderName,
  model: string,
  inputTokens: number,
): ModelRates {
  if (provider === 'local') {
    return { inputPerM: 0, outputPerM: 0 }
  }

  const m = model.toLowerCase()

  if (provider === 'anthropic' || m.startsWith('claude')) {
    if (m.includes('opus-5')) return { inputPerM: 4.0, outputPerM: 20.0 }
    if (m.includes('opus')) return { inputPerM: 5.0, outputPerM: 25.0 }
    if (m.includes('haiku-5')) {
      return inputTokens > 100_000
        ? { inputPerM: 0.5, outputPerM: 2.5 }
        : { inputPerM: 0.1, outputPerM: 0.5 }
    }
    if (m.includes('haiku')) return { inputPerM: 0.8, outputPerM: 4.0 }
    if (m.includes('sonnet-5')) return { inputPerM: 2.0, outputPerM: 10.0 }
    return { inputPerM: 3.0, outputPerM: 15.0 }
  }

  if (provider === 'gemini' || m.startsWith('gemini')) {
    if (m.includes('neon')) return { inputPerM: 3.0, outputPerM: 15.0 }
    if (m.includes('flash')) return { inputPerM: 0.75, outputPerM: 3.75 }
    return { inputPerM: 3.0, outputPerM: 15.0 }
  }

  return { inputPerM: 0, outputPerM: 0 }
}

export function estimateAiCostUsd(
  provider: LlmProviderName,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0)
  const safeOut = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0)
  const rates = resolveModelRates(provider, model, safeIn)
  return (safeIn * rates.inputPerM + safeOut * rates.outputPerM) / 1_000_000
}

/** Rough ~4 chars/token fallback when a local or third-party server omits usage metadata. */
export function approximateTokens(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return Math.max(1, Math.round(trimmed.length / 4))
}

export function buildAiUsageSummary(params: {
  operation?: string
  provider: LlmProviderName
  providerLabel: string
  model: string
  inputTokens?: number
  outputTokens?: number
  fallbackInputChars?: number
  fallbackOutputChars?: number
  cached?: boolean
}): AiUsageSummary {
  const hasRealIn = typeof params.inputTokens === 'number' && Number.isFinite(params.inputTokens) && params.inputTokens >= 0
  const hasRealOut = typeof params.outputTokens === 'number' && Number.isFinite(params.outputTokens) && params.outputTokens >= 0

  const inputTokens = hasRealIn
    ? Math.round(params.inputTokens!)
    : params.fallbackInputChars
      ? Math.max(1, Math.round(params.fallbackInputChars / 4))
      : 0
  const outputTokens = hasRealOut
    ? Math.round(params.outputTokens!)
    : params.fallbackOutputChars
      ? Math.max(1, Math.round(params.fallbackOutputChars / 4))
      : 0

  const estimated = !params.cached && (!hasRealIn || !hasRealOut)
  const estimatedCostUsd = params.cached
    ? 0
    : estimateAiCostUsd(params.provider, params.model, inputTokens, outputTokens)

  return {
    ...(params.operation ? { operation: params.operation } : {}),
    provider: params.provider,
    providerLabel: params.providerLabel,
    model: params.model,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    estimatedCostUsd,
    ...(estimated ? { estimated: true } : {}),
    ...(params.cached ? { cached: true } : {}),
    timestamp: Date.now(),
  }
}

export function formatTokenCount(tokens: number): string {
  return Math.max(0, Math.round(tokens)).toLocaleString('de-DE')
}

export function formatUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return '$0.00'
  if (costUsd < 0.0001) return '<$0.0001'
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`
  if (costUsd < 1) return `$${costUsd.toFixed(3)}`
  return `$${costUsd.toFixed(2)}`
}

export function formatAiUsageCompact(usage: AiUsageSummary): string {
  const tokenPart = `${formatTokenCount(usage.inputTokens)} In / ${formatTokenCount(usage.outputTokens)} Out`
  if (usage.cached) {
    return `${usage.providerLabel} · Cache (0 Tokens · $0.00)`
  }
  if (usage.provider === 'local') {
    return `${usage.providerLabel} · ${tokenPart} · Lokal ($0.00)`
  }
  const approxPrefix = usage.estimated ? '≈' : '~'
  return `${usage.providerLabel} · ${tokenPart} · ${approxPrefix}${formatUsd(usage.estimatedCostUsd)}`
}
