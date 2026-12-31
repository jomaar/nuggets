'use client'

import { useState, useEffect, useRef, useCallback, type RefObject } from 'react'
import { locateSpeechOffset, stripOriginalLanguageQuotes, type SpeechSegment } from '@/lib/speechText'

const LANG_TAG: Record<SpeechSegment['lang'], string> = { de: 'de-DE', en: 'en-US', la: 'la' }

/** How much visible text to sample from the first visible line to locate it in the spoken text. */
const PROBE_LEN = 320

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD',
  'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
])

const SKIPPED_TAGS = new Set(['SVG', 'STYLE', 'SCRIPT', 'NOSCRIPT'])

export type SpeechStatus = 'idle' | 'loading' | 'playing' | 'paused'

export interface SpeechControls {
  status: SpeechStatus
  error: string | null
  toggle: () => void
  stop: () => void
}

/** Excludes rendered Mermaid SVG internals and hidden chrome from prose traversal. */
function isSkippedTextNode(node: Text, root: HTMLElement): boolean {
  for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
    if (SKIPPED_TAGS.has(el.tagName)) return true
    if (el.classList.contains('mermaid-diagram')) return true
    if (el.getAttribute('aria-hidden') === 'true') return true
  }
  return false
}

function nearestBlock(node: Node, root: HTMLElement): Node {
  for (let el = node.parentNode; el && el !== root; el = el.parentNode) {
    if (el.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((el as Element).tagName)) return el
  }
  return root
}

/** Non-whitespace token vertical bounds for a slice of a single text node. */
function tokenRect(range: Range, node: Text, start: number, end: number): DOMRect | null {
  range.setStart(node, start)
  range.setEnd(node, end)
  const rects = range.getClientRects()
  for (let i = 0; i < rects.length; i++) {
    if (rects[i].height > 0) return rects[i]
  }
  return null
}

interface TextToken {
  start: number
  end: number
}

function tokenizeTextNode(value: string): TextToken[] {
  const tokens: TextToken[] = []
  const re = /\S+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(value)) !== null) {
    tokens.push({ start: m.index, end: m.index + m[0].length })
  }
  return tokens
}

/**
 * Finds the start offset of the first word in `node` that meets `predicate`
 * (monotonically non-decreasing with document order, e.g. line midpoint >= topY).
 * Binary search keeps even a giant single-`<p>` Bible book to ~15 rect reads.
 */
function findFirstTokenOffset(
  range: Range,
  node: Text,
  tokens: TextToken[],
  predicate: (rect: DOMRect) => boolean,
): number | null {
  if (tokens.length === 0) return null

  const firstRect = tokenRect(range, node, tokens[0].start, tokens[0].end)
  if (firstRect && predicate(firstRect)) return tokens[0].start

  const lastRect = tokenRect(range, node, tokens[tokens.length - 1].start, tokens[tokens.length - 1].end)
  if (!lastRect || !predicate(lastRect)) return null

  let lo = 0
  let hi = tokens.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const rect = tokenRect(range, node, tokens[mid].start, tokens[mid].end)
    if (rect && predicate(rect)) hi = mid
    else lo = mid + 1
  }
  return tokens[lo].start
}

interface VisibleSample {
  probe: string
  domRatio: number
}

/**
 * Samples the nugget prose starting at the first line visibly below `topY`
 * using pure DOM Range geometry (`getBoundingClientRect` / `getClientRects`).
 *
 * Deliberately does NOT use `caretPositionFromPoint` / `caretRangeFromPoint`:
 * the "Vorlesen" button lives inside the native modal `<dialog>` settings sheet
 * (`NuggetSettingsSheet`, opened via `showModal()`), which sits in the top
 * layer over the entire viewport and makes the document `inert` — hit-testing
 * APIs always hit the dialog instead of `contentRef` and returned offset 0.
 * Range geometry is unaffected by top-layer dialogs or overlays.
 */
function sampleFromFirstVisibleLine(root: HTMLElement, topY: number): VisibleSample | null {
  const rootRect = root.getBoundingClientRect()
  if (rootRect.top >= topY) return null // reading area starts at/below topY — start at 0
  if (rootRect.bottom <= topY) return null // entire nugget scrolled above topY

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let n: Node | null
  while ((n = walker.nextNode())) {
    const t = n as Text
    if (!isSkippedTextNode(t, root)) nodes.push(t)
  }
  if (nodes.length === 0) return null

  const range = document.createRange()
  let hitIdx = -1
  let hitOffset = 0
  let fallbackIdx = -1
  let fallbackOffset = 0

  for (let i = 0; i < nodes.length; i++) {
    const t = nodes[i]
    const value = t.nodeValue ?? ''
    if (!value.trim()) continue

    range.selectNodeContents(t)
    const rect = range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    if (rect.bottom <= topY) continue

    const tokens = tokenizeTextNode(value)
    if (tokens.length === 0) continue

    // Primary criterion: at least half of the line's height is below the sticky bar
    // (avoids starting on a 2 px sliver of the scrolled-past line peeking out).
    if (rect.top >= topY) {
      hitIdx = i
      hitOffset = tokens[0].start
      break
    }

    const visibleOffset = findFirstTokenOffset(range, t, tokens, r => (r.top + r.bottom) / 2 >= topY)
    if (visibleOffset !== null) {
      hitIdx = i
      hitOffset = visibleOffset
      break
    }

    // Remember the first partially-visible token as fallback (e.g. very bottom of nugget).
    if (fallbackIdx === -1) {
      const partialOffset = findFirstTokenOffset(range, t, tokens, r => r.bottom > topY)
      if (partialOffset !== null) {
        fallbackIdx = i
        fallbackOffset = partialOffset
      }
    }
  }

  const startIdx = hitIdx !== -1 ? hitIdx : fallbackIdx
  const startOffset = hitIdx !== -1 ? hitOffset : fallbackOffset
  if (startIdx === -1) return null

  let domOffset = 0
  let domTotalLen = 0
  let probe = ''
  let prevBlock: Node | null = null
  let prevNode: Text | null = null

  for (let i = 0; i < nodes.length; i++) {
    const t = nodes[i]
    const value = t.nodeValue ?? ''
    domTotalLen += value.length
    if (i < startIdx) {
      domOffset += value.length
      continue
    }
    if (i === startIdx) {
      domOffset += Math.min(startOffset, value.length)
      probe = value.slice(startOffset)
      prevBlock = nearestBlock(t, root)
      prevNode = t
      continue
    }
    if (probe.length < PROBE_LEN) {
      const block = nearestBlock(t, root)
      const needsSpace =
        block !== prevBlock ||
        t.previousSibling?.nodeName === 'BR' ||
        prevNode?.nextSibling?.nodeName === 'BR'
      if (needsSpace && probe.length > 0 && !/\s$/.test(probe)) probe += ' '
      probe += value
      prevBlock = block
      prevNode = t
    }
  }

  return {
    probe: probe.slice(0, PROBE_LEN),
    domRatio: domTotalLen > 0 ? domOffset / domTotalLen : 0,
  }
}

/** Extracts readable prose from `root` (block-spaced, skipping Mermaid SVGs) for the non-owner fallback. */
function extractReadableDomText(root: HTMLElement): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let out = ''
  let prevBlock: Node | null = null
  let prevNode: Text | null = null
  let n: Node | null
  while ((n = walker.nextNode())) {
    const t = n as Text
    if (isSkippedTextNode(t, root)) continue
    const value = t.nodeValue ?? ''
    if (!value) continue
    const block = nearestBlock(t, root)
    if (prevBlock !== null) {
      const needsBreak =
        block !== prevBlock ||
        t.previousSibling?.nodeName === 'BR' ||
        prevNode?.nextSibling?.nodeName === 'BR'
      if (needsBreak && out.length > 0 && !/\s$/.test(out)) out += ' '
    }
    out += value
    prevBlock = block
    prevNode = t
  }
  return out
}

/**
 * "Vorlesen" — the speech state machine behind the read-aloud control.
 *
 * Lives as a hook on the reading page rather than inside the button component
 * so playback SURVIVES closing the "Ansicht" settings panel: the panel (and
 * with it the button) unmounts, but this state — and the utterance queue — does
 * not. Closing the panel to get the text back is the normal thing to do while
 * listening, so it must not stop the reading.
 *
 * Playback starts where the reader currently is, sampled ONCE per Play tap
 * ({@link startOffsetFromScroll}). Scrolling while it reads deliberately does
 * NOT interrupt or reposition anything — following along means scrolling, and
 * an earlier version that restarted on scroll made listening-while-reading
 * impossible. To jump: stop, scroll, press play again.
 */
export function useSpeech({ nuggetId, contentRef, stickyRef, isOwner }: {
  nuggetId: string
  contentRef: RefObject<HTMLDivElement | null>
  stickyRef: RefObject<HTMLDivElement | null>
  isOwner: boolean
}): SpeechControls {
  const [status, setStatus] = useState<SpeechStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const segmentsRef = useRef<SpeechSegment[] | null>(null)
  const statusRef = useRef<SpeechStatus>('idle')
  useEffect(() => { statusRef.current = status }, [status])

  // Stop reading if the user navigates away mid-playback.
  useEffect(() => () => { window.speechSynthesis?.cancel() }, [])

  // A same-segment hop to another nugget must stop the PREVIOUS one's reading
  // and forget its cached segments, or a tap on the new nugget would resume
  // reading the old text.
  useEffect(() => {
    window.speechSynthesis?.cancel()
    setStatus('idle')
    setError(null)
    segmentsRef.current = null
  }, [nuggetId])

  /**
   * Character offset into the spoken text matching the first line of nugget
   * text visibly below the sticky bar.
   *
   * Uses pure DOM Range geometry (`sampleFromFirstVisibleLine`) so it works
   * reliably even while `NuggetSettingsSheet` (a full-viewport modal `<dialog>`)
   * sits over the document, and maps the sampled text via `locateSpeechOffset`
   * so Hebrew/Greek stripping, dropped `translit` spans, HTML tag spacing, and
   * repeated phrases all resolve cleanly to the visible line.
   */
  const startOffsetFromScroll = useCallback((segments: SpeechSegment[]): number => {
    const root = contentRef.current
    if (!root) return 0
    const full = segments.map(s => s.text).join('')
    if (!full) return 0

    const topY = Math.max(0, stickyRef.current?.getBoundingClientRect().bottom ?? 0)
    const sample = sampleFromFirstVisibleLine(root, topY)
    if (!sample) return 0

    return locateSpeechOffset(full, sample.probe, sample.domRatio)
  }, [contentRef, stickyRef])

  const speak = useCallback((segments: SpeechSegment[], fromOffset = 0) => {
    window.speechSynthesis.cancel()
    let cursor = 0
    const queue: SpeechSegment[] = []
    for (const seg of segments) {
      const segEnd = cursor + seg.text.length
      if (segEnd > fromOffset) {
        queue.push({ text: seg.text.slice(Math.max(0, fromOffset - cursor)), lang: seg.lang })
      }
      cursor = segEnd
    }
    const real = queue.filter(s => s.text.trim())
    if (real.length === 0) { setStatus('idle'); return }
    real.forEach((seg, i) => {
      const u = new SpeechSynthesisUtterance(seg.text)
      u.lang = LANG_TAG[seg.lang] ?? 'de-DE'
      if (i === real.length - 1) {
        u.onend = () => setStatus('idle')
        u.onerror = () => setStatus('idle')
      }
      window.speechSynthesis.speak(u)
    })
    setStatus('playing')
  }, [])

  const start = useCallback(async () => {
    setError(null)
    if (segmentsRef.current) { speak(segmentsRef.current, startOffsetFromScroll(segmentsRef.current)); return }
    setStatus('loading')
    try {
      const res = await fetch(`/api/nuggets/${nuggetId}/speech`)
      const cached: { segments: SpeechSegment[] | null } = res.ok ? await res.json() : { segments: null }
      if (cached.segments) {
        segmentsRef.current = cached.segments
        speak(cached.segments, startOffsetFromScroll(cached.segments))
        return
      }

      if (isOwner) {
        const gen = await fetch(`/api/nuggets/${nuggetId}/speech`, { method: 'POST' })
        if (!gen.ok) {
          const body = await gen.json().catch(() => ({}))
          setError(typeof body.error === 'string' ? body.error : 'Vorlesen fehlgeschlagen.')
          setStatus('idle')
          return
        }
        const { segments }: { segments: SpeechSegment[] } = await gen.json()
        segmentsRef.current = segments
        speak(segments, startOffsetFromScroll(segments))
        return
      }

      // Non-owner fallback: no AI call, single German voice, Hebrew/Greek
      // still stripped (that part is free and deterministic).
      const rawText = contentRef.current ? extractReadableDomText(contentRef.current) : ''
      const text = stripOriginalLanguageQuotes(rawText)
      const fallback: SpeechSegment[] = text.trim() ? [{ text, lang: 'de' }] : []
      segmentsRef.current = fallback
      speak(fallback, startOffsetFromScroll(fallback))
    } catch {
      setError('Vorlesen fehlgeschlagen.')
      setStatus('idle')
    }
  }, [nuggetId, isOwner, contentRef, speak, startOffsetFromScroll])

  const stop = useCallback(() => {
    window.speechSynthesis.cancel()
    setStatus('idle')
  }, [])

  const toggle = useCallback(() => {
    if (statusRef.current === 'idle') { start(); return }
    if (statusRef.current === 'playing') { window.speechSynthesis.pause(); setStatus('paused'); return }
    if (statusRef.current === 'paused') { window.speechSynthesis.resume(); setStatus('playing') }
  }, [start])

  return { status, error, toggle, stop }
}
