// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { assertShipCustomOrderRequest, type ArtifactReviewChannel, type ArtifactReviewDecision, type CustomOrderStatus, type CrmRouting, type PaymentMode, type PaymentProviderCode } from './custom-order'
import {
  ContractErrorCode,
  ContractValidationError,
  assertNonEmptyString,
  isNonEmptyString,
} from './errors'
import { assertCurrencyCode, assertPositiveCents, assertNonNegativeCents, type BasisPoints, type Cents, type CurrencyCode } from './money'
import { isValidIsoDateTime } from './validation'
import { isFulfillmentStageNo, type FulfillmentStageCode, type FulfillmentStageNo } from './threshold-policy'

/**
 * Downstream External System Event Contracts (CRM Inbox / OMS / order_paid v1.1).
 * 100% backward compatible with existing RabbitMQ order_paid v1.0 consumers.
 */

export interface OrderPaidAddressV1 {
  firstName: string
  lastName: string
  address1: string
  address2: string
  company: string
  city: string
  country: string
  state: string
  postCode: string
  phone: string
}

export type OrderPaidLegacyMethod =
  | 'ppcp-gateway'
  | 'oceanapplepay'
  | 'oceancreditcardonepage'
  | (string & {})

export type OrderPaidOrderKind = 'standard' | 'invoice' | 'custom_tranche'

/**
 * Legacy v1.0 RabbitMQ order_paid queue payload (preserved verbatim).
 * `pay_time` and `order_date` use Asia/Shanghai `YYYY-MM-DD HH:mm:ss` format.
 * `amount` is major currency units (e.g. USD dollars) for legacy compatibility.
 */
export interface OrderPaidQueueEventV10 {
  email: string
  transaction_id: string
  paypal_transaction_id: string
  ocean_transaction_id: string
  order_no: string
  pay_time: string
  shipping: OrderPaidAddressV1
  billing: OrderPaidAddressV1
  amount: number
  method: OrderPaidLegacyMethod
  source_type: string
  order_date: string
}

/**
 * Backward-compatible v1.1 extension of `order_paid`.
 * Historical wire format. The customization ledger publishes its events through its own outbox.
 */
export interface OrderPaidQueueEventV11 extends OrderPaidQueueEventV10 {
  event_schema_version?: '1.1'
  order_kind?: OrderPaidOrderKind
  custom_order_id?: string
  custom_order_no?: string
  payment_tranche_id?: string
  batch_payment_id?: string
  paid_ratio_bps?: BasisPoints
  is_fully_paid?: boolean
}

export const CUSTOM_ORDER_WEBHOOK_EVENT_TYPES = [
  'custom_order.promoted',
  'custom_order.payment_recorded',
  'custom_order.stage_unlocked',
  'custom_order.quote_revised',
  'custom_order.cancelled',
  'custom_order.shipped',
  'custom_order.completed',
  'custom_order.artifact_reviewed',
  'custom_order.fully_paid',
  'custom_order.refund_recorded',
] as const

export type CustomOrderWebhookEventType =
  (typeof CUSTOM_ORDER_WEBHOOK_EVENT_TYPES)[number]

export interface CustomOrderWebhookEnvelope<
  TType extends CustomOrderWebhookEventType,
  TPayload,
> {
  event_id: string
  event_type: TType
  event_schema_version: '1.0'
  occurred_at: string
  idempotency_key: string
  custom_order_id: string
  custom_order_no: string
  customer_email: string
  payload: TPayload & CrmRouting
}

export type CustomOrderPromotedEvent = CustomOrderWebhookEnvelope<
  'custom_order.promoted',
  {
    previous_status: 'draft'
    new_status: 'paid_pending_onboarding' | 'in_concept_design'
    first_payment_tranche_id: string
    first_payment_amount_cents: Cents
    total_paid_cents: Cents
    grand_total_cents: Cents
    currency_code: CurrencyCode
    physical_sku: string
  }
>

export type CustomOrderPaymentRecordedEvent = CustomOrderWebhookEnvelope<
  'custom_order.payment_recorded',
  {
    payment_tranche_id: string
    batch_payment_id?: string
    amount_cents: Cents
    currency_code: CurrencyCode
    payment_mode: PaymentMode
    payment_provider: PaymentProviderCode
    total_paid_cents: Cents
    grand_total_cents: Cents
    remaining_balance_cents: Cents
    paid_ratio_bps: BasisPoints
    is_fully_paid: boolean
  }
>

export type CustomOrderStageUnlockedEvent = CustomOrderWebhookEnvelope<
  'custom_order.stage_unlocked',
  {
    unlocked_stage_no: FulfillmentStageNo
    unlocked_stage_code: FulfillmentStageCode
    new_order_status: CustomOrderStatus
    release_mode:
      | 'auto_threshold_met'
      | 'supervisor_override'
      | 'superadmin_final_shipment_override'
    threshold_cents: Cents
    total_paid_cents: Cents
    override_id?: string
    approved_by_staff_id?: string
    override_reason?: string
  }
>

export type CustomOrderQuoteRevisedEvent = CustomOrderWebhookEnvelope<
  'custom_order.quote_revised',
  {
    revision_id: string
    revision_no: number
    previous_product_total_cents: Cents
    new_product_total_cents: Cents
    previous_shipping_fee_cents: Cents
    new_shipping_fee_cents: Cents
    previous_grand_total_cents: Cents
    new_grand_total_cents: Cents
    total_paid_cents: Cents
    remaining_balance_cents: Cents
    overpaid_cents: Cents
    requires_refund_review: boolean
    current_unlocked_stage: 0 | FulfillmentStageNo
    revised_by_staff_id: string
    revision_reason: string
  }
>

export type CustomOrderCancelledEvent = CustomOrderWebhookEnvelope<
  'custom_order.cancelled',
  {
    cancelled_by_actor: 'customer' | 'staff'
    actor_id: string
    cancellation_reason: string
    total_paid_cents: Cents
    highest_started_stage_no: 0 | FulfillmentStageNo
    reference_consumed_cents: Cents
    reference_refundable_cents: Cents
    approved_refund_cents: Cents
    final_retained_cents: Cents
  }
>

export type CustomOrderArtifactReviewEvent = CustomOrderWebhookEnvelope<'custom_order.artifact_reviewed', {
  artifact_id: string
  stage_no: FulfillmentStageNo
  decision: ArtifactReviewDecision
  review_channel: ArtifactReviewChannel
  reviewed_at: string
}>

export type CustomOrderDomainWebhookEvent =
  | CustomOrderWebhookEnvelope<'custom_order.shipped', { order_id: string; order_no: string; shipping_carrier: string; tracking_number: string; tracking_url: string | null; shipped_at: string }>
  | CustomOrderWebhookEnvelope<'custom_order.completed', { order_id: string; order_no: string; completed_at: string }>
  | CustomOrderArtifactReviewEvent
  | CustomOrderPromotedEvent
  | CustomOrderPaymentRecordedEvent
  | CustomOrderStageUnlockedEvent
  | CustomOrderQuoteRevisedEvent
  | CustomOrderCancelledEvent
  | CustomOrderWebhookEnvelope<'custom_order.fully_paid', { grand_total_cents: Cents; total_paid_cents: Cents; currency_code: CurrencyCode }>
  | CustomOrderWebhookEnvelope<'custom_order.refund_recorded', { refund_id: string; tranche_id: string; amount_cents: Cents; currency_code: CurrencyCode }>

export interface CustomPaymentEvent {
  event_id: string
  event_schema_version: '1.0'
  occurred_at: string
  idempotency_key: string
  aggregate_type: 'custom_payment_card' | 'custom_payment_intent'
  aggregate_id: string
  event_type: 'custom_payment_card.settled' | 'custom_payment_intent.unallocated_needs_refund' | 'custom_payment_intent.refund_recorded'
  payload: Record<string, string | number>
}

export type CustomDeliveryChannel = 'webhook' | 'amqp' | 'customer_email'
// The AMQP stage name describes the same release as the established stage_unlocked webhook.
export type CustomAmqpEventType = Exclude<CustomOrderWebhookEventType, 'custom_order.stage_unlocked'>
  | 'custom_order.stage_advanced' | CustomPaymentEvent['event_type']

export type CustomOutboxEvent = CustomOrderDomainWebhookEvent | CustomPaymentEvent

function assertAddressV1(input: unknown, field: string): OrderPaidAddressV1 {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      `${field} must be an OrderPaidAddressV1 object`
    )
  }
  const raw = input as Record<string, unknown>
  const requiredKeys: Array<keyof OrderPaidAddressV1> = [
    'firstName',
    'lastName',
    'address1',
    'address2',
    'company',
    'city',
    'country',
    'state',
    'postCode',
    'phone',
  ]
  for (const key of requiredKeys) {
    if (typeof raw[key] !== 'string') {
      throw new ContractValidationError(
        ContractErrorCode.INVALID_EVENT_PAYLOAD,
        `${field}.${key} must be a string`
      )
    }
  }
  return raw as unknown as OrderPaidAddressV1
}

export function assertOrderPaidQueueEventV11(input: unknown): OrderPaidQueueEventV11 {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'OrderPaidQueueEventV11 must be an object'
    )
  }
  const raw = input as Record<string, unknown>

  if (typeof raw.email !== 'string') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'email must be a string'
    )
  }
  const transaction_id = assertNonEmptyString(
    raw.transaction_id,
    'transaction_id',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  if (typeof raw.paypal_transaction_id !== 'string') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'paypal_transaction_id must be a string'
    )
  }
  if (typeof raw.ocean_transaction_id !== 'string') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'ocean_transaction_id must be a string'
    )
  }
  const order_no = assertNonEmptyString(
    raw.order_no,
    'order_no',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  const pay_time = assertNonEmptyString(
    raw.pay_time,
    'pay_time',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  const order_date = assertNonEmptyString(
    raw.order_date,
    'order_date',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  const method = assertNonEmptyString(
    raw.method,
    'method',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  const source_type = assertNonEmptyString(
    raw.source_type,
    'source_type',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || raw.amount <= 0) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'amount must be a positive finite number'
    )
  }

  const shipping = assertAddressV1(raw.shipping, 'shipping')
  const billing = assertAddressV1(raw.billing, 'billing')

  if (
    raw.event_schema_version !== undefined &&
    raw.event_schema_version !== '1.1'
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'event_schema_version must be "1.1" when specified'
    )
  }

  if (
    raw.order_kind !== undefined &&
    raw.order_kind !== 'standard' &&
    raw.order_kind !== 'invoice' &&
    raw.order_kind !== 'custom_tranche'
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'order_kind must be "standard", "invoice", or "custom_tranche"'
    )
  }

  if (
    raw.paid_ratio_bps !== undefined &&
    (typeof raw.paid_ratio_bps !== 'number' ||
      !Number.isSafeInteger(raw.paid_ratio_bps) ||
      raw.paid_ratio_bps < 0)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'paid_ratio_bps must be a non-negative integer'
    )
  }

  const hasCustomFields = [
    'custom_order_id', 'custom_order_no', 'payment_tranche_id', 'batch_payment_id', 'paid_ratio_bps', 'is_fully_paid',
  ].some(field => field in raw)
  if (hasCustomFields && raw.order_kind !== 'custom_tranche') {
    throw new ContractValidationError(ContractErrorCode.INVALID_EVENT_PAYLOAD, 'Custom payment fields require order_kind "custom_tranche"')
  }
  if (raw.order_kind === 'custom_tranche' &&
      (raw.is_fully_paid !== true || (raw.paid_ratio_bps !== undefined && raw.paid_ratio_bps < 10_000))) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'order_paid requires is_fully_paid to be true and any paid_ratio_bps to be at least 10000'
    )
  }

  return {
    email: raw.email,
    transaction_id,
    paypal_transaction_id: raw.paypal_transaction_id,
    ocean_transaction_id: raw.ocean_transaction_id,
    order_no,
    pay_time,
    shipping,
    billing,
    amount: raw.amount,
    method,
    source_type,
    order_date,
    ...(raw.event_schema_version !== undefined
      ? { event_schema_version: '1.1' as const }
      : {}),
    ...(raw.order_kind !== undefined
      ? { order_kind: raw.order_kind as OrderPaidOrderKind }
      : {}),
    ...(isNonEmptyString(raw.custom_order_id)
      ? { custom_order_id: raw.custom_order_id.trim() }
      : {}),
    ...(isNonEmptyString(raw.custom_order_no)
      ? { custom_order_no: raw.custom_order_no.trim() }
      : {}),
    ...(isNonEmptyString(raw.payment_tranche_id)
      ? { payment_tranche_id: raw.payment_tranche_id.trim() }
      : {}),
    ...(isNonEmptyString(raw.batch_payment_id)
      ? { batch_payment_id: raw.batch_payment_id.trim() }
      : {}),
    ...(raw.paid_ratio_bps !== undefined
      ? { paid_ratio_bps: raw.paid_ratio_bps }
      : {}),
    ...(raw.order_kind === 'custom_tranche' ? { is_fully_paid: true } : {}),
  }
}

export function assertCustomOrderDomainWebhookEvent(
  input: unknown
): CustomOrderDomainWebhookEvent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'CustomOrderDomainWebhookEvent must be an object'
    )
  }
  const raw = input as Record<string, unknown>

  assertNonEmptyString(raw.event_id, 'event_id', ContractErrorCode.INVALID_EVENT_PAYLOAD)
  assertNonEmptyString(
    raw.occurred_at,
    'occurred_at',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  assertNonEmptyString(
    raw.idempotency_key,
    'idempotency_key',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  assertNonEmptyString(
    raw.custom_order_id,
    'custom_order_id',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  assertNonEmptyString(
    raw.custom_order_no,
    'custom_order_no',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )
  assertNonEmptyString(
    raw.customer_email,
    'customer_email',
    ContractErrorCode.INVALID_EVENT_PAYLOAD
  )

  if (raw.event_schema_version !== '1.0') {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'event_schema_version must be "1.0"'
    )
  }

  if (
    typeof raw.event_type !== 'string' ||
    !(CUSTOM_ORDER_WEBHOOK_EVENT_TYPES as readonly string[]).includes(raw.event_type)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      `event_type must be one of: ${CUSTOM_ORDER_WEBHOOK_EVENT_TYPES.join(', ')}`
    )
  }

  if (!raw.payload || typeof raw.payload !== 'object' || Array.isArray(raw.payload)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_EVENT_PAYLOAD,
      'payload must be an object'
    )
  }

  const payload = raw.payload as Record<string, unknown>
  if (raw.event_type === 'custom_order.shipped' || raw.event_type === 'custom_order.completed') {
    const isShipment = raw.event_type === 'custom_order.shipped'
    if (payload.order_id !== raw.custom_order_id || payload.order_no !== raw.custom_order_no ||
        !isValidIsoDateTime(isShipment ? payload.shipped_at : payload.completed_at))
      throw new ContractValidationError(ContractErrorCode.INVALID_EVENT_PAYLOAD, 'Expected the order identity and fulfillment timestamp')
    if (isShipment) assertShipCustomOrderRequest(payload)
  }
  if (raw.event_type === 'custom_order.artifact_reviewed') {
    if (!isNonEmptyString(payload.artifact_id) || !isFulfillmentStageNo(payload.stage_no) || !isValidIsoDateTime(payload.reviewed_at) ||
        !['approved','revision_requested'].includes(String(payload.decision)) || !['customer_self','staff_proxy'].includes(String(payload.review_channel)))
      throw new ContractValidationError(ContractErrorCode.INVALID_EVENT_PAYLOAD, 'Invalid artifact review event')
  }

  if (raw.event_type === 'custom_order.fully_paid' || raw.event_type === 'custom_order.refund_recorded') {
    const p = raw.payload as Record<string, unknown>
    assertCurrencyCode(assertNonEmptyString(p.currency_code, 'currency_code', ContractErrorCode.INVALID_EVENT_PAYLOAD))
    if (raw.event_type === 'custom_order.fully_paid') {
      if (assertNonNegativeCents(p.total_paid_cents, 'total_paid_cents') < assertPositiveCents(p.grand_total_cents, 'grand_total_cents'))
        throw new ContractValidationError(ContractErrorCode.INVALID_EVENT_PAYLOAD, 'Fully paid event requires a settled balance')
    } else {
      assertNonEmptyString(p.refund_id, 'refund_id', ContractErrorCode.INVALID_EVENT_PAYLOAD)
      assertNonEmptyString(p.tranche_id, 'tranche_id', ContractErrorCode.INVALID_EVENT_PAYLOAD)
      assertPositiveCents(p.amount_cents, 'amount_cents')
    }
  }

  if (raw.event_type === 'custom_order.quote_revised') {
    const payload = raw.payload as Record<string, unknown>
    const overpaid = assertNonNegativeCents(payload.overpaid_cents, 'overpaid_cents')
    if (payload.requires_refund_review !== (overpaid > 0)) {
      throw new ContractValidationError(ContractErrorCode.INVALID_EVENT_PAYLOAD, 'Refund review flag must reflect overpaid_cents')
    }
  }

  return raw as unknown as CustomOrderDomainWebhookEvent
}
