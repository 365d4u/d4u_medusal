import { assertPhysicalJewelryAnchor, type PhysicalJewelryAnchor } from './compliance'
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
  'semi_custom_checkout',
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

export interface CreateCustomOrderDraftRequest {
  origin: CustomOrderOrigin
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
  crm_conversation_id?: string
  crm_staff_id?: string
  note?: string
}

export interface RefineCustomOrderSpecsRequest {
  custom_order_id: string
  updated_by_staff_id: string
  specs: CustomOrderSpecs
  physical_anchor?: PhysicalJewelryAnchor
  estimated_product_total_cents?: Cents
  shipping_fee_cents?: Cents
  note?: string
}

export interface ReviseCustomQuoteRequest {
  custom_order_id: string
  revised_by_staff_id: string
  new_product_total_cents: Cents
  new_shipping_fee_cents?: Cents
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
  previous_thresholds: ComputedStageThresholds
  new_thresholds: ComputedStageThresholds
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

export interface SubmitArtifactRequest {
  custom_order_id: string
  stage_no: 1 | 2 | 3
  kind: ArtifactKind
  title: string
  media_urls: string[]
  uploaded_by_staff_id: string
  notes?: string
}

export interface ArtifactDTO {
  artifact_id: string
  custom_order_id: string
  stage_no: 1 | 2 | 3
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
  stage_no: 1 | 2 | 3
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
  stage_no: 1 | 2 | 3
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
   * Must be explicitly true with superadmin privilege to unlock Stage 4 with unpaid balance.
   */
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

function isSimpleEmail(value: unknown): value is string {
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

export function assertCreateCustomOrderDraftRequest(
  input: unknown
): CreateCustomOrderDraftRequest & {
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

  if (
    typeof raw.origin !== 'string' ||
    !(CUSTOM_ORDER_ORIGINS as readonly string[]).includes(raw.origin)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_DRAFT_REQUEST,
      `origin must be one of: ${CUSTOM_ORDER_ORIGINS.join(', ')}`,
      { received: raw.origin }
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

  let intended_deposit_cents: Cents | undefined
  if (raw.intended_deposit_cents !== undefined) {
    intended_deposit_cents = assertPositiveCents(
      raw.intended_deposit_cents,
      'intended_deposit_cents'
    )
    if (intended_deposit_cents > estimated_product_total_cents + shipping_fee_cents) {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_AMOUNT_CENTS,
        'intended_deposit_cents cannot exceed estimated grand total',
        {
          intended_deposit_cents,
          grand_total_cents: estimated_product_total_cents + shipping_fee_cents,
        }
      )
    }
  }

  const physical_anchor = assertPhysicalJewelryAnchor(
    raw.physical_anchor,
    'draft.physical_anchor'
  )

  const basePolicy =
    raw.threshold_policy !== undefined
      ? assertThresholdPolicyTemplate(raw.threshold_policy)
      : POLICY_B_DEFAULT

  const threshold_policy =
    raw.custom_stage_thresholds_cents !== undefined
      ? assertThresholdPolicyTemplate({
          ...basePolicy,
          custom_stage_thresholds_cents: raw.custom_stage_thresholds_cents,
        })
      : basePolicy

  return {
    ...(raw as unknown as CreateCustomOrderDraftRequest),
    origin: raw.origin as CustomOrderOrigin,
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

  if (!raw.specs || typeof raw.specs !== 'object' || Array.isArray(raw.specs)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_SPECS_REQUEST,
      'specs must be an object'
    )
  }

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
    specs: raw.specs as CustomOrderSpecs,
    ...(physical_anchor ? { physical_anchor } : {}),
    ...(estimated_product_total_cents !== undefined
      ? { estimated_product_total_cents }
      : {}),
    ...(shipping_fee_cents !== undefined ? { shipping_fee_cents } : {}),
    ...(isNonEmptyString(raw.note) ? { note: raw.note.trim() } : {}),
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
    customer_acknowledged: Boolean(raw.customer_acknowledged),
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
  if (raw.stage_no !== 1 && raw.stage_no !== 2 && raw.stage_no !== 3) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'SubmitArtifactRequest.stage_no must be 1, 2, or 3',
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
  if (raw.stage_no !== 1 && raw.stage_no !== 2 && raw.stage_no !== 3) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_ARTIFACT_REQUEST,
      'ReviewArtifactRequest.stage_no must be 1, 2, or 3',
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

  return {
    custom_order_id,
    target_stage_no: raw.target_stage_no,
    approved_by_staff_id,
    override_reason,
    allow_final_shipment_override: raw.allow_final_shipment_override === true,
    ...(isNonEmptyString(raw.superadmin_approval_ref)
      ? { superadmin_approval_ref: raw.superadmin_approval_ref.trim() }
      : {}),
  }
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

  return {
    custom_order_id,
    amount_cents,
    currency_code,
    payment_mode: raw.payment_mode as PaymentMode,
    payment_provider: raw.payment_provider as PaymentProviderCode,
    ...(isNonEmptyString(raw.provider_transaction_id)
      ? { provider_transaction_id: raw.provider_transaction_id.trim() }
      : {}),
    ...(raw.installment_metadata && typeof raw.installment_metadata === 'object'
      ? { installment_metadata: raw.installment_metadata as InstallmentMetadata }
      : {}),
    idempotency_key,
    ...(isNonEmptyString(raw.batch_payment_id)
      ? { batch_payment_id: raw.batch_payment_id.trim() }
      : {}),
    ...(raw.no_ocean_limit_waiver_granted !== undefined
      ? { no_ocean_limit_waiver_granted: Boolean(raw.no_ocean_limit_waiver_granted) }
      : {}),
    requires_ocean_limit_waiver: requiresWaiver,
    ...(isNonEmptyString(raw.paid_at) ? { paid_at: raw.paid_at.trim() } : {}),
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
