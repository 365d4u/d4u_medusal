// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { accountInput, AccountInputError } from './account'
import type { MAX_STAGE_MEDIA_PER_VERSION, OrderProductFields, OrderStageMediaBucket, UnifiedFulfillmentMode, UnifiedOrderStageThresholdPlan } from './order-master'
import type { StudioStage, StudioMedia } from './studio-order'

/** GET /store/account/orders/unified. Customer scope comes exclusively from the session. */
export interface StoreUnifiedOrderQuery {
  limit?: number
  offset?: number
  fulfillment_mode?: UnifiedFulfillmentMode
  /** Literal substring of the display number, historical number or product title. */
  q?: string
}

export function parseStoreUnifiedOrderQuery(value: unknown): StoreUnifiedOrderQuery {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new AccountInputError('Invalid query')
  const { fulfillment_mode, q, ...page } = value as Record<string,unknown>
  const query: StoreUnifiedOrderQuery = accountInput.orders(page)
  if (fulfillment_mode!==undefined) {
    if (fulfillment_mode!=='standard' && fulfillment_mode!=='bespoke') throw new AccountInputError('Invalid fulfillment_mode')
    query.fulfillment_mode=fulfillment_mode
  }
  if (q!==undefined) {
    if (typeof q!=='string' || !q.trim() || q.length>100 || /[\x00-\x1f\x7f]/.test(q)) throw new AccountInputError('Invalid q')
    query.q=q.trim()
  }
  return query
}

/** Opaque primary key. Display numbers can be duplicated across imported pieces. */
export const storeUnifiedOrderId = /^[A-Za-z0-9_-]{1,128}$/
export const storeMediaStages = ['sketch','cad','production','finished'] as const
export type StoreMediaStage = typeof storeMediaStages[number]

/** Amounts are base-10 strings in the currency's minor unit. Dates are ISO instants. */
interface StoreOrderFields extends OrderProductFields {
  /** Only link using this path, never synthesize one from a snapshot handle. */
  product_public_url?: string | null
  id: string
  order_no: string
  legacy_order_no: string | null
  title: string
  preview_url: string | null
  status: string
  created_at: string
  currency_code: string
  minor_digits: number
  product_total_cents: string | null
  shipping_fee_cents: string
  adjustment_cents: string
  grand_total_cents: string | null
  total_paid_cents: string
  balance_cents: string | null
  /** Against product price only. May exceed 10000 even when freight remains due. */
  paid_ratio_bps: number | null
  shipping_carrier: string | null
  tracking_number: string | null
  shipping_at: string | null
  delivered_at: string | null
}

export type StoreUnifiedOrderSummary = StoreOrderFields & (
  | { fulfillment_mode:'standard' }
  | { fulfillment_mode:'bespoke'
      current_stage: StudioStage | null
      milestones: Record<StudioStage,string|null>
      /** Policy B reference only. Actual fulfillment follows recorded milestones. */
      thresholds: UnifiedOrderStageThresholdPlan | null }
)

export interface StoreOrderPayment {
  kind: 'paid'|'refunded'
  amount_cents: string
  occurred_at: string
}
export interface StorePendingPayment {
  /** Suggested contribution for this order, and the full bill if all items are selected. */
  amount_cents: string
  bill_total_cents: string
  payment_path: `/pay/${string}`
}
export type StoreStageMedia = StudioMedia & {version_no:number}
export interface StoreStageMediaGroup {
  bucket: OrderStageMediaBucket
  /** Older customer preview projections omit the upload limit. */
  max_items_per_version?: typeof MAX_STAGE_MEDIA_PER_VERSION
  /** Published versions only. No staff identities, internal notes or hidden files. */
  versions: { version_no:number, media:StoreStageMedia[] }[]
}

export type StoreUnifiedOrderDetail = StoreUnifiedOrderSummary & {
  items: { title:string, sku:string|null, quantity:string }[]
  payments: StoreOrderPayment[]
  /** Always empty in read-only staff preview. */
  pending_payments: StorePendingPayment[]
} & (
  | { fulfillment_mode:'standard', stage_media_groups?: (StoreStageMediaGroup & {bucket:'finished'})[] }
  | { fulfillment_mode:'bespoke', stage_media: Record<StoreMediaStage,(StudioMedia & {version_no?:number})[]>,
      stage_media_groups?: StoreStageMediaGroup[] }
)
export interface StoreUnifiedOrderListResponse {
  orders: StoreUnifiedOrderSummary[]
  count: number
  limit: number
  offset: number
}
/** GET /store/account/orders/unified/:id */
export interface StoreUnifiedOrderDetailResponse { order: StoreUnifiedOrderDetail }
