'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  Check,
  CopyCheck,
  ExternalLink,
  GitMerge,
  Highlighter,
  Loader2,
  MessageSquare,
  RefreshCw,
  Scale,
  Trash2,
} from 'lucide-react'
import LlmProviderPicker, {
  useLlmLocalModel,
  useLlmProviderChoice,
} from '@/components/LlmProviderPicker'
import { recordAiUsage } from '@/lib/aiTelemetry'
import { formatAiUsageCompact, type AiUsageSummary } from '@/lib/aiUsage'
import type { DuplicateCluster, DuplicateNuggetSummary, DuplicateScanResult } from '@/lib/duplicates'

interface CompareResult {
  recommendedKeepId: string
  isMergeRecommended: boolean
  summary: string
  recommendationReason: string
  perNugget: {
    id: string
    verdict: 'best' | 'redundant' | 'has_unique_info'
    strengths: string
    uniqueDetailsMissingFromBest: string[]
  }[]
}

interface MergedDraft {
  title: string
  markdown: string
  tags: string[]
  sourceUrl: string | null
  sourceLabel: string | null
  aiChatUrl: string | null
  domainId: string | null
  dossierMeta: string | null
  sources: {
    id: string
    title: string
    marksCount: number
    annotationsCount: number
    bookmarksCount: number
    shortLinksCount: number
  }[]
}

const THRESHOLD_PRESETS = [
  { id: 'strict',   label: 'Streng (82%)',     value: 0.82 },
  { id: 'balanced', label: 'Ausgewogen (72%)', value: 0.72 },
  { id: 'broad',    label: 'Breit (62%)',      value: 0.62 },
] as const

function parseSseFrame(rawFrame: string): Record<string, unknown> | null {
  const dataLines = rawFrame
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trim())
  if (dataLines.length === 0) return null
  try {
    return JSON.parse(dataLines.join('\n')) as Record<string, unknown>
  } catch {
    return null
  }
}

function hasPersonalWork(item: {
  marksCount: number
  annotationsCount: number
  bookmarksCount: number
}): boolean {
  return item.marksCount > 0 || item.annotationsCount > 0 || item.bookmarksCount > 0
}

function formatDateDe(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    })
  } catch {
    return iso.slice(0, 10)
  }
}

export default function AdminDuplicatesPage() {
  const [provider, setProvider] = useLlmProviderChoice()
  const [localModel] = useLlmLocalModel()

  const [threshold, setThreshold] = useState<number>(0.72)
  const [scan, setScan] = useState<DuplicateScanResult | null>(null)
  const [scanning, setScanning] = useState(true)
  const [scanError, setScanError] = useState<string | null>(null)

  const runScan = useCallback(async (nextThreshold: number) => {
    setScanning(true)
    setScanError(null)
    try {
      const res = await fetch(`/api/admin/duplicates?threshold=${nextThreshold}`, {
        cache: 'no-store',
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setScanError(err.error || `Scan fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      const data = (await res.json()) as DuplicateScanResult
      setScan(data)
    } catch {
      setScanError('Netzwerkfehler beim Suchen nach ähnlichen Nuggets.')
    } finally {
      setScanning(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/admin/duplicates?threshold=${threshold}`, { cache: 'no-store' })
      .then(async res => {
        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          throw new Error(err.error || `Scan fehlgeschlagen (HTTP ${res.status}).`)
        }
        return (await res.json()) as DuplicateScanResult
      })
      .then(data => {
        if (!cancelled) {
          setScan(data)
          setScanError(null)
        }
      })
      .catch(err => {
        if (!cancelled) {
          setScanError(err instanceof Error ? err.message : 'Netzwerkfehler beim Suchen nach ähnlichen Nuggets.')
        }
      })
      .finally(() => {
        if (!cancelled) setScanning(false)
      })
    return () => {
      cancelled = true
    }
  }, [threshold])

  return (
    <>
      <header className="pt-3 pb-5">
        <Link
          href="/admin"
          className="inline-flex items-center gap-1 text-xs mb-2"
          style={{ color: 'var(--muted)' }}
        >
          <ArrowLeft size={13} />
          <span>Zurück zu Admin</span>
        </Link>
        <h1 className="text-2xl sm:text-3xl flex items-center gap-2.5 leading-tight">
          <CopyCheck size={24} style={{ color: 'var(--accent)' }} />
          <span>Duplikate &amp; Zusammenführen</span>
        </h1>
        <p className="text-xs sm:text-sm mt-1 leading-relaxed" style={{ color: 'var(--muted)' }}>
          Ähnliche oder mehrfach gespeicherte Nuggets erkennen, per KI auf Vollständigkeit &amp;
          fehlende Details prüfen und bei Bedarf verlustfrei zu einem Master-Nugget mergen.
        </p>
      </header>

      <div className="flex flex-col gap-5 pb-12">
        {/* Controls: LLM picker + sensitivity presets */}
        <section
          className="p-4 rounded-2xl flex flex-col gap-4"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
        >
          <LlmProviderPicker
            value={provider}
            onChange={setProvider}
            label="KI-Modell für Vergleich & Zusammenführen"
          />

          <div
            className="pt-3 flex flex-wrap items-center justify-between gap-2.5"
            style={{ borderTop: '1px solid var(--border)' }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] uppercase tracking-wider mr-1" style={{ color: 'var(--muted)' }}>
                Empfindlichkeit:
              </span>
              {THRESHOLD_PRESETS.map(p => {
                const active = Math.abs(threshold - p.value) < 0.005
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={scanning}
                    onClick={() => {
                      setScanning(true)
                      setThreshold(p.value)
                    }}
                    className="text-xs px-2.5 py-1 rounded-full transition-colors disabled:opacity-50"
                    style={{
                      background: active ? 'var(--accent)' : 'var(--bg)',
                      color: active ? 'white' : 'var(--muted)',
                      border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                    }}
                  >
                    {p.label}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              onClick={() => void runScan(threshold)}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl disabled:opacity-50"
              style={{
                background: 'var(--bg)',
                color: 'var(--ink)',
                border: '1px solid var(--border)',
              }}
            >
              <RefreshCw size={12} className={scanning ? 'animate-spin' : ''} />
              <span>{scanning ? 'Scannt…' : 'Neu scannen'}</span>
            </button>
          </div>

          {scan && !scanning && (
            <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--muted)' }}>
              <span>
                <strong style={{ color: 'var(--ink)' }}>{scan.totalNuggets}</strong> Nuggets geprüft
              </span>
              <span>·</span>
              <span>
                <strong style={{ color: scan.clusters.length > 0 ? 'var(--accent)' : 'var(--ul-green)' }}>
                  {scan.clusters.length}
                </strong>{' '}
                {scan.clusters.length === 1 ? 'Ähnlichkeits-Gruppe' : 'Ähnlichkeits-Gruppen'} gefunden
              </span>
              <span>·</span>
              <span>
                Signal: {scan.semanticUsed ? 'Semantik (e5) + Text-Überlappung' : 'Text-Überlappung + Titel'}
              </span>
            </div>
          )}

          {scanError && (
            <p className="text-xs" style={{ color: 'var(--act-delete)' }}>
              {scanError}
            </p>
          )}
        </section>

        {scanning && (
          <div
            className="p-8 rounded-2xl flex items-center justify-center gap-2 text-sm"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--muted)' }}
          >
            <Loader2 size={16} className="animate-spin" />
            <span>Analysiere Ähnlichkeiten im gesamten Bestand…</span>
          </div>
        )}

        {!scanning && scan && scan.clusters.length === 0 && (
          <div
            className="p-8 rounded-2xl text-center flex flex-col items-center gap-2"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            <Check size={24} style={{ color: 'var(--ul-green)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
              Keine offensichtlichen Duplikate bei {Math.round(threshold * 100)} % Schwelle gefunden.
            </p>
            <p className="text-xs max-w-md" style={{ color: 'var(--muted)' }}>
              Wenn du auch entferntere Überschneidungen sehen möchtest, schalte oben auf{' '}
              <strong>Breit (62%)</strong> um.
            </p>
          </div>
        )}

        {!scanning &&
          scan?.clusters.map((cluster, idx) => (
            <DuplicateClusterCard
              key={cluster.id}
              cluster={cluster}
              index={idx}
              provider={provider}
              localModel={localModel}
              onResolved={() => void runScan(threshold)}
            />
          ))}
      </div>
    </>
  )
}

function DuplicateClusterCard({
  cluster,
  index,
  provider,
  localModel,
  onResolved,
}: {
  cluster: DuplicateCluster
  index: number
  provider: ReturnType<typeof useLlmProviderChoice>[0]
  localModel: string
  onResolved: () => void
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() => cluster.items.map(i => i.id))
  const [baseId, setBaseId] = useState<string>(() => cluster.items[0]?.id ?? '')

  // Compare state
  const [comparing, setComparing] = useState(false)
  const [compareMsg, setCompareMsg] = useState<string | null>(null)
  const [compareError, setCompareError] = useState<string | null>(null)
  const [comparison, setComparison] = useState<CompareResult | null>(null)
  const [lastUsage, setLastUsage] = useState<AiUsageSummary | null>(null)

  // Keep-best cleanup confirmation
  const [showKeepConfirm, setShowKeepConfirm] = useState(false)
  const [keepDeleteIds, setKeepDeleteIds] = useState<string[]>([])
  const [resolving, setResolving] = useState(false)

  // Merge state
  const [mergeInstructions, setMergeInstructions] = useState('')
  const [merging, setMerging] = useState(false)
  const [mergeMsg, setMergeMsg] = useState<string | null>(null)
  const [mergeError, setMergeError] = useState<string | null>(null)
  const [mergedDraft, setMergedDraft] = useState<MergedDraft | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftMarkdown, setDraftMarkdown] = useState('')
  const [deleteSourceIds, setDeleteSourceIds] = useState<string[]>([])
  const [runAnalysis, setRunAnalysis] = useState(true)
  const [resolvedBanner, setResolvedBanner] = useState<{
    message: string
    createdId?: string
  } | null>(null)

  const abortRef = useRef<AbortController | null>(null)

  const toggleIncluded = (id: string) => {
    setSelectedIds(prev => {
      const next = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
      if (!next.includes(baseId) && next.length > 0) {
        setBaseId(next[0])
      }
      return next
    })
  }

  const handleCompare = async () => {
    if (selectedIds.length < 2 || comparing || merging) return
    setComparing(true)
    setCompareError(null)
    setCompareMsg('Starte KI-Vergleich…')
    setComparison(null)
    setShowKeepConfirm(false)

    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      const res = await fetch('/api/admin/duplicates/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nuggetIds: selectedIds,
          provider,
          localModel: localModel || undefined,
        }),
        signal: ctrl.signal,
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setCompareError(err.error || `Vergleich fehlgeschlagen (HTTP ${res.status}).`)
        return
      }

      const reader = res.body?.getReader()
      if (!reader) {
        setCompareError('Streaming-Antwort konnte nicht gelesen werden.')
        return
      }
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''

        for (const frame of frames) {
          const evt = parseSseFrame(frame)
          if (!evt) continue
          if (evt.type === 'progress' && typeof evt.message === 'string') {
            setCompareMsg(evt.message)
          } else if (evt.type === 'error' && typeof evt.error === 'string') {
            setCompareError(evt.error)
          } else if (evt.type === 'result' && evt.comparison) {
            const cmp = evt.comparison as CompareResult
            setComparison(cmp)
            setBaseId(cmp.recommendedKeepId)
            if (evt.aiUsage) {
              const rec = recordAiUsage(evt.aiUsage, 'Duplikat-Vergleich')
              if (rec) setLastUsage(rec)
            }
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setCompareError('Verbindungsfehler beim Vergleichen.')
      }
    } finally {
      abortRef.current = null
      setComparing(false)
      setCompareMsg(null)
    }
  }

  const handleMerge = async () => {
    if (selectedIds.length < 2 || merging || comparing) return
    setMerging(true)
    setMergeError(null)
    setMergeMsg('Führe ausgewählte Nuggets verlustfrei zusammen…')
    setMergedDraft(null)
    setShowKeepConfirm(false)

    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      const res = await fetch('/api/admin/duplicates/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nuggetIds: selectedIds,
          baseNuggetId: baseId,
          instructions: mergeInstructions.trim() || undefined,
          provider,
          localModel: localModel || undefined,
        }),
        signal: ctrl.signal,
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        setMergeError(err.error || `Zusammenführen fehlgeschlagen (HTTP ${res.status}).`)
        return
      }

      const reader = res.body?.getReader()
      if (!reader) {
        setMergeError('Streaming-Antwort konnte nicht gelesen werden.')
        return
      }
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''

        for (const frame of frames) {
          const evt = parseSseFrame(frame)
          if (!evt) continue
          if (evt.type === 'progress' && typeof evt.message === 'string') {
            setMergeMsg(evt.message)
          } else if (evt.type === 'error' && typeof evt.error === 'string') {
            setMergeError(evt.error)
          } else if (evt.type === 'result' && evt.merged) {
            const draft = evt.merged as MergedDraft
            setMergedDraft(draft)
            setDraftTitle(draft.title)
            setDraftMarkdown(draft.markdown)
            // Safe default: pre-check only copies without highlights/comments/bookmarks
            setDeleteSourceIds(
              draft.sources.filter(s => !hasPersonalWork(s)).map(s => s.id),
            )
            if (evt.aiUsage) {
              const rec = recordAiUsage(evt.aiUsage, 'Duplikate zusammenführen')
              if (rec) setLastUsage(rec)
            }
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setMergeError('Verbindungsfehler beim Zusammenführen.')
      }
    } finally {
      abortRef.current = null
      setMerging(false)
      setMergeMsg(null)
    }
  }

  const openKeepBestConfirm = () => {
    const others = selectedIds.filter(id => id !== baseId)
    // Safe default: pre-select only copies that have no personal marks/comments/bookmarks
    const itemById = new Map(cluster.items.map(i => [i.id, i]))
    setKeepDeleteIds(
      others.filter(id => {
        const it = itemById.get(id)
        return it ? !hasPersonalWork(it) : false
      }),
    )
    setShowKeepConfirm(true)
    setMergedDraft(null)
  }

  const handleConfirmKeepBest = async () => {
    if (!baseId || keepDeleteIds.length === 0 || resolving) return
    setResolving(true)
    setCompareError(null)
    try {
      const res = await fetch('/api/admin/duplicates/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'keep_best',
          keepId: baseId,
          deleteIds: keepDeleteIds,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setCompareError(data.error || `Aufräumen fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      setResolvedBanner({
        message: `✓ Basis-Nugget behalten, ${data.deletedCount} Kopie(n) entfernt${
          data.migratedLinks > 0 ? ` (${data.migratedLinks} Kurzlink(s) umgeleitet)` : ''
        }.`,
      })
      setShowKeepConfirm(false)
      onResolved()
    } catch {
      setCompareError('Netzwerkfehler beim Aufräumen.')
    } finally {
      setResolving(false)
    }
  }

  const handleSaveMerged = async () => {
    if (!mergedDraft || !draftMarkdown.trim() || resolving) return
    setResolving(true)
    setMergeError(null)
    try {
      const res = await fetch('/api/admin/duplicates/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'save_merged',
          title: draftTitle.trim() || mergedDraft.title,
          markdown: draftMarkdown,
          tags: mergedDraft.tags,
          domainId: mergedDraft.domainId,
          sourceUrl: mergedDraft.sourceUrl,
          sourceLabel: mergedDraft.sourceLabel,
          aiChatUrl: mergedDraft.aiChatUrl,
          dossierMeta: mergedDraft.dossierMeta,
          sourceIds: selectedIds,
          deleteSourceIds,
          runAnalysis,
          provider,
          localModel: localModel || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMergeError(data.error || `Speichern fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      if (data.aiUsage) {
        recordAiUsage(data.aiUsage, 'Master-Nugget Analyse')
      }
      setResolvedBanner({
        message: `✓ Master-Nugget gespeichert${
          data.deletedCount > 0 ? ` und ${data.deletedCount} alte Kopie(n) entfernt` : ' (Originale behalten)'
        }${data.migratedLinks > 0 ? ` · ${data.migratedLinks} Kurzlink(s) umgeleitet` : ''}${
          data.analysisError ? ` · Hinweis Analyse: ${data.analysisError}` : ''
        }.`,
        createdId: data.createdId,
      })
      setMergedDraft(null)
      onResolved()
    } catch {
      setMergeError('Netzwerkfehler beim Speichern des Master-Nuggets.')
    } finally {
      setResolving(false)
    }
  }

  const verdictFor = (id: string) => comparison?.perNugget.find(p => p.id === id)
  const baseItem = cluster.items.find(i => i.id === baseId)

  return (
    <article
      className="p-4 rounded-2xl flex flex-col gap-3.5"
      style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
    >
      {/* Cluster header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            Gruppe {index + 1}
          </span>
          <span
            className="text-xs font-medium px-2.5 py-0.5 rounded-full tabular-nums"
            style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
          >
            {Math.round(cluster.maxScore * 100)} % ähnlich
          </span>
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            {cluster.items.length} Nuggets
          </span>
        </div>
        <div className="flex flex-wrap gap-2 text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
          {cluster.maxSemantic !== null && (
            <span>Semantik {Math.round(cluster.maxSemantic * 100)} %</span>
          )}
          <span>Überlappung {Math.round(cluster.maxContainment * 100)} %</span>
        </div>
      </div>

      {/* Nuggets in cluster */}
      <div className="flex flex-col gap-2">
        {cluster.items.map(item => (
          <ClusterItemRow
            key={item.id}
            item={item}
            included={selectedIds.includes(item.id)}
            isBase={baseId === item.id}
            verdict={verdictFor(item.id)}
            onToggleIncluded={() => toggleIncluded(item.id)}
            onSelectBase={() => {
              setBaseId(item.id)
              if (!selectedIds.includes(item.id)) {
                setSelectedIds(prev => [...prev, item.id])
              }
            }}
          />
        ))}
      </div>

      {/* Comparison summary box */}
      {comparison && (
        <div
          className="p-3 rounded-xl flex flex-col gap-1.5 text-xs leading-relaxed"
          style={{ background: 'var(--accent-tint)', color: 'var(--ink)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong style={{ color: 'var(--accent)' }}>
              {comparison.isMergeRecommended
                ? 'Empfehlung: Verlustfrei zusammenführen (andere Versionen enthalten fehlende Details)'
                : 'Empfehlung: Basis-Nugget behalten (Kopien sind inhaltlich abgedeckt)'}
            </strong>
            {lastUsage && (
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
                {formatAiUsageCompact(lastUsage)}
              </span>
            )}
          </div>
          {comparison.summary && <p>{comparison.summary}</p>}
          {comparison.recommendationReason && (
            <p style={{ color: 'var(--muted)' }}>{comparison.recommendationReason}</p>
          )}
        </div>
      )}

      {/* Optional merge instruction */}
      <input
        value={mergeInstructions}
        onChange={e => setMergeInstructions(e.target.value)}
        disabled={merging || comparing || resolving}
        placeholder="Optionaler Hinweis fürs Zusammenführen (z. B. „Gliederung aus Basis behalten, alle griechischen Begriffe übernehmen“)…"
        className="w-full text-xs px-3 py-2 rounded-xl outline-none"
        style={{ background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--ink)' }}
      />

      {/* Action buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleCompare()}
          disabled={selectedIds.length < 2 || comparing || merging || resolving}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl transition-all active:scale-95 disabled:opacity-50"
          style={{
            background: 'var(--bg)',
            color: 'var(--ink)',
            border: '1px solid var(--border)',
          }}
        >
          {comparing ? <Loader2 size={13} className="animate-spin" /> : <Scale size={13} />}
          <span>{comparing ? 'Vergleicht…' : '1. KI-Vergleich & Verlustprüfung'}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleMerge()}
          disabled={selectedIds.length < 2 || merging || comparing || resolving}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl transition-all active:scale-95 disabled:opacity-50"
          style={{ background: 'var(--accent)', color: 'white' }}
        >
          {merging ? <Loader2 size={13} className="animate-spin" /> : <GitMerge size={13} />}
          <span>{merging ? 'Führt zusammen…' : '2. Verlustfrei zusammenführen'}</span>
        </button>

        <button
          type="button"
          onClick={openKeepBestConfirm}
          disabled={selectedIds.length < 2 || merging || comparing || resolving}
          className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl disabled:opacity-50"
          style={{
            background: 'var(--bg)',
            color: 'var(--muted)',
            border: '1px solid var(--border)',
          }}
        >
          <Trash2 size={13} />
          <span>Nur Basis behalten…</span>
        </button>

        {(comparing || merging) && (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="text-xs px-2.5 py-2 rounded-xl"
            style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--bg)' }}
          >
            Abbrechen
          </button>
        )}
      </div>

      {(compareMsg || mergeMsg) && (
        <p className="text-xs flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
          <Loader2 size={12} className="animate-spin" />
          <span>{compareMsg || mergeMsg}</span>
        </p>
      )}
      {(compareError || mergeError) && (
        <p className="text-xs" style={{ color: 'var(--act-delete)' }}>
          {compareError || mergeError}
        </p>
      )}
      {resolvedBanner && (
        <div
          className="p-3 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ background: 'var(--bg)', border: '1px solid var(--ul-green)', color: 'var(--ul-green)' }}
        >
          <span>{resolvedBanner.message}</span>
          {resolvedBanner.createdId && (
            <Link
              href={`/nugget/${resolvedBanner.createdId}`}
              className="inline-flex items-center gap-1 font-medium underline"
              style={{ color: 'var(--accent)' }}
            >
              <span>Master-Nugget öffnen</span>
              <ExternalLink size={12} />
            </Link>
          )}
        </div>
      )}

      {/* Option A: Keep best & delete selected copies */}
      {showKeepConfirm && baseItem && (
        <div
          className="p-3 rounded-xl flex flex-col gap-2.5"
          style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
        >
          <p className="text-xs font-medium" style={{ color: 'var(--ink)' }}>
            Behalten (unverändert): <span style={{ color: 'var(--accent)' }}>{baseItem.title}</span>
          </p>
          <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
            Wähle die Kopien, die gelöscht werden sollen. Fehlende Tags/Links werden vorher auf das
            Basis-Nugget übertragen und bestehende Kurzlinks umgeleitet:
          </p>
          <div className="flex flex-col gap-1.5">
            {cluster.items
              .filter(i => i.id !== baseId && selectedIds.includes(i.id))
              .map(copy => {
                const checked = keepDeleteIds.includes(copy.id)
                const work = hasPersonalWork(copy)
                return (
                  <label
                    key={copy.id}
                    className="flex items-start gap-2 text-xs p-2 rounded-lg cursor-pointer"
                    style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setKeepDeleteIds(prev =>
                          prev.includes(copy.id)
                            ? prev.filter(x => x !== copy.id)
                            : [...prev, copy.id],
                        )
                      }
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate" style={{ color: 'var(--ink)' }}>
                        {copy.title}
                      </div>
                      {work && (
                        <div className="inline-flex items-center gap-1 text-[11px] mt-0.5" style={{ color: 'var(--warn)' }}>
                          <AlertTriangle size={11} />
                          <span>
                            Achtung: Enthält {copy.marksCount} Mark., {copy.annotationsCount} Komm.,{' '}
                            {copy.bookmarksCount} Lesez.
                          </span>
                        </div>
                      )}
                    </div>
                  </label>
                )
              })}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleConfirmKeepBest()}
              disabled={resolving || keepDeleteIds.length === 0}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-xl disabled:opacity-50"
              style={{ background: 'var(--act-delete)', color: 'white' }}
            >
              {resolving ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              <span>
                {resolving
                  ? 'Räumt auf…'
                  : `${keepDeleteIds.length} Kopie(n) löschen & Basis behalten`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setShowKeepConfirm(false)}
              disabled={resolving}
              className="text-xs px-3 py-2 rounded-xl"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              Abbrechen
            </button>
          </div>
        </div>
      )}

      {/* Option B: Master-Nugget Merge Preview & Confirm */}
      {mergedDraft && (
        <div
          className="p-3.5 rounded-xl flex flex-col gap-3"
          style={{ background: 'var(--bg)', border: '1px solid var(--accent)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold" style={{ color: 'var(--accent)' }}>
              Vorschau: Verlustfreies Master-Nugget
            </span>
            {lastUsage && (
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
                {formatAiUsageCompact(lastUsage)}
              </span>
            )}
          </div>

          <input
            value={draftTitle}
            onChange={e => setDraftTitle(e.target.value)}
            aria-label="Titel des Master-Nuggets"
            className="w-full text-sm font-medium px-3 py-2 rounded-xl outline-none"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--ink)' }}
          />

          {mergedDraft.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <span style={{ color: 'var(--muted)' }}>Vereinte Tags:</span>
              {mergedDraft.tags.map(t => (
                <span
                  key={t}
                  className="px-2 py-0.5 rounded-full"
                  style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                >
                  {t}
                </span>
              ))}
            </div>
          )}

          <textarea
            value={draftMarkdown}
            onChange={e => setDraftMarkdown(e.target.value)}
            rows={14}
            aria-label="Zusammengeführter Markdown-Inhalt"
            className="w-full text-xs leading-relaxed p-3 rounded-xl outline-none font-mono"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              color: 'var(--ink)',
              resize: 'vertical',
            }}
          />

          {/* Safe cleanup selection for source nuggets */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
              Welche alten Versionen nach dem Speichern löschen? (Optional)
            </span>
            {mergedDraft.sources.map(src => {
              const checked = deleteSourceIds.includes(src.id)
              const work = hasPersonalWork(src)
              return (
                <label
                  key={src.id}
                  className="flex items-start gap-2 text-xs p-2 rounded-lg cursor-pointer"
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setDeleteSourceIds(prev =>
                        prev.includes(src.id) ? prev.filter(x => x !== src.id) : [...prev, src.id],
                      )
                    }
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate" style={{ color: 'var(--ink)' }}>
                      {src.title}
                    </div>
                    {work ? (
                      <div className="inline-flex items-center gap-1 text-[11px] mt-0.5" style={{ color: 'var(--warn)' }}>
                        <AlertTriangle size={11} />
                        <span>
                          Enthält {src.marksCount} Markierungen, {src.annotationsCount} Kommentare,{' '}
                          {src.bookmarksCount} Lesezeichen (standardmäßig geschützt)
                        </span>
                      </div>
                    ) : (
                      <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                        Keine Markierungen/Kommentare/Lesezeichen
                      </span>
                    )}
                  </div>
                </label>
              )
            })}
          </div>

          <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ink)' }}>
            <input
              type="checkbox"
              checked={runAnalysis}
              onChange={e => setRunAnalysis(e.target.checked)}
              disabled={resolving}
            />
            <span>KI-Konzeptanalyse für das neue Master-Nugget direkt ausführen</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleSaveMerged()}
              disabled={resolving || !draftMarkdown.trim()}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-4 py-2.5 rounded-xl transition-all active:scale-95 disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'white' }}
            >
              {resolving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              <span>
                {resolving
                  ? 'Speichert Master-Nugget…'
                  : deleteSourceIds.length > 0
                    ? `Master speichern & ${deleteSourceIds.length} Kopie(n) entfernen`
                    : 'Als neues Master-Nugget speichern (Originale behalten)'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMergedDraft(null)}
              disabled={resolving}
              className="text-xs px-3 py-2.5 rounded-xl"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--surface)' }}
            >
              Verwerfen
            </button>
          </div>
        </div>
      )}
    </article>
  )
}

function ClusterItemRow({
  item,
  included,
  isBase,
  verdict,
  onToggleIncluded,
  onSelectBase,
}: {
  item: DuplicateNuggetSummary
  included: boolean
  isBase: boolean
  verdict?: CompareResult['perNugget'][number]
  onToggleIncluded: () => void
  onSelectBase: () => void
}) {
  return (
    <div
      className="p-3 rounded-xl flex flex-col gap-2"
      style={{
        background: 'var(--bg)',
        border: `1px solid ${isBase ? 'var(--accent)' : 'var(--border)'}`,
        opacity: included ? 1 : 0.55,
      }}
    >
      <div className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={included}
          onChange={onToggleIncluded}
          aria-label={`${item.title} einbeziehen`}
          className="mt-1"
        />
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <div className="flex items-start justify-between gap-2">
            <Link
              href={`/nugget/${item.id}`}
              target="_blank"
              className="text-xs sm:text-sm font-medium hover:underline inline-flex items-center gap-1 min-w-0"
              style={{ color: 'var(--ink)' }}
            >
              <span className="truncate">{item.title}</span>
              <ExternalLink size={11} className="flex-shrink-0 opacity-60" />
            </Link>
            <button
              type="button"
              onClick={onSelectBase}
              className="text-[11px] px-2 py-0.5 rounded-full whitespace-nowrap flex-shrink-0"
              style={{
                background: isBase ? 'var(--accent)' : 'var(--surface)',
                color: isBase ? 'white' : 'var(--muted)',
                border: `1px solid ${isBase ? 'var(--accent)' : 'var(--border)'}`,
              }}
            >
              {isBase ? 'Basis' : 'Als Basis'}
            </button>
          </div>

          {/* Metrics & personal work badges */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
            <span>{item.words.toLocaleString('de-DE')} Wörter</span>
            {item.headings > 0 && <span>{item.headings} Überschr.</span>}
            {item.mermaidBlocks > 0 && <span>{item.mermaidBlocks} Diagramm</span>}
            {item.tables > 0 && <span>{item.tables} Tab.</span>}
            <span>{formatDateDe(item.createdAt)}</span>
            {item.marksCount > 0 && (
              <span className="inline-flex items-center gap-0.5 font-medium" style={{ color: 'var(--accent)' }}>
                <Highlighter size={11} />
                {item.marksCount}
              </span>
            )}
            {item.annotationsCount > 0 && (
              <span className="inline-flex items-center gap-0.5 font-medium" style={{ color: 'var(--accent)' }}>
                <MessageSquare size={11} />
                {item.annotationsCount}
              </span>
            )}
            {item.bookmarksCount > 0 && (
              <span className="inline-flex items-center gap-0.5 font-medium" style={{ color: 'var(--accent)' }}>
                <Bookmark size={11} />
                {item.bookmarksCount}
              </span>
            )}
          </div>

          {/* AI Comparison Verdict (when run) */}
          {verdict && (
            <div className="mt-1 pt-1.5 flex flex-col gap-1 text-xs" style={{ borderTop: '1px solid var(--border)' }}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                  style={{
                    background:
                      verdict.verdict === 'best'
                        ? 'var(--accent-tint)'
                        : verdict.verdict === 'has_unique_info'
                          ? 'var(--warm)'
                          : 'var(--surface)',
                    color:
                      verdict.verdict === 'best'
                        ? 'var(--accent)'
                        : verdict.verdict === 'has_unique_info'
                          ? 'var(--warn)'
                          : 'var(--muted)',
                  }}
                >
                  {verdict.verdict === 'best'
                    ? '✓ Beste Basis'
                    : verdict.verdict === 'has_unique_info'
                      ? '⚠ Enthält fehlende Details'
                      : '≡ Redundant'}
                </span>
                {verdict.strengths && (
                  <span style={{ color: 'var(--muted)' }}>{verdict.strengths}</span>
                )}
              </div>
              {verdict.uniqueDetailsMissingFromBest.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]" style={{ color: 'var(--ink)' }}>
                  {verdict.uniqueDetailsMissingFromBest.map((detail, i) => (
                    <li key={i}>{detail}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Collapsible excerpt for quick inspection */}
          {item.excerpt && (
            <details className="text-[11px] mt-0.5">
              <summary className="cursor-pointer select-none" style={{ color: 'var(--muted)' }}>
                Auszug anzeigen
              </summary>
              <p className="mt-1 leading-relaxed" style={{ color: 'var(--ink)' }}>
                {item.excerpt}…
              </p>
            </details>
          )}
        </div>
      </div>
    </div>
  )
}
