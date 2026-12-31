import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isOwner } from '@/lib/auth'
import { parseMarkScheme } from '@/lib/marking'
import { listMarkTemplates } from '@/lib/markTemplates'
import { generateLlmReply, parseLocalModel, parseProviderChoice, type LlmMessage } from '@/lib/llm'
import {
  buildDimensionReferenceBlock,
  parseMarkCoachResponse,
} from '@/lib/markCoach'

const MAX_SELECTED_CHARS = 2_400
const MAX_SURROUNDING_CHARS = 2_400
const MAX_QUESTION_CHARS = 1_000
const MAX_HISTORY_TURNS = 8

const COACH_JSON_SYSTEM = `Du bist ein ruhiger, hochpräziser Markier-Coach („Training on the Job“) für die persönliche Wissens- & Bibelstudien-App „Nuggets“.

Dein Ziel: Der Nutzer möchte KONSISTENT markieren lernen, damit seine Markierungen über das gesamte Wissensnetz („Denkspuren“) hinweg vergleichbar bleiben. Er tut sich mit 12 Farben/Stilen schwer und braucht klare, nachvollziehbare Entscheidungen.

Das unveränderliche Grundgesetz von Nuggets (Farbe = Dimension · Stil = Ebene):
- HIGHLIGHT (kind: "hl", farbige Fläche) markiert AUSSAGEN / GEDANKEN (Teilsätze, Kernaussagen, Pole — typischerweise 4–18 Wörter).
- UNTERSTREICHUNG (kind: "ul", farbige Linie) markiert SPRACHE / SIGNALE (einzelne Schlüsselwörter, Leitbegriffe, Konnektoren wie „denn/darum/wenn“, Negationen „nicht…sondern“, Imperative — typischerweise 1–5 Wörter).

Die 6 festen Dimensionen (Farbwerte bleiben app-weit identisch):
${buildDimensionReferenceBlock()}

Wichtige Coaching-Regeln:
1. WENIGER IST MEHR (kein Regenbogen!): Schlage für die markierte Stelle höchstens 1–4 wirklich tragende Markierungen vor (z. B. 1 präzises Highlight + 1–2 gezielte Unterstreichungen). Lass Fülltext unmarkiert!
2. STARTE MIT DEN 4 KERNFARBEN (Gelb = Kern/Wort, Grün = Zusage/Imperativ, Pink = Kontrast/Warnung/Negation, Blau = Aufbau/Konnektor). Nutze Orange nur bei echtem Schriftbezug/Beleg/Zitat und Lila nur, wenn eine echte offene Frage oder ein deutlicher Forschungs-/Denkimpuls im Text liegt (in Bibeltexten gehört „eigener Gedanke“ eher in einen Kommentar, nicht als lila Highlight).
3. EXAKTE ZITATE: Jedes "quote" MUSS buchstabengetreu als Teilstring im übergebenen markierten Text vorkommen! Keine Paraphrasen, keine Auslassungspunkte „…“.
4. VORLAGE EMPFEHLEN: Prüfe, welche der vorhandenen Vorlagen am besten zum Dokument passt (bei Bibelbüchern „Bibeltext“, bei Sekundärtext/Dossier „Exegese“, bei Debatten/Pro-Kontra „Position“). Nutze für "label" das kurze Etikett dieser Vorlage (z. B. "Kern", "Zusage", "Gebot", "Warnung", "Nicht", "Logik", "Wort", "Zitat").
5. LERN-EFFEKT: Erkläre bei jedem Vorschlag in 1–2 klaren, alltagstauglichen Sätzen WARUM genau diese Farbe und WARUM Highlight vs. Unterstreichung — damit der Nutzer das Muster beim nächsten Mal selbst erkennt.
6. Bei griechischen Begriffen immer Originalschrift, Transliteration und deutsche Grundbedeutung nennen.

Antworte AUSSCHLIESSLICH mit einem gültigen JSON-Objekt (ohne Markdown-Rahmen, ohne Vorwort) exakt in diesem Schema:
{
  "recommendedTemplate": "Bibeltext",
  "templateReason": "1 Satz, warum dieses Raster zum Dokument passt.",
  "ruleOfThumb": "1–2 Sätze als wiederverwendbare Faustregel für genau diese Art Textstelle.",
  "avoidTip": "1 Satz, welcher typische Markier-Fehler hier vermieden werden sollte.",
  "suggestions": [
    {
      "quote": "exakter Teilstring aus dem markierten Text",
      "kind": "hl",
      "color": "yellow",
      "label": "Kern",
      "why": "1–2 Sätze Begründung (Farbe + Highlight vs. Unterstreichung)."
    }
  ]
}`

const COACH_FOLLOWUP_SYSTEM = `Du bist der persönliche Markier-Coach („Training on the Job“) der Wissens- & Bibelstudien-App „Nuggets“.

Grundgesetz von Nuggets:
- Farbe = Dimension (bleibt über alle Texte hinweg gleich, damit Denkspuren konsistent auswertbar bleiben):
${buildDimensionReferenceBlock()}
- Stil = Ebene: Highlight (Fläche) = Aussage/Teilsatz · Unterstreichung (Linie) = Wort/Signal/Grammatik.

Beantworte die Rückfrage des Nutzers zur konkreten Markier-Entscheidung kurz, praxisnah und ehrlich auf Deutsch (kompaktes Markdown, keine Floskeln). Wenn zwei Farben vertretbar sind, erkläre klar die Faustregel für die Abgrenzung, damit der Nutzer künftig selbst sicher entscheiden kann. Bei griechischen Begriffen immer Originalschrift, Transliteration und deutsche Bedeutung nennen.`

/**
 * POST /api/mark-coach — owner-only contextual AI Marking Coach.
 *
 * Mode 1 (initial coaching, no `question`):
 *   Returns structured JSON advice (`MarkCoachAdvice`) with 1–4 directly
 *   applicable Highlight/Underline suggestions grounded in `selectedText`.
 *
 * Mode 2 (follow-up question, `question` present):
 *   Answers a specific follow-up ("Warum hier Grün statt Gelb?") in Markdown.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    nuggetId?: unknown
    selectedText?: unknown
    surroundingText?: unknown
    question?: unknown
    previousAdviceSummary?: unknown
    history?: unknown
    provider?: unknown
    localModel?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  const nuggetId = typeof body.nuggetId === 'string' ? body.nuggetId.trim() : ''
  const selectedText =
    typeof body.selectedText === 'string' ? body.selectedText.trim().slice(0, MAX_SELECTED_CHARS) : ''
  const surroundingText =
    typeof body.surroundingText === 'string'
      ? body.surroundingText.trim().slice(0, MAX_SURROUNDING_CHARS)
      : ''
  const question =
    typeof body.question === 'string' ? body.question.trim().slice(0, MAX_QUESTION_CHARS) : ''
  const previousAdviceSummary =
    typeof body.previousAdviceSummary === 'string'
      ? body.previousAdviceSummary.trim().slice(0, 3000)
      : ''
  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)

  if (!nuggetId || !selectedText) {
    return NextResponse.json(
      { error: 'nuggetId und markierte Textstelle sind erforderlich.' },
      { status: 400 },
    )
  }

  const [nugget, templates] = await Promise.all([
    prisma.nugget.findUnique({
      where: { id: nuggetId },
      select: {
        id: true,
        title: true,
        sourceLabel: true,
        contentHtml: true,
        markScheme: true,
        markTemplateId: true,
        domain: { select: { name: true } },
      },
    }),
    listMarkTemplates(),
  ])

  if (!nugget) {
    return NextResponse.json({ error: 'Nugget nicht gefunden.' }, { status: 404 })
  }

  const isBibleText = nugget.contentHtml.includes('data-verse=')
  const activeScheme = parseMarkScheme(nugget.markScheme)
  const activeTemplate = templates.find(t => t.id === nugget.markTemplateId) ?? null

  const templateOverview = templates
    .map(t => {
      const slots = Object.entries(t.scheme)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')
      return `- "${t.name}" (${t.description || 'Vorlage'}): ${slots}`
    })
    .join('\n')

  const docContext = [
    `Dokument: ${nugget.title || '(ohne Titel)'}`,
    nugget.sourceLabel ? `Quelle: ${nugget.sourceLabel}` : null,
    nugget.domain?.name ? `Domain: ${nugget.domain.name}` : null,
    `Texttyp: ${isBibleText ? 'Bibelbuch (Primärtext mit Versmarkern)' : 'Wissens-Nugget / Dossier / Notiz'}`,
    `Aktuelle Vorlage am Nugget: ${activeTemplate ? activeTemplate.name : Object.keys(activeScheme).length > 0 ? 'Eigenes benanntes Schema' : 'Keine Vorlage gesetzt'}`,
    '',
    'Verfügbare Vorlagen in dieser App:',
    templateOverview || '(Standard-Dimensionen)',
  ]
    .filter((line): line is string => line !== null)
    .join('\n')

  const passageBlock = [
    '--- Markierte Stelle (HIERFÜR Vorschläge erstellen) ---',
    selectedText,
    '--- Ende markierte Stelle ---',
    surroundingText && surroundingText !== selectedText
      ? `\n--- Unmittelbarer Kontext (nur zum Verständnis, NICHT markieren) ---\n${surroundingText}\n--- Ende Kontext ---`
      : '',
  ].join('\n')

  // Mode 2: Follow-up conversation turn
  if (question) {
    const history: LlmMessage[] = Array.isArray(body.history)
      ? body.history
          .filter(
            (m): m is LlmMessage =>
              Boolean(m) &&
              typeof m === 'object' &&
              ((m as LlmMessage).role === 'user' || (m as LlmMessage).role === 'assistant') &&
              typeof (m as LlmMessage).content === 'string' &&
              (m as LlmMessage).content.trim().length > 0,
          )
          .slice(-MAX_HISTORY_TURNS)
          .map(m => ({ role: m.role, content: m.content.trim().slice(0, 3000) }))
      : []

    const system = [
      COACH_FOLLOWUP_SYSTEM,
      '',
      docContext,
      '',
      passageBlock,
      previousAdviceSummary ? `\nBisherige Empfehlung des Markier-Coaches:\n${previousAdviceSummary}` : '',
    ].join('\n')

    try {
      const reply = await generateLlmReply({
        system,
        messages: [...history, { role: 'user', content: question }],
        maxTokens: 2048,
        temperature: 0.35,
        provider,
        localModel,
        operation: 'Markier-Coach Nachfrage',
      })
      return NextResponse.json({
        mode: 'followup',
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

  // Mode 1: Structured initial coaching
  const userPrompt = `${docContext}\n\n${passageBlock}\n\nAnalysiere diese markierte Stelle und gib mir einen klaren, sparsamen Markier-Vorschlag im geforderten JSON-Format.`

  try {
    const reply = await generateLlmReply({
      system: COACH_JSON_SYSTEM,
      messages: [{ role: 'user', content: userPrompt }],
      maxTokens: 2400,
      temperature: 0.25,
      provider,
      localModel,
      operation: 'Markier-Coach',
    })

    const advice = parseMarkCoachResponse(reply.text, selectedText)
    if (!advice) {
      return NextResponse.json(
        {
          error: 'Der Markier-Coach konnte die Antwort nicht strukturiert auswerten. Bitte erneut versuchen.',
        },
        { status: 502 },
      )
    }

    return NextResponse.json({
      mode: 'advice',
      advice,
      activeTemplateName: activeTemplate?.name ?? null,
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
