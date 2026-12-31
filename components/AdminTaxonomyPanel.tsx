'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Tags,
  Trash2,
  X,
} from 'lucide-react'
import LlmProviderPicker, {
  useLlmLocalModel,
  useLlmProviderChoice,
} from '@/components/LlmProviderPicker'
import { recordAiUsage } from '@/lib/aiTelemetry'
import { formatAiUsageCompact, type AiUsageSummary } from '@/lib/aiUsage'
import {
  DEFAULT_DIMENSION_SKELETON,
  cleanTagLabel,
  hasActiveTaxonomy,
  slugifyDimensionId,
  type TagDimension,
  type TagTaxonomy,
} from '@/lib/tagTaxonomy'

interface TaxonomyStats {
  totalNuggets: number
  untaggedCount: number
  distinctExistingTags: number
  nonCanonicalNuggets: number
  topExistingTags: { label: string; count: number }[]
}

interface RetagProposal {
  id: string
  title: string
  oldTags: string[]
  newTags: string[]
  changed: boolean
}

/** Parse one SSE frame (`data: {...}`) into a JSON object; ignores keepalive comments. */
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

export default function AdminTaxonomyPanel() {
  const [provider, setProvider] = useLlmProviderChoice()
  const [localModel] = useLlmLocalModel()

  const [taxonomy, setTaxonomy] = useState<TagTaxonomy>({ dimensions: [] })
  const [stats, setStats] = useState<TaxonomyStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)

  // Step 1: Propose taxonomy (Map-Reduce)
  const [guidance, setGuidance] = useState('')
  const [proposing, setProposing] = useState(false)
  const [proposeProgress, setProposeProgress] = useState<{
    step: number
    totalSteps: number
    message: string
  } | null>(null)
  const [proposeError, setProposeError] = useState<string | null>(null)
  const [rationale, setRationale] = useState<string | null>(null)
  const [lastUsage, setLastUsage] = useState<AiUsageSummary | null>(null)

  // Inline tag inputs per dimension
  const [draftTagByDim, setDraftTagByDim] = useState<Record<string, string>>({})
  const [savingTax, setSavingTax] = useState(false)
  const [savedTaxMsg, setSavedTaxMsg] = useState<string | null>(null)

  // Step 2: Retag all nuggets
  const [onlyUnclean, setOnlyUnclean] = useState(false)
  const [retagging, setRetagging] = useState(false)
  const [retagProgress, setRetagProgress] = useState<{
    done: number
    total: number
    message: string
  } | null>(null)
  const [retagError, setRetagError] = useState<string | null>(null)
  const [proposals, setProposals] = useState<RetagProposal[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [showOnlyChanged, setShowOnlyChanged] = useState(true)
  const [applying, setApplying] = useState(false)
  const [applyMsg, setApplyMsg] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)

  const loadTaxonomy = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/taxonomy', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        taxonomy: TagTaxonomy
        stats: TaxonomyStats
      }
      setTaxonomy(data.taxonomy)
      setStats(data.stats)
      setDirty(false)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadTaxonomy()
  }, [loadTaxonomy])

  const totalCanonicalTags = useMemo(
    () => taxonomy.dimensions.reduce((sum, d) => sum + d.tags.length, 0),
    [taxonomy],
  )

  const updateDimension = (index: number, patch: Partial<TagDimension>) => {
    setTaxonomy(prev => {
      const next = prev.dimensions.map((d, i) => (i === index ? { ...d, ...patch } : d))
      return { ...prev, dimensions: next }
    })
    setDirty(true)
    setSavedTaxMsg(null)
  }

  const removeDimension = (index: number) => {
    setTaxonomy(prev => ({
      ...prev,
      dimensions: prev.dimensions.filter((_, i) => i !== index),
    }))
    setDirty(true)
    setSavedTaxMsg(null)
  }

  const addDimension = () => {
    setTaxonomy(prev => {
      if (prev.dimensions.length >= 6) return prev
      const idx = prev.dimensions.length
      const name = `Dimension ${idx + 1}`
      return {
        ...prev,
        dimensions: [
          ...prev.dimensions,
          { id: slugifyDimensionId(name, idx), name, description: '', tags: [] },
        ],
      }
    })
    setDirty(true)
    setSavedTaxMsg(null)
  }

  const addTagsToDimension = (dimIndex: number, rawInput: string) => {
    const parts = rawInput
      .split(',')
      .map(p => cleanTagLabel(p))
      .filter(Boolean)
    if (parts.length === 0) return

    setTaxonomy(prev => {
      const existingLower = new Set(
        prev.dimensions.flatMap(d => d.tags.map(t => t.toLowerCase())),
      )
      const toAdd: string[] = []
      for (const part of parts) {
        const lower = part.toLowerCase()
        if (existingLower.has(lower)) continue
        existingLower.add(lower)
        toAdd.push(part)
      }
      if (toAdd.length === 0) return prev
      const next = prev.dimensions.map((d, i) =>
        i === dimIndex ? { ...d, tags: [...d.tags, ...toAdd] } : d,
      )
      return { ...prev, dimensions: next }
    })
    setDirty(true)
    setSavedTaxMsg(null)
  }

  const removeTagFromDimension = (dimIndex: number, tag: string) => {
    setTaxonomy(prev => ({
      ...prev,
      dimensions: prev.dimensions.map((d, i) =>
        i === dimIndex ? { ...d, tags: d.tags.filter(t => t !== tag) } : d,
      ),
    }))
    setDirty(true)
    setSavedTaxMsg(null)
  }

  const handleSaveTaxonomy = async () => {
    setSavingTax(true)
    setSavedTaxMsg(null)
    try {
      const res = await fetch('/api/admin/taxonomy', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taxonomy }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setProposeError(data.error || `Speichern fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      if (data.taxonomy) setTaxonomy(data.taxonomy)
      setDirty(false)
      setSavedTaxMsg('Taxonomie gespeichert — gilt ab sofort für /all und neue Nuggets.')
      void loadTaxonomy()
    } catch {
      setProposeError('Netzwerkfehler beim Speichern der Taxonomie.')
    } finally {
      setSavingTax(false)
    }
  }

  const handlePropose = async () => {
    if (proposing || retagging) return
    setProposing(true)
    setProposeError(null)
    setProposeProgress({ step: 0, totalSteps: 1, message: 'Starte Map-Reduce-Analyse…' })
    setRationale(null)
    setSavedTaxMsg(null)

    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      const res = await fetch('/api/admin/taxonomy/propose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          localModel: localModel || undefined,
          guidance: guidance.trim() || undefined,
        }),
        signal: ctrl.signal,
      })

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        setProposeError(errData.error || `Taxonomie-Vorschlag fehlgeschlagen (HTTP ${res.status}).`)
        return
      }

      const reader = res.body?.getReader()
      if (!reader) {
        setProposeError('Streaming-Antwort konnte nicht gelesen werden.')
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
            setProposeProgress({
              step: typeof evt.step === 'number' ? evt.step : 0,
              totalSteps: typeof evt.totalSteps === 'number' ? evt.totalSteps : 1,
              message: evt.message,
            })
          } else if (evt.type === 'error' && typeof evt.error === 'string') {
            setProposeError(evt.error)
          } else if (evt.type === 'result' && evt.taxonomy) {
            setTaxonomy(evt.taxonomy as TagTaxonomy)
            setDirty(true)
            if (typeof evt.rationale === 'string' && evt.rationale) {
              setRationale(evt.rationale)
            }
            if (evt.aiUsage) {
              const recorded = recordAiUsage(evt.aiUsage, 'Tag-Taxonomie (Map-Reduce)')
              if (recorded) setLastUsage(recorded)
            }
            setProposeProgress(null)
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setProposeError('Verbindungsfehler beim Taxonomie-Vorschlag.')
      }
    } finally {
      abortRef.current = null
      setProposing(false)
      setProposeProgress(null)
    }
  }

  const handleRetag = async () => {
    if (retagging || proposing || !hasActiveTaxonomy(taxonomy)) return
    setRetagging(true)
    setRetagError(null)
    setApplyMsg(null)
    setProposals([])
    setSelectedIds(new Set())
    setRetagProgress({ done: 0, total: stats?.totalNuggets ?? 0, message: 'Starte Klassifizierung…' })

    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      const res = await fetch('/api/admin/taxonomy/retag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taxonomy,
          provider,
          localModel: localModel || undefined,
          onlyUnclean,
        }),
        signal: ctrl.signal,
      })

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        setRetagError(errData.error || `Neu-Tagging fehlgeschlagen (HTTP ${res.status}).`)
        return
      }

      const reader = res.body?.getReader()
      if (!reader) {
        setRetagError('Streaming-Antwort konnte nicht gelesen werden.')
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
          if (evt.type === 'progress') {
            setRetagProgress({
              done: typeof evt.done === 'number' ? evt.done : 0,
              total: typeof evt.total === 'number' ? evt.total : 0,
              message: typeof evt.message === 'string' ? evt.message : 'Klassifiziere…',
            })
          } else if (evt.type === 'batch' && Array.isArray(evt.proposals)) {
            const incoming = evt.proposals as RetagProposal[]
            setProposals(prev => [...prev, ...incoming])
            setSelectedIds(prev => {
              const next = new Set(prev)
              for (const p of incoming) {
                if (p.changed) next.add(p.id)
              }
              return next
            })
            setRetagProgress(prev => ({
              done: typeof evt.done === 'number' ? evt.done : (prev?.done ?? 0),
              total: typeof evt.total === 'number' ? evt.total : (prev?.total ?? 0),
              message: `Verarbeitet: ${evt.done ?? 0}/${evt.total ?? 0} Nuggets…`,
            }))
          } else if (evt.type === 'batch_error' && typeof evt.error === 'string') {
            setRetagError(`Paket ${evt.batchIndex ?? '?'}: ${evt.error}`)
          } else if (evt.type === 'error' && typeof evt.error === 'string') {
            setRetagError(evt.error)
          } else if (evt.type === 'done') {
            if (evt.aiUsage) {
              const recorded = recordAiUsage(evt.aiUsage, 'Nuggets neu taggen')
              if (recorded) setLastUsage(recorded)
            }
            if (typeof evt.message === 'string') {
              setApplyMsg(evt.message)
            }
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setRetagError('Verbindungsfehler beim Neu-Tagging.')
      }
    } finally {
      abortRef.current = null
      setRetagging(false)
      setRetagProgress(null)
    }
  }

  const handleApply = async () => {
    const updates = proposals
      .filter(p => selectedIds.has(p.id))
      .map(p => ({ id: p.id, tags: p.newTags }))

    if (updates.length === 0) return

    setApplying(true)
    setRetagError(null)
    setApplyMsg(null)
    try {
      const res = await fetch('/api/admin/taxonomy/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates,
          ...(dirty ? { saveTaxonomy: taxonomy } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setRetagError(data.error || `Übernehmen fehlgeschlagen (HTTP ${res.status}).`)
        return
      }
      setApplyMsg(`✓ ${data.updatedCount ?? updates.length} Nuggets erfolgreich aktualisiert.`)
      setProposals([])
      setSelectedIds(new Set())
      setDirty(false)
      void loadTaxonomy()
    } catch {
      setRetagError('Netzwerkfehler beim Übernehmen der Tags.')
    } finally {
      setApplying(false)
    }
  }

  const cancelRunning = () => {
    abortRef.current?.abort()
  }

  const changedProposals = useMemo(
    () => proposals.filter(p => p.changed),
    [proposals],
  )
  const visibleProposals = showOnlyChanged ? changedProposals : proposals

  const toggleProposal = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAllChanged = () => {
    setSelectedIds(new Set(changedProposals.map(p => p.id)))
  }

  const clearSelection = () => {
    setSelectedIds(new Set())
  }

  return (
    <section
      className="p-4 rounded-2xl flex flex-col gap-4"
      style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
      aria-labelledby="taxonomy-section-heading"
    >
      {/* Header + live corpus summary */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2
            id="taxonomy-section-heading"
            className="text-base font-medium flex items-center gap-2"
            style={{ color: 'var(--ink)' }}
          >
            <Tags size={16} style={{ color: 'var(--accent)' }} />
            <span>Tag-Taxonomie &amp; Neu-Tagging</span>
          </h2>
          <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--muted)' }}>
            Lass ein KI-Modell (z. B. Gemma 4 lokal auf deinem Mac) aus allen Nuggets eine
            einheitliche Struktur mit 2–3 Dimensionen vorschlagen und ordne danach alle Nuggets
            sauber zu.
          </p>
        </div>
        {stats && !loading && (
          <div className="flex flex-wrap gap-1.5 text-[11px] tabular-nums">
            <span className="px-2 py-0.5 rounded-md" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
              {stats.totalNuggets} Nuggets
            </span>
            <span className="px-2 py-0.5 rounded-md" style={{ background: 'var(--bg)', color: 'var(--muted)' }}>
              {stats.distinctExistingTags} Tags im Bestand
            </span>
            {totalCanonicalTags > 0 && (
              <span className="px-2 py-0.5 rounded-md" style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}>
                {taxonomy.dimensions.length} Dim. · {totalCanonicalTags} kanonische Tags
              </span>
            )}
          </div>
        )}
      </div>

      {/* Model selector (defaults to saved choice; supports LM Studio Gemma 4, Claude, Gemini Neon) */}
      <LlmProviderPicker
        value={provider}
        onChange={setProvider}
        disabled={proposing || retagging || applying}
        label="KI-Modell für Taxonomie & Neu-Tagging"
      />

      {/* Step 1: Propose & Edit Taxonomy */}
      <div className="pt-3 flex flex-col gap-3" style={{ borderTop: '1px solid var(--border)' }}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-medium tracking-wider uppercase" style={{ color: 'var(--muted)' }}>
            Schritt 1 · Dimensionen &amp; Tag-Liste
          </span>
          {taxonomy.dimensions.length === 0 && (
            <button
              type="button"
              onClick={() => {
                setTaxonomy({ dimensions: DEFAULT_DIMENSION_SKELETON.map(d => ({ ...d, tags: [...d.tags] })) })
                setDirty(true)
              }}
              className="text-[11px] px-2.5 py-1 rounded-lg"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--bg)' }}
            >
              3 Standard-Dimensionen anlegen
            </button>
          )}
        </div>

        <input
          value={guidance}
          onChange={e => setGuidance(e.target.value)}
          disabled={proposing || retagging}
          placeholder="Optionaler Hinweis (z. B. „3 Dimensionen: Art des Textes, Schriftbereich, Thema; max. 25 Tags“)"
          className="w-full text-xs px-3 py-2 rounded-xl outline-none"
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            color: 'var(--ink)',
          }}
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePropose()}
            disabled={proposing || retagging || applying}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-xl transition-all active:scale-95 disabled:opacity-50"
            style={{ background: 'var(--accent)', color: 'white' }}
          >
            {proposing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            <span>{proposing ? 'Analysiert Bestand…' : '1. Taxonomie vorschlagen'}</span>
          </button>

          {proposing && (
            <button
              type="button"
              onClick={cancelRunning}
              className="text-xs px-2.5 py-2 rounded-xl"
              style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--bg)' }}
            >
              Abbrechen
            </button>
          )}

          {taxonomy.dimensions.length > 0 && (
            <button
              type="button"
              onClick={() => void handleSaveTaxonomy()}
              disabled={savingTax || proposing || retagging || !dirty}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl disabled:opacity-50"
              style={{
                background: dirty ? 'var(--accent-tint)' : 'var(--bg)',
                color: dirty ? 'var(--accent)' : 'var(--muted)',
                border: `1px solid ${dirty ? 'var(--accent)' : 'var(--border)'}`,
              }}
            >
              {savingTax ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              <span>{savingTax ? 'Speichert…' : dirty ? 'Taxonomie speichern' : 'Gespeichert'}</span>
            </button>
          )}
        </div>

        {proposeProgress && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 text-xs" style={{ color: 'var(--accent)' }}>
              <span className="flex items-center gap-1.5 min-w-0">
                <Loader2 size={12} className="animate-spin flex-shrink-0" />
                <span className="truncate">{proposeProgress.message}</span>
              </span>
              {proposeProgress.totalSteps > 1 && (
                <span className="tabular-nums flex-shrink-0">
                  {Math.min(100, Math.round((proposeProgress.step / proposeProgress.totalSteps) * 100))}%
                </span>
              )}
            </div>
            <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg)' }}>
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  background: 'var(--accent)',
                  width:
                    proposeProgress.totalSteps > 0 && proposeProgress.step > 0
                      ? `${Math.min(100, Math.round((proposeProgress.step / proposeProgress.totalSteps) * 100))}%`
                      : '8%',
                }}
              />
            </div>
          </div>
        )}
        {proposeError && (
          <p className="text-xs" style={{ color: 'var(--act-delete)' }}>
            {proposeError}
          </p>
        )}
        {savedTaxMsg && (
          <p className="text-xs flex items-center gap-1" style={{ color: 'var(--ul-green)' }}>
            <Check size={13} />
            <span>{savedTaxMsg}</span>
          </p>
        )}
        {rationale && (
          <div
            className="text-xs px-3 py-2.5 rounded-xl leading-relaxed"
            style={{ background: 'var(--accent-tint)', color: 'var(--ink)' }}
          >
            <strong style={{ color: 'var(--accent)' }}>Vorschlag-Begründung: </strong>
            {rationale}
          </div>
        )}

        {/* Editable Dimension Cards */}
        {taxonomy.dimensions.length > 0 && (
          <div className="flex flex-col gap-3 mt-1">
            {taxonomy.dimensions.map((dim, idx) => (
              <div
                key={`${dim.id}-${idx}`}
                className="p-3 rounded-xl flex flex-col gap-2"
                style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
              >
                <div className="flex items-center gap-2">
                  <input
                    value={dim.name}
                    onChange={e => updateDimension(idx, { name: e.target.value })}
                    aria-label={`Name Dimension ${idx + 1}`}
                    className="text-xs font-semibold px-2 py-1 rounded-lg outline-none flex-1 min-w-0"
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--ink)',
                    }}
                  />
                  <span className="text-[11px] tabular-nums flex-shrink-0" style={{ color: 'var(--muted)' }}>
                    {dim.tags.length} Tags
                  </span>
                  <button
                    type="button"
                    onClick={() => removeDimension(idx)}
                    aria-label={`Dimension ${dim.name} entfernen`}
                    title="Dimension entfernen"
                    className="p-1 rounded-lg flex-shrink-0"
                    style={{ color: 'var(--muted)' }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                <input
                  value={dim.description ?? ''}
                  onChange={e => updateDimension(idx, { description: e.target.value })}
                  placeholder="Kurze Beschreibung dieser Dimension (optional)…"
                  className="text-[11px] px-2 py-1 rounded-lg outline-none w-full"
                  style={{
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    color: 'var(--muted)',
                  }}
                />

                {/* Tag pills */}
                <div className="flex flex-wrap gap-1.5">
                  {dim.tags.map(tag => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full"
                      style={{
                        background: 'var(--surface)',
                        color: 'var(--ink)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        onClick={() => removeTagFromDimension(idx, tag)}
                        aria-label={`Tag ${tag} entfernen`}
                        className="opacity-60 hover:opacity-100"
                        style={{ color: 'var(--muted)' }}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>

                {/* Add tag input */}
                <form
                  onSubmit={e => {
                    e.preventDefault()
                    const val = draftTagByDim[dim.id] ?? ''
                    if (val.trim()) {
                      addTagsToDimension(idx, val)
                      setDraftTagByDim(prev => ({ ...prev, [dim.id]: '' }))
                    }
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    value={draftTagByDim[dim.id] ?? ''}
                    onChange={e => setDraftTagByDim(prev => ({ ...prev, [dim.id]: e.target.value }))}
                    placeholder="+ Tag hinzufügen (Komma für mehrere)…"
                    className="text-xs px-2.5 py-1 rounded-lg outline-none flex-1 min-w-0"
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      color: 'var(--ink)',
                    }}
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg flex-shrink-0"
                    style={{
                      background: 'var(--surface)',
                      color: 'var(--accent)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <Plus size={12} />
                    <span>Hinzufügen</span>
                  </button>
                </form>
              </div>
            ))}

            {taxonomy.dimensions.length < 6 && (
              <button
                type="button"
                onClick={addDimension}
                className="self-start inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg"
                style={{ color: 'var(--muted)', border: '1px dashed var(--border)' }}
              >
                <Plus size={12} />
                <span>Dimension hinzufügen</span>
              </button>
            )}
          </div>
        )}

        {/* Current corpus tags collapsible reference (noise-reduced native <details>) */}
        {stats && stats.topExistingTags.length > 0 && (
          <details className="text-xs">
            <summary
              className="cursor-pointer select-none py-1"
              style={{ color: 'var(--muted)' }}
            >
              Aktuelle Top-Tags im Bestand anzeigen ({stats.distinctExistingTags} verschiedene)
            </summary>
            <div className="flex flex-wrap gap-1.5 pt-2">
              {stats.topExistingTags.map(t => (
                <span
                  key={t.label}
                  className="text-[11px] px-2 py-0.5 rounded-full"
                  style={{ background: 'var(--warm)', color: 'var(--muted)' }}
                >
                  {t.label} · {t.count}
                </span>
              ))}
            </div>
          </details>
        )}
      </div>

      {/* Step 2: Retag all nuggets against the approved taxonomy */}
      {hasActiveTaxonomy(taxonomy) && (
        <div className="pt-3 flex flex-col gap-3" style={{ borderTop: '1px solid var(--border)' }}>
          <span className="text-xs font-medium tracking-wider uppercase" style={{ color: 'var(--muted)' }}>
            Schritt 2 · Bestehende Nuggets neu zuordnen
          </span>

          <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ink)' }}>
            <input
              type="checkbox"
              checked={onlyUnclean}
              onChange={e => setOnlyUnclean(e.target.checked)}
              disabled={retagging}
            />
            <span>
              Nur Nuggets ohne passende Taxonomie-Tags bearbeiten
              {stats && stats.nonCanonicalNuggets + stats.untaggedCount > 0
                ? ` (${stats.nonCanonicalNuggets + stats.untaggedCount} offen)`
                : ''}
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRetag()}
              disabled={retagging || proposing || applying}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-xl transition-all active:scale-95 disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'white' }}
            >
              {retagging ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>
                {retagging
                  ? 'Klassifiziert…'
                  : onlyUnclean
                    ? '2. Offene Nuggets neu taggen'
                    : '2. Alle Nuggets neu taggen'}
              </span>
            </button>

            {retagging && (
              <button
                type="button"
                onClick={cancelRunning}
                className="text-xs px-2.5 py-2 rounded-xl"
                style={{ color: 'var(--muted)', border: '1px solid var(--border)', background: 'var(--bg)' }}
              >
                Stoppen
              </button>
            )}
          </div>

          {/* Live progress bar */}
          {retagProgress && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs" style={{ color: 'var(--muted)' }}>
                <span>{retagProgress.message}</span>
                {retagProgress.total > 0 && (
                  <span className="tabular-nums">
                    {Math.round((retagProgress.done / retagProgress.total) * 100)}%
                  </span>
                )}
              </div>
              <div
                className="w-full h-1.5 rounded-full overflow-hidden"
                style={{ background: 'var(--bg)' }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    background: 'var(--accent)',
                    width:
                      retagProgress.total > 0
                        ? `${Math.min(100, Math.round((retagProgress.done / retagProgress.total) * 100))}%`
                        : '10%',
                  }}
                />
              </div>
            </div>
          )}

          {retagError && (
            <p className="text-xs" style={{ color: 'var(--act-delete)' }}>
              {retagError}
            </p>
          )}
          {applyMsg && (
            <p className="text-xs font-medium" style={{ color: 'var(--ul-green)' }}>
              {applyMsg}
            </p>
          )}

          {/* Review & Apply Diff List */}
          {proposals.length > 0 && (
            <div
              className="p-3 rounded-xl flex flex-col gap-2.5"
              style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span style={{ color: 'var(--ink)' }}>
                  <strong>{changedProposals.length}</strong> von {proposals.length} Nuggets geändert ·{' '}
                  <strong>{selectedIds.size}</strong> ausgewählt
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowOnlyChanged(v => !v)}
                    className="text-[11px] px-2 py-0.5 rounded-md"
                    style={{
                      background: 'var(--surface)',
                      color: 'var(--muted)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    {showOnlyChanged ? `Alle anzeigen (${proposals.length})` : `Nur geänderte (${changedProposals.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={selectAllChanged}
                    className="text-[11px] px-2 py-0.5 rounded-md"
                    style={{
                      background: 'var(--surface)',
                      color: 'var(--accent)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    Alle geänderten
                  </button>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="text-[11px] px-2 py-0.5 rounded-md"
                    style={{
                      background: 'var(--surface)',
                      color: 'var(--muted)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    Keine
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 max-h-80 overflow-y-auto pr-1">
                {visibleProposals.map(p => {
                  const checked = selectedIds.has(p.id)
                  return (
                    <label
                      key={p.id}
                      className="flex items-start gap-2.5 p-2 rounded-lg cursor-pointer"
                      style={{
                        background: 'var(--surface)',
                        border: `1px solid ${checked ? 'var(--accent)' : 'var(--border)'}`,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleProposal(p.id)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 flex flex-col gap-1">
                        <span className="text-xs font-medium truncate" style={{ color: 'var(--ink)' }}>
                          {p.title}
                        </span>
                        <div className="flex flex-wrap items-center gap-1 text-[11px]">
                          <span style={{ color: 'var(--muted)' }}>Alt:</span>
                          {p.oldTags.length > 0 ? (
                            p.oldTags.map(t => (
                              <span
                                key={`old-${t}`}
                                className="px-1.5 py-0.5 rounded"
                                style={{
                                  background: 'var(--warm)',
                                  color: 'var(--muted)',
                                  textDecoration: p.changed && !p.newTags.includes(t) ? 'line-through' : 'none',
                                }}
                              >
                                {t}
                              </span>
                            ))
                          ) : (
                            <span style={{ color: 'var(--muted)', opacity: 0.7 }}>(keine)</span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[11px]">
                          <span style={{ color: 'var(--accent)' }}>Neu:</span>
                          {p.newTags.map(t => (
                            <span
                              key={`new-${t}`}
                              className="px-1.5 py-0.5 rounded font-medium"
                              style={{
                                background: 'var(--accent-tint)',
                                color: 'var(--accent)',
                              }}
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      </div>
                    </label>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleApply()}
                  disabled={applying || retagging || selectedIds.size === 0}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-4 py-2.5 rounded-xl transition-all active:scale-95 disabled:opacity-50"
                  style={{ background: 'var(--accent)', color: 'white' }}
                >
                  {applying ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                  <span>
                    {applying
                      ? 'Übernimmt…'
                      : `Änderungen übernehmen (${selectedIds.size} Nuggets)`}
                  </span>
                </button>
                {lastUsage && (
                  <span className="text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
                    {formatAiUsageCompact(lastUsage)}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
