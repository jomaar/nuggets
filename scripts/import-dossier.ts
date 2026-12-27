/**
 * One-click / CLI importer for Markdown study dossiers with YAML frontmatter
 * (e.g. `content/dossiers/01-paulus-und-schriftverstaendnis.md`).
 *
 * Mirrors `POST /api/nuggets` (`parseMarkdownFrontmatter` → `normalizeToHtml`
 * → `htmlToMarkdown` → `htmlToPlain`) without triggering paid AI extraction.
 * Idempotent: if a nugget with the same `dossierMeta.id` (or exact title)
 * already exists, pass `--update` to refresh it in place instead of creating
 * a duplicate.
 *
 * Usage:
 *   npx tsx scripts/import-dossier.ts [path/to/dossier.md] [--domain=faith] [--update] [--dry]
 */
import 'dotenv/config'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { prisma } from '../lib/prisma'
import { normalizeToHtml, htmlToMarkdown, htmlToPlain } from '../lib/content'
import { parseMarkdownFrontmatter, parseDossierMeta } from '../lib/dossierMeta'

const DEFAULT_FILE = 'content/dossiers/01-paulus-und-schriftverstaendnis.md'
const DEFAULT_DOMAIN_SLUG = 'faith'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const dry = args.includes('--dry')
  const update = args.includes('--update')
  const domainArg = args.find(a => a.startsWith('--domain='))
  const domainSlug = domainArg ? domainArg.slice('--domain='.length).trim() : DEFAULT_DOMAIN_SLUG
  const fileArg = args.find(a => !a.startsWith('--')) ?? DEFAULT_FILE
  const filePath = resolve(process.cwd(), fileArg)

  const raw = readFileSync(filePath, 'utf8')
  const parsed = parseMarkdownFrontmatter(raw)
  const contentHtml = normalizeToHtml(parsed.body)
  const contentMarkdown = htmlToMarkdown(contentHtml)
  const contentPlain = htmlToPlain(contentHtml)

  const domain = await prisma.domain.findUnique({ where: { slug: domainSlug } })
  if (!domain) {
    console.warn(`[import-dossier] domain "${domainSlug}" not found — importing without domain.`)
  }

  console.log(`[import-dossier] file: ${fileArg}`)
  console.log(`  title:       ${parsed.title || '(none)'}`)
  console.log(`  tags:        ${parsed.tags.join(', ') || '(none)'}`)
  console.log(`  dossier.id:  ${parsed.meta?.id ?? '(none)'}`)
  console.log(`  corpus:      ${parsed.meta?.corpusScope?.length ?? 0} entries`)
  console.log(`  anchors:     ${parsed.meta?.personalAnchors?.length ?? 0} entries`)
  console.log(`  headings:    ${(contentHtml.match(/<h[23]\b/g) ?? []).length} (H2/H3)`)
  console.log(`  tables:      ${(contentHtml.match(/<table\b/g) ?? []).length}`)
  console.log(`  blockquotes: ${(contentHtml.match(/<blockquote\b/g) ?? []).length}`)
  console.log(`  mermaid:     ${(contentHtml.match(/language-mermaid/g) ?? []).length}`)
  console.log(`  plain chars: ${contentPlain.length}`)

  if (dry) {
    console.log('\n[dry run — nothing written]')
    return
  }

  // Locate an existing import by dossierMeta.id first, then by exact title.
  const candidates = await prisma.nugget.findMany({
    where: parsed.title ? { OR: [{ title: parsed.title }, { dossierMeta: { not: null } }] } : { dossierMeta: { not: null } },
    select: { id: true, title: true, dossierMeta: true },
  })
  const existing = candidates.find(c => {
    const meta = parseDossierMeta(c.dossierMeta)
    if (parsed.meta?.id && meta?.id === parsed.meta.id) return true
    return Boolean(parsed.title && c.title === parsed.title)
  })

  const data = {
    title: parsed.title,
    contentHtml,
    contentMarkdown,
    contentPlain,
    tags: JSON.stringify(parsed.tags),
    dossierMeta: parsed.meta ? JSON.stringify(parsed.meta) : null,
    domainId: domain?.id ?? null,
    sourceLabel: parsed.meta?.id ? `Dossier (${parsed.meta.id})` : 'Dossier',
  }

  if (existing) {
    if (!update) {
      console.log(`\nAlready imported as nugget ${existing.id} (pass --update to refresh).`)
      console.log(`URL: http://127.0.0.1:3000/nugget/${existing.id}`)
      return
    }
    const updated = await prisma.nugget.update({
      where: { id: existing.id },
      data,
    })
    console.log(`\nUpdated nugget ${updated.id}`)
    console.log(`URL: http://127.0.0.1:3000/nugget/${updated.id}`)
    return
  }

  const created = await prisma.nugget.create({ data })
  console.log(`\nCreated nugget ${created.id}`)
  console.log(`URL: http://127.0.0.1:3000/nugget/${created.id}`)
}

main()
  .catch(err => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
