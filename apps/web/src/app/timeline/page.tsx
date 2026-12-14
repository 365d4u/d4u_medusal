import type { Metadata } from 'next'
import { TimelinePageClient } from '@/components/timeline/TimelinePageClient'
import { fetchDailyShipments } from '@/lib/daily-shipments'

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

export default async function TimelinePage() {
  const items = await fetchDailyShipments({ timeoutMs: 4000 })
  const initialNowMs = Date.now()

  return <TimelinePageClient initialItems={items} initialNowMs={initialNowMs} />
}
