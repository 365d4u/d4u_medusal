// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export * from './card-payment-contact'
import type { CardPaymentChannel, CardPaymentContactInput } from './card-payment-contact'
import type { ShippingFeeBillDTO } from './shipping-fee-bill'
import { orderProgressFocusStages, progressMilestoneLabels, studioOrderNumber, type OrderProgressFocusStage, type ProgressMilestoneLabel } from './studio-order'
import type { PhysicalJewelryAnchor } from './compliance'
import {
  PAYMENT_MODES,
  assertInstallmentMetadata,
  isSimpleEmail,
  isCustomOrderStatus,
  PAYMENT_PROVIDER_CODES,
  type CrmAuditInput,
  type CustomOrderStatus,
  type InstallmentMetadata,
  type PaymentMode,
  type PaymentProviderCode,
} from './custom-order'
import { isValidIsoDateTime, optionalBoolean } from './validation'
import {
  ContractErrorCode,
  ContractValidationError,
  assertNonEmptyString,
  isNonEmptyString,
} from './errors'
import {
  assertCurrencyCode,
  assertPositiveCents,
  assertNonNegativeCents,
  type Cents,
  type CurrencyCode,
} from './money'

/**
 * The custom order planner handles drafts and active orders. IssuePaymentCardInput
 * and PaymentCardItem add separately payable shipping bills to the same card.
 */

export const COMBINED_CARD_STATUSES = [
  'open',
  'partially_executed',
  'completed',
  'expired',
  'cancelled',
] as const

export type CombinedCardStatus = (typeof COMBINED_CARD_STATUSES)[number]

export const COMBINED_CARD_ITEM_KINDS = [
  'new_draft_deposit',
  'active_order_installment',
  'active_order_balance',
] as const

export type CombinedCardItemKind = (typeof COMBINED_CARD_ITEM_KINDS)[number]
export const PAYMENT_CARD_ITEM_KINDS = [...COMBINED_CARD_ITEM_KINDS, 'shipping_fee_bill', 'flow_order_milestone'] as const
export type PaymentCardItemKind = typeof PAYMENT_CARD_ITEM_KINDS[number]

export type CombinedCardConflictReason =
  | 'ORDER_NOT_FOUND'
  | 'ORDER_ALREADY_PAID_IN_FULL'
  | 'ORDER_ALREADY_PROMOTED'
  | 'ORDER_SHIPPED'
  | 'ORDER_CANCELLED'
  | 'AMOUNT_EXCEEDS_REMAINING_BALANCE'
  | 'CURRENCY_MISMATCH'
  | 'CUSTOMER_MISMATCH'
  | 'CARD_NOT_PAYABLE'
  | 'REMAINING_BALANCE_CHANGED'
  | 'CARD_EXPIRED'
  | 'DUPLICATE_ORDER_IN_CARD'

// Reserve 'standard_draft' and 'standard_order' for a future standard-order ledger adapter.
export type PaymentCardTargetType = 'custom_draft' | 'custom_order'
export function cardTargetType(kind: CombinedCardItemKind): PaymentCardTargetType {
  return kind === 'new_draft_deposit' ? 'custom_draft' : 'custom_order'
}

export interface CreateCombinedPaymentCardItemInput {
  target_type?: PaymentCardTargetType
  custom_order_id: string
  custom_order_no?: string
  item_kind: CombinedCardItemKind
  suggested_amount_cents: Cents
  allow_customer_deselect?: boolean
  allow_amount_edit?: false
  label?: string
  expected_order_status?: CustomOrderStatus
  expected_remaining_balance_cents?: Cents
}

export interface CreateCombinedPaymentCardRequest extends CrmAuditInput {
  customer_id?: string
  customer_email: string
  currency_code?: CurrencyCode
  created_by_staff_id: string
  title?: string
  note?: string
  expires_at?: string
  items: CreateCombinedPaymentCardItemInput[]
}

export interface CombinedPaymentCardItemDTO {
  item_type?: 'custom_order'
  shipping_fee_bill_id?: never
  target_type: PaymentCardTargetType
  card_item_id: string
  custom_order_id: string
  custom_order_no: string
  item_kind: CombinedCardItemKind
  label: string
  suggested_amount_cents: Cents
  allow_customer_deselect: boolean
  allow_amount_edit: boolean
  expected_order_status?: CustomOrderStatus
  expected_remaining_balance_cents?: Cents
  physical_anchor: PhysicalJewelryAnchor
}

export type ShippingCardMetadata = Pick<ShippingFeeBillDTO, 'bill_no' | 'source_order_type' | 'source_order_id' |
  'source_order_no' | 'original_shipping_method' | 'requested_shipping_method'> & {
    item_type: 'shipping_fee_bill'
    shipping_fee_bill_id: string
    custom_order_id?: never
    custom_order_no?: never
  }
export type ShippingCardItem = ShippingCardMetadata & {
  card_item_id: string
  label: string
  item_kind: 'shipping_fee_bill'
  target_type: 'shipping_fee_bill'
  suggested_amount_cents: number
  allow_customer_deselect: boolean
  allow_amount_edit: false
}
// Flow charges are created only by the locked progress confirmation transaction.
// They never enter the editable draft/order planner or the generic issue endpoint.
export interface FlowMilestoneMetadata {
  item_type: 'flow_order_milestone'
  progress_link_item_id: string
  order_id: string
  order_no: string
  focus_stage: OrderProgressFocusStage | null
  milestone_label: ProgressMilestoneLabel | null
  custom_order_id?: never
  custom_order_no?: never
  shipping_fee_bill_id?: never
}
export interface FlowMilestoneDisplay extends FlowMilestoneMetadata {
  kind: 'flow_order_milestone'
  item_kind: 'flow_order_milestone'
  target_type: 'flow_order_milestone'
  label: string
  thumbnail_url: string | null
  amount_cents: Cents
  suggested_amount_cents: Cents
  allow_amount_edit: false
  allow_customer_deselect: false
}
export interface FlowMilestoneCardItem extends FlowMilestoneDisplay, PhysicalJewelryAnchor {
  card_item_id: string
  category: 'physical_custom_jewelry'
}
export type StoredPaymentCardItem = CombinedPaymentCardItemDTO | ShippingCardItem | FlowMilestoneCardItem
export type PaymentCardItem = FlowMilestoneDisplay | (Pick<CombinedPaymentCardItemDTO,
  'item_type' | 'shipping_fee_bill_id' | 'target_type' | 'custom_order_id' | 'custom_order_no' | 'label' | 'item_kind' |
  'suggested_amount_cents' | 'allow_customer_deselect'> | Omit<ShippingCardItem,'card_item_id'>) &
  { amount_cents: Cents; allow_amount_edit: false }
export type PublicPaymentCardItemDTO = PaymentCardItem

export type IssueCardItem = {
  label?: string
  allow_customer_deselect?: boolean
  allow_amount_edit?: false
  amount_cents?: number
  suggested_amount_cents?: number
} & ((Partial<CreateCombinedPaymentCardItemInput> & { item_type?: 'custom_order'; custom_order_id: string; shipping_fee_bill_id?: never })
  | { item_type?: 'shipping_fee_bill'; shipping_fee_bill_id: string; custom_order_id?: never })
export interface IssuePaymentCardInput extends Omit<CreateCombinedPaymentCardRequest,'items'|'created_by_staff_id'|'customer_email'> {
  customer_email?: string
  request_ocean_limit_exemption?: boolean
  items: IssueCardItem[]
}

export function paymentTargetId(item: StoredPaymentCardItem | PaymentCardItem) {
  if (item.item_type === 'flow_order_milestone') return item.progress_link_item_id
  return item.item_type === 'shipping_fee_bill' ? item.shipping_fee_bill_id : item.custom_order_id
}

function invalidItem(message: string): never {
  throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', message)
}
export function assertIssuePaymentCardInput(input: unknown): IssuePaymentCardInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalidItem('Invalid card')
  const raw = input as Record<string,unknown>
  if (!Array.isArray(raw.items) || !raw.items.length)
    throw new ContractValidationError('COMBINED_CARD_EMPTY','Select at least one item')
  if (raw.customer_email !== undefined && !isSimpleEmail(raw.customer_email)) invalidItem('Invalid customer_email')
  if (raw.customer_id !== undefined && !isNonEmptyString(raw.customer_id)) invalidItem('Invalid customer_id')
  if (raw.expires_at !== undefined && !isValidCardExpiry(raw.expires_at)) invalidItem('Invalid ISO 8601 expires_at')
  optionalBoolean(raw.request_ocean_limit_exemption,'request_ocean_limit_exemption','COMBINED_CARD_ITEM_INVALID')
  const seen = new Set<string>()
  const items = raw.items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalidItem('Invalid card item')
    const shipping = item.shipping_fee_bill_id !== undefined
    const type = shipping ? 'shipping_fee_bill' : 'custom_order'
    if (shipping === (item.custom_order_id !== undefined) || (item.item_type !== undefined && item.item_type !== type))
      invalidItem('Specify exactly one matching payment target')
    const field = shipping ? 'shipping_fee_bill_id' : 'custom_order_id'
    const id = assertNonEmptyString(item[field],field,'COMBINED_CARD_ITEM_INVALID')
    if (seen.has(id)) invalidItem('Duplicate payment target')
    seen.add(id)
    if (item.label != null && typeof item.label !== 'string') invalidItem('Invalid label')
    if (item.allow_amount_edit !== undefined && item.allow_amount_edit !== false) invalidItem('Customer amount editing is disabled')
    optionalBoolean(item.allow_customer_deselect,'allow_customer_deselect','COMBINED_CARD_ITEM_INVALID')
    if (shipping) {
      if ((item.target_type !== undefined && item.target_type !== type) || (item.item_kind !== undefined && item.item_kind !== type))
        invalidItem('Invalid shipping bill type')
      for (const key of ['amount_cents','suggested_amount_cents'])
        if (item[key] !== undefined && (!Number.isSafeInteger(item[key]) || item[key] <= 0)) invalidItem('Invalid bill amount')
    } else {
      assertPositiveCents(item.suggested_amount_cents ?? item.amount_cents,'suggested_amount_cents')
      if (item.item_kind !== undefined && !COMBINED_CARD_ITEM_KINDS.includes(item.item_kind)) invalidItem('Invalid item_kind')
      if (item.target_type !== undefined && (item.item_kind !== undefined ? item.target_type !== cardTargetType(item.item_kind)
        : !['custom_order','custom_draft'].includes(item.target_type))) invalidItem('Unsupported or inconsistent target_type')
    }
    return { ...item, [field]: id, item_type: type }
  })
  const currency = assertCurrencyCode(raw.currency_code)
  if (items.some(i => i.item_type === 'shipping_fee_bill') && currency !== 'usd') invalidItem('Shipping bills require USD')
  return { ...raw, items, ...(isNonEmptyString(raw.customer_id) && { customer_id: raw.customer_id.trim() }),
    ...(typeof raw.expires_at === 'string' && raw.expires_at.length === 10 && { expires_at: raw.expires_at + 'T00:00:00.000Z' }),
    ...(raw.currency_code !== undefined && { currency_code: currency }),
    ...(isSimpleEmail(raw.customer_email) && { customer_email: raw.customer_email.trim().toLowerCase() }) }
}

export function assertPaymentCardItem(value: unknown): PaymentCardItem {
  if (value && typeof value === 'object' && 'item_type' in value && value.item_type === 'flow_order_milestone') {
    const flow = value as FlowMilestoneDisplay
    assertPositiveCents(flow.amount_cents, 'amount_cents')
    if (flow.item_kind !== flow.item_type || flow.kind !== flow.item_type || flow.target_type !== flow.item_type ||
        flow.amount_cents !== flow.suggested_amount_cents || flow.allow_customer_deselect !== false || flow.allow_amount_edit !== false ||
        ![flow.progress_link_item_id,flow.order_id,flow.order_no,flow.label].every(isNonEmptyString) ||
        !studioOrderNumber.test(flow.order_no) ||
        (flow.focus_stage!==null && !orderProgressFocusStages.includes(flow.focus_stage)) ||
        (flow.milestone_label!==null && !progressMilestoneLabels.includes(flow.milestone_label)) ||
        (flow.thumbnail_url!==null && (typeof flow.thumbnail_url!=='string' || !/^https:\/\/img\.3654u\.top\/[^@\\\s?#]+\.(png|jpe?g|webp|gif|avif)$/i.test(flow.thumbnail_url) ||
          /%40|%25/i.test(flow.thumbnail_url))) ||
        flow.custom_order_id !== undefined || flow.custom_order_no !== undefined || flow.shipping_fee_bill_id !== undefined) invalidItem('Invalid Flow milestone')
    return flow
  }
  const item = assertIssuePaymentCardInput({ items: [value] }).items[0]
  const raw = value as Record<string, unknown>
  if (!isNonEmptyString(item.label) || typeof item.allow_customer_deselect !== 'boolean' || item.allow_amount_edit !== false ||
      !Number.isSafeInteger(item.amount_cents) || item.amount_cents !== item.suggested_amount_cents) invalidItem('Invalid card display item')
  if (item.item_type === 'shipping_fee_bill') {
    if (raw.item_kind !== 'shipping_fee_bill' || raw.target_type !== 'shipping_fee_bill' ||
        !isNonEmptyString(raw.bill_no) || !isNonEmptyString(raw.source_order_no) || !isNonEmptyString(raw.requested_shipping_method) ||
        (raw.original_shipping_method !== null && !isNonEmptyString(raw.original_shipping_method)) ||
        (raw.source_order_type !== 'legacy_order' && raw.source_order_type !== 'custom_order' && raw.source_order_type !== 'native_order') ||
        (!(raw.source_order_type === 'legacy_order' && raw.source_order_id === null) && !isNonEmptyString(raw.source_order_id))) invalidItem('Invalid bill metadata')
  } else if (!('item_kind' in item) || !item.item_kind || item.target_type !== cardTargetType(item.item_kind) || !isNonEmptyString(item.custom_order_no))
    invalidItem('Invalid order metadata')
  return { ...raw, item_type: item.item_type } as PaymentCardItem
}

export interface PaymentCardReceipt {
  tracking_purchases?: import('./tracking').PurchaseSignal[]
  is_self_serve_deposit?: boolean
  amount_cents: Cents
  currency_code: CurrencyCode
  payment_method: string
  masked_customer_email: string
  paid_at: string
  items: (({ item_type?: 'custom_order' } | ShippingCardMetadata | FlowMilestoneMetadata) & { order_no: string; title: string; amount_cents: Cents })[]
}

export type PaymentCardChannel = 'paypal_ppcp' | 'ocean_card' | 'ocean_applepay' | 'klarna' | 'afterpay'

export interface PaymentCardPolicy {
  methods: Record<PaymentCardChannel, { enabled: boolean }>
  /** Configured storefront display order from settings:payments. Optional for older servers. */
  order?: PaymentCardChannel[]
  /** Configured storefront customer-facing labels from settings:payments. Optional for older servers. */
  labels?: Partial<Record<PaymentCardChannel, string>>
  /** Missing on older servers. Never preload an iframe without an explicit capability. */
  ocean_embedded?: { enabled: boolean; applepay_enabled: boolean; sandbox: boolean }
  applepay_hosted: boolean
  ocean_sandbox: boolean
  ocean: { enabled: boolean; threshold: number; currency: string }
  installment_currencies: ['USD']
  installment_countries: ['US']
}

export interface PublicPaymentCard {
  requires_matching_email?: boolean
  /** Current checkout settings on the token endpoint, never part of the saved receipt. */
  payment_policy?: PaymentCardPolicy
  card_no: string
  status: 'open' | 'processing' | 'paid' | 'expired' | 'cancelled'
  effective_status: PublicPaymentCard['status']
  masked_customer_email: string
  total_amount_cents: Cents
  suggested_total_cents: Cents
  currency_code: CurrencyCode
  ocean_over_limit: boolean
  ocean_exempt: boolean
  expires_at: string | null
  items: PublicPaymentCardItemDTO[]
  receipt: PaymentCardReceipt | null
  settled_total_cents?: Cents
  settled_items?: (({ custom_order_id: string; custom_order_no: string } | ShippingCardMetadata | FlowMilestoneMetadata) & { allocated_amount_cents: Cents })[]
  deselected_order_ids?: string[]
  executed_at?: string
  settled_ocean_over_limit?: boolean | null
}

export interface PaymentReturnRequest { return_ref: string; provider_token?: string; payer_id?: string; cancelled?: boolean }
export type PaymentReturnResult =
  | { status: 'settled'; receipt: PaymentCardReceipt }
  | { status: 'pending' | 'cancelled' | 'failed' | 'unallocated_needs_refund' }

export interface CombinedPaymentCardDTO {
  card_id: string
  customer_id?: string
  customer_email: string
  currency_code: CurrencyCode
  status: CombinedCardStatus
  title?: string
  note?: string
  items: CombinedPaymentCardItemDTO[]
  total_suggested_amount_cents: Cents
  requires_ocean_limit_waiver: boolean
  ocean_limit_notice?: string
  created_by_staff_id: string
  created_at: string
  expires_at?: string
}

export type CardOceanMode = 'embedded' | 'hosted'
export type CardOceanSession = {
  sandbox: boolean
  method: 'Credit Card' | 'ApplePay'
  fields: Record<string, string>
} & ({ mode: 'hosted'; action_url: string } | { mode: 'embedded' })

/** Ocean card/Apple Pay response. /payment-intents always uses session.
 * /intents names the embedded variant ocean_session. Closed intents omit both. */
export interface CardOceanIntentResponse {
  id: string
  intent_no: string
  return_ref?: string
  payment_provider: 'ocean_card' | 'ocean_applepay'
  amount_cents: Cents
  currency_code: CurrencyCode
  status: 'created' | 'pending_gateway' | 'captured_pending_allocation' | 'settled' |
    'unallocated_needs_refund' | 'failed' | 'cancelled' | 'expired'
  expires_at: string
  session?: CardOceanSession
  ocean_session?: Extract<CardOceanSession, { mode: 'embedded' }>
}

/** Store card intent only. The token is in the route, the amount comes from the selected targets. */
export type CardPaymentIntentRequest = CardPaymentContactInput & {
  payment_provider: CardPaymentChannel
  /** Only the matching channel can opt in. Embedded requires v1 contact and explicit consent. */
  ocean_card_mode?: CardOceanMode
  ocean_applepay_mode?: CardOceanMode
  terms_accepted?: true
  idempotency_key: string
  payment_mode?: PaymentMode
  selected_order_ids?: string[]
  currency_code?: CurrencyCode
  return_path?: string
}

export function assertCardOceanMode(input: Record<string, unknown>): CardOceanMode {
  const { payment_provider, ocean_card_mode, ocean_applepay_mode, terms_accepted } = input
  if ((ocean_card_mode !== undefined && payment_provider !== 'ocean_card') ||
      (ocean_applepay_mode !== undefined && payment_provider !== 'ocean_applepay')) {
    throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', 'Payment mode does not match the selected method')
  }
  const mode = payment_provider === 'ocean_card' ? ocean_card_mode : ocean_applepay_mode
  if (mode !== undefined && mode !== 'hosted' && mode !== 'embedded')
    throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', 'Invalid Oceanpayment mode')
  if (mode === 'embedded' && input.contact_version !== 1)
    throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', 'Payment contact details are required')
  // Pre-opt-in clients only checked consent locally.
  if ((mode === 'embedded' || terms_accepted !== undefined) && terms_accepted !== true)
    throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', 'Please accept the terms before paying.')
  return mode ?? 'hosted'
}

/** The card-scoped capture endpoint accepts an empty JSON object. Only the PSP can supply evidence. */
export type CardCaptureRequest = Record<string, never>
export type CardCaptureResult = Extract<PaymentReturnResult, { status: 'settled' }>

export interface ExecuteCombinedPaymentCardRequest {
  card_id: string
  /** Subset of custom_order_id and shipping_fee_bill_id values the customer chose to pay in this swipe. */
  selected_order_ids: string[]
  payment_mode: PaymentMode
  payment_provider: PaymentProviderCode
  installment_metadata?: InstallmentMetadata
  idempotency_key: string
  no_ocean_limit_waiver_granted?: boolean
}

export interface CombinedPaymentConflictItem {
  custom_order_id: string
  custom_order_no?: string
  reason: CombinedCardConflictReason
  message: string
  live_status?: CustomOrderStatus
  live_remaining_balance_cents?: Cents
  requested_amount_cents?: Cents
}

export interface CombinedPaymentConflictPayload {
  code: typeof ContractErrorCode.COMBINED_PAYMENT_CONFLICT
  http_status: 409
  card_id: string
  conflicts: CombinedPaymentConflictItem[]
}

export interface CombinedPaymentAllocationDTO {
  target_type: PaymentCardTargetType
  custom_order_id: string
  custom_order_no: string
  allocated_amount_cents: Cents
  item_kind: CombinedCardItemKind
  tranche_idempotency_key: string
  will_promote_draft: boolean
  remaining_balance_after_cents: Cents
}

export interface ExecuteCombinedPaymentCardResponse {
  batch_payment_id: string
  card_id: string
  currency_code: CurrencyCode
  total_charged_cents: Cents
  requires_ocean_limit_waiver: boolean
  ocean_limit_notice?: string
  payment_mode: PaymentMode
  payment_provider: PaymentProviderCode
  allocations: CombinedPaymentAllocationDTO[]
  deselected_order_ids: string[]
  executed_at: string
}

/** ISO calendar date (UTC midnight), or a timestamp with explicit UTC offset. */
export function isValidCardExpiry(value: unknown): value is string {
  return isValidIsoDateTime(value, true)
}

export function assertCreateCombinedPaymentCardRequest(
  input: unknown
): Omit<CreateCombinedPaymentCardRequest, 'items'> & { currency_code: CurrencyCode; items: (CreateCombinedPaymentCardItemInput & { target_type: PaymentCardTargetType })[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
      'CreateCombinedPaymentCardRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  if (!isSimpleEmail(raw.customer_email)) {
    throw new ContractValidationError(ContractErrorCode.COMBINED_CARD_ITEM_INVALID, 'Invalid customer_email')
  }
  const customer_email = raw.customer_email.trim().toLowerCase()
  if (raw.expires_at !== undefined && !isValidCardExpiry(raw.expires_at)) {
    throw new ContractValidationError(ContractErrorCode.COMBINED_CARD_ITEM_INVALID, 'Invalid ISO 8601 expires_at')
  }
  const created_by_staff_id = assertNonEmptyString(
    raw.created_by_staff_id,
    'created_by_staff_id',
    ContractErrorCode.COMBINED_CARD_ITEM_INVALID
  )
  const currency_code = assertCurrencyCode(raw.currency_code)

  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_CARD_EMPTY,
      'Combined payment card must contain at least one custom order item'
    )
  }

  const seenOrderIds = new Set<string>()
  const normalizedItems: (CreateCombinedPaymentCardItemInput & { target_type: PaymentCardTargetType })[] = []

  for (let i = 0; i < raw.items.length; i++) {
    const item = raw.items[i] as Record<string, unknown>
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `items[${i}] must be an object`
      )
    }
    const custom_order_id = assertNonEmptyString(
      item.custom_order_id,
      `items[${i}].custom_order_id`,
      ContractErrorCode.COMBINED_CARD_ITEM_INVALID
    )
    if (seenOrderIds.has(custom_order_id)) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `Duplicate custom_order_id '${custom_order_id}' in combined payment card`,
        { custom_order_id }
      )
    }
    seenOrderIds.add(custom_order_id)

    if (
      typeof item.item_kind !== 'string' ||
      !(COMBINED_CARD_ITEM_KINDS as readonly string[]).includes(item.item_kind)
    ) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `items[${i}].item_kind must be one of: ${COMBINED_CARD_ITEM_KINDS.join(', ')}`,
        { received: item.item_kind }
      )
    }

    const suggested_amount_cents = assertPositiveCents(
      item.suggested_amount_cents,
      `items[${i}].suggested_amount_cents`
    )

    if (optionalBoolean(item.allow_amount_edit, 'allow_amount_edit', ContractErrorCode.COMBINED_CARD_ITEM_INVALID)) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `items[${i}].allow_amount_edit must be false. Customer amount editing is disabled.`
      )
    }
    if (item.expected_order_status !== undefined && !isCustomOrderStatus(item.expected_order_status)) {
      throw new ContractValidationError(ContractErrorCode.COMBINED_CARD_ITEM_INVALID, 'Invalid expected_order_status')
    }
    const target_type = cardTargetType(item.item_kind as CombinedCardItemKind)
    if (item.target_type !== undefined && item.target_type !== target_type)
      throw new ContractValidationError(ContractErrorCode.COMBINED_CARD_ITEM_INVALID, 'Unsupported or inconsistent target_type')
    normalizedItems.push({
      target_type,
      custom_order_id,
      ...(isNonEmptyString(item.custom_order_no)
        ? { custom_order_no: item.custom_order_no.trim() }
        : {}),
      item_kind: item.item_kind as CombinedCardItemKind,
      suggested_amount_cents,
      allow_customer_deselect: optionalBoolean(item.allow_customer_deselect, 'allow_customer_deselect', ContractErrorCode.COMBINED_CARD_ITEM_INVALID) ?? true,
      allow_amount_edit: false,
      ...(isNonEmptyString(item.label) ? { label: item.label.trim() } : {}),
      ...(item.expected_order_status !== undefined
        ? { expected_order_status: item.expected_order_status as CustomOrderStatus }
        : {}),
      ...(item.expected_remaining_balance_cents !== undefined
        ? { expected_remaining_balance_cents: assertNonNegativeCents(item.expected_remaining_balance_cents, 'expected_remaining_balance_cents') }
        : {}),
    })
  }

  const audit: CrmAuditInput = {}
  for (const field of ['crm_contact_id', 'crm_conversation_id', 'crm_channel', 'crm_agent_id'] as const) {
    if (raw[field] != null) audit[field] = assertNonEmptyString(raw[field], field, ContractErrorCode.COMBINED_CARD_ITEM_INVALID)
  }
  return {
    ...audit,
    ...(isNonEmptyString(raw.customer_id) ? { customer_id: raw.customer_id.trim() } : {}),
    customer_email,
    currency_code,
    created_by_staff_id,
    ...(isNonEmptyString(raw.title) ? { title: raw.title.trim() } : {}),
    ...(isNonEmptyString(raw.note) ? { note: raw.note.trim() } : {}),
    ...(typeof raw.expires_at === 'string' ? { expires_at: raw.expires_at.length === 10 ? raw.expires_at + 'T00:00:00.000Z' : raw.expires_at } : {}),
    items: normalizedItems,
  }
}

export function assertExecuteCombinedPaymentCardRequest(
  input: unknown
): ExecuteCombinedPaymentCardRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
      'ExecuteCombinedPaymentCardRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const card_id = assertNonEmptyString(
    raw.card_id,
    'card_id',
    ContractErrorCode.COMBINED_CARD_ITEM_INVALID
  )
  const idempotency_key = assertNonEmptyString(
    raw.idempotency_key,
    'idempotency_key',
    ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED
  )

  if (!Array.isArray(raw.selected_order_ids) || raw.selected_order_ids.length === 0) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_CARD_EMPTY,
      'selected_order_ids must contain at least one item ID'
    )
  }

  const selected_order_ids: string[] = []
  const seen = new Set<string>()
  for (const id of raw.selected_order_ids) {
    const trimmed = assertNonEmptyString(
      id,
      'selected_order_ids[]',
      ContractErrorCode.COMBINED_CARD_ITEM_INVALID
    )
    if (seen.has(trimmed)) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        `Duplicate order '${trimmed}' in selected_order_ids`
      )
    }
    seen.add(trimmed)
    selected_order_ids.push(trimmed)
  }

  if (
    typeof raw.payment_mode !== 'string' ||
    !(PAYMENT_MODES as readonly string[]).includes(raw.payment_mode)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_PAYMENT_TRANCHE,
      `payment_mode must be one of: ${PAYMENT_MODES.join(', ')}`
    )
  }

  if (
    typeof raw.payment_provider !== 'string' ||
    !(PAYMENT_PROVIDER_CODES as readonly string[]).includes(raw.payment_provider)
  ) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_PAYMENT_TRANCHE,
      `payment_provider must be one of: ${PAYMENT_PROVIDER_CODES.join(', ')}`
    )
  }

  // Older clients may send an empty map even when paying the issued amounts.
  const overrides = raw.amount_overrides_cents
  if (overrides !== undefined && (
    !overrides || typeof overrides !== 'object' || Array.isArray(overrides) || Object.keys(overrides).length > 0
  )) {
    throw new ContractValidationError(
      ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
      'Omit amount_overrides_cents. Customer amount editing is disabled.'
    )
  }

  return {
    card_id,
    selected_order_ids,
    payment_mode: raw.payment_mode as PaymentMode,
    payment_provider: raw.payment_provider as PaymentProviderCode,
    ...(raw.installment_metadata !== undefined
      ? { installment_metadata: assertInstallmentMetadata(raw.installment_metadata) }
      : {}),
    idempotency_key,
    ...(raw.no_ocean_limit_waiver_granted !== undefined
      ? { no_ocean_limit_waiver_granted: optionalBoolean(raw.no_ocean_limit_waiver_granted, 'no_ocean_limit_waiver_granted', ContractErrorCode.INVALID_PAYMENT_TRANCHE) }
      : {}),
  }
}
