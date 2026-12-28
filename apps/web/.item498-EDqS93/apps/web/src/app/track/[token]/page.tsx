import type { Metadata } from 'next'
import { OrderTrackExpiredView } from '@/components/track/OrderTrackExpiredView'
import { OrderTrackView } from '@/components/track/OrderTrackView'
import {
  ORDER_TRACK_METADATA,
  resolveOrderProgressTrack,
} from '@/lib/order-progress-track'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = ORDER_TRACK_METADATA

export default async function OrderTrackPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const result = await resolveOrderProgressTrack(token)

  if (result.kind === 'active') {
    return <OrderTrackView trackKey={token} data={result.data} />
  }

  if (result.kind === 'unavailable') {
    return <OrderTrackExpiredView variant="unavailable" />
  }

  return <OrderTrackExpiredView variant="expired" />
}
