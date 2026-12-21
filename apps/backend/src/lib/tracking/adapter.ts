import type { StandardTrackingEvent, TrackingAdapterName, TrackingDeliveryStatus, TrackingMode } from '../../shared/contracts'

export const MAX_TRACKING_BACKOFF_MS = 3_600_000

export interface Identity {
  /** Isolate a verified payer from the custom order owner's browser identifiers. */
  verifiedCardPayer?: true
  email?: string
  phone?: string
  externalId?: string
  firstName?: string
  lastName?: string
  city?: string
  state?: string
  zip?: string
  country?: string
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
