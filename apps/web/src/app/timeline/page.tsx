import type { Metadata } from 'next'
import { TimelinePageClient } from '@/components/timeline/TimelinePageClient'
import {
  DEFAULT_TIMELINE_PAGE_SIZE,
  fetchDailyShipments,
  queryDailyShipmentsPage,
} from '@/lib/daily-shipments'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: {
    absolute: 'Daily Completed Customs | 365D4U',
  },
  description:
    'Explore real daily studio photos and inspection videos of custom fine jewelry pieces completed by 365D4U before insured worldwide dispatch.',
  alternates: {
    canonical: '/timeline',
  },
}

interface TimelinePageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

function firstParam(
  value: string | string[] | undefined
): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function TimelinePage({ searchParams }: TimelinePageProps) {
  const sp = (await searchParams) ?? {}
  const allItems = await fetchDailyShipments({ timeoutMs: 4000 })
  const initialPayload = queryDailyShipmentsPage(allItems, {
    page: firstParam(sp.page),
    limit: DEFAULT_TIMELINE_PAGE_SIZE,
    filter: firstParam(sp.filter),
    q: firstParam(sp.q),
  })
  const initialNowMs = Date.now()

  return (
    <TimelinePageClient
      initialItems={initialPayload.items}
      initialNowMs={initialNowMs}
      initialPage={initialPayload.page}
      initialLimit={initialPayload.limit}
      initialTotal={initialPayload.total}
      initialTotalAll={initialPayload.totalAll}
      initialTotalVideoCount={initialPayload.totalVideoCount}
      initialHasMore={initialPayload.hasMore}
      initialFilter={initialPayload.filter}
      initialQuery={initialPayload.query}
    />
  )
}
