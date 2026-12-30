import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  detectBookKeyFromTitle,
  extractVerseFromBibleHtml,
  isGreekBibleNugget,
} from '@/lib/bibleRefs'

/**
 * GET /api/bible-parallel?nuggetId=<id>[&chapter=<C>&verse=<V>]
 *
 * Discovers a parallel-language Bible nugget for the same canonical book
 * (e.g. `1. Timotheus` ↔ `ΠΡΟΣ ΤΙΜΟΘΕΟΝ Α´ (NA28)`) and optionally returns
 * the exact matching verse + W3C `?bm=` anchor from that parallel nugget.
 *
 * Public read (mirrors `/api/bible-lookup` and `/api/nuggets/[id]`).
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams
  const nuggetId = params.get('nuggetId')?.trim()
  if (!nuggetId) {
    return NextResponse.json({ error: 'nuggetId required' }, { status: 400 })
  }

  const current = await prisma.nugget.findUnique({
    where: { id: nuggetId },
    select: { id: true, title: true, sourceLabel: true, contentHtml: true },
  })
  if (!current) {
    return NextResponse.json({ error: 'not found' }, { status: 404 })
  }

  const bookKey = detectBookKeyFromTitle(current.title)
  const currentIsGreek = isGreekBibleNugget(current.title, current.sourceLabel, current.contentHtml)
  if (!bookKey) {
    return NextResponse.json({
      bookKey: null,
      currentLanguage: currentIsGreek ? 'el' : 'de',
      parallel: null,
      verseData: null,
    })
  }

  // Find all other Bible nuggets (those containing <sup data-verse=...>)
  const candidates = await prisma.nugget.findMany({
    where: {
      id: { not: current.id },
      contentHtml: { contains: 'data-verse=' },
    },
    select: { id: true, title: true, sourceLabel: true, contentHtml: true },
    take: 120,
  })

  const matching = candidates
    .map(c => {
      const key = detectBookKeyFromTitle(c.title)
      if (key !== bookKey) return null
      const greek = isGreekBibleNugget(c.title, c.sourceLabel, c.contentHtml)
      return { ...c, isGreek: greek, htmlLen: c.contentHtml.length }
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)

  // Prefer the opposite language (German → Greek NA28, Greek → German); among
  // ties prefer the fuller book (more verses / longer contentHtml).
  const opposite = matching
    .filter(c => c.isGreek !== currentIsGreek)
    .sort((a, b) => b.htmlLen - a.htmlLen)
  const sameLangAlt = matching
    .filter(c => c.isGreek === currentIsGreek)
    .sort((a, b) => b.htmlLen - a.htmlLen)
  const best = opposite[0] ?? sameLangAlt[0] ?? null

  if (!best) {
    return NextResponse.json({
      bookKey,
      currentLanguage: currentIsGreek ? 'el' : 'de',
      parallel: null,
      verseData: null,
    })
  }

  const parallel = {
    id: best.id,
    title: best.title,
    sourceLabel: best.sourceLabel,
    language: best.isGreek ? ('el' as const) : ('de' as const),
  }

  const chapNum = Number(params.get('chapter'))
  const verseNum = Number(params.get('verse'))
  let verseData: {
    chapter: number
    verse: number
    verseMarker: string
    text: string
    anchor: { quote: string; prefix: string; suffix: string }
  } | null = null

  if (Number.isInteger(chapNum) && chapNum > 0 && Number.isInteger(verseNum) && verseNum > 0) {
    const verseMarker = `${chapNum}.${verseNum}`
    const extracted = extractVerseFromBibleHtml(best.contentHtml, verseMarker)
    if (extracted) {
      verseData = {
        chapter: chapNum,
        verse: verseNum,
        verseMarker,
        text: extracted.text,
        anchor: extracted.anchor,
      }
    }
  }

  return NextResponse.json({
    bookKey,
    currentLanguage: currentIsGreek ? 'el' : 'de',
    parallel,
    verseData,
  })
}
