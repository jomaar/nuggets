import { NextRequest, NextResponse } from 'next/server'
import { writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { isOwner } from '@/lib/auth'
import { runPythonTool, PythonToolError } from '@/lib/pythonTools'

const MAX_AUDIO_BYTES = 25 * 1024 * 1024 // 25 MB cap
const THEOLOGICAL_PROMPT =
  'Paulus, Korinther, Thessalonicher, Galater, Römerbrief, Parusie, Hermeneutik, ' +
  'Verbalinspiration, Exegese, Septuaginta, N. T. Wright, dikaiosyne theou, ' +
  'theopneustos, koinonia, hilasmos, paidagogos, Neue Schöpfung, Rechtfertigung, Bibelversmechanik.'

function safeExt(filename: string, mime: string): string {
  const ext = path.extname(filename).toLowerCase()
  if (['.webm', '.m4a', '.mp4', '.wav', '.mp3', '.ogg', '.flac'].includes(ext)) return ext
  if (mime.includes('mp4') || mime.includes('m4a')) return '.m4a'
  if (mime.includes('wav')) return '.wav'
  if (mime.includes('ogg')) return '.ogg'
  if (mime.includes('mpeg')) return '.mp3'
  return '.webm'
}

/**
 * POST /api/brain/transcribe — owner-only privacy-first audio transcription.
 *
 * Strategy (no OpenAI required):
 *   1. If `WHISPER_API_URL` is configured (e.g. a local mlx-whisper / faster-whisper
 *      server on MacBook Max reachable over Tailscale HTTPS), forwards the audio there.
 *   2. Otherwise attempts local `python/transcribe_audio.py` (`mlx_whisper` on Apple Silicon).
 *   3. Returns a clear German 503 hint pointing to instant browser live dictation
 *      if neither local engine is installed on this host.
 */
export async function POST(req: NextRequest) {
  if (!(await isOwner())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return NextResponse.json({ error: 'Ungültige Audio-Anfrage.' }, { status: 400 })
  }

  const file = form.get('file')
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'Keine Audiodatei empfangen.' }, { status: 400 })
  }
  if (file.size > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: 'Audiodatei ist größer als 25 MB.' }, { status: 413 })
  }

  // 1. Remote/local Whisper HTTP server (e.g. MacBook Max over Tailscale)
  const whisperUrl = process.env.WHISPER_API_URL?.trim()
  if (whisperUrl) {
    try {
      const upstream = new FormData()
      upstream.append('file', file, file.name || `memo${safeExt('', file.type)}`)
      upstream.append('model', process.env.WHISPER_MODEL?.trim() || 'mlx-community/whisper-large-v3-turbo')
      upstream.append('language', 'de')
      upstream.append('prompt', THEOLOGICAL_PROMPT)

      const headers: Record<string, string> = {}
      const token = process.env.WHISPER_API_TOKEN?.trim() || process.env.LM_API_TOKEN?.trim()
      if (token) headers.Authorization = `Bearer ${token}`

      const res = await fetch(whisperUrl, {
        method: 'POST',
        headers,
        body: upstream,
        signal: AbortSignal.timeout(90_000),
      })
      if (!res.ok) {
        return NextResponse.json(
          { error: `Whisper-Server antwortete mit HTTP ${res.status}.` },
          { status: 502 },
        )
      }
      const data = (await res.json()) as { text?: string }
      const text = (data.text ?? '').trim()
      if (!text) return NextResponse.json({ error: 'Keine Sprache erkannt.' }, { status: 422 })
      return NextResponse.json({ text, engine: 'whisper-api' })
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Verbindung fehlgeschlagen'
      return NextResponse.json(
        { error: `Lokaler Whisper-Server nicht erreichbar (${detail}).` },
        { status: 503 },
      )
    }
  }

  // 2. Local Python mlx-whisper subprocess on Mac
  const tmpFile = path.join(
    tmpdir(),
    `nuggets-voice-${crypto.randomBytes(6).toString('hex')}${safeExt(file.name, file.type)}`,
  )
  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    await writeFile(tmpFile, buffer)

    const result = await runPythonTool<{ ok: boolean; text?: string; engine?: string; error?: string }>(
      'transcribe_audio.py',
      [tmpFile],
      { timeoutMs: 120_000 },
    )
    if (!result.ok || !result.text) {
      return NextResponse.json(
        {
          error:
            result.error ||
            'Lokale Audio-Transkription nicht verfügbar. Nutze die direkte Live-Spracheingabe im Browser.',
        },
        { status: 503 },
      )
    }
    return NextResponse.json({ text: result.text, engine: result.engine || 'mlx-whisper' })
  } catch (err) {
    const msg =
      err instanceof PythonToolError
        ? 'Lokales mlx-whisper ist auf diesem Host nicht eingerichtet. Nutze die direkte Live-Spracheingabe im Browser oder WHISPER_API_URL.'
        : 'Audio-Transkription fehlgeschlagen.'
    return NextResponse.json({ error: msg }, { status: 503 })
  } finally {
    await unlink(tmpFile).catch(() => {})
  }
}
