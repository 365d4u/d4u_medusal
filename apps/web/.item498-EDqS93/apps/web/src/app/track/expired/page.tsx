import type { Metadata } from 'next'
import { OrderTrackExpiredView } from '@/components/track/OrderTrackExpiredView'
import { ORDER_TRACK_METADATA } from '@/lib/order-progress-track'

export const metadata: Metadata = ORDER_TRACK_METADATA

export default function OrderTrackExpiredPage() {
  return <OrderTrackExpiredView variant="expired" />
}
