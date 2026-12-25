// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { studioStages, type StudioStage } from './studio-order'
import { DIRECT_UPLOAD_CACHE_CONTROL } from './media-upload'
import { POLICY_A_CUMULATIVE, POLICY_B_DEFAULT } from './threshold-policy'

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
export interface OrderProduct {
  product_id: string
  variant_id: string | null
  product_title: string
  product_handle: string | null
  product_thumbnail: string | null
  is_generic_custom_product: boolean
}
export interface OrderLineItem extends OrderProduct {
  sku: string | null
  quantity: string
}
export interface OrderProductFields extends Partial<Omit<OrderProduct, 'product_id' | 'product_title'>> {
  product_id?: string | null
  product_title?: string | null
  line_items?: OrderLineItem[] | null
  payment_status?: 'unpaid' | 'partially_paid' | 'paid_in_full'
}
export interface AdminOrderProductSearchResponse {
  products: (OrderProduct & {variants:{id:string,title:string,sku:string|null}[]})[]
}
export interface AdminUnifiedOrderCreateRequest extends UnifiedOrderPricing {
  /** Required for standard orders. Bespoke orders default to the internal draft. */
  product_id?: string | null
  variant_id?: string | null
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
  /** Explicit operator confirmation when advancing an intermediate bespoke stage below its payment threshold. Never bypasses delivery full-payment enforcement. */
  confirm_under_threshold?: boolean
}
export interface AdminUnifiedOrderQuery {
  q?: string
  order_no?: string
  legacy_order_no?: string
  customer_no?: string
  /** Filter by customer profile key (CUS...) using the exact same merged-family rule as customer-profiles order_count. */
  customer_profile_id?: string
  email?: string
  status?: string
  origin?: UnifiedOrderOrigin
  fulfillment_mode?: UnifiedFulfillmentMode
  limit?: number
  offset?: number
}
export interface UnifiedOrderSummary extends OrderProductFields {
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
export const ORDER_STAGE_MEDIA_BUCKETS = ['sketch','cad','wax','casting','finished'] as const
export function orderMediaBuckets(mode:UnifiedFulfillmentMode):readonly OrderStageMediaBucket[] {
  return mode === 'standard' ? ['finished'] : ORDER_STAGE_MEDIA_BUCKETS
}
export const MAX_STAGE_MEDIA_PER_VERSION = 9

/** Registered files occupy slots even when hidden. Older versions may already exceed the cap. */
export function remainingStageMediaSlots(registered:number) {
  return Math.max(0,MAX_STAGE_MEDIA_PER_VERSION-registered)
}
export type OrderStageMediaBucket = typeof ORDER_STAGE_MEDIA_BUCKETS[number]
export type StageMediaOrder = Pick<UnifiedOrderSummary,'fulfillment_mode'|'current_stage'|'status'>
export interface OrderStageMediaAccess {
  bucket: OrderStageMediaBucket
  unlocked: boolean
  lock_reason_code: 'STAGE_NOT_REACHED' | 'PREVIOUS_PRODUCTION_STEP_REQUIRED' | null
  lock_reason_message: string | null
  latest_version_no: number
  can_create_version: boolean
  max_items_per_version: typeof MAX_STAGE_MEDIA_PER_VERSION
  /** Visible, owned files across all versions. */
  media_count: number
}

type VersionRef = { stage_bucket: OrderStageMediaBucket, version_no: number }
type MediaRef = { gallery_kind: string, version_no: number, is_visible: boolean }

/** Call with all owned media and explicit versions. V1 exists even before the first upload. */
export function evaluateOrderStageMediaAccess(
  order: StageMediaOrder, media: readonly MediaRef[] = [], versions: readonly VersionRef[] = []
): OrderStageMediaAccess[] {
  const stage = studioStages.indexOf(order.current_stage || 'sketch')
  const cancelled = ['cancelled','canceled'].includes(order.status.trim().toLowerCase())
  const bespoke = order.fulfillment_mode === 'bespoke'
  const counts = new Map<string,number>()
  for (const file of media) if (file.is_visible)
    counts.set(file.gallery_kind,(counts.get(file.gallery_kind) ?? 0)+1)
  return orderMediaBuckets(order.fulfillment_mode).map(bucket => {
    const production = bucket !== 'sketch' && bucket !== 'cad'
    const required = production ? 'production' : bucket
    const previous = bucket === 'casting' ? 'wax' : bucket === 'finished' ? 'casting' : null
    let lock_reason_code: OrderStageMediaAccess['lock_reason_code'] = null
    let lock_reason_message: string | null = null
    if (cancelled || (bespoke && stage < studioStages.indexOf(required))) {
      lock_reason_code = 'STAGE_NOT_REACHED'
      lock_reason_message = cancelled ? '订单已取消'
        : required === 'production' ? '订单尚未进入生产阶段'
        : required === 'cad' ? '订单尚未进入 3D 设计阶段' : '订单阶段无效'
    } else if (bespoke && previous && !counts.get(previous)) {
      lock_reason_code = 'PREVIOUS_PRODUCTION_STEP_REQUIRED'
      lock_reason_message = previous === 'wax' ? '请先添加可见的蜡模素材' : '请先添加可见的银模素材'
    }
    const latest_version_no = versions.reduce((n,v) =>
      v.stage_bucket === bucket ? Math.max(n,v.version_no) : n,1)
    const unlocked = lock_reason_code === null
    return {bucket,unlocked,lock_reason_code,lock_reason_message,latest_version_no,
      max_items_per_version:MAX_STAGE_MEDIA_PER_VERSION,
      can_create_version:unlocked && media.some(m => m.gallery_kind === bucket &&
        m.version_no === latest_version_no && m.is_visible),media_count:counts.get(bucket) ?? 0}
  })
}

const stageBucket = z.enum(ORDER_STAGE_MEDIA_BUCKETS)
const versionNo = z.int().positive().max(2147483647)
export const orderStageMediaExtensions = {
  'image/jpeg':'jpg','image/png':'png','image/webp':'webp',
  'video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm',
} as const
export const orderStageMediaMaxBytes = { image:15*1024*1024, video:100*1024*1024 } as const
const contentType = z.enum(Object.keys(orderStageMediaExtensions) as (keyof typeof orderStageMediaExtensions)[])
const uploadTarget = {stage_bucket:stageBucket,version_no:versionNo,media_type:z.enum(['image','video'])}
export const orderStageMediaVersionRequest = z.strictObject({
  stage_bucket:stageBucket,revision_note:z.string().trim().min(1).max(2000).regex(/^[^\x00]+$/).nullish(),
})
export const orderStageMediaPresignRequest = z.strictObject({
  ...uploadTarget, content_type:contentType, byte_size:z.int().positive(),
  content_sha256:z.string().length(64).regex(/^[0-9a-f]{64}$/),
  filename:z.string().trim().min(1).max(255).regex(/^[^/\\\x00-\x1f\x7f]+$/),
}).refine(v => v.content_type.startsWith(v.media_type+'/') && v.byte_size <= orderStageMediaMaxBytes[v.media_type])

export const orderStageMediaOrigin = 'https://img.3654u.top'
export const orderStageMediaPrefix = 'c365/order-media/'
export function orderStageMediaKey({stage_bucket,content_sha256,content_type}:
  Pick<OrderStageMediaPresignRequest,'stage_bucket'|'content_sha256'|'content_type'>) {
  return orderStageMediaPrefix+stage_bucket+'/'+content_sha256.slice(0,2)+'/'+content_sha256+'.'+orderStageMediaExtensions[content_type]
}
const objectKey = z.string().max(160).refine(key => {
  if (!key.startsWith(orderStageMediaPrefix)) return false
  const match = /^([a-z]+)\/([a-f0-9]{2})\/([a-f0-9]{64})\.(?:jpg|jpeg|png|webp|mp4|mov|webm)$/
    .exec(key.slice(orderStageMediaPrefix.length))
  return !!match && stageBucket.safeParse(match[1]).success && match[3].startsWith(match[2])
})
export const orderStageMediaCommitRequest = z.strictObject({
  ...uploadTarget, media_url:z.string().max(2048), r2_key:objectKey, is_visible:z.boolean(),
}).refine(v => v.media_url === orderStageMediaOrigin+'/'+v.r2_key &&
  v.r2_key.startsWith(orderStageMediaPrefix+v.stage_bucket+'/') &&
  (v.media_type === 'video') === /\.(mp4|mov|webm)$/.test(v.r2_key))
export const orderStageMediaVisibilityRequest = z.strictObject({is_visible:z.boolean()})
export const orderStageMediaPresignResponse = z.strictObject({
  method:z.literal('PUT'), upload_url:z.url({protocol:/^https$/,hostname:/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/}),
  expires_in_seconds:z.int().positive(),
  headers:z.strictObject({'Content-Type':contentType,'Cache-Control':z.literal(DIRECT_UPLOAD_CACHE_CONTROL),
    'If-None-Match':z.literal('*')}),
  media_url:z.string(), r2_key:objectKey,
}).refine(v => v.media_url === orderStageMediaOrigin+'/'+v.r2_key)

const stageVersion = z.strictObject({
  id:z.string().nullable(), stage_bucket:stageBucket, version_no:versionNo,
  revision_note:z.string().nullable(), created_by:z.string().nullable(), created_at:z.string().nullable(),
})
export const orderStageMediaVersionResponse = z.strictObject({version:stageVersion})
export const orderStageMediaResponse = z.strictObject({media:z.strictObject({
  id:z.string(), gallery_kind:stageBucket, media_type:uploadTarget.media_type, media_role:z.string().nullable(),
  media_url:z.string(), crop_index:z.int().nullable(), sort_order:z.int(), captured_at:z.string().nullable(),
  snapshot_at:z.string(), version_no:versionNo, stage_version_id:z.string().nullable(),
  is_visible:z.boolean(), uploaded_by:z.string().nullable(),
})})
export type OrderStageMediaVersionRequest = z.infer<typeof orderStageMediaVersionRequest>
export type OrderStageMediaPresignRequest = z.infer<typeof orderStageMediaPresignRequest>
export type OrderStageMediaCommitRequest = z.infer<typeof orderStageMediaCommitRequest>
export type OrderStageMediaVisibilityRequest = z.infer<typeof orderStageMediaVisibilityRequest>
export type OrderStageMediaPresignResponse = z.infer<typeof orderStageMediaPresignResponse>
export type OrderStageMediaVersionResponse = z.infer<typeof orderStageMediaVersionResponse>
export type OrderStageMediaResponse = z.infer<typeof orderStageMediaResponse>
export type OrderStageMediaVersion = z.infer<typeof stageVersion>
export interface OrderStageMediaGroup extends OrderStageMediaAccess {
  /** Newest first, including implicit v1 and hidden media for staff correction. */
  versions: (OrderStageMediaVersion & {media:OrderStageMediaResponse['media'][]})[]
}

export interface UnifiedOrderStageMedia {
  version_no?: number
  stage_version_id?: string | null
  uploaded_by?: string | null
  is_visible?: boolean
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
  latest_progress_status?: import('./studio-order').LatestProgressStatus | null
  order: UnifiedOrder & {
    stage_media: UnifiedOrderStageMedia[]
    stage_media_groups: OrderStageMediaGroup[]
    payment_links?: OrderPaymentLink[]
    latest_progress_status?: import('./studio-order').LatestProgressStatus | null
  }
}

export const manualRefundChannels = ['paypal_manual','oceanpayment_manual','bank_transfer','other'] as const
export interface ManualRefundRequest {
  idempotency_key: string
  amount_cents: string | number
  refund_channel: typeof manualRefundChannels[number]
  reason: string
  external_refund_ref?: string | null
  source_payment_link_id?: string | null
  refunded_at?: string
}
export interface ManualRefundResponse {
  order: UnifiedOrder
  /** One entry per contributing allocation when no specific source is given. */
  refunds: OrderPaymentLink[]
}

/** Redacted allocation. Provider credentials, evidence and payer data stay private. */
export interface OrderPaymentLink {
  manual_refund?: {
    refund_channel: ManualRefundRequest['refund_channel']
    source_payment_link_id: string | null
    external_refund_ref: string | null
    reason: string
    actor_id: string
  } | null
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

// ---------------------------------------------------------------------------
// Single Source of Truth: Unified Order Stage Payment Thresholds & Gate Check
// ---------------------------------------------------------------------------

export type UnifiedOrderThresholdStageNo = 1 | 2 | 3 | 4

export interface UnifiedOrderThresholdInput {
  fulfillment_mode: UnifiedFulfillmentMode
  product_total_cents: string | null
  shipping_fee_cents: string
  adjustment_cents?: string | null
  grand_total_cents: string | null
  total_paid_cents: string
  threshold_policy_code?: string | null
  threshold_policy_snapshot_json?: unknown
}

export interface UnifiedOrderStageThreshold {
  stage_no: UnifiedOrderThresholdStageNo
  stage: 'sketch' | 'cad' | 'production' | 'shipping'
  threshold_cents: string
  /** Basis points relative to product_total_cents (stages 1..3), or 10000 for stage 4 (100% of grand_total_cents). */
  threshold_ratio_bps: number | null
  is_met: boolean
  shortfall_cents: string
}

export interface UnifiedOrderStageThresholdPlan {
  policy_mode: 'deposit_plus_ratio' | 'cumulative_ratio'
  product_total_cents: string
  shipping_fee_cents: string
  grand_total_cents: string
  total_paid_cents: string
  stages: readonly [
    UnifiedOrderStageThreshold,
    UnifiedOrderStageThreshold,
    UnifiedOrderStageThreshold,
    UnifiedOrderStageThreshold,
  ]
}

export interface UnifiedOrderStagePaymentGate {
  target_stage: StudioStage
  /** Threshold stage number: 1=sketch, 2=cad, 3=production/ready, 4=shipping/delivered. */
  threshold_stage_no: UnifiedOrderThresholdStageNo
  /** True for shipping/delivered (100% full settlement including shipping; never bypassable). */
  requires_full_payment: boolean
  /** True when required total (product_total_cents for intermediate, grand_total_cents for delivery) is missing/unset. */
  is_unpriced: boolean
  /** Required cumulative paid amount in decimal cents string, or null if unpriced. */
  threshold_cents: string | null
  /** Required threshold ratio in bps (stages 1..3 against product_total_cents; delivery = 10000). */
  threshold_ratio_bps: number | null
  /** Current cumulative net paid amount in decimal cents string. */
  paid_cents: string
  /** Current paid ratio in bps (stages 1..3 against product_total_cents; delivery against grand_total_cents). */
  paid_ratio_bps: number | null
  product_total_cents: string | null
  shipping_fee_cents: string
  grand_total_cents: string | null
  /** Remaining amount needed to meet this stage's threshold in decimal cents string, or null if unpriced. */
  shortfall_cents: string | null
  /** True when order is priced AND paid_cents >= threshold_cents. */
  is_met: boolean
  /** True when !is_met AND !requires_full_payment (intermediate stage: prominent warning, allow explicit confirmation). */
  can_confirm_under_threshold: boolean
  /** True when !is_met AND requires_full_payment (delivery: hard-blocked, cannot bypass). */
  is_hard_blocked: boolean
}

const SIGNED_CENTS_RE = /^-?\d{1,19}$/
const MAX_SIGNED_BIGINT_CENTS = 9223372036854775807n

function parseSignedCents(value: string | number | bigint | null | undefined): bigint | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') {
    if (value > MAX_SIGNED_BIGINT_CENTS || value < -MAX_SIGNED_BIGINT_CENTS - 1n) return null
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null
    return BigInt(value)
  }
  const trimmed = value.trim()
  if (!SIGNED_CENTS_RE.test(trimmed)) return null
  const parsed = BigInt(trimmed)
  if (parsed > MAX_SIGNED_BIGINT_CENTS || parsed < -MAX_SIGNED_BIGINT_CENTS - 1n) return null
  return parsed
}

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b
}

function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b
}

function roundRatioCents(baseCents: bigint, ratioBps: bigint): bigint {
  return (baseCents * ratioBps + 5_000n) / 10_000n
}

function calcRatioBps(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= 0n || numerator < 0n) return null
  const ratio = (numerator * 20_000n + denominator) / (2n * denominator)
  if (ratio > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(ratio)
}

export function isDeliveryUnifiedOrderStage(stage: StudioStage): boolean {
  return stage === 'shipping' || stage === 'delivered'
}

export function mapStudioStageToThresholdStageNo(stage: StudioStage): UnifiedOrderThresholdStageNo {
  switch (stage) {
    case 'sketch':
      return 1
    case 'cad':
      return 2
    case 'production':
    case 'ready':
      return 3
    case 'shipping':
    case 'delivered':
      return 4
  }
}

/**
 * Single source of truth for bespoke 4-stage reference payment thresholds (Policy B default / Policy A cumulative).
 * Uses pure BigInt integer-cent arithmetic matching `POLICY_B_DEFAULT` / `POLICY_A_CUMULATIVE`:
 * - Stage 1 (sketch): min(product_total, fixed_deposit)
 * - Stage 2 (cad): min(product_total, fixed_deposit + round(product_total * 20%)) [Policy B]
 *                  or min(product_total, max(s1, round(product_total * 20%)))       [Policy A]
 * - Stage 3 (production / ready): min(product_total, fixed_deposit + round(product_total * 50%)) [Policy B]
 *                                 or min(product_total, max(s2, round(product_total * 50%)))       [Policy A]
 * - Stage 4 (shipping / delivered): grand_total = product_total + shipping_fee + adjustment (100% incl. shipping)
 *
 * Returns null when product_total_cents is missing or <= 0.
 */
export function computeUnifiedOrderStageThresholds(
  order: Omit<UnifiedOrderThresholdInput, 'fulfillment_mode'> & { fulfillment_mode?: UnifiedFulfillmentMode }
): UnifiedOrderStageThresholdPlan | null {
  const productTotal = parseSignedCents(order.product_total_cents)
  if (productTotal === null || productTotal <= 0n) return null

  const shippingFee = parseSignedCents(order.shipping_fee_cents) ?? 0n
  const adjustment = parseSignedCents(order.adjustment_cents) ?? 0n
  const parsedGrand = parseSignedCents(order.grand_total_cents)
  const grandTotal =
    parsedGrand !== null && parsedGrand >= 0n
      ? parsedGrand
      : productTotal + shippingFee + adjustment
  const totalPaid = parseSignedCents(order.total_paid_cents) ?? 0n

  const snapshot =
    order.threshold_policy_snapshot_json &&
    typeof order.threshold_policy_snapshot_json === 'object' &&
    !Array.isArray(order.threshold_policy_snapshot_json)
      ? (order.threshold_policy_snapshot_json as Record<string, unknown>)
      : null

  const policyMode: 'deposit_plus_ratio' | 'cumulative_ratio' =
    snapshot?.mode === 'cumulative_ratio' ||
    order.threshold_policy_code === POLICY_A_CUMULATIVE.policy_id
      ? 'cumulative_ratio'
      : 'deposit_plus_ratio'

  const basePolicy = policyMode === 'cumulative_ratio' ? POLICY_A_CUMULATIVE : POLICY_B_DEFAULT

  const depositCents =
    snapshot &&
    typeof snapshot.fixed_deposit_cents === 'number' &&
    Number.isSafeInteger(snapshot.fixed_deposit_cents) &&
    snapshot.fixed_deposit_cents >= 0
      ? BigInt(snapshot.fixed_deposit_cents)
      : BigInt(basePolicy.fixed_deposit_cents)

  const stage2RatioBps =
    snapshot &&
    typeof snapshot.stage_2_ratio_bps === 'number' &&
    Number.isSafeInteger(snapshot.stage_2_ratio_bps) &&
    snapshot.stage_2_ratio_bps >= 0 &&
    snapshot.stage_2_ratio_bps <= 10_000
      ? BigInt(snapshot.stage_2_ratio_bps)
      : BigInt(basePolicy.stage_2_ratio_bps)

  const stage3RatioBps =
    snapshot &&
    typeof snapshot.stage_3_ratio_bps === 'number' &&
    Number.isSafeInteger(snapshot.stage_3_ratio_bps) &&
    snapshot.stage_3_ratio_bps >= 0 &&
    snapshot.stage_3_ratio_bps <= 10_000
      ? BigInt(snapshot.stage_3_ratio_bps)
      : BigInt(basePolicy.stage_3_ratio_bps)

  const ratio2 = roundRatioCents(productTotal, stage2RatioBps)
  const ratio3 = roundRatioCents(productTotal, stage3RatioBps)

  const s1 = minBig(productTotal, depositCents)
  const s2 =
    policyMode === 'cumulative_ratio'
      ? minBig(productTotal, maxBig(s1, ratio2))
      : minBig(productTotal, depositCents + ratio2)
  const s3 =
    policyMode === 'cumulative_ratio'
      ? minBig(productTotal, maxBig(s2, ratio3))
      : minBig(productTotal, depositCents + ratio3)
  const s4 = grandTotal

  const makeEntry = (
    stage_no: UnifiedOrderThresholdStageNo,
    stage: UnifiedOrderStageThreshold['stage'],
    threshold: bigint,
    isFinal: boolean
  ): UnifiedOrderStageThreshold => {
    const is_met = totalPaid >= threshold
    const shortfall = is_met ? 0n : threshold - totalPaid
    return {
      stage_no,
      stage,
      threshold_cents: threshold.toString(),
      threshold_ratio_bps: isFinal ? 10_000 : calcRatioBps(threshold, productTotal),
      is_met,
      shortfall_cents: shortfall.toString(),
    }
  }

  return {
    policy_mode: policyMode,
    product_total_cents: productTotal.toString(),
    shipping_fee_cents: shippingFee.toString(),
    grand_total_cents: grandTotal.toString(),
    total_paid_cents: totalPaid.toString(),
    stages: [
      makeEntry(1, 'sketch', s1, false),
      makeEntry(2, 'cad', s2, false),
      makeEntry(3, 'production', s3, false),
      makeEntry(4, 'shipping', s4, true),
    ],
  }
}

/**
 * Single source of truth for evaluating payment sufficiency when advancing a unified order
 * to `targetStage` (used by both backend API enforcement and Admin UI anchored popovers).
 *
 * Rules:
 * - Delivery stages (`shipping`, `delivered`) ALWAYS require 100% of `grand_total_cents`
 *   (product total + shipping + adjustments). When unmet or unpriced, `is_hard_blocked` is true
 *   and `can_confirm_under_threshold` is false (never bypassable).
 * - Intermediate bespoke stages (`sketch`, `cad`, `production`, `ready`) compare `total_paid_cents`
 *   against the Policy B/A threshold (denominator = `product_total_cents`). When unmet or unpriced,
 *   `is_met` is false, `is_hard_blocked` is false, and `can_confirm_under_threshold` is true
 *   (show prominent warning, allow explicit operator confirmation).
 */
export function evaluateUnifiedOrderStagePaymentGate(
  order: UnifiedOrderThresholdInput,
  targetStage: StudioStage
): UnifiedOrderStagePaymentGate {
  const threshold_stage_no = mapStudioStageToThresholdStageNo(targetStage)
  const requires_full_payment = isDeliveryUnifiedOrderStage(targetStage)

  const productTotal = parseSignedCents(order.product_total_cents)
  const shippingFee = parseSignedCents(order.shipping_fee_cents) ?? 0n
  const adjustment = parseSignedCents(order.adjustment_cents) ?? 0n
  const parsedGrand = parseSignedCents(order.grand_total_cents)
  const grandTotal =
    parsedGrand !== null
      ? parsedGrand
      : productTotal !== null
        ? productTotal + shippingFee + adjustment
        : null
  const totalPaid = parseSignedCents(order.total_paid_cents) ?? 0n

  if (requires_full_payment) {
    if (grandTotal === null || grandTotal < 0n) {
      return {
        target_stage: targetStage,
        threshold_stage_no,
        requires_full_payment: true,
        is_unpriced: true,
        threshold_cents: null,
        threshold_ratio_bps: 10_000,
        paid_cents: totalPaid.toString(),
        paid_ratio_bps: null,
        product_total_cents: productTotal === null ? null : productTotal.toString(),
        shipping_fee_cents: shippingFee.toString(),
        grand_total_cents: null,
        shortfall_cents: null,
        is_met: false,
        can_confirm_under_threshold: false,
        is_hard_blocked: true,
      }
    }
    const is_met = totalPaid >= grandTotal
    const shortfall = is_met ? 0n : grandTotal - totalPaid
    const paid_ratio_bps = grandTotal === 0n ? 10_000 : calcRatioBps(totalPaid, grandTotal)
    return {
      target_stage: targetStage,
      threshold_stage_no,
      requires_full_payment: true,
      is_unpriced: false,
      threshold_cents: grandTotal.toString(),
      threshold_ratio_bps: 10_000,
      paid_cents: totalPaid.toString(),
      paid_ratio_bps,
      product_total_cents: productTotal === null ? null : productTotal.toString(),
      shipping_fee_cents: shippingFee.toString(),
      grand_total_cents: grandTotal.toString(),
      shortfall_cents: shortfall.toString(),
      is_met,
      can_confirm_under_threshold: false,
      is_hard_blocked: !is_met,
    }
  }

  // Intermediate stages (sketch / cad / production / ready)
  const plan = computeUnifiedOrderStageThresholds(order)
  if (!plan || productTotal === null || productTotal <= 0n) {
    return {
      target_stage: targetStage,
      threshold_stage_no,
      requires_full_payment: false,
      is_unpriced: true,
      threshold_cents: null,
      threshold_ratio_bps: null,
      paid_cents: totalPaid.toString(),
      paid_ratio_bps: null,
      product_total_cents: productTotal === null ? null : productTotal.toString(),
      shipping_fee_cents: shippingFee.toString(),
      grand_total_cents: grandTotal === null ? null : grandTotal.toString(),
      shortfall_cents: null,
      is_met: false,
      can_confirm_under_threshold: true,
      is_hard_blocked: false,
    }
  }

  const entry = plan.stages[threshold_stage_no - 1]
  const paid_ratio_bps = calcRatioBps(totalPaid, productTotal)
  return {
    target_stage: targetStage,
    threshold_stage_no,
    requires_full_payment: false,
    is_unpriced: false,
    threshold_cents: entry.threshold_cents,
    threshold_ratio_bps: entry.threshold_ratio_bps,
    paid_cents: totalPaid.toString(),
    paid_ratio_bps,
    product_total_cents: plan.product_total_cents,
    shipping_fee_cents: plan.shipping_fee_cents,
    grand_total_cents: plan.grand_total_cents,
    shortfall_cents: entry.shortfall_cents,
    is_met: entry.is_met,
    can_confirm_under_threshold: !entry.is_met,
    is_hard_blocked: false,
  }
}
