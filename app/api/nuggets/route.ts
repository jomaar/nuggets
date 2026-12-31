import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { normalizeToHtml, htmlToMarkdown, htmlToPlain, fallbackTitle } from '@/lib/content'
import { cleanElbHtml, shouldCleanElbBible } from '@/lib/elberfelder'
import { parseMarkdownFrontmatter, sanitizeDossierMeta } from '@/lib/dossierMeta'
import { parseNuggetTags } from '@/lib/tagTaxonomy'
import { extractAndLinkConcepts } from '@/lib/concepts'
import { parseLocalModel, parseProviderChoice } from '@/lib/aiUsage'
import { reindexNugget } from '@/lib/knowledgeUnits'
import { invalidateOverlaysCache } from '@/lib/globalOverlays'

// GET /api/nuggets?search=...&tag=...&domain=<slug>
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const search     = searchParams.get('search')?.trim()
  const tag        = searchParams.get('tag')?.trim()
  const domainSlug = searchParams.get('domain')?.trim()

  // The list view (app/all) renders title-only rows, so we only select the
  // fields it actually uses. This avoids shipping the heavy content blobs
  // (contentMarkdown/contentPlain) and the 3-level concepts→labels join for
  // every nugget. `take` caps the payload as a safety valve at scale; beyond
  // 500 ungefiltered nuggets the search is the intended tool. The `where`
  // filter runs in SQL first, so search/filter still cover the whole table —
  // `take` only limits how many matches are returned.
  const nuggets = await prisma.nugget.findMany({
    where: {
      AND: [
        search     ? { contentPlain: { contains: search } }  : {},
        tag        ? { tags: { contains: tag } }             : {},
        domainSlug ? { domain: { slug: domainSlug } }        : {},
      ],
    },
    select: {
      id:          true,
      title:       true,
      tags:        true,
      dossierMeta: true,
      createdAt:   true,
      updatedAt:   true,
      contentHtml: true, // server-only: used to derive the fallback title, stripped before the response
      markScheme:  true, // small JSON string; feeds the Etappe-3 "Schema übernehmen von …" picker
      domain:      { select: { id: true, name: true, slug: true, icon: true, color: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 500,
  })

  // Resolve the fallback title server-side and drop contentHtml from the payload —
  // a title-only list otherwise shipped potentially hundreds of KB of full HTML.
  // `isBible` is derived here for the same reason: Bible imports are recognised
  // only by their <sup data-verse> markers (no DB flag), and the client must not
  // need the HTML to tell. It powers the "Bibel" filter chip in app/all.
  const rows = nuggets.map(({ contentHtml, title, tags, dossierMeta, ...rest }) => ({
    ...rest,
    title: title || fallbackTitle(contentHtml),
    tags: parseNuggetTags(tags),
    isBible: contentHtml.includes('data-verse='),
    isDossier: Boolean(dossierMeta && dossierMeta.trim()),
  }))

  return NextResponse.json(rows)
}

// POST /api/nuggets
export async function POST(req: NextRequest) {
  const body = await req.json()
  const {
    content, contentMarkdown, contentHtml: contentHtmlInput,
    title, sourceUrl, sourceLabel, aiChatUrl, tags, domainId,
    reviseContent, aiHint, analyze, dossierMeta: dossierMetaInput,
    provider: providerInput,
    localModel: localModelInput,
  } = body
  const provider = parseProviderChoice(providerInput)
  const localModel = parseLocalModel(localModelInput)

  // Canonical content is HTML. Accept HTML (Tiptap) or Markdown/plain (legacy/quick-add);
  // normalizeToHtml passes HTML through and renders Markdown (stripping YAML frontmatter).
  const rawContent = contentHtmlInput ?? contentMarkdown ?? content
  if (!rawContent?.trim()) {
    return NextResponse.json({ error: 'content required' }, { status: 400 })
  }

  // If raw Markdown arrives with YAML frontmatter (e.g. direct API call or
  // un-converted paste), extract title/tags/dossierMeta automatically while
  // letting explicit request fields take precedence.
  const frontmatter = typeof rawContent === 'string' && !contentHtmlInput
    ? parseMarkdownFrontmatter(rawContent)
    : null

  const resolvedTitle =
    (typeof title === 'string' && title.trim())
      ? title.trim()
      : (frontmatter?.title ?? '')
  const explicitTags = Array.isArray(tags)
    ? tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
    : []
  const resolvedTags = explicitTags.length > 0 ? explicitTags : (frontmatter?.tags ?? [])
  const resolvedDossierMeta =
    sanitizeDossierMeta(dossierMetaInput) ?? frontmatter?.meta ?? null

  const contentForHtml = frontmatter?.hasFrontmatter ? frontmatter.body : rawContent
  let contentHtml = normalizeToHtml(contentForHtml)
  // Automatically strip Elberfelder translator brackets `[...]` on German Bible
  // book imports (never touches Greek/NA28 text-critical brackets or non-Bible nuggets).
  if (
    contentHtml.includes('data-verse=') &&
    shouldCleanElbBible(resolvedTitle, typeof sourceLabel === 'string' ? sourceLabel : null, contentHtml)
  ) {
    contentHtml = cleanElbHtml(contentHtml)
  }
  const derivedMarkdown = htmlToMarkdown(contentHtml)
  const contentPlain    = htmlToPlain(contentHtml)

  // A caller-provided title (e.g. Bible or dossier import) is kept: the concept
  // extractor only sets its AI title when the nugget's title is still empty.
  const nugget = await prisma.nugget.create({
    data: {
      title: resolvedTitle,
      contentMarkdown: derivedMarkdown,
      contentHtml,
      contentPlain,
      sourceUrl:   sourceUrl   || null,
      sourceLabel: sourceLabel || null,
      aiChatUrl:   aiChatUrl   || null,
      tags:        JSON.stringify(resolvedTags),
      dossierMeta: resolvedDossierMeta ? JSON.stringify(resolvedDossierMeta) : null,
      domainId:    domainId    || null,
      // No reviews:{create:{}} anymore — the SM-2 repetition feature was
      // removed from the app; new nuggets get no review row.
    },
    include: { domain: true },
  })

  // Sammelmodus: `analyze: false` saves the nugget WITHOUT concept extraction —
  // the owner collects text over time and triggers the analysis later from the
  // single view (POST /api/nuggets/:id/analyze). analyzedAt stays null until then.
  const extraction = analyze === false
    ? ({ ok: true } as const)
    : await extractAndLinkConcepts(nugget.id, nugget.contentMarkdown || nugget.contentPlain, {
        domainId: nugget.domainId,
        reviseContent: reviseContent !== false,
        aiHint: typeof aiHint === 'string' ? aiHint : undefined,
        provider,
        localModel,
      })

  // Fire-and-forget: builds the Spinnennetz "Naheliegendes" index for this
  // nugget (LLM segmentation + mark/comment units + local embeddings) in the
  // background, AFTER the response the user is waiting on. Never awaited, and
  // reindexNugget never throws — a failure here can't turn into a broken save.
  invalidateOverlaysCache()
  void reindexNugget(nugget.id)

  // The nugget itself is already saved successfully at this point — an AI failure
  // (bad key, spend limit, model retired, …) must not turn into a 4xx/5xx for the
  // whole request. It's surfaced as a soft warning instead, so the client can tell
  // the user their note wasn't titled/tagged/linked into the knowledge graph,
  // rather than that silently never happening (the previous behaviour).
  return NextResponse.json(
    {
      ...nugget,
      aiWarning: extraction.ok ? null : extraction.error,
      conceptWarning: extraction.ok && 'warning' in extraction ? (extraction.warning ?? null) : null,
      aiUsage: extraction.ok && 'aiUsage' in extraction ? (extraction.aiUsage ?? null) : null,
    },
    { status: 201 }
  )
}
