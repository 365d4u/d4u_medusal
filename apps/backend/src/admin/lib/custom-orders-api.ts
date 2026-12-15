import type { StoreCustomProductPricing } from '../../shared/contracts/custom-product-pricing'
import type {
  ProductPricingSpecBatchResponse,
  ProductPricingSpecResponse,
  UpdateProductPricingSpecResponse,
} from './custom-product-pricing'
import { getIntlLocale, translateAdmin } from './admin-i18n'

export type StaffRole = 'staff' | 'supervisor' | 'finance' | 'admin'
export type FulfillmentStageNo = 1 | 2 | 3 | 4
export type CustomOrderDbStatus = 'draft' | 'active' | 'shipped' | 'completed' | 'cancelled'
export type ArtifactReviewDecision = 'approved' | 'revision_requested'
export type ArtifactReviewStatus = 'pending_review' | ArtifactReviewDecision
export type ArtifactReviewChannel = 'customer_self' | 'staff_proxy'
export type OutboxDeliveryChannel = 'webhook' | 'amqp' | 'customer_email'
export type PaymentCardEffectiveStatus = 'open' | 'processing' | 'paid' | 'cancelled' | 'expired'
export type PaymentCardTargetType =
  | 'custom_draft'
  | 'custom_order'
  | 'standard_draft'
  | 'standard_order'
export type PaymentCardItemKind =
  | 'new_draft_deposit'
  | 'active_order_installment'
  | 'active_order_balance'
export type ArtifactKind =
  | 'concept_sketch'
  | 'cad_3d_render'
  | 'wax_model'
  | 'production_qc_photo'
  | 'production_qc_video'
  | 'packaging_photo'
  | 'other'
export type PaymentMode = 'full' | 'partial' | 'installment'
export type PaymentProviderCode =
  | 'paypal_ppcp'
  | 'ocean_card'
  | 'ocean_applepay'
  | 'klarna'
  | 'afterpay'
  | 'affirm'
  | 'paypal_pay_in_4'
  | 'bank_wire'
  | 'manual_recorded'
export type PaymentIntentStatus =
  | 'created'
  | 'pending_gateway'
  | 'captured_pending_allocation'
  | 'settled'
  | 'unallocated_needs_refund'
  | 'failed'
  | 'cancelled'
  | 'expired'
export type RefundStatus = 'pending' | 'succeeded' | 'failed'
export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'dead_letter'

export type SemanticBadgeColor = 'green' | 'orange' | 'red' | 'blue' | 'purple' | 'grey'

export interface WorkbenchActor {
  staff_id: string
  role: StaffRole
  is_superadmin: boolean
  can_override_stage_1_to_3: boolean
  can_override_stage_4: boolean
  can_exempt_ocean: boolean
  can_finance: boolean
  can_admin: boolean
}

export interface OceanPolicyConfig {
  enabled: boolean
  limit_cents: number
  currency_code: string
}

export interface ThresholdPolicyOption {
  code: string
  name: string
  mode: string
  stages_json: Record<string, unknown>
  lock_final_shipment_full_payment: boolean
  is_default: boolean
}

export interface WorkbenchContext {
  actor: WorkbenchActor
  ocean_policy: OceanPolicyConfig
  policies: ThresholdPolicyOption[]
  default_sku: string
  storefront_origin: string | null
}

export interface CustomOrderSpecsPatch {
  metal_type?: string | null
  ring_size_or_dimension?: string | null
  main_stone?: string | null
  side_stones?: string | null
  engraving_text?: string | null
  craftsmanship_notes?: string | null
  reference_product_id?: string | null
  reference_variant_id?: string | null
  reference_image_urls?: string[] | null
  custom_attributes?: Record<string, string | number | boolean | null> | null
}

export interface CustomOrderSpecs {
  metal_type?: string
  ring_size_or_dimension?: string
  main_stone?: string
  side_stones?: string
  engraving_text?: string
  craftsmanship_notes?: string
  reference_product_id?: string
  reference_variant_id?: string
  reference_image_urls?: string[]
  custom_attributes?: Record<string, string | number | boolean | null>
  note?: string
}

export interface CustomOrderRecord {
  id: string
  order_no: string
  bundle_group_no: string | null
  medusa_order_id: string | null
  customer_id: string
  customer_email: string
  title: string
  status: CustomOrderDbStatus
  current_stage: FulfillmentStageNo
  stage_started: boolean
  product_id: string
  variant_id: string
  sku: string
  product_classification: string
  requires_shipping: boolean
  is_billable_digital_good: boolean
  currency_code: string
  product_total_cents: number
  shipping_fee_cents: number
  paid_total_cents: number
  refunded_total_cents: number
  threshold_policy_code: string
  threshold_policy_snapshot_json?: Record<string, unknown>
  custom_stage_thresholds_json?: Record<string, number> | null
  spec_json: CustomOrderSpecs | null
  staff_id: string
  version: number
  promoted_at: string | null
  cancelled_at: string | null
  shipping_carrier?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  shipped_at?: string | null
  shipped_by?: string | null
  shipping_note?: string | null
  completed_at?: string | null
  completed_by?: string | null
  completion_note?: string | null
  cancellation_summary_json: CancellationSummary | null
  created_at: string
  updated_at: string
}

export interface StageGateStatus {
  stage_no: FulfillmentStageNo
  stage_code: string
  label: string
  unlock_threshold_cents: number
  is_already_unlocked: boolean
  is_threshold_met: boolean
  is_underfunded_after_repricing: boolean
  shortfall_cents: number
  previous_stage_artifact_approved: boolean
  has_supervisor_override: boolean
  can_auto_unlock: boolean
  blocking_reasons: string[]
  shortfall_message: string | null
}

export interface OrderProgressPolicySnapshot {
  policy_id?: string
  allow_stage_override_for_stages?: number[]
  lock_final_shipment_full_payment?: boolean
}

export interface OrderProgressEvaluation {
  custom_order_id: string
  policy?: OrderProgressPolicySnapshot
  total_paid_cents: number
  grand_total_cents: number
  remaining_balance_cents: number
  overpaid_cents: number
  paid_ratio_bps: number
  paid_percentage: number
  is_fully_paid: boolean
  is_promoted_from_draft: boolean
  current_unlocked_stage: 0 | FulfillmentStageNo
  current_stage_locked_by_repricing: false
  next_stage_no: FulfillmentStageNo | null
  next_stage_shortfall_cents: number
  can_auto_unlock_next_stage: boolean
  highest_threshold_met_stage_no: 0 | FulfillmentStageNo
  can_ship?: boolean
  ship_blocked_reason?: string | null
  stages: StageGateStatus[]
}

export interface CancellationSummary {
  custom_order_id: string
  total_paid_cents: number
  highest_started_stage_no: 0 | FulfillmentStageNo
  highest_started_stage_code: string
  highest_started_stage_threshold_cents: number
  reference_consumed_cents: number
  reference_refundable_cents: number
  approved_refund_cents: number
  final_retained_cents: number
  is_finance_override: boolean
  refund_approved_by_staff_id?: string
  refund_decision_note?: string
  refunded_at_cancellation_cents?: number
  reason?: string
  cancelled_by?: string
}

export interface CustomOrderArtifactRecord {
  id: string
  custom_order_id: string
  stage: FulfillmentStageNo
  kind: ArtifactKind | string
  url: string
  title: string
  media_urls: string[]
  uploaded_by_staff_id: string
  customer_confirmed_at: string | null
  review_status?: ArtifactReviewStatus
  review_channel?: ArtifactReviewChannel | null
  reviewed_by?: string | null
  reviewed_at?: string | null
  review_note?: string | null
  review_json: {
    decision?: string
    actor_type?: string
    acted_by_staff_id?: string
    evidence_note?: string
    crm_message_ref?: string
    comment?: string
  } | null
  notes: string | null
  created_at: string
}

export interface CustomOrderQuoteRevisionRecord {
  id: string
  custom_order_id: string
  revision_no: number
  prev_product_total_cents: number
  new_product_total_cents: number
  prev_shipping_fee_cents: number
  new_shipping_fee_cents: number
  delta_cents: number
  reason: string
  customer_agreed: boolean
  agreed_at: string | null
  actor_staff_id: string
  snapshot_json?: {
    overpaid_cents?: number
    requires_refund_review?: boolean
    crm_message_ref?: string
  }
  created_at: string
}

export interface CustomOrderStageOverrideRecord {
  id: string
  custom_order_id: string
  target_stage: FulfillmentStageNo | null
  override_type: string
  reason: string
  approval_ref: string | null
  actor_staff_id: string
  actor_role: string
  snapshot_json?: Record<string, unknown>
  created_at: string
}

export interface CustomOrderPaymentTrancheRecord {
  id: string
  custom_order_id: string
  payment_card_id: string | null
  idempotency_key: string
  amount_cents: number
  refunded_cents?: number
  pending_refund_cents?: number
  refundable_cents?: number
  effective_refundable_cents?: number
  currency_code: string
  provider: PaymentProviderCode | string
  payment_method: string
  provider_payment_id: string | null
  status: string
  paid_at: string
  actor_type: string
  actor_id: string
  metadata_json?: {
    mode?: string
    note?: string
    installment?: {
      bnpl_provider?: string
      installment_count?: number
      merchant_settled_full_upfront?: boolean
      plan_reference?: string
    }
  } | null
  created_at: string
}

export interface TrancheRefundSummary {
  amount_cents: number
  refunded_cents: number
  pending_refund_cents: number
  refundable_cents: number
}

export type FinanceShortcutAction = 'record_payment' | 'order_refund'

export interface FinanceShortcutRequest {
  nonce: number
  action: FinanceShortcutAction
  orderNo: string
}

export interface CustomOrderDetailResponse {
  can_ship?: boolean
  ship_blocked_reason?: string | null
  order_refundable_cents?: number
  order: CustomOrderRecord
  progress: OrderProgressEvaluation
  cancellation_preview: CancellationSummary
  artifacts: CustomOrderArtifactRecord[]
  quote_revisions: CustomOrderQuoteRevisionRecord[]
  stage_overrides: CustomOrderStageOverrideRecord[]
  payments: CustomOrderPaymentTrancheRecord[]
}

export interface CustomOrderListResponse {
  orders: CustomOrderRecord[]
  count: number
  limit: number
  offset: number
}

export interface AdminPaymentCardItem {
  target_type?: PaymentCardTargetType
  custom_order_id: string
  custom_order_no: string
  item_kind?: PaymentCardItemKind
  label?: string
  amount_cents: number
  suggested_amount_cents: number
  allow_amount_edit: false
  allow_customer_deselect: boolean
}

export interface SettledCardItem {
  custom_order_id: string
  custom_order_no: string
  allocated_amount_cents: number
}

export interface AdminPaymentCard {
  id: string
  card_no: string
  customer_id: string
  customer_email: string
  status: PaymentCardEffectiveStatus
  effective_status: PaymentCardEffectiveStatus
  currency_code: string
  total_amount_cents: number
  suggested_total_cents?: number
  settled_total_cents: number | null
  ocean_over_limit: boolean
  ocean_exempt?: boolean
  ocean_exempt_by_staff_id: string | null
  allow_item_deselect: boolean
  allow_amount_edit: false
  items: AdminPaymentCardItem[]
  settled_items: SettledCardItem[]
  deselected_order_ids: string[]
  expires_at: string | null
  paid_at: string | null
  created_at: string
  access_token?: string
  share_path?: string
  payment_url?: string
  crm_contact_id?: string | null
  crm_channel?: string | null
  crm_conversation_id?: string | null
  crm_agent_id?: string | null
  source?: string | null
}

export interface PaymentCardListResponse {
  payment_cards: AdminPaymentCard[]
  count: number
  limit: number
  offset: number
}

export interface CustomPaymentIntentRecord {
  id: string
  intent_no: string
  target_type: 'custom_order' | 'payment_card'
  custom_order_id: string | null
  payment_card_id: string | null
  customer_id: string
  currency_code: string
  amount_cents: number
  payment_provider: PaymentProviderCode | string
  payment_method: string
  payment_config_version: number
  provider_session_id: string | null
  provider_payment_id: string | null
  source_intent_no?: string | null
  captured_at: string | null
  status: PaymentIntentStatus
  failure_code: string | null
  failure_reason: string | null
  created_at: string
  expires_at: string
  settled_at: string | null
}

export interface PaymentIntentListResponse {
  payment_intents: CustomPaymentIntentRecord[]
  count: number
  limit: number
  offset: number
}

export interface CustomRefundReceipt {
  id: string
  refund_no: string
  custom_order_id: string | null
  tranche_id: string | null
  payment_intent_id: string | null
  amount_cents: number
  currency_code: string
  provider: string
  provider_refund_id: string | null
  status: RefundStatus
  failure_reason: string | null
  completed_at: string | null
}

export interface CustomRefundRecord {
  id: string
  refund_no: string
  custom_order_id: string | null
  tranche_id: string | null
  payment_intent_id: string | null
  amount_cents: number
  currency_code: string
  provider: string
  provider_family: string
  provider_refund_id: string | null
  status: RefundStatus
  reason: string
  actor_staff_id: string
  failure_reason: string | null
  completed_at: string | null
  created_at: string
  can_admin_close: boolean
  closed_by: string | null
  closed_at: string | null
  closure_reason: string | null
}

export interface RefundListResponse {
  refunds: CustomRefundRecord[]
  count: number
  limit: number
  offset: number
}

export interface CustomOutboxEventRecord {
  id: string
  delivery_channel?: OutboxDeliveryChannel | string
  event_key: string
  aggregate_type: string
  aggregate_id: string
  event_type: string
  schema_version: string
  status: OutboxStatus
  attempts: number
  max_attempts: number
  next_retry_at: string
  last_error: string | null
  delivered_at: string | null
  locked_at: string | null
  created_at: string
}

export interface FulfillmentActionResponse {
  order: CustomOrderRecord
}

export interface ReviewCustomOrderArtifactResponse extends CustomOrderDetailResponse {
  artifact: CustomOrderArtifactRecord
}

export interface OutboxListResponse {
  events: CustomOutboxEventRecord[]
  count: number
  limit: number
  offset: number
}

export interface CombinedPaymentConflict {
  custom_order_id?: string
  reason: string
  message?: string
}

// ---------------------------------------------------------------------------
// Safe Pure-String Decimal Money Helpers (Zero Float Multiplication)
// ---------------------------------------------------------------------------

export const MAX_CUSTOM_ORDER_AMOUNT_CENTS = 100_000_000 // $1,000,000.00

/**
 * Parses a major-unit currency string (e.g. "19.99", "$1,500.5", "100") into exact integer cents
 * using pure string digit manipulation to eliminate IEEE-754 floating-point drift.
 * Returns null if the input is empty, malformed, negative, has >2 decimal places, or exceeds max.
 */
export function parseMajorToCents(
  raw: string,
  options: { allowZero?: boolean; maxCents?: number } = {}
): number | null {
  const { allowZero = false, maxCents = MAX_CUSTOM_ORDER_AMOUNT_CENTS } = options
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^\$\s*/, '').trim()
  if (!cleaned) return null

  const ungroupedMatch = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const groupedMatch = ungroupedMatch
    ? null
    : /^([1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  const match = ungroupedMatch ?? groupedMatch
  if (!match) return null

  const wholePart = match[1].replace(/,/g, '')
  const fracPart = (match[2] ?? '').padEnd(2, '0')
  if (wholePart.length > 15) return null

  const cents = Number(wholePart) * 100 + Number(fracPart)
  if (!Number.isSafeInteger(cents)) return null
  if (allowZero ? cents < 0 : cents <= 0) return null
  if (cents > maxCents) return null
  return cents
}

/**
 * Strictly validates that a URL uses an http: or https: scheme without embedded credentials.
 * Blocks javascript:, data:, vbscript:, file:, user:pass@, control characters, and malformed inputs.
 */
export function toSafeHttpUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !/^https?:\/\/[^/\\\s]/i.test(trimmed) || /[\s\\\x00-\x1f]/.test(trimmed)) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.href
  } catch {
    return null
  }
}

export function formatCurrencyCode(currencyCode?: string | null): string {
  const normalized = (currencyCode || 'usd').trim()
  return normalized ? normalized.toUpperCase() : 'USD'
}

export function isCardExpired(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!expiresAt) return false
  const timestamp = Date.parse(expiresAt)
  if (Number.isNaN(timestamp)) return false
  return timestamp <= nowMs
}

/**
 * Formats integer cents into an editable decimal string without currency symbol (e.g. 1999 -> "19.99").
 */
export function formatCentsToMajor(cents: number): string {
  if (!Number.isFinite(cents)) return '0.00'
  const rounded = Math.trunc(cents)
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${negative ? '-' : ''}${whole}.${frac}`
}

/**
 * Formats integer cents into a human-readable currency string for display with tabular-nums.
 * Examples: 153500 -> "$1,535.00", -5000 -> "-$50.00", null -> "—".
 */
export function formatMoney(
  cents: number | null | undefined,
  currencyCode = 'usd'
): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  const normalized = currencyCode.trim().toLowerCase()
  const rounded = Math.trunc(cents)
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const prefix = normalized === 'usd' ? '$' : `${normalized.toUpperCase()} `
  return `${negative ? '-' : ''}${prefix}${grouped}.${frac}`
}

export function formatSignedDeltaMoney(cents: number, currencyCode = 'usd'): string {
  if (cents > 0) return `+${formatMoney(cents, currencyCode)}`
  if (cents < 0) return formatMoney(cents, currencyCode)
  return formatMoney(0, currencyCode)
}

export function formatDateTime(
  iso: string | null | undefined,
  locale?: string | null
): string {
  if (!iso) return '—'
  const timestamp = Date.parse(iso)
  if (Number.isNaN(timestamp)) return iso
  return new Date(timestamp).toLocaleString(getIntlLocale(locale), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function generateIdempotencyKey(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-z0-9_-]/gi, '').slice(0, 18) || 'op'
  const random =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  return `${cleanPrefix}_${random}`
}

// ---------------------------------------------------------------------------
// Business Domain Labels, Badges & Helpers
// ---------------------------------------------------------------------------

export function getStageLabel(
  stage: number | null | undefined,
  full = false,
  locale?: string | null
): string {
  if (stage === 1 || stage === 2 || stage === 3 || stage === 4) {
    return translateAdmin(
      `d4u.customOrders.stages.s${stage}${full ? 'Full' : 'Short'}`,
      undefined,
      locale
    )
  }
  return translateAdmin('d4u.customOrders.stages.pending', undefined, locale)
}

export interface StatusMeta {
  label: string
  color: SemanticBadgeColor
}

export function getOrderStatusMeta(
  order: Pick<CustomOrderRecord, 'status' | 'current_stage' | 'stage_started'>,
  locale?: string | null
): StatusMeta {
  if (order.status === 'draft') {
    return { label: translateAdmin('d4u.customOrders.orderStatuses.draft', undefined, locale), color: 'grey' }
  }
  if (order.status === 'shipped') {
    return { label: translateAdmin('d4u.customOrders.orderStatuses.shipped', undefined, locale), color: 'purple' }
  }
  if (order.status === 'completed') {
    return { label: translateAdmin('d4u.customOrders.orderStatuses.completed', undefined, locale), color: 'green' }
  }
  if (order.status === 'cancelled') {
    return { label: translateAdmin('d4u.customOrders.orderStatuses.cancelled', undefined, locale), color: 'red' }
  }
  if (!order.stage_started) {
    return {
      label: translateAdmin('d4u.customOrders.orderStatuses.paidPendingStart', undefined, locale),
      color: 'blue',
    }
  }
  if (order.current_stage === 4) {
    return {
      label: translateAdmin('d4u.customOrders.orderStatuses.stage4Ready', undefined, locale),
      color: 'green',
    }
  }
  return {
    label: translateAdmin(
      'd4u.customOrders.orderStatuses.activeStage',
      { stage: order.current_stage, label: getStageLabel(order.current_stage, false, locale) },
      locale
    ),
    color: 'blue',
  }
}

export function getPaymentCardStatusMeta(
  status: PaymentCardEffectiveStatus | string,
  locale?: string | null
): StatusMeta {
  switch (status) {
    case 'open':
      return { label: translateAdmin('d4u.customOrders.cardStatuses.open', undefined, locale), color: 'green' }
    case 'processing':
      return {
        label: translateAdmin('d4u.customOrders.cardStatuses.processing', undefined, locale),
        color: 'purple',
      }
    case 'paid':
      return { label: translateAdmin('d4u.customOrders.cardStatuses.paid', undefined, locale), color: 'blue' }
    case 'expired':
      return {
        label: translateAdmin('d4u.customOrders.cardStatuses.expired', undefined, locale),
        color: 'orange',
      }
    case 'cancelled':
      return {
        label: translateAdmin('d4u.customOrders.cardStatuses.cancelled', undefined, locale),
        color: 'grey',
      }
    default:
      return { label: status, color: 'grey' }
  }
}

export function getPaymentIntentStatusMeta(
  status: PaymentIntentStatus | string,
  locale?: string | null
): StatusMeta {
  switch (status) {
    case 'unallocated_needs_refund':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.unallocated_needs_refund', undefined, locale),
        color: 'red',
      }
    case 'captured_pending_allocation':
      return {
        label: translateAdmin(
          'd4u.customOrders.intentStatuses.captured_pending_allocation',
          undefined,
          locale
        ),
        color: 'orange',
      }
    case 'settled':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.settled', undefined, locale),
        color: 'green',
      }
    case 'pending_gateway':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.pending_gateway', undefined, locale),
        color: 'blue',
      }
    case 'created':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.created', undefined, locale),
        color: 'grey',
      }
    case 'failed':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.failed', undefined, locale),
        color: 'red',
      }
    case 'cancelled':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.cancelled', undefined, locale),
        color: 'grey',
      }
    case 'expired':
      return {
        label: translateAdmin('d4u.customOrders.intentStatuses.expired', undefined, locale),
        color: 'orange',
      }
    default:
      return { label: status, color: 'grey' }
  }
}

export function getRefundStatusMeta(
  status: RefundStatus | string,
  locale?: string | null
): StatusMeta {
  switch (status) {
    case 'succeeded':
      return {
        label: translateAdmin('d4u.customOrders.refundStatuses.succeeded', undefined, locale),
        color: 'green',
      }
    case 'pending':
      return {
        label: translateAdmin('d4u.customOrders.refundStatuses.pending', undefined, locale),
        color: 'orange',
      }
    case 'failed':
      return {
        label: translateAdmin('d4u.customOrders.refundStatuses.failed', undefined, locale),
        color: 'red',
      }
    default:
      return { label: status, color: 'grey' }
  }
}

export function getOutboxStatusMeta(
  status: OutboxStatus | string,
  locale?: string | null
): StatusMeta {
  switch (status) {
    case 'delivered':
      return {
        label: translateAdmin('d4u.customOrders.outboxStatuses.delivered', undefined, locale),
        color: 'green',
      }
    case 'pending':
      return {
        label: translateAdmin('d4u.customOrders.outboxStatuses.pending', undefined, locale),
        color: 'blue',
      }
    case 'processing':
      return {
        label: translateAdmin('d4u.customOrders.outboxStatuses.processing', undefined, locale),
        color: 'purple',
      }
    case 'dead_letter':
      return {
        label: translateAdmin('d4u.customOrders.outboxStatuses.dead_letter', undefined, locale),
        color: 'red',
      }
    default:
      return { label: status, color: 'grey' }
  }
}

export function getOutboxChannelMeta(
  channel?: OutboxDeliveryChannel | string | null,
  locale?: string | null
): StatusMeta {
  switch (channel) {
    case 'webhook':
      return {
        label: translateAdmin('d4u.customOrders.outboxChannels.webhook', undefined, locale),
        color: 'blue',
      }
    case 'amqp':
      return {
        label: translateAdmin('d4u.customOrders.outboxChannels.amqp', undefined, locale),
        color: 'purple',
      }
    case 'customer_email':
      return {
        label: translateAdmin('d4u.customOrders.outboxChannels.customer_email', undefined, locale),
        color: 'green',
      }
    default:
      return {
        label: channel
          ? String(channel)
          : translateAdmin('d4u.customOrders.outboxChannels.webhook', undefined, locale),
        color: 'grey',
      }
  }
}

export function getOutboxChannelLabel(
  channel?: OutboxDeliveryChannel | string | null,
  locale?: string | null
): string {
  return getOutboxChannelMeta(channel, locale).label
}

export function resolveArtifactReviewStatus(
  artifact: Pick<CustomOrderArtifactRecord, 'review_status' | 'customer_confirmed_at' | 'review_json'>
): ArtifactReviewStatus {
  if (
    artifact.review_status === 'approved' ||
    artifact.review_status === 'revision_requested' ||
    artifact.review_status === 'pending_review'
  ) {
    return artifact.review_status
  }
  if (artifact.customer_confirmed_at || artifact.review_json?.decision === 'approved') {
    return 'approved'
  }
  if (artifact.review_json?.decision === 'revision_requested') {
    return 'revision_requested'
  }
  return 'pending_review'
}

export function getArtifactReviewStatusMeta(
  artifact: Pick<CustomOrderArtifactRecord, 'review_status' | 'customer_confirmed_at' | 'review_json'>,
  locale?: string | null
): StatusMeta {
  const status = resolveArtifactReviewStatus(artifact)
  switch (status) {
    case 'approved':
      return {
        label: translateAdmin('d4u.customOrders.artifactReviewStatuses.approved', undefined, locale),
        color: 'green',
      }
    case 'revision_requested':
      return {
        label: translateAdmin(
          'd4u.customOrders.artifactReviewStatuses.revision_requested',
          undefined,
          locale
        ),
        color: 'red',
      }
    case 'pending_review':
    default:
      return {
        label: translateAdmin(
          'd4u.customOrders.artifactReviewStatuses.pending_review',
          undefined,
          locale
        ),
        color: 'orange',
      }
  }
}

export function getArtifactReviewChannelLabel(
  channel?: ArtifactReviewChannel | string | null,
  locale?: string | null
): string {
  switch (channel) {
    case 'customer_self':
    case 'customer':
      return translateAdmin(
        'd4u.customOrders.artifactReviewChannels.customer_self',
        undefined,
        locale
      )
    case 'staff_proxy':
      return translateAdmin(
        'd4u.customOrders.artifactReviewChannels.staff_proxy',
        undefined,
        locale
      )
    default:
      return ''
  }
}

export function getRoleLabel(
  role: StaffRole,
  isSuperadmin: boolean,
  locale?: string | null
): string {
  if (isSuperadmin) {
    return translateAdmin('d4u.customOrders.roles.superadmin', undefined, locale)
  }
  switch (role) {
    case 'admin':
      return translateAdmin('d4u.customOrders.roles.admin', undefined, locale)
    case 'finance':
      return translateAdmin('d4u.customOrders.roles.finance', undefined, locale)
    case 'supervisor':
      return translateAdmin('d4u.customOrders.roles.supervisor', undefined, locale)
    case 'staff':
    default:
      return translateAdmin('d4u.customOrders.roles.staff', undefined, locale)
  }
}

export function getProviderLabel(provider: string, locale?: string | null): string {
  switch (provider) {
    case 'paypal_ppcp':
      return translateAdmin('d4u.customOrders.providers.paypal_ppcp', undefined, locale)
    case 'paypal_pay_in_4':
      return translateAdmin('d4u.customOrders.providers.paypal_pay_in_4', undefined, locale)
    case 'ocean_card':
      return translateAdmin('d4u.customOrders.providers.ocean_card', undefined, locale)
    case 'ocean_applepay':
      return translateAdmin('d4u.customOrders.providers.ocean_applepay', undefined, locale)
    case 'klarna':
      return translateAdmin('d4u.customOrders.providers.klarna', undefined, locale)
    case 'afterpay':
      return translateAdmin('d4u.customOrders.providers.afterpay', undefined, locale)
    case 'affirm':
      return translateAdmin('d4u.customOrders.providers.affirm', undefined, locale)
    case 'bank_wire':
      return translateAdmin('d4u.customOrders.providers.bank_wire', undefined, locale)
    case 'manual_recorded':
      return translateAdmin('d4u.customOrders.providers.manual_recorded', undefined, locale)
    default:
      return provider
  }
}

export function getArtifactKindLabel(kind: string, locale?: string | null): string {
  switch (kind) {
    case 'concept_sketch':
      return translateAdmin('d4u.customOrders.artifactKinds.concept_sketch', undefined, locale)
    case 'cad_3d_render':
    case 'cad_3d':
      return translateAdmin('d4u.customOrders.artifactKinds.cad_3d_render', undefined, locale)
    case 'wax_model':
      return translateAdmin('d4u.customOrders.artifactKinds.wax_model', undefined, locale)
    case 'production_qc_photo':
    case 'production_photo':
      return translateAdmin('d4u.customOrders.artifactKinds.production_qc_photo', undefined, locale)
    case 'production_qc_video':
    case 'qc_video':
      return translateAdmin('d4u.customOrders.artifactKinds.production_qc_video', undefined, locale)
    case 'packaging_photo':
      return translateAdmin('d4u.customOrders.artifactKinds.packaging_photo', undefined, locale)
    case 'other':
      return translateAdmin('d4u.customOrders.artifactKinds.other', undefined, locale)
    default:
      return kind
  }
}

export function getOverrideTypeLabel(type: string, locale?: string | null): string {
  switch (type) {
    case 'supervisor_override':
      return translateAdmin('d4u.customOrders.overrideTypes.supervisor_override', undefined, locale)
    case 'superadmin_final_shipment_override':
      return translateAdmin(
        'd4u.customOrders.overrideTypes.superadmin_final_shipment_override',
        undefined,
        locale
      )
    case 'ready_to_ship_cancellation':
      return translateAdmin(
        'd4u.customOrders.overrideTypes.ready_to_ship_cancellation',
        undefined,
        locale
      )
    case 'finance_refund':
      return translateAdmin('d4u.customOrders.overrideTypes.finance_refund', undefined, locale)
    default:
      return type
  }
}

export function getEventTypeLabel(eventType: string, locale?: string | null): string {
  const knownEventTypes = new Set([
    'custom_order.promoted',
    'custom_order.payment_recorded',
    'custom_order.fully_paid',
    'custom_order.stage_unlocked',
    'custom_order.stage_advanced',
    'custom_order.artifact_reviewed',
    'custom_order.shipped',
    'custom_order.completed',
    'custom_order.quote_revised',
    'custom_order.cancelled',
    'custom_order.refund_recorded',
    'custom_payment_card.settled',
    'custom_payment_intent.unallocated_needs_refund',
    'custom_payment_intent.refund_recorded',
  ])
  if (knownEventTypes.has(eventType)) {
    return translateAdmin(
      `d4u.customOrders.eventTypes.${eventType.replace(/\./g, '_')}`,
      undefined,
      locale
    )
  }
  return eventType
}

export function matchesOrderLookup(
  order: Pick<CustomOrderRecord, 'id' | 'order_no'>,
  rawInput: string
): boolean {
  const trimmed = rawInput.trim()
  if (!trimmed) return false
  if (trimmed === order.id || trimmed === order.order_no) return true
  if (trimmed.startsWith('co_') && trimmed.replace(/^co_/, 'CO_') === order.order_no) {
    return true
  }
  return false
}

export function getTrancheRefundSummary(
  tranche: Pick<
    CustomOrderPaymentTrancheRecord,
    'amount_cents' | 'refunded_cents' | 'pending_refund_cents' | 'refundable_cents'
  >
): TrancheRefundSummary {
  const amount = Math.max(0, Math.trunc(tranche.amount_cents))
  const refunded = Math.max(0, Math.trunc(tranche.refunded_cents ?? 0))
  const pending = Math.max(0, Math.trunc(tranche.pending_refund_cents ?? 0))
  const refundable =
    typeof tranche.refundable_cents === 'number' && Number.isFinite(tranche.refundable_cents)
      ? Math.max(0, Math.trunc(tranche.refundable_cents))
      : Math.max(0, amount - refunded - pending)
  return {
    amount_cents: amount,
    refunded_cents: refunded,
    pending_refund_cents: pending,
    refundable_cents: refundable,
  }
}

export function getOrderRefundableCents(
  detail: Pick<
    CustomOrderDetailResponse,
    'order_refundable_cents' | 'order' | 'payments' | 'cancellation_preview'
  >
): number {
  if (
    typeof detail.order_refundable_cents === 'number' &&
    Number.isFinite(detail.order_refundable_cents)
  ) {
    return Math.max(0, Math.trunc(detail.order_refundable_cents))
  }
  const pendingTotal = detail.payments
    .filter(p => p.status === 'captured')
    .reduce((sum, p) => sum + getTrancheRefundSummary(p).pending_refund_cents, 0)
  const approvedCap =
    detail.order.status === 'cancelled'
      ? Math.min(
          detail.order.paid_total_cents,
          (detail.cancellation_preview.refunded_at_cancellation_cents ?? 0) +
            detail.cancellation_preview.approved_refund_cents
        )
      : detail.order.paid_total_cents
  return Math.max(0, approvedCap - detail.order.refunded_total_cents - pendingTotal)
}

export function getEffectiveTrancheRefundableCents(
  tranche: Pick<
    CustomOrderPaymentTrancheRecord,
    | 'amount_cents'
    | 'refunded_cents'
    | 'pending_refund_cents'
    | 'refundable_cents'
    | 'effective_refundable_cents'
  >,
  orderRefundableCents?: number | null
): number {
  if (
    typeof tranche.effective_refundable_cents === 'number' &&
    Number.isFinite(tranche.effective_refundable_cents)
  ) {
    return Math.max(0, Math.trunc(tranche.effective_refundable_cents))
  }
  const trancheRefundable = getTrancheRefundSummary(tranche).refundable_cents
  if (typeof orderRefundableCents === 'number' && Number.isFinite(orderRefundableCents)) {
    return Math.min(trancheRefundable, Math.max(0, Math.trunc(orderRefundableCents)))
  }
  return trancheRefundable
}

export function resolveOrderShipmentGate(
  detail: Pick<CustomOrderDetailResponse, 'can_ship' | 'ship_blocked_reason' | 'order' | 'progress'>
): {
  isReadyToShipStage: boolean
  canShip: boolean
  blockedReason: string | null
  isBlockedByFinalPayment: boolean
} {
  const isReadyToShipStage = Boolean(
    detail.order.status === 'active' &&
      detail.order.stage_started &&
      detail.order.current_stage === 4
  )
  const canShip =
    typeof detail.can_ship === 'boolean'
      ? detail.can_ship
      : typeof detail.progress?.can_ship === 'boolean'
        ? detail.progress.can_ship
        : isReadyToShipStage
  const blockedReason =
    detail.ship_blocked_reason !== undefined
      ? detail.ship_blocked_reason
      : detail.progress?.ship_blocked_reason !== undefined
        ? detail.progress.ship_blocked_reason
        : null
  return {
    isReadyToShipStage,
    canShip: isReadyToShipStage && canShip,
    blockedReason,
    isBlockedByFinalPayment:
      isReadyToShipStage && !canShip && blockedReason === 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP',
  }
}

export function shouldApplyOrderDetailSnapshot(
  current: { id: string; version: number } | null,
  incoming: { id: string; version: number }
): boolean {
  if (!current) return true
  if (current.id !== incoming.id) return true
  return incoming.version >= current.version
}

export function getBlockingReasonLabel(reason: string, locale?: string | null): string {
  switch (reason) {
    case 'PREVIOUS_STAGE_ARTIFACT_UNAPPROVED':
      return translateAdmin(
        'd4u.customOrders.blockingReasons.PREVIOUS_STAGE_ARTIFACT_UNAPPROVED',
        undefined,
        locale
      )
    case 'INSUFFICIENT_PAYMENT':
      return translateAdmin(
        'd4u.customOrders.blockingReasons.INSUFFICIENT_PAYMENT',
        undefined,
        locale
      )
    case 'NOT_NEXT_STAGE':
      return translateAdmin('d4u.customOrders.blockingReasons.NOT_NEXT_STAGE', undefined, locale)
    default:
      return reason
  }
}

export function buildPaymentCardSharePath(accessToken: string): string {
  const trimmed = accessToken.trim()
  if (!trimmed) return ''
  return `/pay/${encodeURIComponent(trimmed)}`
}

export function getCardShareTarget(
  card: Pick<AdminPaymentCard, 'effective_status' | 'payment_url' | 'share_path'> & {
    access_token?: string | null
    expires_at?: string | null
  },
  nowMs: number = Date.now(),
  storefrontOrigin?: string | null
): { url: string; isFullUrl: boolean } | null {
  if (card.effective_status !== 'open') return null
  if (isCardExpired(card.expires_at, nowMs)) return null
  if (card.payment_url) return { url: card.payment_url, isFullUrl: true }
  const normalizedSharePath =
    card.share_path ||
    (card.access_token ? buildPaymentCardSharePath(card.access_token) : '')
  if (!normalizedSharePath) return null
  const cleanOrigin = storefrontOrigin ? toSafeHttpUrl(storefrontOrigin)?.replace(/\/+$/, '') : null
  if (cleanOrigin && normalizedSharePath.startsWith('/')) {
    return { url: `${cleanOrigin}${normalizedSharePath}`, isFullUrl: true }
  }
  return { url: normalizedSharePath, isFullUrl: false }
}

export function isOutboxRetryable(
  event: Pick<CustomOutboxEventRecord, 'status' | 'attempts'>,
  canAdmin: boolean
): boolean {
  if (!canAdmin) return false
  return event.status === 'dead_letter' || (event.status === 'pending' && event.attempts > 0)
}

export function buildCustomerLookupQuery(
  raw: string
): { customer_email?: string; customer_id?: string; displayLabel: string } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase()
    return { customer_email: email, displayLabel: email }
  }
  return { customer_id: trimmed, displayLabel: trimmed }
}

export function summarizeSpecs(
  specJson: CustomOrderSpecs | null | undefined,
  locale?: string | null
): string {
  if (!specJson) return ''
  const parts: string[] = []
  if (specJson.metal_type) {
    parts.push(translateAdmin('d4u.customOrders.specLabels.metal', { value: specJson.metal_type }, locale))
  }
  if (specJson.main_stone) {
    parts.push(
      translateAdmin('d4u.customOrders.specLabels.mainStone', { value: specJson.main_stone }, locale)
    )
  }
  if (specJson.ring_size_or_dimension) {
    parts.push(
      translateAdmin(
        'd4u.customOrders.specLabels.size',
        { value: specJson.ring_size_or_dimension },
        locale
      )
    )
  }
  if (specJson.side_stones) {
    parts.push(
      translateAdmin('d4u.customOrders.specLabels.sideStones', { value: specJson.side_stones }, locale)
    )
  }
  if (specJson.engraving_text) {
    parts.push(
      translateAdmin(
        'd4u.customOrders.specLabels.engraving',
        { value: specJson.engraving_text },
        locale
      )
    )
  }
  if (specJson.note) {
    parts.push(translateAdmin('d4u.customOrders.specLabels.note', { value: specJson.note }, locale))
  }
  return parts.join(' · ')
}

export type OpenCardVerificationResult =
  | { status: 'found'; card: AdminPaymentCard }
  | { status: 'not_found' }
  | { status: 'truncated' }

/**
 * Paginates through a customer's open payment cards to verify whether `targetCardId` is still open.
 * - Returns `{ status: 'found', card }` immediately when located.
 * - Returns `{ status: 'not_found' }` ONLY after exhausting all reported open cards (`offset >= count`).
 * - Returns `{ status: 'truncated' }` when >100 open cards remain beyond `maxPages` or a page ends
 *   short of `count`, so callers never falsely clear a still-active issued-card banner.
 * - Returns `null` if `shouldAbort()` triggers before completion.
 */
export async function findOpenPaymentCardAcrossPages(
  fetchPage: (params: { limit: number; offset: number }) => Promise<PaymentCardListResponse>,
  targetCardId: string,
  options: {
    pageSize?: number
    maxPages?: number
    shouldAbort?: () => boolean
  } = {}
): Promise<OpenCardVerificationResult | null> {
  const pageSize = Math.max(1, options.pageSize ?? 100)
  const maxPages = Math.max(1, options.maxPages ?? 5)
  let offset = 0

  for (let page = 0; page < maxPages; page += 1) {
    if (options.shouldAbort?.()) return null
    const res = await fetchPage({ limit: pageSize, offset })
    if (options.shouldAbort?.()) return null

    const match = res.payment_cards.find(c => c.id === targetCardId)
    if (match) {
      return { status: 'found', card: match }
    }

    const received = res.payment_cards.length
    offset += received

    if (received === 0) {
      return offset < res.count ? { status: 'truncated' } : { status: 'not_found' }
    }
    if (offset >= res.count) {
      return { status: 'not_found' }
    }
  }

  return { status: 'truncated' }
}

// ---------------------------------------------------------------------------
// Error Mapping & Unified Authenticated Fetch Client
// ---------------------------------------------------------------------------

const KNOWN_CONFLICT_REASONS = new Set([
  'ORDER_NOT_FOUND',
  'ORDER_ALREADY_PAID_IN_FULL',
  'ORDER_ALREADY_PROMOTED',
  'ORDER_SHIPPED',
  'ORDER_CANCELLED',
  'AMOUNT_EXCEEDS_REMAINING_BALANCE',
  'CURRENCY_MISMATCH',
  'CUSTOMER_MISMATCH',
  'CARD_NOT_PAYABLE',
  'REMAINING_BALANCE_CHANGED',
  'CARD_EXPIRED',
  'DUPLICATE_ORDER_IN_CARD',
])

const KNOWN_ERROR_CODES = new Set([
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'PHYSICAL_ANCHOR_REQUIRED',
  'PHYSICAL_ANCHOR_SHIPPING_REQUIRED',
  'DIGITAL_GOOD_FORBIDDEN',
  'INVALID_PRODUCT_CLASSIFICATION',
  'INVALID_AMOUNT_CENTS',
  'INVALID_DRAFT_REQUEST',
  'INVALID_SPECS_REQUEST',
  'INVALID_QUOTE_REVISION',
  'INVALID_ARTIFACT_REQUEST',
  'INVALID_ARTIFACT_URL',
  'STAFF_PROXY_AUDIT_REQUIRED',
  'INVALID_SHIPMENT',
  'ORDER_NOT_READY_TO_SHIP',
  'ORDER_ALREADY_SHIPPED',
  'ORDER_NOT_SHIPPED',
  'ORDER_ALREADY_COMPLETED',
  'ORDER_CANCELLED',
  'ORDER_NOT_REVIEWABLE',
  'ARTIFACT_ALREADY_REVIEWED',
  'STAGE_GATE_NOT_MET',
  'PREVIOUS_STAGE_NOT_APPROVED',
  'OVERRIDE_AUDIT_REQUIRED',
  'FINAL_SHIPMENT_OVERRIDE_LOCKED',
  'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP',
  'INVALID_REFUND_AMOUNT',
  'INVALID_CANCELLATION_REQUEST',
  'COMBINED_PAYMENT_CONFLICT',
  'COMBINED_CARD_EMPTY',
  'COMBINED_CARD_ITEM_INVALID',
  'CARD_EXPIRED',
  'OCEAN_LIMIT_EXCEEDED',
  'PAYMENT_EVIDENCE_REQUIRED',
  'INVALID_PAYMENT_REFERENCE',
  'CRM_CONTACT_CUSTOMER_MISMATCH',
  'CRM_SCOPE_FORBIDDEN',
  'CRM_UNAUTHORIZED',
  'RECEIPT_UNAVAILABLE',
  'REFUND_EVIDENCE_REQUIRED',
  'REFUND_RECONCILIATION_REQUIRED',
  'PAYMENT_CONFIG_UNAVAILABLE',
  'PAYMENT_CONFLICT',
  'CONFLICT',
  'INVALID_FILTER',
  'INVALID_PAGE',
  'CUSTOMIZATION_UNAVAILABLE',
])

export function mapApiErrorMessage(
  code?: string,
  fallbackMessage?: string,
  status?: number,
  conflicts?: CombinedPaymentConflict[],
  locale?: string | null
): string {
  if (code === 'COMBINED_PAYMENT_CONFLICT' && Array.isArray(conflicts) && conflicts.length > 0) {
    const separator = translateAdmin('d4u.customOrders.conflicts.separator', undefined, locale)
    const detail = conflicts
      .map(c =>
        KNOWN_CONFLICT_REASONS.has(c.reason)
          ? translateAdmin(`d4u.customOrders.conflicts.${c.reason}`, undefined, locale)
          : c.message ?? c.reason
      )
      .join(separator)
    return translateAdmin('d4u.customOrders.conflicts.prefix', { detail }, locale)
  }

  if (code && KNOWN_ERROR_CODES.has(code)) {
    return translateAdmin(`d4u.customOrders.errors.${code}`, undefined, locale)
  }
  if (status === 401) {
    return translateAdmin('d4u.customOrders.errors.UNAUTHORIZED', undefined, locale)
  }
  if (status === 403) {
    return translateAdmin('d4u.customOrders.errors.FORBIDDEN', undefined, locale)
  }
  if (status === 404) {
    return translateAdmin('d4u.customOrders.errors.NOT_FOUND', undefined, locale)
  }
  return fallbackMessage || translateAdmin('d4u.customOrders.errors.default', undefined, locale)
}

export class CustomOrderApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly rawMessage?: string
  readonly conflicts?: CombinedPaymentConflict[]

  constructor(
    status: number,
    code?: string,
    rawMessage?: string,
    conflicts?: CombinedPaymentConflict[]
  ) {
    super(mapApiErrorMessage(code, rawMessage, status, conflicts))
    this.name = 'CustomOrderApiError'
    this.status = status
    this.code = code
    this.rawMessage = rawMessage
    this.conflicts = conflicts
  }
}

export type PendingFinanceOpType = 'intent_refund' | 'order_refund' | 'record_payment'

export interface PendingFinanceOpRecord {
  op: PendingFinanceOpType
  target_id: string
  idempotency_key: string
  amount_major: string
  summary: string
  saved_at: string
  status?: RefundStatus
  refund_id?: string
  refund_no?: string
  reason?: string
  tranche_id?: string
  offline_reference?: string
  provider_refund_id?: string
  provider?: PaymentProviderCode
  payment_mode?: PaymentMode
  provider_transaction_id?: string
  note?: string
  installment_count?: string
  plan_reference?: string
  settled_upfront?: boolean
}

export interface PendingIdempotencyRetentionOptions {
  /** Whether the operation was restored from persisted pending state (unknown outcome or in-flight pending refund). */
  isRestored?: boolean
  /** Business receipt status returned by a 200 refund response; non-terminal ('pending') retains the key. */
  receiptStatus?: RefundStatus | null
}

const PENDING_FINANCE_OP_PREFIX = 'd4u_custom_fin_idem_v1:'

function getDefaultSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage
    }
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }
  return null
}

function pendingOpStorageKey(op: PendingFinanceOpType, targetId: string): string {
  return `${PENDING_FINANCE_OP_PREFIX}${op}:${targetId.trim()}`
}

export function savePendingFinanceOp(
  record: PendingFinanceOpRecord,
  storage: Storage | null = getDefaultSessionStorage()
): boolean {
  if (!storage || !record.target_id.trim() || !record.idempotency_key.trim()) return false
  try {
    storage.setItem(pendingOpStorageKey(record.op, record.target_id), JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

export function loadPendingFinanceOp(
  op: PendingFinanceOpType,
  targetId: string,
  storage: Storage | null = getDefaultSessionStorage()
): PendingFinanceOpRecord | null {
  if (!storage || !targetId.trim()) return null
  try {
    const raw = storage.getItem(pendingOpStorageKey(op, targetId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingFinanceOpRecord>
    if (
      parsed &&
      parsed.op === op &&
      parsed.target_id === targetId.trim() &&
      typeof parsed.idempotency_key === 'string' &&
      parsed.idempotency_key.trim() !== ''
    ) {
      return parsed as PendingFinanceOpRecord
    }
  } catch {
    // Ignore malformed entries
  }
  return null
}

export function clearPendingFinanceOp(
  op: PendingFinanceOpType,
  targetId: string,
  storage: Storage | null = getDefaultSessionStorage()
): void {
  if (!storage || !targetId.trim()) return
  try {
    storage.removeItem(pendingOpStorageKey(op, targetId))
  } catch {
    // Ignore storage errors
  }
}

/**
 * Determines whether a finance mutation should retain its idempotency key for safe retry/reconciliation.
 * - On refund receipts: retains when receiptStatus is non-terminal (e.g. 'pending'); clears on 'succeeded' / 'failed'.
 * - On restored pending operations (isRestored = true): always retains on error (including 409/422) until
 *   a definite terminal receipt arrives or staff explicitly discards the key.
 * - On fresh submissions (isRestored = false): retains on network/timeout errors (non-HTTP), 5xx, 408/429,
 *   or REFUND_RECONCILIATION_REQUIRED; clears on definite 4xx rejections that did not commit a transaction.
 */
export function shouldKeepPendingIdempotencyKey(
  err: unknown,
  options: PendingIdempotencyRetentionOptions = {}
): boolean {
  if (options.receiptStatus !== undefined && options.receiptStatus !== null) {
    return options.receiptStatus !== 'succeeded' && options.receiptStatus !== 'failed'
  }
  if (options.isRestored) return true
  if (!(err instanceof CustomOrderApiError)) return true
  if (err.code === 'REFUND_RECONCILIATION_REQUIRED') return true
  if (err.status >= 500 || err.status === 408 || err.status === 429) return true
  return false
}

export interface AdminProductSummary {
  id: string
  title: string
  handle?: string | null
  status?: string | null
  thumbnail?: string | null
}

export interface AdminProductListResponse {
  products: AdminProductSummary[]
  count: number
  offset: number
  limit: number
}

export interface CreateCustomDraftResponse extends CustomOrderRecord {
  custom_pricing?: StoreCustomProductPricing | null
  intended_deposit_cents?: number | null
}

async function requestJson<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT'; body?: Record<string, unknown> } = {}
): Promise<T> {
  const { method = 'GET', body } = options
  const response = await fetch(path, {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { message: text }
    }
  }
  if (!response.ok) {
    throw new CustomOrderApiError(
      response.status,
      typeof parsed.code === 'string' ? parsed.code : undefined,
      typeof parsed.message === 'string' ? parsed.message : undefined,
      Array.isArray(parsed.conflicts) ? (parsed.conflicts as CombinedPaymentConflict[]) : undefined
    )
  }
  return parsed as T
}

function buildQueryString(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    search.set(key, String(value))
  }
  const qs = search.toString()
  return qs ? `?${qs}` : ''
}

const ADMIN_BASE = '/admin/custom-orders'
const ADMIN_PAYMENT_CARDS_BASE = '/admin/payment-cards'

export const customOrdersApi = {
  getContext(): Promise<WorkbenchContext> {
    return requestJson<WorkbenchContext>(`${ADMIN_BASE}/context`)
  },

  listOrders(params: {
    customer_id?: string
    customer_email?: string
    status?: CustomOrderDbStatus
    bundle_group_no?: string
    limit?: number
    offset?: number
  }): Promise<CustomOrderListResponse> {
    return requestJson<CustomOrderListResponse>(`${ADMIN_BASE}${buildQueryString(params)}`)
  },

  getOrderDetail(id: string): Promise<CustomOrderDetailResponse> {
    return requestJson<CustomOrderDetailResponse>(`${ADMIN_BASE}/${encodeURIComponent(id)}`)
  },

  createDraft(body: {
    customer_email: string
    customer_id?: string
    title: string
    estimated_product_total_cents: number
    shipping_fee_cents?: number
    intended_deposit_cents?: number
    threshold_policy_code?: string
    bundle_group_no?: string
    sku?: string
    specs?: CustomOrderSpecs
    note?: string
  }): Promise<CreateCustomDraftResponse> {
    return requestJson<CreateCustomDraftResponse>(ADMIN_BASE, { method: 'POST', body })
  },

  listReferenceProducts(params: {
    q?: string
    limit?: number
  } = {}): Promise<AdminProductListResponse> {
    return requestJson<AdminProductListResponse>(
      `/admin/products${buildQueryString({
        q: params.q?.trim() || undefined,
        limit: params.limit ?? 20,
        fields: 'id,title,handle,status,thumbnail',
      })}`
    )
  },

  getProductPricingSpec(productId: string): Promise<ProductPricingSpecResponse> {
    return requestJson<ProductPricingSpecResponse>(
      `${ADMIN_BASE}/product-specs/${encodeURIComponent(productId)}`
    )
  },

  listProductPricingSpecs(productIds: string[]): Promise<ProductPricingSpecBatchResponse> {
    const unique = [...new Set(productIds.map(id => id.trim()).filter(Boolean))].slice(0, 100)
    if (unique.length === 0) {
      return Promise.resolve({ specs: {} })
    }
    return requestJson<ProductPricingSpecBatchResponse>(
      `${ADMIN_BASE}/product-specs${buildQueryString({ product_ids: unique.join(',') })}`
    )
  },

  updateProductPricingSpec(
    productId: string,
    body: StoreCustomProductPricing
  ): Promise<UpdateProductPricingSpecResponse> {
    return requestJson<UpdateProductPricingSpecResponse>(
      `${ADMIN_BASE}/product-specs/${encodeURIComponent(productId)}`,
      { method: 'PUT', body: body as unknown as Record<string, unknown> }
    )
  },

  updateOrderSpec(
    id: string,
    body: {
      expected_version: number
      bundle_group_no?: string | null
      sku?: string
      specs: CustomOrderSpecsPatch
      note?: string | null
    }
  ): Promise<CustomOrderRecord> {
    return requestJson<CustomOrderRecord>(`${ADMIN_BASE}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
    })
  },

  advanceStage(
    id: string,
    body: {
      expected_version: number
      target_stage_no: FulfillmentStageNo
      override_reason?: string
      approval_ref?: string
    }
  ): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/advance-stage`,
      { method: 'POST', body }
    )
  },

  addArtifact(
    id: string,
    body: {
      expected_version: number
      stage_no: FulfillmentStageNo
      kind: ArtifactKind
      title: string
      media_urls: string[]
      notes?: string
      review?: {
        decision: 'approved' | 'revision_requested'
        evidence_note?: string
        crm_message_ref?: string
      }
    }
  ): Promise<CustomOrderArtifactRecord> {
    return requestJson<CustomOrderArtifactRecord>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/artifacts`,
      { method: 'POST', body }
    )
  },

  reviseQuote(
    id: string,
    body: {
      expected_version: number
      new_product_total_cents: number
      new_shipping_fee_cents?: number
      revision_reason: string
      customer_acknowledged: boolean
      crm_message_ref?: string
    }
  ): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/quote-revisions`,
      { method: 'POST', body }
    )
  },

  cancelOrder(
    id: string,
    body: {
      expected_version: number
      cancellation_reason: string
      approved_refund_cents?: number
      refund_decision_note?: string
      approval_ref?: string
    }
  ): Promise<CustomOrderRecord> {
    return requestJson<CustomOrderRecord>(`${ADMIN_BASE}/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body,
    })
  },

  shipCustomOrder(
    id: string,
    body: {
      expected_version?: number
      shipping_carrier: string
      tracking_number: string
      tracking_url?: string | null
      shipping_note?: string
    }
  ): Promise<FulfillmentActionResponse> {
    return requestJson<FulfillmentActionResponse>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/ship`,
      { method: 'POST', body }
    )
  },

  completeCustomOrder(
    id: string,
    body: {
      expected_version?: number
      completion_note?: string
    } = {}
  ): Promise<FulfillmentActionResponse> {
    return requestJson<FulfillmentActionResponse>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/complete`,
      { method: 'POST', body }
    )
  },

  reviewCustomOrderArtifact(
    id: string,
    artifactId: string,
    body: {
      decision: ArtifactReviewDecision
      review_note: string
    }
  ): Promise<ReviewCustomOrderArtifactResponse> {
    return requestJson<ReviewCustomOrderArtifactResponse>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}/review`,
      { method: 'POST', body }
    )
  },

  recordPayment(
    id: string,
    body: {
      expected_version?: number
      amount_cents: number
      payment_mode: PaymentMode
      payment_provider: PaymentProviderCode
      provider_transaction_id?: string
      idempotency_key: string
      note?: string
      installment_metadata?: {
        bnpl_provider?: string
        installment_count?: number
        merchant_settled_full_upfront?: boolean
        plan_reference?: string
      }
    }
  ): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>(
      `${ADMIN_BASE}/${encodeURIComponent(id)}/payments`,
      { method: 'POST', body }
    )
  },

  listPaymentCards(params: {
    crm_contact_id?: string
    customer_id?: string
    customer_email?: string
    status?: 'open' | 'paid' | 'cancelled' | 'expired'
    limit?: number
    offset?: number
  }): Promise<PaymentCardListResponse> {
    return requestJson<PaymentCardListResponse>(
      `${ADMIN_PAYMENT_CARDS_BASE}${buildQueryString(params)}`
    )
  },

  createPaymentCard(body: {
    customer_email: string
    customer_id?: string
    currency_code?: string
    expires_at?: string
    request_ocean_limit_exemption?: boolean
    crm_contact_id?: string
    crm_channel?: string
    crm_conversation_id?: string
    crm_agent_id?: string
    items: Array<{
      target_type?: PaymentCardTargetType
      custom_order_id: string
      suggested_amount_cents: number
      item_kind: PaymentCardItemKind
      allow_customer_deselect: boolean
      label?: string
    }>
  }): Promise<AdminPaymentCard> {
    return requestJson<AdminPaymentCard>(ADMIN_PAYMENT_CARDS_BASE, {
      method: 'POST',
      body,
    })
  },

  cancelPaymentCard(id: string): Promise<AdminPaymentCard> {
    return requestJson<AdminPaymentCard>(
      `${ADMIN_PAYMENT_CARDS_BASE}/${encodeURIComponent(id)}/cancel`,
      { method: 'POST', body: {} }
    )
  },

  settlePaymentCard(
    id: string,
    body: {
      payment_provider: PaymentProviderCode
      payment_method?: string
      payment_mode?: PaymentMode
      currency_code?: string
      idempotency_key: string
      receipt_reference?: string
      provider_transaction_id?: string
      selected_order_ids?: string[]
      note?: string
      installment_metadata?: {
        bnpl_provider?: string
        installment_count?: number
        merchant_settled_full_upfront?: boolean
        plan_reference?: string
      }
    }
  ): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>(
      `${ADMIN_PAYMENT_CARDS_BASE}/${encodeURIComponent(id)}/payments`,
      { method: 'POST', body }
    )
  },

  listPaymentIntents(params: {
    status?: PaymentIntentStatus
    custom_order_id?: string
    payment_card_id?: string
    limit?: number
    offset?: number
  }): Promise<PaymentIntentListResponse> {
    return requestJson<PaymentIntentListResponse>(
      `${ADMIN_BASE}/payment-intents${buildQueryString(params)}`
    )
  },

  refundPaymentIntent(
    id: string,
    body: {
      idempotency_key: string
      amount_cents: number
      reason: string
      provider_refund_id?: string
    }
  ): Promise<CustomRefundReceipt> {
    return requestJson<CustomRefundReceipt>(
      `${ADMIN_BASE}/payment-intents/${encodeURIComponent(id)}/refund`,
      { method: 'POST', body }
    )
  },

  listRefunds(params: {
    status?: RefundStatus
    custom_order_id?: string
    payment_intent_id?: string
    limit?: number
    offset?: number
  }): Promise<RefundListResponse> {
    return requestJson<RefundListResponse>(`${ADMIN_BASE}/refunds${buildQueryString(params)}`)
  },

  refundOrder(
    id: string,
    body: {
      idempotency_key: string
      tranche_id: string
      amount_cents: number
      reason: string
      offline_reference?: string
      provider_refund_id?: string
    }
  ): Promise<CustomRefundReceipt> {
    return requestJson<CustomRefundReceipt>(`${ADMIN_BASE}/${encodeURIComponent(id)}/refunds`, {
      method: 'POST',
      body,
    })
  },

  closePendingRefund(id: string, body: { reason: string }): Promise<CustomRefundReceipt> {
    return requestJson<CustomRefundReceipt>(
      `${ADMIN_BASE}/refunds/${encodeURIComponent(id)}/close`,
      { method: 'POST', body }
    )
  },

  listOutboxEvents(params: {
    delivery_channel?: OutboxDeliveryChannel
    status?: OutboxStatus
    event_type?: string
    aggregate_id?: string
    limit?: number
    offset?: number
  }): Promise<OutboxListResponse> {
    return requestJson<OutboxListResponse>(`${ADMIN_BASE}/outbox${buildQueryString(params)}`)
  },

  replayOutboxEvent(id: string): Promise<{ id: string; status: string; next_retry_at: string }> {
    return requestJson<{ id: string; status: string; next_retry_at: string }>(
      `${ADMIN_BASE}/outbox/${encodeURIComponent(id)}/replay`,
      { method: 'POST', body: {} }
    )
  },

  retryOutboxEvent(id: string): Promise<{ id: string; status: string; next_retry_at: string }> {
    return this.replayOutboxEvent(id)
  },
}

export const shipCustomOrder = customOrdersApi.shipCustomOrder.bind(customOrdersApi)
export const completeCustomOrder = customOrdersApi.completeCustomOrder.bind(customOrdersApi)
export const reviewCustomOrderArtifact = customOrdersApi.reviewCustomOrderArtifact.bind(customOrdersApi)
export const replayOutboxEvent = customOrdersApi.replayOutboxEvent.bind(customOrdersApi)
