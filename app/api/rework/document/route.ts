import { NextRequest, NextResponse } from 'next/server'
import { isOwner } from '@/lib/auth'
import { CLAUDE_MODEL } from '@/lib/anthropic'
import { htmlToMarkdown } from '@/lib/content'
import { generateLlmReply, parseLocalModel, parseProviderChoice } from '@/lib/llm'
import { buildDocumentReworkInstruction } from '@/lib/documentRework'

export const dynamic = 'force-dynamic'
export const maxDuration = 180

const MAX_SOURCE_CHARS = 80_000
const MAX_CUSTOM_PROMPT_CHARS = 2_000
/** Keepalive interval so nginx's default 60 s proxy_read_timeout never fires during long rewrites. */
const KEEPALIVE_INTERVAL_MS = 5_000
/** Allow longer local/Gemini generation now that SSE keepalives prevent nginx 504s. */
const REWORK_TIMEOUT_MS = 90_000

const SYSTEM_PROMPT = `Du bist ein präziser, texttreuer Redakteur für persönliche Wissens-Nuggets (häufig Theologie, Exegese, Fachnotizen und Studien-Dossiers).

Aufgabe:
Überarbeite den gesamten übergebenen Markdown-Text gemäß den genannten Bearbeitungs-Anweisungen.

Verbindliche Regeln:
1. Bewahre die Sprache des Eingabetextes (in der Regel Deutsch) und den inhaltlichen Gehalt — erfinde keine neuen Fakten, Zitate oder Bibelstellen.
2. Bewahre Fachbegriffe, griechische/hebräische Wörter (inkl. Diakritika und Transliteration), Bibelstellen, Quellenangaben und direkte Zitate sorgfältig.
3. Bewahre alle vorhandenen Code-Blöcke mit dreifachen Backticks (insbesondere \`\`\`mermaid-Diagramme) sowie Markdown-Tabellen syntaktisch intakt, sofern die Anweisung nicht ausdrücklich etwas anderes verlangt.
4. Gib AUSSCHLIESSLICH das überarbeitete Markdown-Dokument zurück: keine Einleitung, kein Meta-Kommentar, kein Fazit über deine Änderungen und keinen umschließenden \`\`\`markdown-Codeblock um das Gesamtdokument.`

/** Strip an accidental outer ```markdown ... ``` wrapper emitted by some LLMs. */
function unwrapOuterMarkdownFence(text: string): string {
  const trimmed = text.trim()
  const match = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(trimmed)
  return match ? match[1].trim() : trimmed
}

/**
 * POST /api/rework/document — whole-nugget AI polish/restructuring.
 * Owner-only (uses `lib/llm.ts`: local LM Studio → Anthropic → Gemini).
 *
 * The client NEVER overwrites the original nugget with this result (doing so
 * would break highlights, bookmarks, and W3C text-quote anchors); instead the
 * user previews the returned Markdown and saves it as a NEW nugget.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: {
    contentHtml?: unknown
    contentMarkdown?: unknown
    actions?: unknown
    prompt?: unknown
    title?: unknown
    provider?: unknown
    localModel?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400 })
  }

  let sourceMarkdown = ''
  if (typeof body.contentMarkdown === 'string' && body.contentMarkdown.trim()) {
    sourceMarkdown = body.contentMarkdown.trim()
  } else if (typeof body.contentHtml === 'string' && body.contentHtml.trim()) {
    sourceMarkdown = htmlToMarkdown(body.contentHtml).trim()
  }

  if (!sourceMarkdown) {
    return NextResponse.json({ error: 'Kein Inhalt zum Überarbeiten vorhanden.' }, { status: 400 })
  }
  if (sourceMarkdown.length > MAX_SOURCE_CHARS) {
    return NextResponse.json(
      { error: `Der Text ist zu lang für eine Komplett-Überarbeitung (max. ${MAX_SOURCE_CHARS.toLocaleString('de-DE')} Zeichen).` },
      { status: 400 },
    )
  }

  const actionIds = Array.isArray(body.actions)
    ? body.actions.filter((a): a is string => typeof a === 'string')
    : []
  const customPrompt =
    typeof body.prompt === 'string'
      ? body.prompt.trim().slice(0, MAX_CUSTOM_PROMPT_CHARS)
      : ''
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)

  const instructions = buildDocumentReworkInstruction(actionIds, customPrompt)
  const userMessage = [
    title ? `Titel des Nuggets: ${title}` : null,
    'Bearbeitungs-Anweisungen:',
    instructions,
    '',
    'Originaltext (Markdown):',
    sourceMarkdown,
  ]
    .filter((part): part is string => part !== null)
    .join('\n')

  // Stream SSE with immediate start byte + periodic keepalive comments so
  // nginx's default 60 s proxy_read_timeout never aborts long whole-document
  // rewrites with HTTP 504. Uses CLAUDE_MODEL (Sonnet) instead of Opus for
  // faster, lower-cost document editing when Anthropic handles the request.
  const encoder = new TextEncoder()
  let closed = false
  let keepalive: ReturnType<typeof setInterval> | null = null

  const cleanup = () => {
    closed = true
    if (keepalive) {
      clearInterval(keepalive)
      keepalive = null
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(chunk))
        } catch {
          cleanup()
        }
      }

      // Flush headers + first byte immediately so nginx starts streaming right away.
      send(': started\n\n')
      keepalive = setInterval(() => send(': ping\n\n'), KEEPALIVE_INTERVAL_MS)

      try {
        const reply = await generateLlmReply({
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userMessage }],
          maxTokens: 8192,
          temperature: 0.3,
          provider,
          localModel,
          anthropicModel: CLAUDE_MODEL,
          timeoutMs: REWORK_TIMEOUT_MS,
          operation: 'Komplett-Überarbeitung',
        })

        const markdown = unwrapOuterMarkdownFence(reply.text)
        if (!markdown) {
          send(`data: ${JSON.stringify({ ok: false, error: 'KI lieferte ein leeres Ergebnis.' })}\n\n`)
        } else {
          send(
            `data: ${JSON.stringify({
              ok: true,
              markdown,
              provider: reply.provider,
              providerLabel: reply.providerLabel,
              model: reply.model,
              sourceChars: sourceMarkdown.length,
              resultChars: markdown.length,
              aiUsage: reply.aiUsage,
            })}\n\n`,
          )
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'KI-Überarbeitung fehlgeschlagen.'
        send(`data: ${JSON.stringify({ ok: false, error: message })}\n\n`)
      } finally {
        const wasClosed = closed
        cleanup()
        if (!wasClosed) {
          try {
            controller.close()
          } catch {
            /* stream already closed */
          }
        }
      }
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
