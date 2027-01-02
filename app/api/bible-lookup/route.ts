import { NextRequest, NextResponse } from 'next/server'
import { parseBibleDeepLinkInput, parseBibleLangParam, parseBibleReference } from '@/lib/bibleRefs'
import { resolveBibleReference } from '@/lib/bibleResolve'

/**
 * GET /api/bible-lookup?ref=Röm+3,25[&lang=de|el] — resolves a Bible reference
 * against the user's own Bible nuggets (`contentHtml` containing
 * `<sup data-verse="C.V">`), returning the exact verse text snippet, a W3C
 * text-quote `AnchorToken` for direct `?bm=` or Peek-Tab jumping, plus
 * available DE / NA28 editions.
 */
export async function GET(req: NextRequest) {
  const rawRef = req.nextUrl.searchParams.get('ref')?.trim() ?? ''
  if (!rawRef) {
    return NextResponse.json({ error: 'ref required' }, { status: 400 })
  }

  const parsed = parseBibleReference(rawRef) ?? parseBibleDeepLinkInput(rawRef)
  if (!parsed) {
    return NextResponse.json({ found: false, ref: rawRef })
  }

  const lang = parseBibleLangParam(req.nextUrl.searchParams.get('lang'))
  const resolved = await resolveBibleReference(parsed, lang)
  const best = resolved.bestMatch

  if (best && best.hasExactVerse && best.verseText && best.anchor) {
    return NextResponse.json({
      found: true,
      ref: parsed.display,
      bookName: parsed.bookName,
      verseMarker: parsed.verseMarker,
      nuggetId: best.nuggetId,
      nuggetTitle: best.title,
      sourceLabel: best.sourceLabel,
      language: best.language,
      text: best.verseText,
      anchor: best.anchor,
      editions: resolved.editions
        .filter(e => e.hasExactVerse)
        .map(e => ({
          nuggetId: e.nuggetId,
          title: e.title,
          sourceLabel: e.sourceLabel,
          language: e.language,
        })),
    })
  }

  return NextResponse.json({
    found: false,
    ref: parsed.display,
    bookName: parsed.bookName,
    verseMarker: parsed.verseMarker,
  })
}
