// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { PhysicalJewelryAnchor } from './compliance'
import {
  PAYMENT_MODES,
  assertInstallmentMetadata,
  isSimpleEmail,
  isCustomOrderStatus,
  PAYMENT_PROVIDER_CODES,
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
 * Structured Combined Payment Card Contract (Plan B: 1 item = 1 independent custom order;
 * payments across drafts & active orders may be freely combined in one card).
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

export interface CreateCombinedPaymentCardItemInput {
  custom_order_id: string
  custom_order_no?: string
  item_kind: CombinedCardItemKind
  suggested_amount_cents: Cents
  allow_customer_deselect?: boolean
  allow_amount_edit?: boolean
  label?: string
  expected_order_status?: CustomOrderStatus
  expected_remaining_balance_cents?: Cents
}

export interface CreateCombinedPaymentCardRequest {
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

export type PublicPaymentCardItemDTO = Pick<CombinedPaymentCardItemDTO,
  'custom_order_id' | 'custom_order_no' | 'label' | 'item_kind' | 'suggested_amount_cents' |
  'allow_customer_deselect' | 'allow_amount_edit'> & { amount_cents: Cents }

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

export interface ExecuteCombinedPaymentCardRequest {
  card_id: string
  /** Subset of custom_order_ids the customer chose to pay in this swipe. */
  selected_order_ids: string[]
  /** Optional custom amount overrides for items with allow_amount_edit === true. */
  amount_overrides_cents?: Record<string, Cents>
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
): CreateCombinedPaymentCardRequest & { currency_code: CurrencyCode } {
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
  const normalizedItems: CreateCombinedPaymentCardItemInput[] = []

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

    if (item.expected_order_status !== undefined && !isCustomOrderStatus(item.expected_order_status)) {
      throw new ContractValidationError(ContractErrorCode.COMBINED_CARD_ITEM_INVALID, 'Invalid expected_order_status')
    }
    normalizedItems.push({
      custom_order_id,
      ...(isNonEmptyString(item.custom_order_no)
        ? { custom_order_no: item.custom_order_no.trim() }
        : {}),
      item_kind: item.item_kind as CombinedCardItemKind,
      suggested_amount_cents,
      allow_customer_deselect: optionalBoolean(item.allow_customer_deselect, 'allow_customer_deselect', ContractErrorCode.COMBINED_CARD_ITEM_INVALID) ?? true,
      allow_amount_edit: optionalBoolean(item.allow_amount_edit, 'allow_amount_edit', ContractErrorCode.COMBINED_CARD_ITEM_INVALID) ?? false,
      ...(isNonEmptyString(item.label) ? { label: item.label.trim() } : {}),
      ...(item.expected_order_status !== undefined
        ? { expected_order_status: item.expected_order_status as CustomOrderStatus }
        : {}),
      ...(item.expected_remaining_balance_cents !== undefined
        ? { expected_remaining_balance_cents: assertNonNegativeCents(item.expected_remaining_balance_cents, 'expected_remaining_balance_cents') }
        : {}),
    })
  }

  return {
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
      'selected_order_ids must contain at least one custom_order_id'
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

  let amount_overrides_cents: Record<string, Cents> | undefined
  if (raw.amount_overrides_cents !== undefined) {
    if (
      !raw.amount_overrides_cents ||
      typeof raw.amount_overrides_cents !== 'object' ||
      Array.isArray(raw.amount_overrides_cents)
    ) {
      throw new ContractValidationError(
        ContractErrorCode.COMBINED_CARD_ITEM_INVALID,
        'amount_overrides_cents must be a map of custom_order_id -> positive integer cents'
      )
    }
    amount_overrides_cents = {}
    for (const [orderId, amount] of Object.entries(
      raw.amount_overrides_cents as Record<string, unknown>
    )) {
      amount_overrides_cents[orderId] = assertPositiveCents(
        amount,
        `amount_overrides_cents.${orderId}`
      )
    }
  }

  return {
    card_id,
    selected_order_ids,
    ...(amount_overrides_cents ? { amount_overrides_cents } : {}),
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
