'use client'

import { useEffect, useState } from 'react'
import { Coins, X } from 'lucide-react'
import { useOwner } from '@/components/OwnerContext'
import {
  formatAiUsageCompact,
  formatTokenCount,
  formatUsd,
  type AiUsageSummary,
} from '@/lib/aiUsage'
import { subscribeAiUsage } from '@/lib/aiTelemetry'

const AUTO_HIDE_MS = 12_000

/**
 * Compact inline token & cost chip for use inside AI result panels/turns
 * (WholeNuggetReworkSheet, SectionAskSheet, MarkCoachSheet, /brain).
 */
export function AiUsageBadge({ usage }: { usage: AiUsageSummary | null | undefined }) {
  if (!usage) return null
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] tabular-nums"
      style={{ background: 'var(--warm)', color: 'var(--muted)' }}
      title={`${usage.providerLabel} (${usage.model}) — ${formatTokenCount(usage.inputTokens)} Input + ${formatTokenCount(usage.outputTokens)} Output = ${formatTokenCount(usage.totalTokens)} Tokens`}
    >
      <Coins size={11} style={{ color: 'var(--accent)' }} />
      <span>{formatAiUsageCompact(usage)}</span>
    </span>
  )
}

/**
 * Global, non-blocking floating summary shown after any owner AI operation,
 * reporting provider, model, input/output tokens, and estimated USD cost.
 * Auto-hides after 12 s and can be dismissed with one tap.
 */
export default function AiUsageToast() {
  const { isOwner } = useOwner()
  const [usage, setUsage] = useState<AiUsageSummary | null>(null)

  useEffect(() => {
    if (!isOwner) return
    let hideTimer = 0
    const unsub = subscribeAiUsage(next => {
      setUsage(next)
      window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => setUsage(null), AUTO_HIDE_MS)
    })
    return () => {
      window.clearTimeout(hideTimer)
      unsub()
    }
  }, [isOwner])

  if (!isOwner || !usage) return null

  const costLabel = usage.cached
    ? 'Cache · $0.00'
    : usage.provider === 'local'
      ? 'Lokal · $0.00'
      : `${usage.estimated ? '≈' : '~'}${formatUsd(usage.estimatedCostUsd)}`

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed left-1/2 -translate-x-1/2 z-[75] px-3.5 py-2 rounded-2xl flex items-center gap-2.5 max-w-[calc(100vw-1.5rem)] sm:max-w-md"
      style={{
        top: 'calc(max(10px, env(safe-area-inset-top)) + 4px)',
        background: 'var(--surface)',
        color: 'var(--ink)',
        border: '1px solid var(--border)',
        boxShadow: '0 8px 28px rgba(0, 0, 0, 0.16)',
      }}
    >
      <span
        aria-hidden="true"
        className="w-7 h-7 rounded-xl flex items-center justify-center flex-shrink-0"
        style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
      >
        <Coins size={14} />
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex items-center gap-1.5 text-xs font-medium truncate">
          <span className="truncate">{usage.operation || 'Letzte KI-Aktion'}</span>
          <span style={{ color: 'var(--muted)' }}>·</span>
          <span className="tabular-nums font-semibold flex-shrink-0" style={{ color: 'var(--accent)' }}>
            {costLabel}
          </span>
        </div>
        <p className="text-[11px] mt-0.5 tabular-nums truncate" style={{ color: 'var(--muted)' }}>
          {usage.providerLabel} ({usage.model}) · {formatTokenCount(usage.inputTokens)} In /{' '}
          {formatTokenCount(usage.outputTokens)} Out ({formatTokenCount(usage.totalTokens)} Tokens
          {usage.estimated ? ', geschätzt' : ''})
        </p>
      </div>
      <button
        type="button"
        onClick={() => setUsage(null)}
        aria-label="Kostenhinweis schließen"
        className="p-1 rounded-lg flex-shrink-0"
        style={{ color: 'var(--muted)' }}
      >
        <X size={14} />
      </button>
    </div>
  )
}
