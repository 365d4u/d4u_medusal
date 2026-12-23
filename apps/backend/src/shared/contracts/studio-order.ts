// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
// Read-only orders placed with an advisor. Monetary values are USD cents.
export interface StudioOrder {
  /** Stable per-piece route key. Direct responses only have the display number. */
  detail_key?: string
  order_no: string
  title: string
  status: string
  preview_url: string | null
  total_cents: number | null
  paid_cents: number | null
}

/** Read-only paid orders in the original ledger currency. */
export interface NativeProductOrder {
  order_id: string
  order_no: string
  order_kind: 'standard' | 'custom'
  title: string
  order_status: string
  fulfillment_status: string
  currency_code: string
  minor_digits: number
  net_minor: number
}

export const studioDetailKey = /^FS_[A-F0-9]{32}$/
export const studioOrderNumber = /^[A-Z0-9][A-Z0-9 _/-]{0,79}$/
export const studioStages = ['sketch', 'cad', 'production', 'ready', 'shipping', 'delivered'] as const
export type StudioStage = typeof studioStages[number]

export const orderProgressFocusStages = [
  'sketch', 'cad', 'wax', 'casting', 'polish', 'finished', 'shipping', 'delivered',
] as const
export type OrderProgressFocusStage = typeof orderProgressFocusStages[number]
export interface OrderProgressTrackRequest { token: string }
export interface OrderProgressTrackOrder {
  order_no: string
  title: string
  status: string
  current_stage: StudioStage | null
  stage_updates: Partial<Record<StudioStage, string>>
  preview_url: string | null
  galleries: { kind: 'sketch' | 'cad' | 'wax' | 'casting'; media: StudioMedia[] }[]
}
export type OrderProgressTrackResponse =
  | { status: 'not_found' }
  | { status: 'expired' }
  | { status: 'active'; focus_stage: OrderProgressFocusStage | null; expires_at: string; order: OrderProgressTrackOrder }

export interface StudioMedia {
  type: 'image' | 'video'
  url: string
}

export interface StudioOrderDetail extends StudioOrder {
  current_stage: StudioStage | null
  stage_updates: Partial<Record<StudioStage, string>>
  galleries: {
    kind: 'sketch' | 'cad' | 'wax' | 'casting' | 'polish' | 'finished' | 'additional'
    media: StudioMedia[]
  }[]
  balance_cents: number | null
  payments: { paid_at: string; amount_cents: number }[]
  shipment: {
    carrier: string | null
    tracking_number: string | null
    shipped_at: string | null
    estimated_delivery: string | null
  } | null
}
