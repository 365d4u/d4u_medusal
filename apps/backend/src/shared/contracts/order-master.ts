// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { StudioStage } from './studio-order'

export const unifiedOrderOrigins = ['website_checkout','website_admin','crm_api','legacy_flow','legacy_custom'] as const
export const unifiedFulfillmentModes = ['standard','bespoke'] as const
export const unifiedOrderStatuses = ['draft','active','ready','shipping','shipped','delivered','completed','cancelled'] as const
export type UnifiedOrderOrigin = typeof unifiedOrderOrigins[number]
export type UnifiedFulfillmentMode = typeof unifiedFulfillmentModes[number]

// Accept safe integers or decimal strings. Responses always use decimal strings
// for bigint amounts, so a JSON client never silently rounds cents.
export interface UnifiedOrderPricing {
  product_total_cents: string | number | null
  shipping_fee_cents: string | number
}
export interface AdminUnifiedOrderCreateRequest extends UnifiedOrderPricing {
  customer_no: string
  title: string
  fulfillment_mode: UnifiedFulfillmentMode
  threshold_policy_code?: string
}
export interface AdminUnifiedOrderPricingRequest extends Partial<UnifiedOrderPricing> {
  version: number
}
type Milestones = Record<`${StudioStage}_at`,string | null>
interface Tracking {
  shipping_carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
}
export interface AdminUnifiedOrderMilestonesRequest extends Partial<Tracking>, Partial<Record<`${StudioStage}_at`,string>> {
  version: number
  current_stage?: StudioStage
  status?: typeof unifiedOrderStatuses[number]
}
export interface AdminUnifiedOrderQuery {
  q?: string
  order_no?: string
  legacy_order_no?: string
  customer_no?: string
  email?: string
  status?: string
  origin?: UnifiedOrderOrigin
  fulfillment_mode?: UnifiedFulfillmentMode
  limit?: number
  offset?: number
}
export interface UnifiedOrderSummary {
  id: string
  /** New CD numbers use the Beijing calendar month (e.g. CD26DEC0001). Imports retain their display numbers. */
  order_no: string
  legacy_order_no: string | null
  customer_no: string | null
  medusa_order_id: string | null
  origin: UnifiedOrderOrigin
  fulfillment_mode: UnifiedFulfillmentMode
  title: string
  status: string
  preview_url: string | null
  currency_code: string
  minor_digits: number
  product_total_cents: string | null
  shipping_fee_cents: string
  adjustment_cents: string
  grand_total_cents: string | null
  total_paid_cents: string
  paid_ratio_bps: number | null
  current_stage: StudioStage | null
  is_test: boolean
  version: number
  created_at: string
  updated_at: string
}
export interface UnifiedOrder extends UnifiedOrderSummary, Milestones, Tracking {
  threshold_policy_code: string | null
  threshold_policy_snapshot_json: unknown
  custom_stage_thresholds_json: unknown
  spec_json: unknown
}
export interface UnifiedOrderStageMedia {
  id: string
  gallery_kind: string
  media_type: 'image' | 'video'
  media_role: string | null
  media_url: string
  crop_index: number | null
  sort_order: number
  captured_at: string | null
  snapshot_at: string
}
export interface AdminUnifiedOrderListResponse {
  orders: UnifiedOrderSummary[]
  count: number
  limit: number
  offset: number
}
export interface AdminUnifiedOrderResponse { order: UnifiedOrder }
export interface AdminUnifiedOrderDetailResponse {
  order: UnifiedOrder & { stage_media: UnifiedOrderStageMedia[], payment_links?: OrderPaymentLink[] }
}

/** Redacted allocation. Provider credentials, evidence and payer data stay private. */
export interface OrderPaymentLink {
  id: string
  gateway_family: 'ocean' | 'paypal' | 'offline'
  entry_kind: 'capture' | 'refund' | 'claim'
  target_kind: 'order' | 'shipping_fee_bill' | 'unallocated'
  order_id: string | null
  order_no: string | null
  invoice_ref: string | null
  delta_cents: string
  currency_code: 'usd'
  occurred_at: string
}

export interface PaymentLinkClaimRequest {
  source: 'medusa_invoice'
  ref: string
  items: { order_id: string, version: number, amount_cents: string }[]
  reason: string
}
export interface PaymentLinkClaimResponse { claimed_cents: string }
