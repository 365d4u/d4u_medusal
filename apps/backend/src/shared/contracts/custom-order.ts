// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { ShippingBillOverrideInput } from './shipping-fee-bill'
import { assertPhysicalJewelryAnchor, type PhysicalJewelryAnchor } from './compliance'
import { isValidIsoDateTime, optionalBoolean } from './validation'
import {
  ContractErrorCode,
  ContractValidationError,
  assertNonEmptyString,
  isNonEmptyString,
} from './errors'
import {
  assertCurrencyCode,
  assertNonNegativeCents,
  assertPositiveCents,
  requiresOceanLimitWaiver,
  type Cents,
  type CurrencyCode,
} from './money'
import {
  POLICY_B_DEFAULT,
  assertStageThresholdOverrides,
  assertThresholdPolicyTemplate,
  isFulfillmentStageNo,
  type ComputedStageThresholds,
  type FulfillmentStageCode,
  type FulfillmentStageNo,
  type StageThresholdOverrides,
  type ThresholdPolicyTemplate,
} from './threshold-policy'

export const CUSTOM_ORDER_STATUS_VALUES = [
  'draft',
  'paid_pending_onboarding',
  'in_concept_design',
  'in_3d_design',
  'in_production',
  'ready_to_ship',
  'shipped',
  'completed',
  'cancelled',
] as const

export type CustomOrderStatus = (typeof CUSTOM_ORDER_STATUS_VALUES)[number]

export const CUSTOM_ORDER_ALLOWED_TRANSITIONS: Record<
  CustomOrderStatus,
  readonly CustomOrderStatus[]
> = {
  draft: ['paid_pending_onboarding', 'in_concept_design', 'cancelled'],
  paid_pending_onboarding: ['in_concept_design', 'cancelled'],
  in_concept_design: ['in_3d_design', 'cancelled'],
  in_3d_design: ['in_production', 'cancelled'],
  in_production: ['ready_to_ship', 'cancelled'],
  ready_to_ship: ['shipped', 'cancelled'],
  shipped: ['completed'],
  completed: [],
  cancelled: [],
}

export const CUSTOM_ORDER_ORIGINS = [
  'crm_draft',
  'storefront_self',
  'app_self',
] as const

export type CustomOrderOrigin = (typeof CUSTOM_ORDER_ORIGINS)[number]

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
}

export interface CrmRouting {
  crm_contact_id?: string
  crm_channel?: string
  crm_conversation_id?: string
}
export interface CrmAuditInput extends CrmRouting { crm_agent_id?: string; attribution?: import('./tracking').AttributionSnapshot }

/** origin is the Phase 1 spelling of origin_channel. Both must agree when supplied. */
export type CreateCustomOrderDraftRequest = (
  | { origin_channel: CustomOrderOrigin; origin?: CustomOrderOrigin }
  | { origin: CustomOrderOrigin; origin_channel?: CustomOrderOrigin }
) & CrmAuditInput & {
  customer_id?: string
  customer_email: string
  customer_name?: string
  currency_code?: CurrencyCode
  title: string
  /** Estimated product total in cents (excluding shipping). Editable at draft stage. */
  estimated_product_total_cents: Cents
  /** Optional shipping fee in cents (default 0). Excluded from percentage threshold base. */
  shipping_fee_cents?: Cents
  /** Optional customer/CRM intended deposit amount in cents. */
  intended_deposit_cents?: Cents
  /** Mandatory physical jewelry anchor (may use DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU). */
  physical_anchor: PhysicalJewelryAnchor
  threshold_policy?: ThresholdPolicyTemplate
  custom_stage_thresholds_cents?: StageThresholdOverrides
  specs?: CustomOrderSpecs
  created_by_staff_id?: string
  crm_staff_id?: string
  note?: string
}

/** An omitted field keeps its saved value. An explicit null removes the field. */
type CustomOrderSpecsPatch = { [Key in keyof CustomOrderSpecs]: CustomOrderSpecs[Key] | null }

export interface RefineCustomOrderSpecsRequest {
  custom_order_id: string
  updated_by_staff_id: string
  specs: CustomOrderSpecsPatch
  physical_anchor?: PhysicalJewelryAnchor
  estimated_product_total_cents?: Cents
  shipping_fee_cents?: Cents
  note?: string | null
}

export interface ReviseCustomQuoteRequest {
  custom_order_id: string
  revised_by_staff_id: string
  new_product_total_cents: Cents
  new_shipping_fee_cents?: Cents
  new_custom_stage_thresholds_cents?: StageThresholdOverrides
  revision_reason: string
  customer_acknowledged?: boolean
  crm_message_ref?: string
}

export interface QuoteRevisionDTO {
  revision_id: string
  custom_order_id: string
  revision_no: number
  previous_product_total_cents: Cents
  new_product_total_cents: Cents
  previous_shipping_fee_cents: Cents
  new_shipping_fee_cents: Cents
  previous_grand_total_cents: Cents
  new_grand_total_cents: Cents
  overpaid_cents: Cents
  requires_refund_review: boolean
  previous_thresholds: ComputedStageThresholds
  new_thresholds: ComputedStageThresholds
  /** Persist these effective order overrides alongside the revised totals. */
  new_custom_stage_thresholds_cents: StageThresholdOverrides
  revised_by_staff_id: string
  revision_reason: string
  customer_acknowledged: boolean
  crm_message_ref?: string
  revised_at: string
}

export const ARTIFACT_KINDS = [
  'concept_sketch',
  'cad_3d_render',
  'wax_model',
  'production_qc_photo',
  'production_qc_video',
  'packaging_photo',
  'other',
] as const

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

export type ArtifactReviewDecision = 'approved' | 'revision_requested'
export type ArtifactReviewActorType = 'customer' | 'staff_proxy'

export type ArtifactReviewChannel = 'customer_self' | 'staff_proxy'
export interface ArtifactReviewBody {
  decision: ArtifactReviewDecision
  review_note?: string
}

export interface PublicArtifactReviewFields {
  review_status: 'pending_review' | ArtifactReviewDecision
  review_channel: ArtifactReviewChannel | null
  reviewed_at: string | null
}

export interface ShipCustomOrderRequest extends ShippingBillOverrideInput {
  expected_version?: number
  shipping_carrier: string
  tracking_number: string
  tracking_url?: string | null
  shipping_note?: string
}

export interface CompleteCustomOrderRequest {
  expected_version?: number
  completion_note?: string
}

function boundedText(value: unknown, key: string, max: number, code: ContractErrorCode): string {
  const text = assertNonEmptyString(value, key, code)
  if (text.length > max) throw new ContractValidationError(code, key + ' exceeds ' + max + ' characters')
  return text
}

function expectedOrderVersion(raw: Record<string, unknown>): { expected_version?: number } {
  const version = raw.expected_version
  if (version === undefined) return {}
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
    throw new ContractValidationError(ContractErrorCode.INVALID_SHIPMENT, 'expected_version must be a positive integer')
  return { expected_version: version }
}

export function assertShipCustomOrderRequest(raw: Record<string, unknown>): ShipCustomOrderRequest {
  const code = ContractErrorCode.INVALID_SHIPMENT
  const shipping_carrier = boundedText(raw.shipping_carrier, 'shipping_carrier', 80, code)
  const tracking_number = boundedText(raw.tracking_number, 'tracking_number', 120, code)
  let tracking_url: string | null = null
  if (raw.tracking_url != null) {
    tracking_url = boundedText(raw.tracking_url, 'tracking_url', 500, code)
    if (!/^https?:\/\/[^/\\\s]/i.test(tracking_url) || /[\s\\\x00-\x1f]/.test(tracking_url) || !URL.canParse(tracking_url))
      throw new ContractValidationError(code, 'Expected an absolute HTTP(S) tracking URL')
    const url = new URL(tracking_url)
    if (url.username || url.password) throw new ContractValidationError(code, 'Tracking URL cannot contain credentials')
  }
  return { ...expectedOrderVersion(raw), shipping_carrier, tracking_number, tracking_url, ...(raw.shipping_note !== undefined &&
    { shipping_note: boundedText(raw.shipping_note, 'shipping_note', 1000, code) }) }
}

export function assertCompleteCustomOrderRequest(raw: Record<string, unknown>): CompleteCustomOrderRequest {
  return { ...expectedOrderVersion(raw), ...(raw.completion_note !== undefined && {
    completion_note: boundedText(raw.completion_note, 'completion_note', 1000, ContractErrorCode.INVALID_SHIPMENT),
  }) }
}

export function assertArtifactReviewBody(raw: Record<string, unknown>, channel: ArtifactReviewChannel): ArtifactReviewBody {
  const code = ContractErrorCode.INVALID_ARTIFACT_REQUEST
  if (raw.decision !== 'approved' && raw.decision !== 'revision_requested')
    throw new ContractValidationError(code, 'Expected approved or revision_requested')
  const review_note = raw.review_note === undefined ? undefined : boundedText(raw.review_note, 'review_note', 1000, code)
  if (channel === 'staff_proxy' && !review_note)
    throw new ContractValidationError(ContractErrorCode.STAFF_PROXY_AUDIT_REQUIRED, 'Staff confirmation requires a review note')
  if (raw.decision === 'revision_requested' && !review_note)
    throw new ContractValidationError(code, 'Describe the requested revision')
  return { decision: raw.decision, ...(review_note && { review_note }) }
}

export interface PublicShipmentFields {
  shipping_carrier: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  completed_at: string | null
}

export type CustomOrderLedgerStatus = 'draft' | 'active' | 'shipped' | 'completed' | 'cancelled'

export type ShipBlockedReason = 'ORDER_ALREADY_SHIPPED' | 'ORDER_ALREADY_COMPLETED' | 'ORDER_CANCELLED'
  | 'ORDER_NOT_READY_TO_SHIP' | 'FINAL_PAYMENT_REQUIRED_BEFORE_SHIP'

export interface ShipmentEligibility {
  can_ship: boolean
  ship_blocked_reason: ShipBlockedReason | null
}

export interface AdminOrderDetailLimits extends ShipmentEligibility {
  /** Order-wide refund headroom after pending reservations and any cancellation approval. */
  order_refundable_cents: Cents
}

export interface PublicOrderFulfillmentDTO extends PublicShipmentFields {
  id: string
  order_no: string
  status: CustomOrderLedgerStatus
  current_stage: FulfillmentStageNo
  stage_started: boolean
}

export interface AdminOrderFulfillmentDTO extends PublicOrderFulfillmentDTO {
  shipped_by: string | null
  completed_by: string | null
  shipping_note: string | null
  completion_note: string | null
}

export interface FulfillmentResponse {
  order: AdminOrderFulfillmentDTO
}

export interface ReviewedArtifactDTO extends PublicArtifactReviewFields {
  id: string
  stage: FulfillmentStageNo
  kind: ArtifactKind
  title: string
  media_urls: string[]
  customer_confirmed_at: string | null
  review_note?: string | null
}

// The review endpoints return the usual order detail plus the artifact that changed.
export interface ReviewArtifactResponse {
  order: PublicOrderFulfillmentDTO
  artifact: ReviewedArtifactDTO
  artifacts: ReviewedArtifactDTO[]
}

export interface SubmitArtifactRequest {
  custom_order_id: string
  stage_no: FulfillmentStageNo
  kind: ArtifactKind
  title: string
  media_urls: string[]
  uploaded_by_staff_id: string
  notes?: string
}

export interface ArtifactDTO {
  artifact_id: string
  custom_order_id: string
  stage_no: FulfillmentStageNo
  kind: ArtifactKind
  version_no: number
  title: string
  media_urls: string[]
  uploaded_by_staff_id: string
  notes?: string
  review_status: 'pending_review' | ArtifactReviewDecision
  created_at: string
}

export interface ReviewArtifactRequest {
  custom_order_id: string
  artifact_id: string
  stage_no: FulfillmentStageNo
  decision: ArtifactReviewDecision
  actor_type: ArtifactReviewActorType
  customer_id?: string
  /** Required when actor_type === 'staff_proxy'. */
  acted_by_staff_id?: string
  /** Required (or crm_message_ref) when actor_type === 'staff_proxy'. */
  evidence_note?: string
  /** Required (or evidence_note) when actor_type === 'staff_proxy'. */
  crm_message_ref?: string
  comment?: string
}

export interface ArtifactReviewDTO {
  review_id: string
  custom_order_id: string
  artifact_id: string
  stage_no: FulfillmentStageNo
  decision: ArtifactReviewDecision
  actor_type: ArtifactReviewActorType
  customer_id?: string
  acted_by_staff_id?: string
  evidence_note?: string
  crm_message_ref?: string
  comment?: string
  reviewed_at: string
}

export interface ApproveStageOverrideRequest {
  custom_order_id: string
  target_stage_no: FulfillmentStageNo
  approved_by_staff_id: string
  override_reason: string
  /**
   * Stage 4 (Final Shipment) is locked by default to 100% full settlement (including shipping).
   * The same request may renew approval for an uncovered balance after Stage 4 release.
   * Both flags express intent only. Authorization comes from the authenticated server actor.
   */
  request_final_shipment_override?: boolean
  allow_final_shipment_override?: boolean
  superadmin_approval_ref?: string
}

export interface StageOverrideAuditDTO {
  override_id: string
  custom_order_id: string
  target_stage_no: FulfillmentStageNo
  approved_by_staff_id: string
  override_reason: string
  shortfall_cents_at_override: Cents
  total_paid_cents_at_override: Cents
  threshold_cents_at_override: Cents
  is_final_shipment_override: boolean
  superadmin_approval_ref?: string
  /** Server-authenticated Stage 4 approval. Older audits identify it by their stored release mode. */
  is_superadmin?: true
  approved_at: string
}

export const PAYMENT_MODES = ['full', 'partial', 'installment'] as const
export type PaymentMode = (typeof PAYMENT_MODES)[number]

export const PAYMENT_PROVIDER_CODES = [
  'paypal_ppcp',
  'ocean_card',
  'ocean_applepay',
  'klarna',
  'afterpay',
  'affirm',
  'paypal_pay_in_4',
  'bank_wire',
  'manual_recorded',
] as const

export type PaymentProviderCode = (typeof PAYMENT_PROVIDER_CODES)[number]

export const PAYMENT_TRANCHE_STATUSES = [
  'pending',
  'captured',
  'failed',
  'refunded',
  'voided',
] as const

export type PaymentTrancheStatus = (typeof PAYMENT_TRANCHE_STATUSES)[number]

export interface InstallmentMetadata {
  bnpl_provider?: string
  installment_count?: number
  merchant_settled_full_upfront?: boolean
  plan_reference?: string
}

export interface RecordPaymentTrancheRequest {
  custom_order_id: string
  amount_cents: Cents
  currency_code?: CurrencyCode
  payment_mode: PaymentMode
  payment_provider: PaymentProviderCode
  provider_transaction_id?: string
  installment_metadata?: InstallmentMetadata
  idempotency_key: string
  batch_payment_id?: string
  no_ocean_limit_waiver_granted?: boolean
  /** Automatically derived as amount_cents >= 100_000 ($1,000.00) when validated. */
  requires_ocean_limit_waiver?: boolean
  paid_at?: string
  note?: string
}

export interface PaymentTrancheDTO {
  tranche_id: string
  custom_order_id: string
  amount_cents: Cents
  currency_code: CurrencyCode
  payment_mode: PaymentMode
  payment_provider: PaymentProviderCode
  status: PaymentTrancheStatus
  /** Cumulative partial refund. A fully refunded tranche contributes zero net payment. */
  refunded_cents?: Cents
  /** Principal reserved by in-flight refunds for this tranche. */
  pending_refund_cents?: Cents
  /** Remaining principal after successful and in-flight refunds. */
  refundable_cents?: Cents
  /** Per-tranche headroom capped by order_refundable_cents. */
  effective_refundable_cents?: Cents
  provider_transaction_id?: string
  installment_metadata?: InstallmentMetadata
  idempotency_key: string
  batch_payment_id?: string
  requires_ocean_limit_waiver: boolean
  created_at: string
  captured_at?: string
  note?: string
}

export interface CancelCustomOrderRequest {
  custom_order_id: string
  cancelled_by_actor: 'customer' | 'staff'
  actor_id: string
  cancellation_reason: string
  approved_refund_cents?: Cents
  refund_approved_by_staff_id?: string
  refund_decision_note?: string
}

export interface CancellationRefundBreakdownDTO {
  custom_order_id: string
  total_paid_cents: Cents
  highest_started_stage_no: 0 | FulfillmentStageNo
  highest_started_stage_code: 'NONE' | FulfillmentStageCode
  highest_started_stage_threshold_cents: Cents
  reference_consumed_cents: Cents
  reference_refundable_cents: Cents
  approved_refund_cents: Cents
  final_retained_cents: Cents
  is_finance_override: boolean
  refund_approved_by_staff_id?: string
  refund_decision_note?: string
}

export function isSimpleEmail(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}

export function isCustomOrderStatus(value: unknown): value is CustomOrderStatus {
  return (
    typeof value === 'string' &&
    (CUSTOM_ORDER_STATUS_VALUES as readonly string[]).includes(value)
  )
}

export function assertValidOrderTransition(
  fromStatus: CustomOrderStatus,
  toStatus: CustomOrderStatus
): void {
  if (!isCustomOrderStatus(fromStatus) || !isCustomOrderStatus(toStatus)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ORDER_STATUS,
      `Invalid custom order status transition: ${String(fromStatus)} -> ${String(toStatus)}`
    )
  }
  if (!CUSTOM_ORDER_ALLOWED_TRANSITIONS[fromStatus].includes(toStatus)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ORDER_TRANSITION,
      `Transition from '${fromStatus}' to '${toStatus}' is not allowed`,
      { from_status: fromStatus, to_status: toStatus }
    )
  }
}

function assertSpecs(input: unknown): CustomOrderSpecs
function assertSpecs(input: unknown, allowClear: true): CustomOrderSpecsPatch
function assertSpecs(input: unknown, allowClear = false): CustomOrderSpecsPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, 'specs must be an object')
  }
  const raw = input as Record<string, unknown>
  const specs: CustomOrderSpecsPatch = {}
  for (const key of [
    'metal_type', 'ring_size_or_dimension', 'main_stone', 'side_stones', 'engraving_text',
    'craftsmanship_notes', 'reference_product_id', 'reference_variant_id',
  ] as const) {
    if (raw[key] !== undefined) {
      specs[key] = allowClear && raw[key] === null ? null
        : assertNonEmptyString(raw[key], `specs.${key}`, ContractErrorCode.INVALID_SPECS_REQUEST)
    }
  }
  if (allowClear && raw.reference_image_urls === null) {
    specs.reference_image_urls = null
  } else if (raw.reference_image_urls !== undefined) {
    if (!Array.isArray(raw.reference_image_urls) || !raw.reference_image_urls.every(isNonEmptyString)) {
      throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, 'Expected an array of reference image URLs')
    }
    specs.reference_image_urls = raw.reference_image_urls.map(url => {
      const trimmed = url.trim()
      if (!URL.canParse(trimmed) || !['http:', 'https:'].includes(new URL(trimmed).protocol)) {
        throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, 'Expected an HTTP(S) reference image URL')
      }
      return trimmed
    })
  }
  if (allowClear && raw.custom_attributes === null) {
    specs.custom_attributes = null
  } else if (raw.custom_attributes !== undefined) {
    const attributes = raw.custom_attributes
    if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) {
      throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, 'custom_attributes must be an object')
    }
    specs.custom_attributes = Object.fromEntries(Object.entries(attributes).map(([key, value]) => {
      if (value !== null && typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value)) {
        throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, 'Expected a scalar custom attribute')
      }
      return [key, value]
    }))
  }
  return specs
}

export function assertCreateCustomOrderDraftRequest(
  input: unknown
): CreateCustomOrderDraftRequest & {
  origin: CustomOrderOrigin
  origin_channel: CustomOrderOrigin
  currency_code: CurrencyCode
  shipping_fee_cents: Cents
  threshold_policy: ThresholdPolicyTemplate
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_DRAFT_REQUEST,
      'CreateCustomOrderDraftRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>

  const origin = raw.origin_channel === undefined ? raw.origin : raw.origin_channel
  if (
    typeof origin !== 'string' ||
    !(CUSTOM_ORDER_ORIGINS as readonly string[]).includes(origin) ||
    (raw.origin !== undefined && raw.origin !== origin)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_DRAFT_REQUEST,
      `origin must be one of: ${CUSTOM_ORDER_ORIGINS.join(', ')}`,
      { origin, origin_channel: raw.origin_channel }
    )
  }

  if (!isSimpleEmail(raw.customer_email)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_DRAFT_REQUEST,
      'customer_email must be a valid email address',
      { field: 'customer_email' }
    )
  }

  const title = assertNonEmptyString(
    raw.title,
    'title',
    ContractErrorCode.INVALID_DRAFT_REQUEST
  )
  const currency_code = assertCurrencyCode(raw.currency_code)
  const estimated_product_total_cents = assertPositiveCents(
    raw.estimated_product_total_cents,
    'estimated_product_total_cents'
  )
  const shipping_fee_cents =
    raw.shipping_fee_cents === undefined
      ? 0
      : assertNonNegativeCents(raw.shipping_fee_cents, 'shipping_fee_cents')

  const grandTotal = assertPositiveCents(estimated_product_total_cents + shipping_fee_cents, 'grand_total_cents')
  let intended_deposit_cents: Cents | undefined
  if (raw.intended_deposit_cents !== undefined) {
    intended_deposit_cents = assertPositiveCents(
      raw.intended_deposit_cents,
      'intended_deposit_cents'
    )
    if (intended_deposit_cents > grandTotal) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_AMOUNT_CENTS,
        'intended_deposit_cents cannot exceed estimated grand total',
        {
          intended_deposit_cents,
          grand_total_cents: grandTotal,
        }
      )
    }
  }

  const physical_anchor = assertPhysicalJewelryAnchor(
    raw.physical_anchor,
    'draft.physical_anchor'
  )

  const optionalStrings: Pick<CreateCustomOrderDraftRequest,
    'customer_id' | 'customer_name' | keyof CrmAuditInput | 'crm_staff_id' | 'created_by_staff_id' | 'note'
  > = {}
  for (const key of [
    'customer_id', 'customer_name', 'crm_contact_id', 'crm_channel', 'crm_conversation_id', 'crm_agent_id', 'crm_staff_id', 'created_by_staff_id', 'note',
  ] as const) {
    if (raw[key] !== undefined) optionalStrings[key] = assertNonEmptyString(raw[key], key)
  }

  if ((raw.threshold_policy !== undefined || raw.custom_stage_thresholds_cents !== undefined) &&
      (origin !== 'crm_draft' || !optionalStrings.created_by_staff_id)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_DRAFT_REQUEST, 'Only a CRM draft with a staff creator may set thresholds'
    )
  }
  const threshold_policy = raw.threshold_policy === undefined
    ? POLICY_B_DEFAULT
    : assertThresholdPolicyTemplate(raw.threshold_policy)

  return {
    ...optionalStrings,
    origin: origin as CustomOrderOrigin,
    origin_channel: origin as CustomOrderOrigin,
    ...(raw.specs !== undefined ? { specs: assertSpecs(raw.specs) } : {}),
    ...(raw.custom_stage_thresholds_cents !== undefined
      ? { custom_stage_thresholds_cents: assertStageThresholdOverrides(raw.custom_stage_thresholds_cents) }
      : {}),
    customer_email: raw.customer_email.trim().toLowerCase(),
    title,
    currency_code,
    estimated_product_total_cents,
    shipping_fee_cents,
    ...(intended_deposit_cents !== undefined ? { intended_deposit_cents } : {}),
    physical_anchor,
    threshold_policy,
  }
}

export function assertRefineCustomOrderSpecsRequest(
  input: unknown
): RefineCustomOrderSpecsRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_SPECS_REQUEST,
      'RefineCustomOrderSpecsRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_SPECS_REQUEST
  )
  const updated_by_staff_id = assertNonEmptyString(
    raw.updated_by_staff_id,
    'updated_by_staff_id',
    ContractErrorCode.INVALID_SPECS_REQUEST
  )

  const physical_anchor =
    raw.physical_anchor !== undefined
      ? assertPhysicalJewelryAnchor(raw.physical_anchor, 'refine_specs.physical_anchor')
      : undefined

  const estimated_product_total_cents =
    raw.estimated_product_total_cents !== undefined
      ? assertPositiveCents(
          raw.estimated_product_total_cents,
          'estimated_product_total_cents'
        )
      : undefined

  const shipping_fee_cents =
    raw.shipping_fee_cents !== undefined
      ? assertNonNegativeCents(raw.shipping_fee_cents, 'shipping_fee_cents')
      : undefined

  return {
    custom_order_id,
    updated_by_staff_id,
    specs: assertSpecs(raw.specs, true),
    ...(physical_anchor ? { physical_anchor } : {}),
    ...(estimated_product_total_cents !== undefined
      ? { estimated_product_total_cents }
      : {}),
    ...(shipping_fee_cents !== undefined ? { shipping_fee_cents } : {}),
    ...(raw.note === null || isNonEmptyString(raw.note) ? { note: raw.note?.trim() ?? null } : {}),
  }
}

export function assertReviseCustomQuoteRequest(input: unknown): ReviseCustomQuoteRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_QUOTE_REVISION,
      'ReviseCustomQuoteRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_QUOTE_REVISION
  )
  const revised_by_staff_id = assertNonEmptyString(
    raw.revised_by_staff_id,
    'revised_by_staff_id',
    ContractErrorCode.INVALID_QUOTE_REVISION
  )
  const revision_reason = assertNonEmptyString(
    raw.revision_reason,
    'revision_reason',
    ContractErrorCode.INVALID_QUOTE_REVISION
  )
  const new_product_total_cents = assertPositiveCents(
    raw.new_product_total_cents,
    'new_product_total_cents'
  )
  const new_shipping_fee_cents =
    raw.new_shipping_fee_cents !== undefined
      ? assertNonNegativeCents(raw.new_shipping_fee_cents, 'new_shipping_fee_cents')
      : undefined

  return {
    custom_order_id,
    revised_by_staff_id,
    new_product_total_cents,
    ...(new_shipping_fee_cents !== undefined ? { new_shipping_fee_cents } : {}),
    revision_reason,
    ...(raw.new_custom_stage_thresholds_cents !== undefined
      ? { new_custom_stage_thresholds_cents: assertStageThresholdOverrides(raw.new_custom_stage_thresholds_cents) }
      : {}),
    customer_acknowledged: optionalBoolean(raw.customer_acknowledged, 'customer_acknowledged', ContractErrorCode.INVALID_QUOTE_REVISION) ?? false,
    ...(isNonEmptyString(raw.crm_message_ref)
      ? { crm_message_ref: raw.crm_message_ref.trim() }
      : {}),
  }
}

export function assertSubmitArtifactRequest(input: unknown): SubmitArtifactRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'SubmitArtifactRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_ARTIFACT_REQUEST
  )
  if (!isFulfillmentStageNo(raw.stage_no)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'SubmitArtifactRequest.stage_no must be 1, 2, 3, or 4',
      { received: raw.stage_no }
    )
  }
  if (
    typeof raw.kind !== 'string' ||
    !(ARTIFACT_KINDS as readonly string[]).includes(raw.kind)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      `SubmitArtifactRequest.kind must be one of: ${ARTIFACT_KINDS.join(', ')}`,
      { received: raw.kind }
    )
  }
  const title = assertNonEmptyString(
    raw.title,
    'title',
    ContractErrorCode.INVALID_ARTIFACT_REQUEST
  )
  const uploaded_by_staff_id = assertNonEmptyString(
    raw.uploaded_by_staff_id,
    'uploaded_by_staff_id',
    ContractErrorCode.INVALID_ARTIFACT_REQUEST
  )
  if (
    !Array.isArray(raw.media_urls) ||
    raw.media_urls.length === 0 ||
    !raw.media_urls.every((url) => isNonEmptyString(url))
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'media_urls must be a non-empty array of non-empty URL strings'
    )
  }

  return {
    custom_order_id,
    stage_no: raw.stage_no,
    kind: raw.kind as ArtifactKind,
    title,
    media_urls: raw.media_urls.map((u) => (u as string).trim()),
    uploaded_by_staff_id,
    ...(isNonEmptyString(raw.notes) ? { notes: raw.notes.trim() } : {}),
  }
}

export function assertReviewArtifactRequest(input: unknown): ReviewArtifactRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'ReviewArtifactRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_ARTIFACT_REQUEST
  )
  const artifact_id = assertNonEmptyString(
    raw.artifact_id,
    'artifact_id',
    ContractErrorCode.INVALID_ARTIFACT_REQUEST
  )
  if (!isFulfillmentStageNo(raw.stage_no)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'ReviewArtifactRequest.stage_no must be between 1 and 4',
      { received: raw.stage_no }
    )
  }
  if (raw.decision !== 'approved' && raw.decision !== 'revision_requested') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'decision must be "approved" or "revision_requested"',
      { received: raw.decision }
    )
  }
  if (raw.actor_type !== 'customer' && raw.actor_type !== 'staff_proxy') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'actor_type must be "customer" or "staff_proxy"',
      { received: raw.actor_type }
    )
  }

  if (raw.actor_type === 'staff_proxy') {
    if (!isNonEmptyString(raw.acted_by_staff_id)) {
      throw new ContractValidationError(
        ContractErrorCode.STAFF_PROXY_AUDIT_REQUIRED,
        'staff_proxy artifact review requires acted_by_staff_id',
        { field: 'acted_by_staff_id' }
      )
    }
    if (!isNonEmptyString(raw.evidence_note) && !isNonEmptyString(raw.crm_message_ref)) {
      throw new ContractValidationError(
        ContractErrorCode.STAFF_PROXY_AUDIT_REQUIRED,
        'staff_proxy artifact review requires evidence_note or crm_message_ref for audit trail',
        { fields: ['evidence_note', 'crm_message_ref'] }
      )
    }
  }

  return {
    custom_order_id,
    artifact_id,
    stage_no: raw.stage_no,
    decision: raw.decision,
    actor_type: raw.actor_type,
    ...(isNonEmptyString(raw.customer_id) ? { customer_id: raw.customer_id.trim() } : {}),
    ...(isNonEmptyString(raw.acted_by_staff_id)
      ? { acted_by_staff_id: raw.acted_by_staff_id.trim() }
      : {}),
    ...(isNonEmptyString(raw.evidence_note)
      ? { evidence_note: raw.evidence_note.trim() }
      : {}),
    ...(isNonEmptyString(raw.crm_message_ref)
      ? { crm_message_ref: raw.crm_message_ref.trim() }
      : {}),
    ...(isNonEmptyString(raw.comment) ? { comment: raw.comment.trim() } : {}),
  }
}

export function assertApproveStageOverrideRequest(
  input: unknown
): ApproveStageOverrideRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.OVERRIDE_AUDIT_REQUIRED,
      'ApproveStageOverrideRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.OVERRIDE_AUDIT_REQUIRED
  )
  if (!isFulfillmentStageNo(raw.target_stage_no)) {
    throw new ContractValidationError(
      ContractErrorCode.OVERRIDE_AUDIT_REQUIRED,
      'target_stage_no must be 1, 2, 3, or 4',
      { received: raw.target_stage_no }
    )
  }
  const approved_by_staff_id = assertNonEmptyString(
    raw.approved_by_staff_id,
    'approved_by_staff_id',
    ContractErrorCode.OVERRIDE_AUDIT_REQUIRED
  )
  const override_reason = assertNonEmptyString(
    raw.override_reason,
    'override_reason',
    ContractErrorCode.OVERRIDE_AUDIT_REQUIRED
  )

  const requestFinal = optionalBoolean(raw.request_final_shipment_override, 'request_final_shipment_override', ContractErrorCode.OVERRIDE_AUDIT_REQUIRED)
  const allowFinal = optionalBoolean(raw.allow_final_shipment_override, 'allow_final_shipment_override', ContractErrorCode.OVERRIDE_AUDIT_REQUIRED)
  return {
    custom_order_id,
    target_stage_no: raw.target_stage_no,
    approved_by_staff_id,
    override_reason,
    request_final_shipment_override: requestFinal === true || allowFinal === true,
    allow_final_shipment_override: allowFinal ?? false,
    ...(isNonEmptyString(raw.superadmin_approval_ref)
      ? { superadmin_approval_ref: raw.superadmin_approval_ref.trim() }
      : {}),
  }
}

export function assertInstallmentMetadata(input: unknown): InstallmentMetadata {
  const code = ContractErrorCode.INVALID_PAYMENT_TRANCHE
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(code, 'installment_metadata must be an object')
  }
  const raw = input as Record<string, unknown>
  const metadata: InstallmentMetadata = {}
  for (const field of ['bnpl_provider', 'plan_reference'] as const) {
    if (raw[field] !== undefined) metadata[field] = assertNonEmptyString(raw[field], field, code)
  }
  if (raw.installment_count !== undefined) {
    if (typeof raw.installment_count !== 'number' || !Number.isSafeInteger(raw.installment_count) || raw.installment_count <= 0) {
      throw new ContractValidationError(code, 'installment_count must be a positive integer')
    }
    metadata.installment_count = raw.installment_count
  }
  if (raw.merchant_settled_full_upfront !== undefined) {
    metadata.merchant_settled_full_upfront = optionalBoolean(raw.merchant_settled_full_upfront, 'merchant_settled_full_upfront', code)
  }
  return metadata
}

export function assertRecordPaymentTrancheRequest(
  input: unknown
): RecordPaymentTrancheRequest & {
  currency_code: CurrencyCode
  requires_ocean_limit_waiver: boolean
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_PAYMENT_TRANCHE,
      'RecordPaymentTrancheRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_PAYMENT_TRANCHE
  )
  const amount_cents = assertPositiveCents(raw.amount_cents, 'amount_cents')
  const currency_code = assertCurrencyCode(raw.currency_code)

  if (
    typeof raw.payment_mode !== 'string' ||
    !(PAYMENT_MODES as readonly string[]).includes(raw.payment_mode)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_PAYMENT_TRANCHE,
      `payment_mode must be one of: ${PAYMENT_MODES.join(', ')}`,
      { received: raw.payment_mode }
    )
  }

  if (
    typeof raw.payment_provider !== 'string' ||
    !(PAYMENT_PROVIDER_CODES as readonly string[]).includes(raw.payment_provider)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_PAYMENT_TRANCHE,
      `payment_provider must be one of: ${PAYMENT_PROVIDER_CODES.join(', ')}`,
      { received: raw.payment_provider }
    )
  }

  const idempotency_key = assertNonEmptyString(
    raw.idempotency_key,
    'idempotency_key',
    ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED
  )

  const requiresWaiver = requiresOceanLimitWaiver(amount_cents)
  if (raw.paid_at !== undefined && !isValidIsoDateTime(raw.paid_at)) {
    throw new ContractValidationError(ContractErrorCode.INVALID_PAYMENT_TRANCHE, 'paid_at must be an ISO 8601 timestamp with a UTC offset')
  }

  return {
    custom_order_id,
    amount_cents,
    currency_code,
    payment_mode: raw.payment_mode as PaymentMode,
    payment_provider: raw.payment_provider as PaymentProviderCode,
    ...(isNonEmptyString(raw.provider_transaction_id)
      ? { provider_transaction_id: raw.provider_transaction_id.trim() }
      : {}),
    ...(raw.installment_metadata !== undefined
      ? { installment_metadata: assertInstallmentMetadata(raw.installment_metadata) }
      : {}),
    idempotency_key,
    ...(isNonEmptyString(raw.batch_payment_id)
      ? { batch_payment_id: raw.batch_payment_id.trim() }
      : {}),
    ...(raw.no_ocean_limit_waiver_granted !== undefined
      ? { no_ocean_limit_waiver_granted: optionalBoolean(raw.no_ocean_limit_waiver_granted, 'no_ocean_limit_waiver_granted', ContractErrorCode.INVALID_PAYMENT_TRANCHE) }
      : {}),
    requires_ocean_limit_waiver: requiresWaiver,
    ...(raw.paid_at !== undefined ? { paid_at: raw.paid_at } : {}),
    ...(isNonEmptyString(raw.note) ? { note: raw.note.trim() } : {}),
  }
}

export function assertCancelCustomOrderRequest(input: unknown): CancelCustomOrderRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_CANCELLATION_REQUEST,
      'CancelCustomOrderRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const custom_order_id = assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_CANCELLATION_REQUEST
  )
  if (raw.cancelled_by_actor !== 'customer' && raw.cancelled_by_actor !== 'staff') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_CANCELLATION_REQUEST,
      'cancelled_by_actor must be "customer" or "staff"',
      { received: raw.cancelled_by_actor }
    )
  }
  const actor_id = assertNonEmptyString(
    raw.actor_id,
    'actor_id',
    ContractErrorCode.INVALID_CANCELLATION_REQUEST
  )
  const cancellation_reason = assertNonEmptyString(
    raw.cancellation_reason,
    'cancellation_reason',
    ContractErrorCode.INVALID_CANCELLATION_REQUEST
  )

  if (raw.cancelled_by_actor === 'customer' &&
      ['approved_refund_cents', 'refund_approved_by_staff_id', 'refund_decision_note'].some(field => field in raw)) {
    throw new ContractValidationError(ContractErrorCode.INVALID_CANCELLATION_REQUEST, 'Only staff may provide refund approval fields')
  }
  if (raw.approved_refund_cents !== undefined) {
    assertNonEmptyString(raw.refund_approved_by_staff_id, 'refund_approved_by_staff_id', ContractErrorCode.INVALID_CANCELLATION_REQUEST)
    assertNonEmptyString(raw.refund_decision_note, 'refund_decision_note', ContractErrorCode.INVALID_CANCELLATION_REQUEST)
  }
  const approved_refund_cents =
    raw.approved_refund_cents !== undefined
      ? assertNonNegativeCents(raw.approved_refund_cents, 'approved_refund_cents')
      : undefined

  return {
    custom_order_id,
    cancelled_by_actor: raw.cancelled_by_actor,
    actor_id,
    cancellation_reason,
    ...(approved_refund_cents !== undefined ? { approved_refund_cents } : {}),
    ...(isNonEmptyString(raw.refund_approved_by_staff_id)
      ? { refund_approved_by_staff_id: raw.refund_approved_by_staff_id.trim() }
      : {}),
    ...(isNonEmptyString(raw.refund_decision_note)
      ? { refund_decision_note: raw.refund_decision_note.trim() }
      : {}),
  }
}
