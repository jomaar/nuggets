'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowRight, Check, Compass, Copy, Languages, Search } from 'lucide-react'
import type { BibleLangPreference } from '@/lib/bibleRefs'
import { openKnowledgeCompass } from '@/components/KnowledgeCompass'

interface BibleDeepLinkFormProps {
  initialRef: string
  initialLang: BibleLangPreference
}

const LANG_OPTIONS: { value: BibleLangPreference; label: string; hint: string }[] = [
  { value: 'de', label: 'Deutsch (DE)', hint: 'Standard (Fallback NA28)' },
  { value: 'el', label: 'NA28 (Griechisch)', hint: 'Griechisch (Fallback DE)' },
  { value: 'ask', label: 'Auswahl zeigen', hint: 'DE & NA28 vergleichen' },
]

export default function BibleDeepLinkForm({ initialRef, initialLang }: BibleDeepLinkFormProps) {
  const router = useRouter()
  const [refInput, setRefInput] = useState(initialRef)
  const [lang, setLang] = useState<BibleLangPreference>(initialLang)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = refInput.trim()
    if (!trimmed) return
    const params = new URLSearchParams()
    params.set('ref', trimmed)
    if (lang !== 'de') params.set('lang', lang)
    router.push(`/bible?${params.toString()}`)
  }

  const copyTemplate = async (key: string, path: string) => {
    const full = `${window.location.origin}${path}`
    try {
      await navigator.clipboard.writeText(full)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1800)
    } catch { /* ignore clipboard failure */ }
  }

  return (
    <div className="flex flex-col gap-3">
      <form
        onSubmit={handleSubmit}
        className="rounded-2xl p-4 flex flex-col gap-3"
        style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <label
            htmlFor="bible-ref-input"
            className="text-xs font-semibold uppercase tracking-wider"
            style={{ color: 'var(--muted)' }}
          >
            Bibelstelle aufschlagen
          </label>
          <button
            type="button"
            onClick={() => openKnowledgeCompass('playbooks', 'bible-deeplink')}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg transition-opacity hover:opacity-80"
            style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
          >
            <Compass size={13} />
            Anleitung &amp; Kurzbefehl
          </button>
        </div>

        <div className="flex gap-2">
          <div className="relative flex-1 min-w-0">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--muted)' }}
            />
            <input
              id="bible-ref-input"
              type="text"
              value={refInput}
              onChange={e => setRefInput(e.target.value)}
              placeholder="z. B. Joh 3,16 · JOH 3:16 · 1 Kor 13,4 · Röm 8"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="w-full pl-9 pr-3 py-2.5 rounded-xl text-sm outline-none"
              style={{
                background: 'var(--bg)',
                color: 'var(--ink)',
                border: '1px solid var(--border)',
              }}
            />
          </div>
          <button
            type="submit"
            disabled={!refInput.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-medium transition-opacity disabled:opacity-45"
            style={{ background: 'var(--accent)', color: '#fff' }}
          >
            Öffnen
            <ArrowRight size={15} />
          </button>
        </div>

        {/* DE / NA28 / Chooser mode selector */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="inline-flex items-center gap-1 text-[11px] mr-1"
            style={{ color: 'var(--muted)' }}
          >
            <Languages size={13} />
            Ausgabe:
          </span>
          {LANG_OPTIONS.map(opt => {
            const active = lang === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setLang(opt.value)}
                title={opt.hint}
                className="text-xs px-3 py-1.5 rounded-xl font-medium transition-colors"
                style={
                  active
                    ? { background: 'var(--accent-tint)', color: 'var(--accent)', border: '1px solid var(--accent)' }
                    : { background: 'var(--bg)', color: 'var(--muted)', border: '1px solid var(--border)' }
                }
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </form>

      {/* Compact copyable URL patterns for Shortcuts / external links */}
      <div
        className="rounded-2xl p-3.5 flex flex-col gap-2"
        style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
            Deep-Link-Vorlagen (für Kurzbefehle &amp; Links)
          </span>
          <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
            Komma, Doppelpunkt, Kapitel-only &amp; Bibel-URLs
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {[
            { key: 'de', label: 'Standard (DE)', path: '/bible?ref=' },
            { key: 'el', label: 'NA28 (Griechisch)', path: '/bible?lang=el&ref=' },
            { key: 'ask', label: 'DE / NA28 wählen', path: '/bible?lang=ask&ref=' },
          ].map(item => (
            <button
              key={item.key}
              type="button"
              onClick={() => copyTemplate(item.key, item.path)}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left transition-opacity hover:opacity-85"
              style={{ background: 'var(--bg)', border: '1px solid var(--border)' }}
            >
              <div className="min-w-0">
                <span className="block text-xs font-semibold" style={{ color: 'var(--ink)' }}>
                  {item.label}
                </span>
                <code className="block text-[11px] truncate" style={{ color: 'var(--muted)' }}>
                  {item.path}
                </code>
              </div>
              <span className="flex-shrink-0" style={{ color: copiedKey === item.key ? 'var(--accent)' : 'var(--muted)' }}>
                {copiedKey === item.key ? <Check size={14} /> : <Copy size={14} />}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
