import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { parseDossierMeta } from '@/lib/dossierMeta'
import { generateLlmReply, parseLocalModel, parseProviderChoice, type LlmMessage } from '@/lib/llm'

const MAX_SECTION_CHARS = 16_000
const MAX_QUESTION_CHARS = 2_000
const MAX_HISTORY_TURNS = 10

const SYSTEM_PROMPT = `Du bist ein sachlicher, historisch-philologischer Studienbegleiter für persönliche Wissens-Dossiers und Bibelstudien.

Verbindliche Arbeitsregeln:
1. Antworte klar, präzise und textnah auf Deutsch — direkt bezogen auf den übergebenen Abschnitt des Dossiers.
2. Übersetzungspflicht: Nenne bei JEDEM griechischen oder hebräischen Begriff immer (a) die Originalschrift, (b) die Transliteration und (c) eine knappe deutsche Übersetzung bzw. Grundbedeutung.
3. Unterscheide transparent zwischen breitem historisch-kritischem Forschungskonsens, begründeten Alternativ-/Minderheitspositionen und offenen Fragen.
4. Strukturiere Antworten ruhig in kompaktem Markdown (kurze Absätze, ggf. knappe Aufzählungen; keine ausschweifenden Floskeln oder generischen Einleitungen).
5. Erfinde keine Bibelstellen oder Zitate; wenn etwas unsicher oder textkritisch umstritten ist, benenne es explizit.`

/**
 * POST /api/ask — contextual AI Q&A for a specific section (H2/H3) of a nugget.
 * Owner-only (guards paid/private LLM endpoints).
 *
 * Body:
 *   { nuggetId, sectionHeading, sectionText, question, history? }
 * Returns:
 *   { answer, provider, providerLabel, model }
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    nuggetId?: unknown
    sectionHeading?: unknown
    sectionText?: unknown
    question?: unknown
    history?: unknown
    provider?: unknown
    localModel?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 })
  }

  const nuggetId = typeof body.nuggetId === 'string' ? body.nuggetId.trim() : ''
  const sectionHeading = typeof body.sectionHeading === 'string' ? body.sectionHeading.trim().slice(0, 240) : ''
  const sectionText = typeof body.sectionText === 'string' ? body.sectionText.trim().slice(0, MAX_SECTION_CHARS) : ''
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, MAX_QUESTION_CHARS) : ''
  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)

  if (!nuggetId || !question) {
    return NextResponse.json({ error: 'nuggetId und Frage sind erforderlich.' }, { status: 400 })
  }

  const nugget = await prisma.nugget.findUnique({
    where: { id: nuggetId },
    select: {
      id: true,
      title: true,
      dossierMeta: true,
      tags: true,
      domain: { select: { name: true } },
    },
  })
  if (!nugget) {
    return NextResponse.json({ error: 'Nugget nicht gefunden.' }, { status: 404 })
  }

  const meta = parseDossierMeta(nugget.dossierMeta)
  let tags: string[] = []
  try {
    const parsed = JSON.parse(nugget.tags || '[]')
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
  } catch {
    /* ignore malformed tags */
  }

  // Build compact document + section framing as the first user turn context.
  const contextLines: string[] = [
    `Dossier / Nugget: ${nugget.title || '(ohne Titel)'}`,
  ]
  if (nugget.domain?.name) contextLines.push(`Domain: ${nugget.domain.name}`)
  if (tags.length > 0) contextLines.push(`Tags: ${tags.join(', ')}`)
  if (meta?.corpusScope?.length) {
    contextLines.push(`Corpus-Umfang: ${meta.corpusScope.join(' · ')}`)
  }
  if (meta?.personalAnchors?.length) {
    contextLines.push(`Persönliche gedankliche Anker: ${meta.personalAnchors.join(' · ')}`)
  }
  if (sectionHeading) {
    contextLines.push(`Aktueller Abschnitt: ${sectionHeading}`)
  }

  const history: LlmMessage[] = Array.isArray(body.history)
    ? body.history
        .filter((m): m is LlmMessage =>
          Boolean(m) &&
          typeof m === 'object' &&
          ((m as LlmMessage).role === 'user' || (m as LlmMessage).role === 'assistant') &&
          typeof (m as LlmMessage).content === 'string' &&
          (m as LlmMessage).content.trim().length > 0,
        )
        .slice(-MAX_HISTORY_TURNS)
        .map(m => ({ role: m.role, content: m.content.trim().slice(0, 4000) }))
    : []

  const sectionBlock = sectionText
    ? `\n\n--- Abschnittstext ---\n${sectionText}\n--- Ende Abschnitt ---`
    : ''

  const systemWithContext = `${SYSTEM_PROMPT}\n\nKontext des aktuellen Dokuments:\n${contextLines.join('\n')}${sectionBlock}`

  const messages: LlmMessage[] = [
    ...history,
    { role: 'user', content: question },
  ]

  try {
    const reply = await generateLlmReply({
      system: systemWithContext,
      messages,
      maxTokens: 4096,
      temperature: 0.35,
      provider,
      localModel,
      geminiThinkingLevel: 'MEDIUM',
      operation: 'Abschnitt fragen',
    })

    return NextResponse.json({
      answer: reply.text,
      provider: reply.provider,
      providerLabel: reply.providerLabel,
      model: reply.model,
      aiUsage: reply.aiUsage,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'KI-Anfrage fehlgeschlagen.'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
