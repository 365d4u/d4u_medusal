import type { StandardTrackingEvent, TrackingAdapterName, TrackingDeliveryStatus, TrackingMode } from '../../shared/contracts'

export interface Identity {
  email?: string
  phone?: string
  externalId?: string
}
export interface Delivery {
  status: TrackingDeliveryStatus
  httpStatus?: number
  request: Record<string,unknown>
  response?: Record<string,unknown>
  error?: string
  retry?: boolean
  retryAfterMs?: number
}
export interface TrackingDestinationAdapter {
  readonly name: TrackingAdapterName
  readonly mode: TrackingMode
  readonly enabled: boolean
  readonly testCodeConfigured?: boolean
  readonly warnings?: readonly string[]
  deliver(event: StandardTrackingEvent, identity: Identity): Promise<Delivery>
}
