import { NextRequest, NextResponse } from 'next/server'
import { isOwner } from '@/lib/auth'
import { askBrain } from '@/lib/brainRag'
import { parseLocalModel, parseProviderChoice, type LlmMessage } from '@/lib/llm'

const MAX_QUESTION_CHARS = 4_000

/**
 * POST /api/brain/chat — owner-only global "Frag dein Brain" RAG conversation
 * across the entire Nuggets corpus (embeddings + full-text + concepts +
 * anchors + comments + insights), backed by `lib/llm.ts`.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: { question?: unknown; history?: unknown; provider?: unknown; localModel?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Ungültige Anfrage' }, { status: 400 })
  }

  const question = typeof body.question === 'string' ? body.question.trim().slice(0, MAX_QUESTION_CHARS) : ''
  const provider = parseProviderChoice(body.provider)
  const localModel = parseLocalModel(body.localModel)
  if (!question) {
    return NextResponse.json({ error: 'Bitte eine Frage oder einen Gedanken eingeben.' }, { status: 400 })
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
        .slice(-10)
        .map(m => ({ role: m.role, content: m.content.trim().slice(0, 4000) }))
    : []

  try {
    const reply = await askBrain({ question, history, provider, localModel })
    return NextResponse.json(reply)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Brain-Anfrage fehlgeschlagen.'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
