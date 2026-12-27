'use client'

import { useEffect, useRef, useState } from 'react'
import { Mic, Square, AudioLines, Loader2 } from 'lucide-react'

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: SpeechRecognitionEventLike) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

interface VoiceRecorderButtonProps {
  /** Called with finalized transcribed text to append into the caller's input. */
  onTranscript: (text: string) => void
  /** Optional live interim preview while dictating. */
  onInterim?: (text: string) => void
  /** Optional error callback. */
  onError?: (msg: string) => void
  disabled?: boolean
  /** Show secondary local Whisper audio-memo button alongside live dictation. */
  showWhisperMemo?: boolean
}

/**
 * Dual-mode Voice-First input control ("Einfach drauflosreden"):
 *   1. Instant browser dictation via Web Speech API (`de-DE`, zero backend setup,
 *      works on Safari iOS/macOS and Chromium).
 *   2. Optional Audio-Memo recording (`MediaRecorder` → `POST /api/brain/transcribe`)
 *      for privacy-first local `mlx-whisper` transcription with theological vocabulary.
 */
export default function VoiceRecorderButton({
  onTranscript,
  onInterim,
  onError,
  disabled,
  showWhisperMemo = true,
}: VoiceRecorderButtonProps) {
  const [dictating, setDictating] = useState(false)
  const [recordingMemo, setRecordingMemo] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])

  useEffect(() => {
    return () => {
      try { recognitionRef.current?.stop() } catch { /* ignore */ }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try { mediaRecorderRef.current.stop() } catch { /* ignore */ }
      }
    }
  }, [])

  const toggleDictation = () => {
    onError?.('')
    if (dictating) {
      try { recognitionRef.current?.stop() } catch { /* ignore */ }
      setDictating(false)
      onInterim?.('')
      return
    }

    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      onError?.('Live-Spracherkennung wird in diesem Browser nicht unterstützt. Nutze alternativ die Audio-Aufnahme (Whisper).')
      return
    }

    const rec = new Ctor()
    rec.lang = 'de-DE'
    rec.continuous = true
    rec.interimResults = true

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      let finalChunk = ''
      let interimChunk = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i]
        const text = res[0]?.transcript ?? ''
        if (res.isFinal) finalChunk += text
        else interimChunk += text
      }
      if (finalChunk.trim()) onTranscript(finalChunk.trim())
      onInterim?.(interimChunk.trim())
    }

    rec.onerror = (e: { error: string }) => {
      if (e.error === 'not-allowed') {
        onError?.('Mikrofon-Zugriff wurde verweigert.')
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        onError?.(`Spracheingabe unterbrochen (${e.error}).`)
      }
      setDictating(false)
      onInterim?.('')
    }

    rec.onend = () => {
      setDictating(false)
      onInterim?.('')
    }

    recognitionRef.current = rec
    try {
      rec.start()
      setDictating(true)
    } catch {
      onError?.('Spracheingabe konnte nicht gestartet werden.')
      setDictating(false)
    }
  }

  const toggleWhisperMemo = async () => {
    onError?.('')
    if (recordingMemo) {
      mediaRecorderRef.current?.stop()
      setRecordingMemo(false)
      return
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError?.('Audio-Aufnahme wird in diesem Browser nicht unterstützt.')
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : ''
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      chunksRef.current = []

      recorder.ondataavailable = ev => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data)
      }
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop())
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        if (blob.size === 0) return
        setTranscribing(true)
        try {
          const ext = blob.type.includes('mp4') ? 'm4a' : 'webm'
          const form = new FormData()
          form.append('file', blob, `memo.${ext}`)
          const res = await fetch('/api/brain/transcribe', { method: 'POST', body: form })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) {
            onError?.(data.error || `Transkription fehlgeschlagen (HTTP ${res.status}).`)
            return
          }
          if (typeof data.text === 'string' && data.text.trim()) {
            onTranscript(data.text.trim())
          }
        } catch {
          onError?.('Netzwerkfehler bei der Audio-Transkription.')
        } finally {
          setTranscribing(false)
        }
      }

      mediaRecorderRef.current = recorder
      recorder.start()
      setRecordingMemo(true)
    } catch {
      onError?.('Mikrofon konnte nicht geöffnet werden.')
    }
  }

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={toggleDictation}
        disabled={disabled || recordingMemo || transcribing}
        aria-pressed={dictating}
        aria-label={dictating ? 'Spracheingabe stoppen' : 'Direkt diktieren (Live-Spracheingabe)'}
        title={dictating ? 'Diktat stoppen' : 'Direkt diktieren (Live)'}
        className="flex items-center justify-center w-9 h-9 rounded-xl transition-all disabled:opacity-40"
        style={
          dictating
            ? { background: 'var(--act-delete)', color: '#fff', border: '1px solid var(--act-delete)' }
            : { background: 'var(--surface)', color: 'var(--accent)', border: '1px solid var(--border)' }
        }
      >
        {dictating ? <Square size={15} /> : <Mic size={16} />}
      </button>

      {showWhisperMemo && (
        <button
          type="button"
          onClick={toggleWhisperMemo}
          disabled={disabled || dictating || transcribing}
          aria-pressed={recordingMemo}
          aria-label={recordingMemo ? 'Audio-Memo stoppen & transkribieren' : 'Audio-Memo aufnehmen (lokales Whisper)'}
          title={recordingMemo ? 'Aufnahme beenden & transkribieren' : 'Audio-Memo (lokales mlx-whisper)'}
          className="flex items-center justify-center w-9 h-9 rounded-xl transition-all disabled:opacity-40"
          style={
            recordingMemo
              ? { background: 'var(--act-delete)', color: '#fff', border: '1px solid var(--act-delete)' }
              : { background: 'var(--surface)', color: 'var(--muted)', border: '1px solid var(--border)' }
          }
        >
          {transcribing ? (
            <Loader2 size={15} className="animate-spin" />
          ) : recordingMemo ? (
            <Square size={14} />
          ) : (
            <AudioLines size={16} />
          )}
        </button>
      )}
    </div>
  )
}
