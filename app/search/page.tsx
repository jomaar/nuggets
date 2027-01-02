import { runHybridSearch } from '@/lib/hybridSearch'
import SearchPageClient, { type SearchFilterKey } from '@/components/SearchPageClient'

export const dynamic = 'force-dynamic'

const VALID_FILTERS = new Set<SearchFilterKey>([
  'all',
  'bible',
  'concept',
  'anchor',
  'comment',
  'mark',
  'text',
])

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

export default async function SearchDeepLinkPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const rawQuery = (
    firstParam(params.q) ||
    firstParam(params.text) ||
    firstParam(params.query) ||
    firstParam(params.s)
  ).trim()

  const rawFilter = firstParam(params.filter).trim().toLowerCase() as SearchFilterKey
  const initialFilter: SearchFilterKey = VALID_FILTERS.has(rawFilter) ? rawFilter : 'all'

  const payload = rawQuery
    ? await runHybridSearch(rawQuery, 32)
    : { query: '', semanticUsed: false, results: [] }

  return (
    <SearchPageClient
      initialQuery={rawQuery}
      initialFilter={initialFilter}
      initialResults={payload.results}
      initialSemanticUsed={payload.semanticUsed}
    />
  )
}
