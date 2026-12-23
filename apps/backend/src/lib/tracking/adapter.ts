import type { TrackingClient } from '../../modules/tracking/service'
import type { StandardTrackingEvent, TrackingAdapterName, TrackingDeliveryStatus, TrackingMode } from '../../shared/contracts'

export const MAX_TRACKING_BACKOFF_MS = 3_600_000

export interface Identity {
  /** Isolate a verified payer from the custom order owner's browser identifiers. */
  verifiedCardPayer?: true
  differentPayer?: true
  payerClient?: TrackingClient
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
  /** A missing subscription retains Zernio's catch-all behaviour. */
  readonly subscription?: 'ga4_conversions'
  readonly testCodeConfigured?: boolean
  readonly warnings?: readonly string[]
  deliver(event: StandardTrackingEvent, identity: Identity): Promise<Delivery>
}

export function isGa4Conversion(event: StandardTrackingEvent) {
  return event.source==='server' && (event.event_name==='complete_registration' ||
    event.event_name==='purchase' || event.event_name==='order_refunded' ||
    (event.event_name==='custom_payment_received' && !!event.metadata.payment_card_id))
}

export function storefrontOrigin(raw?: string) {
  try {
    const origin = new URL(raw ?? '')
    if (origin.protocol === 'https:' && !origin.username && !origin.password &&
        origin.pathname === '/' && !origin.search && !origin.hash) return origin
  } catch { return undefined }
}
export function prodAllowed(env: NodeJS.ProcessEnv, origin?: URL) {
  const hosts = (env.ANALYTICS_ZERNIO_ALLOWED_PROD_HOSTS ?? '365d4u.com,www.365d4u.com').split(',').map(h=>h.trim().toLowerCase())
  return env.NODE_ENV === 'production' && (env.BUSINESS_ENVIRONMENT ?? 'production') === 'production' &&
    origin && hosts.includes(origin.host)
}

export function retryAfter(header: string | null) {
  if (!header) return
  const ms = /^\d+$/.test(header) ? Number(header)*1000 : Date.parse(header)-Date.now()
  if (ms > 0) return Math.min(ms,MAX_TRACKING_BACKOFF_MS)
}
