'use client'

import { parseProviderChoice, type AiUsageSummary, type LlmProviderChoice } from '@/lib/aiUsage'

const PROVIDER_STORAGE_KEY = 'nuggets-llm-provider'
const LOCAL_MODEL_STORAGE_KEY = 'nuggets-llm-local-model'
const LAST_USAGE_STORAGE_KEY = 'nuggets-last-ai-usage'
const PROVIDER_CHANGE_EVENT = 'nuggets:llm-provider-change'
const LOCAL_MODEL_CHANGE_EVENT = 'nuggets:llm-local-model-change'
const USAGE_EVENT = 'nuggets:ai-usage'

export function getSavedProviderChoice(): LlmProviderChoice {
  if (typeof window === 'undefined') return 'auto'
  try {
    return parseProviderChoice(window.localStorage.getItem(PROVIDER_STORAGE_KEY))
  } catch {
    return 'auto'
  }
}

export function saveProviderChoice(choice: LlmProviderChoice): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PROVIDER_STORAGE_KEY, choice)
  } catch {
    /* ignore private-mode storage errors */
  }
  window.dispatchEvent(new CustomEvent<LlmProviderChoice>(PROVIDER_CHANGE_EVENT, { detail: choice }))
}

export function subscribeProviderChoice(listener: (choice: LlmProviderChoice) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<LlmProviderChoice>).detail
    listener(parseProviderChoice(detail))
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === PROVIDER_STORAGE_KEY) {
      listener(parseProviderChoice(e.newValue))
    }
  }
  window.addEventListener(PROVIDER_CHANGE_EVENT, onCustom)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(PROVIDER_CHANGE_EVENT, onCustom)
    window.removeEventListener('storage', onStorage)
  }
}

export function getSavedLocalModel(): string {
  if (typeof window === 'undefined') return ''
  try {
    return (window.localStorage.getItem(LOCAL_MODEL_STORAGE_KEY) ?? '').trim()
  } catch {
    return ''
  }
}

export function saveLocalModel(model: string): void {
  if (typeof window === 'undefined') return
  const clean = model.trim()
  try {
    if (clean) window.localStorage.setItem(LOCAL_MODEL_STORAGE_KEY, clean)
    else window.localStorage.removeItem(LOCAL_MODEL_STORAGE_KEY)
  } catch {
    /* ignore private-mode storage errors */
  }
  window.dispatchEvent(new CustomEvent<string>(LOCAL_MODEL_CHANGE_EVENT, { detail: clean }))
}

export function subscribeLocalModel(listener: (model: string) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<string>).detail
    listener(typeof detail === 'string' ? detail.trim() : '')
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCAL_MODEL_STORAGE_KEY) {
      listener((e.newValue ?? '').trim())
    }
  }
  window.addEventListener(LOCAL_MODEL_CHANGE_EVENT, onCustom)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(LOCAL_MODEL_CHANGE_EVENT, onCustom)
    window.removeEventListener('storage', onStorage)
  }
}

export function isAiUsageSummary(value: unknown): value is AiUsageSummary {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<AiUsageSummary>
  return (
    (v.provider === 'local' || v.provider === 'anthropic' || v.provider === 'gemini') &&
    typeof v.providerLabel === 'string' &&
    typeof v.model === 'string' &&
    typeof v.inputTokens === 'number' &&
    typeof v.outputTokens === 'number' &&
    typeof v.estimatedCostUsd === 'number'
  )
}

/**
 * Record the latest AI operation's token & cost summary and notify the global
 * `AiUsageToast` overlay so the user sees immediate cost feedback after any AI action.
 */
export function recordAiUsage(usage: unknown, operation?: string): AiUsageSummary | null {
  if (!isAiUsageSummary(usage)) return null
  const enriched: AiUsageSummary = {
    ...usage,
    ...(operation ? { operation } : {}),
    timestamp: Date.now(),
  }
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(LAST_USAGE_STORAGE_KEY, JSON.stringify(enriched))
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent<AiUsageSummary>(USAGE_EVENT, { detail: enriched }))
  }
  return enriched
}

export function getLastAiUsage(): AiUsageSummary | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(LAST_USAGE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return isAiUsageSummary(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function subscribeAiUsage(listener: (usage: AiUsageSummary) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onEvent = (e: Event) => {
    const detail = (e as CustomEvent<AiUsageSummary>).detail
    if (isAiUsageSummary(detail)) listener(detail)
  }
  window.addEventListener(USAGE_EVENT, onEvent)
  return () => window.removeEventListener(USAGE_EVENT, onEvent)
}
