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
export function isProgressOrderNumber(value:string,mode?:string) {
  return studioOrderNumber.test(value) || (mode==='standard' && /^#[0-9]{1,20}$/.test(value))
}
export const studioStages = ['sketch', 'cad', 'production', 'ready', 'shipping', 'delivered'] as const
export type StudioStage = typeof studioStages[number]

export const orderProgressFocusStages = [
  'sketch', 'cad', 'wax', 'casting', 'finished',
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
  galleries: { kind: OrderProgressFocusStage; media: StudioMedia[] }[]
}
// Public labels are a vocabulary, never arbitrary CRM text or staff notes.
export const progressMilestoneLabels = [
  'Sketch Fee', 'Design Fee', '2D Design Fee', '3D Design Fee', 'CAD Fee', 'Wax Model Fee',
  'Casting Fee', 'Deposit', 'Production Deposit', 'Production Payment', 'Installment', 'Final Balance', '3D Design Payment', 'Progress Payment',
] as const
export type ProgressMilestoneLabel = typeof progressMilestoneLabels[number]
export const defaultProgressMilestoneLabels = {
  sketch: '3D Design Payment', cad: 'Production Deposit', wax: 'Progress Payment',
  casting: 'Progress Payment', finished: 'Final Balance',
} as const satisfies Record<OrderProgressFocusStage, ProgressMilestoneLabel>

export type OrderProgressQueueStatus = 'pending' | 'notified' | 'confirmed' | 'dismissed'
export type OrderProgressNotifyBucket = OrderProgressFocusStage
export type OrderProgressThresholdStatus = 'below_threshold' | 'met_threshold' | 'unpriced' | 'production_update'

export interface LatestProgressStatus {
  queue_status: OrderProgressQueueStatus
  notify_bucket: OrderProgressNotifyBucket
  version_no: number
  latest_link_id: string | null
  latest_short_url: string | null
  notified_at: string | null
  confirmed_at: string | null
}

/** Money uses exact decimal cents strings, as in unified orders. */
export interface AdminOrderProgressQueueItem extends LatestProgressStatus {
  latest_chat_delivery?: import('./order-progress-notices').LatestChatDelivery | null
  live_chat_recipient_mode?: import('./order-progress-notices').LiveChatRecipientMode
  fulfillment_mode?: import('./order-master').UnifiedFulfillmentMode
  order_id: string
  order_no: string
  title: string
  customer_no: string
  customer_name: string | null
  current_stage: StudioStage | null
  stage_version_id: string | null
  trigger_source: string
  threshold_status: OrderProgressThresholdStatus
  product_total_cents: string | null
  grand_total_cents: string | null
  total_paid_cents: string
  remaining_cents: string | null
  target_threshold_cents: string | null
  suggested_amount_cents: string
  media_count: number
  preview_url: string | null
  latest_media_at: string | null
  updated_at: string
}
export interface AdminOrderProgressQueueCustomerGroup {
  customer_no: string
  customer_name: string | null
  customer_email: string | null
  can_collect: boolean
  orders: AdminOrderProgressQueueItem[]
  total_suggested_cents: string
  latest_media_at: string | null
}
export interface AdminOrderProgressQueueRequest {
  status?: Exclude<OrderProgressQueueStatus, 'dismissed'> | 'all'
  bucket?: OrderProgressNotifyBucket | 'all'
  q?: string
  limit?: number
  offset?: number
}
export interface AdminOrderProgressQueueResponse {
  transition_capabilities?: import('./staff-access').FlowTransitionCapabilities
  groups: AdminOrderProgressQueueCustomerGroup[]
  counts: {
    pending: number
    notified: number
    confirmed: number
    by_bucket: Record<OrderProgressNotifyBucket, number>
  }
  total_orders: number
  total_customers: number
}
export interface AdminOrderProgressDismissResponse { order_id: string; queue_status: 'dismissed' }
export type OrderProgressStatus = 'pending' | 'confirmed_unpaid' | 'confirmed_no_payment' | 'paid'
export interface OrderProgressTerms {
  focus_stage: OrderProgressFocusStage | null
  milestone_label: ProgressMilestoneLabel | null
  next_amount_cents: number
}
export interface OrderProgressSummary {
  total_items: number
  pending_count: number
  confirmed_unpaid_count: number
  confirmed_no_payment_count: number
  paid_count: number
  remaining_amount_cents: number
  total_amount_cents: number
}
export interface OrderProgressItem extends OrderProgressTerms {
  /** Requested for this link. Older responses expose only next_amount_cents. */
  amount_cents?: number
  item_id: string
  order_no: string
  product_title: string
  thumbnail_url: string | null
  current_stage: StudioStage | null
  status: OrderProgressStatus
  confirmed_at: string | null
  paid_at: string | null
}
export interface OrderProgressTrackItem extends OrderProgressItem {
  fulfillment_mode?: import('./order-master').UnifiedFulfillmentMode
  shipping_carrier?: string | null
  tracking_number?: string | null
  order_status?: 'processing' | 'ready' | 'shipping' | 'delivered'
  payment_url: string | null
  timeline: { stage: StudioStage; updated_at: string | null }[]
  media_groups: OrderProgressTrackOrder['galleries']
}
export interface OrderProgressTrackPayload {
  link_id: string
  currency_code: string
  expires_at: string
  summary: OrderProgressSummary
  items: OrderProgressTrackItem[]
}
export type OrderProgressTrackResponse =
  | { status: 'not_found' }
  | { status: 'expired' }
  | ({ status: 'active' } & OrderProgressTrackPayload)

export type OrderProgressConfirmRequest = OrderProgressTrackRequest & (
  | { mode: 'single'; item_ids: [string] }
  | { mode: 'all'; item_ids?: string[] }
)
export interface OrderProgressConfirmResponse {
  status: 'confirmed_no_payment' | 'confirmed_unpaid' | 'paid'
  item_ids: string[]
  total_amount_cents: number
  payment_url: string | null
}
export type AdminOrderProgressLinkInputItem =
  Partial<Omit<OrderProgressTerms, 'next_amount_cents'>> & (
    | { order_id: string; amount_cents: number; order_no?: never; next_amount_cents?: never }
    | (({ order_id: string; order_no?: never } | { order_no: string; order_id?: never }) &
       { next_amount_cents: number; amount_cents?: never })
  )
export interface AdminOrderProgressCreateRequest {
  items: AdminOrderProgressLinkInputItem[]
  ttl_days?: number
  currency_code?: 'usd'
  create_short_link?: boolean
}
export interface AdminOrderProgressCreateResponse {
  id: string
  track_url: string
  short_url?: string
  expires_at: string
}
export interface AdminProgressOwner {
  crm_id: string | null
  customer_no: string
  customer_id: string | null
  customer_email: string | null
}
export interface AdminProgressOrder {
  order_id: string
  legacy_order_no: string | null
  paid_ratio_bps: number | null
  thresholds: import('./order-master').UnifiedOrderStageThresholdPlan | null
  order_no: string
  product_title: string
  current_stage: StudioStage | null
  thumbnail_url: string | null
  media_counts: Record<OrderProgressFocusStage, number>
}
/** Exact decimal cents strings, consistent with the unified order API. */
export interface AdminProgressOrderDetail extends AdminProgressOrder {
  title: string
  fulfillment_mode: import('./order-master').UnifiedFulfillmentMode
  preview_url: string | null
  product_total_cents: string | null
  grand_total_cents: string | null
  total_paid_cents: string
  remaining_cents: string | null
  suggested_payment_cents: string | null
}
export interface AdminOrderProgressOrdersRequest { customer_no: string }
export interface AdminOrderProgressOrdersResponse extends AdminProgressOwner {
  can_collect: boolean
  orders: AdminProgressOrderDetail[]
}
export interface AdminOrderProgressSearchRequest { q: string }
export interface AdminOrderProgressSearchResponse {
  customers: (AdminProgressOwner & { can_collect: boolean; orders: AdminProgressOrder[] })[]
}
export interface AdminOrderProgressListRequest {
  limit?: number
  offset?: number
  customer_no?: string
  status?: 'all' | 'active' | 'revoked' | 'expired'
  q?: string
}
export interface AdminOrderProgressListResponse {
  count: number
  limit: number
  offset: number
  links: (AdminProgressOwner & Omit<OrderProgressTrackPayload, 'items'> & {
    status: 'active' | 'revoked' | 'expired'
    created_at: string
    created_by: string
    revoked_at: string | null
    short_url: string | null
    short_code: string | null
    items: (OrderProgressItem & { order_id: string; payment_card_id: string | null })[]
  })[]
}
export interface AdminOrderProgressRevokeRequest { id: string }
export interface AdminOrderProgressRevokeResponse { id: string; revoked_at: string; short_link_revoked: boolean }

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
