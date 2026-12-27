import { generateLlmReply } from '@/lib/llm'
import { parseMarkdownFrontmatter } from '@/lib/dossierMeta'

/**
 * Shared types, JSON helpers, and on-demand distillation logic for the
 * "Fäden-Inbox" (ChatBrain Phase C / Stufe 4).
 */

export type InboxKind =
  | 'raw_transcript'
  | 'voice_memo'
  | 'dossier_draft'
  | 'concept_link'
  | 'bridge'
  | 'tension'
  | 'synthesis'

export type InboxStatus = 'queued' | 'processing' | 'ready' | 'applied' | 'dismissed'

export interface InboxPayload {
  domainSlug?: string
  tags?: string[]
  dossierMeta?: {
    id?: string
    date?: string
    corpusScope?: string[]
    personalAnchors?: string[]
  }
  nuggetId?: string
  nuggetTitle?: string
  conceptId?: string
  conceptLabel?: string
  anchorConceptId?: string
  sourceNuggetIds?: string[]
  appliedUrl?: string
  appliedNuggetId?: string
  appliedInsightId?: string
}

export interface InboxItemView {
  id: string
  kind: InboxKind
  status: InboxStatus
  title: string
  body: string
  payload: InboxPayload
  sourceNuggetId: string | null
  model: string | null
  createdAt: string
  updatedAt: string
}

const VALID_KINDS = new Set<string>([
  'raw_transcript',
  'voice_memo',
  'dossier_draft',
  'concept_link',
  'bridge',
  'tension',
  'synthesis',
])

const VALID_STATUSES = new Set<string>(['queued', 'processing', 'ready', 'applied', 'dismissed'])

export function isValidInboxKind(k: unknown): k is InboxKind {
  return typeof k === 'string' && VALID_KINDS.has(k)
}

export function isValidInboxStatus(s: unknown): s is InboxStatus {
  return typeof s === 'string' && VALID_STATUSES.has(s)
}

export function parseInboxPayload(raw: string | null | undefined): InboxPayload {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as InboxPayload)
      : {}
  } catch {
    return {}
  }
}

export function serializeInboxItem(row: {
  id: string
  kind: string
  status: string
  title: string
  body: string
  payload: string
  sourceNuggetId: string | null
  model: string | null
  createdAt: Date
  updatedAt: Date
}): InboxItemView {
  return {
    id: row.id,
    kind: (VALID_KINDS.has(row.kind) ? row.kind : 'synthesis') as InboxKind,
    status: (VALID_STATUSES.has(row.status) ? row.status : 'ready') as InboxStatus,
    title: row.title,
    body: row.body,
    payload: parseInboxPayload(row.payload),
    sourceNuggetId: row.sourceNuggetId,
    model: row.model,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

const DISTILL_SYSTEM_PROMPT = `Du verdichtest ein rohes Studien-Gesprächsprotokoll oder einen gesprochenen Gedanken-Monolog zu einem klaren, strukturierten Wissens-Dossier im Markdown-Format mit YAML-Frontmatter.

Ausgabeformat (EXAKT dieses Format, ohne umschließende Code-Zäune):
---
title: "Prägnanter deutscher Titel"
date: "YYYY-MM-DD"
corpus_scope:
  - "Behandelter Text- oder Themenbereich (falls erkennbar)"
tags:
  - "Tag1"
  - "Tag2"
personal_anchors:
  - "Prägnanter persönlicher Leitgedanke / Metapher aus dem Material"
---

## Abschnitt 1: ...
...

Verbindliche Regeln:
1. Streiche Redundanzen, Füllwörter und Chat-Geplänkel — bewahre jede substanzielle Einsicht, jeden Einwand, jede Bibelstelle und jede persönliche Formulierung/Metapher.
2. Griechische oder hebräische Begriffe immer mit Originalschrift, Transliteration und kurzer deutscher Übersetzung; längere Bibelzitate als Blockquote mit *wörtlich:* und *sinngemäß:*.
3. Nutze klare H2/H3-Überschriften und bei Vergleichen knappe Markdown-Tabellen.
4. Wenn mehrere griechische/hebräische Begriffe vorkommen, ergänze am Ende eine knappe Glossar-Tabelle (| Griechisch | Transliteration | Bedeutung | Kontext / Beleg |).
5. Antworte AUSSCHLIESSLICH mit dem fertigen Markdown-Dokument ab \`---\`.`

/**
 * Distill raw transcript or voice monologue into a structured Markdown dossier
 * draft with YAML frontmatter via the configured LLM (`lib/llm.ts`).
 * Used both by on-demand "Jetzt verdichten" in `/brain` and by `scripts/faeden-weber.ts`.
 */
export async function distillRawToDossier(args: {
  title?: string
  rawText: string
  kind: 'raw_transcript' | 'voice_memo'
}): Promise<{
  title: string
  markdown: string
  tags: string[]
  dossierMeta: InboxPayload['dossierMeta']
  modelLabel: string
}> {
  const today = new Date().toISOString().slice(0, 10)
  const capped = args.rawText.trim().slice(0, 36_000)

  const reply = await generateLlmReply({
    system: DISTILL_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content:
          `Heutiges Datum: ${today}\n` +
          `Quelltyp: ${args.kind === 'voice_memo' ? 'Gesprochene Sprachnotiz / Monolog' : 'Roh-Gesprächsprotokoll'}\n` +
          (args.title ? `Arbeitstitel: ${args.title}\n` : '') +
          `\n--- Rohmaterial ---\n${capped}\n--- Ende ---`,
      },
    ],
    maxTokens: 3200,
    temperature: 0.25,
  })

  // Unwrap accidental outer markdown fence if a model added one
  let cleaned = reply.text.trim()
  if (/^```(?:markdown|md)?\s*\n/i.test(cleaned) && /\n```\s*$/.test(cleaned)) {
    cleaned = cleaned.replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim()
  }

  const parsed = parseMarkdownFrontmatter(cleaned)
  return {
    title: parsed.title || args.title || 'Verdichtetes Dossier',
    markdown: cleaned,
    tags: parsed.tags,
    dossierMeta: parsed.meta ?? undefined,
    modelLabel: `${reply.providerLabel} · ${reply.model}`,
  }
}
