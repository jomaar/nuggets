/**
 * Clean Elberfelder (ELB03) translator square brackets (`[` and `]`) from
 * German Bible book nuggets while keeping the supplied German words intact,
 * repairing malformed ELB03 import spans (e.g. `[ist]es]` → `ist es`,
 * `[den]Bruder]` → `den Bruder`) without splitting real German compounds
 * (`Menschen[weise]`, `Öl[berg]`, `[Speis]opfer`, `[Erb]teiler`, etc.),
 * and migrating matching W3C text-quote anchors in Annotation, Bookmark,
 * KnowledgeUnit, and ShortLink so zero links/comments break.
 *
 * Strictly skips Greek Bible nuggets (e.g. NA28, where square brackets are
 * text-critical apparatus marks).
 *
 * Usage:
 *   npx tsx scripts/clean-elberfelder-brackets.ts --dry-run
 *   npx tsx scripts/clean-elberfelder-brackets.ts --apply
 */
import 'dotenv/config'
import { prisma } from '../lib/prisma'
import { isGreekBibleNugget } from '../lib/bibleRefs'
import { decodeAnchorToken, encodeAnchorToken } from '../lib/bookmarkLink'
import {
  cleanElbTextSegment,
  cleanElbHtml,
  cleanElbMarkdown,
} from '../lib/elberfelder'

export { cleanElbTextSegment, cleanElbHtml, cleanElbMarkdown }

function htmlToPlainForCheck(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

async function main() {
  const apply = process.argv.includes('--apply')
  const mode = apply ? 'APPLY' : 'DRY-RUN'
  console.log(`=== ELB03 Bracket Cleanup (${mode}) ===`)

  const candidates = await prisma.nugget.findMany({
    where: {
      contentHtml: { contains: 'data-verse=' },
    },
    select: {
      id: true,
      title: true,
      sourceLabel: true,
      contentHtml: true,
      contentMarkdown: true,
      contentPlain: true,
    },
  })

  let totalNuggets = 0
  let totalBracketsRemoved = 0
  let totalAnnotationsUpdated = 0
  let totalBookmarksUpdated = 0
  let totalUnitsUpdated = 0
  let totalShortLinksUpdated = 0
  let anchorVerifyWarnings = 0

  for (const n of candidates) {
    if (isGreekBibleNugget(n.title, n.sourceLabel, n.contentHtml)) {
      console.log(`SKIP (Greek): ${n.title} (${n.id})`)
      continue
    }

    const nextHtml = cleanElbHtml(n.contentHtml)
    const nextPlain = cleanElbTextSegment(n.contentPlain)
    const nextMd = cleanElbMarkdown(n.contentMarkdown)

    const changed =
      nextHtml !== n.contentHtml ||
      nextPlain !== n.contentPlain ||
      nextMd !== n.contentMarkdown

    if (!changed) {
      console.log(`OK (already clean): ${n.title} (${n.id})`)
      continue
    }

    const beforeCount = (n.contentHtml.match(/[\[\]]/g) ?? []).length
    const afterCount = (nextHtml.match(/[\[\]]/g) ?? []).length
    totalNuggets++
    totalBracketsRemoved += beforeCount - afterCount

    const [annotations, bookmarks, units, shortLinks] = await Promise.all([
      prisma.annotation.findMany({ where: { nuggetId: n.id } }),
      prisma.bookmark.findMany({ where: { nuggetId: n.id } }),
      prisma.knowledgeUnit.findMany({
        where: { nuggetId: n.id },
        select: { id: true, text: true, quote: true, prefix: true, suffix: true },
      }),
      prisma.shortLink.findMany({ where: { nuggetId: n.id } }),
    ])

    const cleanedPlainText = htmlToPlainForCheck(nextHtml)

    const annUpdates = annotations
      .map(a => {
        const quote = cleanElbTextSegment(a.quote)
        const prefix = cleanElbTextSegment(a.prefix)
        const suffix = cleanElbTextSegment(a.suffix)
        const qNorm = quote.replace(/\s+/g, ' ').trim()
        if (qNorm && !cleanedPlainText.includes(qNorm)) {
          anchorVerifyWarnings++
          console.warn(`  WARN annotation ${a.id} quote not exact-found after cleanup: ${qNorm.slice(0, 60)}`)
        }
        if (quote === a.quote && prefix === a.prefix && suffix === a.suffix) return null
        return { id: a.id, quote, prefix, suffix }
      })
      .filter((u): u is NonNullable<typeof u> => u !== null)

    const bmUpdates = bookmarks
      .map(b => {
        const quote = cleanElbTextSegment(b.quote)
        const prefix = cleanElbTextSegment(b.prefix)
        const suffix = cleanElbTextSegment(b.suffix)
        const lineText = cleanElbTextSegment(b.lineText)
        if (quote === b.quote && prefix === b.prefix && suffix === b.suffix && lineText === b.lineText) return null
        return { id: b.id, quote, prefix, suffix, lineText }
      })
      .filter((u): u is NonNullable<typeof u> => u !== null)

    const kuUpdates = units
      .map(u => {
        const text = cleanElbTextSegment(u.text)
        const quote = cleanElbTextSegment(u.quote)
        const prefix = cleanElbTextSegment(u.prefix)
        const suffix = cleanElbTextSegment(u.suffix)
        if (text === u.text && quote === u.quote && prefix === u.prefix && suffix === u.suffix) return null
        return { id: u.id, text, quote, prefix, suffix }
      })
      .filter((u): u is NonNullable<typeof u> => u !== null)

    const slUpdates = shortLinks
      .map(sl => {
        const idx = sl.path.indexOf('?bm=')
        if (idx === -1) return null
        const base = sl.path.slice(0, idx + 4)
        const token = sl.path.slice(idx + 4)
        const decoded = decodeAnchorToken(token)
        if (!decoded) return null
        const quote = cleanElbTextSegment(decoded.quote)
        const prefix = cleanElbTextSegment(decoded.prefix)
        const suffix = cleanElbTextSegment(decoded.suffix)
        if (quote === decoded.quote && prefix === decoded.prefix && suffix === decoded.suffix) return null
        const nextPath = `${base}${encodeAnchorToken({ quote, prefix, suffix })}`
        return { id: sl.id, path: nextPath }
      })
      .filter((u): u is NonNullable<typeof u> => u !== null)

    totalAnnotationsUpdated += annUpdates.length
    totalBookmarksUpdated += bmUpdates.length
    totalUnitsUpdated += kuUpdates.length
    totalShortLinksUpdated += slUpdates.length

    console.log(
      `${apply ? 'CLEAN' : 'WOULD CLEAN'}: ${n.title} (${n.id}) | chars [${beforeCount}→${afterCount}] | ann:${annUpdates.length} bm:${bmUpdates.length} ku:${kuUpdates.length} sl:${slUpdates.length}`,
    )

    if (apply) {
      await prisma.$transaction(async tx => {
        await tx.nugget.update({
          where: { id: n.id },
          data: {
            contentHtml: nextHtml,
            contentPlain: nextPlain,
            contentMarkdown: nextMd,
            speechSegments: null,
          },
        })
        for (const a of annUpdates) {
          await tx.annotation.update({
            where: { id: a.id },
            data: { quote: a.quote, prefix: a.prefix, suffix: a.suffix },
          })
        }
        for (const b of bmUpdates) {
          await tx.bookmark.update({
            where: { id: b.id },
            data: { quote: b.quote, prefix: b.prefix, suffix: b.suffix, lineText: b.lineText },
          })
        }
        for (const u of kuUpdates) {
          await tx.knowledgeUnit.update({
            where: { id: u.id },
            data: { text: u.text, quote: u.quote, prefix: u.prefix, suffix: u.suffix },
          })
        }
        for (const sl of slUpdates) {
          const clash = await tx.shortLink.findUnique({ where: { path: sl.path }, select: { id: true } })
          if (!clash) {
            await tx.shortLink.update({ where: { id: sl.id }, data: { path: sl.path } })
          }
        }
      })
    }
  }

  console.log('\n--- SUMMARY ---')
  console.log({
    mode,
    totalNuggets,
    totalBracketsRemoved,
    totalAnnotationsUpdated,
    totalBookmarksUpdated,
    totalUnitsUpdated,
    totalShortLinksUpdated,
    anchorVerifyWarnings,
  })
}

if (process.argv[1]?.endsWith('clean-elberfelder-brackets.ts')) {
  main()
    .catch(err => {
      console.error(err)
      process.exit(1)
    })
    .finally(async () => {
      await prisma.$disconnect()
    })
}
