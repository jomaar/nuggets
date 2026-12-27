import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { fallbackTitle } from '@/lib/content'
import { detectBookKeyFromTitle, extractVerseFromBibleHtml, parseBibleReference } from '@/lib/bibleRefs'

/**
 * GET /api/bible-lookup?ref=Röm+3,25 — resolves a Bible reference against the
 * user's own Bible nuggets (`contentHtml` containing `<sup data-verse="C.V">`),
 * returning the exact verse text snippet and a W3C text-quote `AnchorToken`
 * for direct `?bm=` or Peek-Tab jumping.
 */
export async function GET(req: NextRequest) {
  const rawRef = req.nextUrl.searchParams.get('ref')?.trim() ?? ''
  if (!rawRef) {
    return NextResponse.json({ error: 'ref required' }, { status: 400 })
  }

  const parsed = parseBibleReference(rawRef)
  if (!parsed) {
    return NextResponse.json({ found: false, ref: rawRef })
  }

  // Only inspect nuggets that carry Bible verse markers (fast indexed substring filter)
  const bibleNuggets = await prisma.nugget.findMany({
    where: { contentHtml: { contains: 'data-verse=' } },
    select: {
      id: true,
      title: true,
      sourceLabel: true,
      contentHtml: true,
    },
    take: 200,
  })

  for (const n of bibleNuggets) {
    const title = n.title || fallbackTitle(n.contentHtml)
    if (detectBookKeyFromTitle(title) !== parsed.bookKey) continue
    const extracted = extractVerseFromBibleHtml(n.contentHtml, parsed.verseMarker, parsed.endVerse)
    if (!extracted) continue
    return NextResponse.json({
      found: true,
      ref: parsed.display,
      bookName: parsed.bookName,
      verseMarker: parsed.verseMarker,
      nuggetId: n.id,
      nuggetTitle: title,
      sourceLabel: n.sourceLabel,
      text: extracted.text,
      anchor: extracted.anchor,
    })
  }

  return NextResponse.json({
    found: false,
    ref: parsed.display,
    bookName: parsed.bookName,
    verseMarker: parsed.verseMarker,
  })
}
