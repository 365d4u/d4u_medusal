import { assertPhysicalJewelryAnchor, type PhysicalJewelryAnchor } from './compliance'
import {
  PAYMENT_MODES,
  PAYMENT_PROVIDER_CODES,
  type CustomOrderSpecs,
  type PaymentMode,
  type PaymentProviderCode,
} from './custom-order'
import {
  ContractErrorCode,
  ContractValidationError,
  assertNonEmptyString,
  isNonEmptyString,
} from './errors'
import {
  FREE_SHIPPING_THRESHOLD_CENTS,
  OCEAN_LIMIT_THRESHOLD_CENTS,
  assertCurrencyCode,
  assertNonNegativeCents,
  assertPositiveCents,
  type Cents,
  type CurrencyCode,
} from './money'

/**
 * Standard + Semi-Custom Mixed Checkout Contract.
 * Core rule: The $300 (30,000 cents) international free-shipping threshold counts ONLY
 * physical standard line item subtotals, strictly excluding custom/semi-custom deposits.
 */

export const MIXED_CHECKOUT_ITEM_KINDS = [
  'standard',
  'semi_custom_deposit',
  'semi_custom_full',
] as const

export type MixedCheckoutItemKind = (typeof MIXED_CHECKOUT_ITEM_KINDS)[number]

export interface MixedCheckoutItemInput {
  line_id: string
  kind: MixedCheckoutItemKind
  title: string
  quantity: number
  /** Unit price due at checkout in cents (deposit amount for semi_custom_deposit). */
  unit_price_cents: Cents
  /** Estimated full product price per piece in cents (for semi_custom_deposit). */
  estimated_full_product_price_cents?: Cents
  physical_anchor: PhysicalJewelryAnchor
  specs?: CustomOrderSpecs
}

export interface MixedCheckoutPreviewRequest {
  currency_code?: CurrencyCode
  items: MixedCheckoutItemInput[]
  /** Standard group shipping fee applied when standard subtotal < free_shipping_threshold_cents. */
  standard_shipping_fee_cents?: Cents
  /** Default 30_000 ($300.00). Strictly applies to standard physical items only. */
  free_shipping_threshold_cents?: Cents
  /** Default 100_000 ($1,000.00). */
  ocean_limit_cents?: Cents
}

export interface MixedCheckoutStandardGroupPreview {
  items: MixedCheckoutItemInput[]
  subtotal_cents: Cents
  qualifies_for_free_shipping: boolean
  free_shipping_threshold_cents: Cents
  amount_to_free_shipping_cents: Cents
  shipping_fee_cents: Cents
  total_cents: Cents
}

export interface MixedCheckoutSemiCustomGroupPreview {
  /** Plan B: each semi-custom piece spawns an independent custom order. */
  group_key: string
  line_id: string
  title: string
  kind: 'semi_custom_deposit' | 'semi_custom_full'
  payable_now_cents: Cents
  estimated_product_total_cents: Cents
  counts_toward_free_shipping: false
  physical_anchor: PhysicalJewelryAnchor
}

export interface MixedCheckoutPreviewResponse {
  currency_code: CurrencyCode
  is_mixed_cart: boolean
  standard_group: MixedCheckoutStandardGroupPreview | null
  semi_custom_groups: MixedCheckoutSemiCustomGroupPreview[]
  /** Subtotal of custom/semi-custom items strictly excluded from $300 free-shipping calculation. */
  excluded_from_free_shipping_cents: Cents
  combined_payable_now_cents: Cents
  requires_ocean_limit_waiver: boolean
  ocean_limit_cents: Cents
  ocean_limit_notice?: string
}

export interface MixedCheckoutSplitRequest {
  checkout_session_id: string
  customer_id?: string
  customer_email: string
  preview_request: MixedCheckoutPreviewRequest
  payment_provider: PaymentProviderCode
  payment_mode: PaymentMode
  idempotency_key: string
}

export interface MixedCheckoutSplitResponse {
  checkout_session_id: string
  batch_payment_id: string
  currency_code: CurrencyCode
  standard_order_plan: {
    line_ids: string[]
    subtotal_cents: Cents
    shipping_fee_cents: Cents
    total_cents: Cents
  } | null
  custom_order_plans: Array<{
    group_key: string
    line_id: string
    title: string
    kind: 'semi_custom_deposit' | 'semi_custom_full'
    payable_now_cents: Cents
    estimated_product_total_cents: Cents
    physical_anchor: PhysicalJewelryAnchor
    tranche_idempotency_key: string
  }>
  combined_payable_now_cents: Cents
  requires_ocean_limit_waiver: boolean
  ocean_limit_notice?: string
}

export function assertMixedCheckoutPreviewRequest(
  input: unknown
): MixedCheckoutPreviewRequest & {
  currency_code: CurrencyCode
  standard_shipping_fee_cents: Cents
  free_shipping_threshold_cents: Cents
  ocean_limit_cents: Cents
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID,
      'MixedCheckoutPreviewRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const currency_code = assertCurrencyCode(raw.currency_code)
  const standard_shipping_fee_cents =
    raw.standard_shipping_fee_cents === undefined
      ? 0
      : assertNonNegativeCents(
          raw.standard_shipping_fee_cents,
          'standard_shipping_fee_cents'
        )
  const free_shipping_threshold_cents =
    raw.free_shipping_threshold_cents === undefined
      ? FREE_SHIPPING_THRESHOLD_CENTS
      : assertPositiveCents(
          raw.free_shipping_threshold_cents,
          'free_shipping_threshold_cents'
        )
  const ocean_limit_cents =
    raw.ocean_limit_cents === undefined
      ? OCEAN_LIMIT_THRESHOLD_CENTS
      : assertPositiveCents(raw.ocean_limit_cents, 'ocean_limit_cents')

  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new ContractValidationError(
      ContractErrorCode.MIXED_CHECKOUT_EMPTY,
      'Mixed checkout items must be a non-empty array'
    )
  }

  const normalizedItems: MixedCheckoutItemInput[] = []
  for (let i = 0; i < raw.items.length; i++) {
    const item = raw.items[i] as Record<string, unknown>
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ContractValidationError(
        ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID,
        `items[${i}] must be an object`
      )
    }

    const line_id = assertNonEmptyString(
      item.line_id,
      `items[${i}].line_id`,
      ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID
    )
    const title = assertNonEmptyString(
      item.title,
      `items[${i}].title`,
      ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID
    )
    if (
      typeof item.kind !== 'string' ||
      !(MIXED_CHECKOUT_ITEM_KINDS as readonly string[]).includes(item.kind)
    ) {
      throw new ContractValidationError(
        ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID,
        `items[${i}].kind must be one of: ${MIXED_CHECKOUT_ITEM_KINDS.join(', ')}`,
        { received: item.kind }
      )
    }
    if (
      typeof item.quantity !== 'number' ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1
    ) {
      throw new ContractValidationError(
        ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID,
        `items[${i}].quantity must be a positive integer`,
        { received: item.quantity }
      )
    }

    const unit_price_cents = assertPositiveCents(
      item.unit_price_cents,
      `items[${i}].unit_price_cents`
    )
    const estimated_full_product_price_cents =
      item.estimated_full_product_price_cents !== undefined
        ? assertPositiveCents(
            item.estimated_full_product_price_cents,
            `items[${i}].estimated_full_product_price_cents`
          )
        : undefined

    if (
      estimated_full_product_price_cents !== undefined &&
      estimated_full_product_price_cents < unit_price_cents
    ) {
      throw new ContractValidationError(
        ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID,
        `items[${i}].estimated_full_product_price_cents cannot be lower than unit_price_cents`
      )
    }

    const physical_anchor = assertPhysicalJewelryAnchor(
      item.physical_anchor,
      `items[${i}].physical_anchor`
    )

    normalizedItems.push({
      line_id,
      kind: item.kind as MixedCheckoutItemKind,
      title,
      quantity: item.quantity,
      unit_price_cents,
      ...(estimated_full_product_price_cents !== undefined
        ? { estimated_full_product_price_cents }
        : {}),
      physical_anchor,
      ...(item.specs && typeof item.specs === 'object'
        ? { specs: item.specs as CustomOrderSpecs }
        : {}),
    })
  }

  return {
    currency_code,
    items: normalizedItems,
    standard_shipping_fee_cents,
    free_shipping_threshold_cents,
    ocean_limit_cents,
  }
}

export function assertMixedCheckoutSplitRequest(
  input: unknown
): MixedCheckoutSplitRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ContractValidationError(
      ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID,
      'MixedCheckoutSplitRequest must be an object'
    )
  }
  const raw = input as Record<string, unknown>
  const checkout_session_id = assertNonEmptyString(
    raw.checkout_session_id,
    'checkout_session_id',
    ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID
  )
  const customer_email = assertNonEmptyString(
    raw.customer_email,
    'customer_email',
    ContractErrorCode.MIXED_CHECKOUT_ITEM_INVALID
  ).toLowerCase()
  const idempotency_key = assertNonEmptyString(
    raw.idempotency_key,
    'idempotency_key',
    ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED
  )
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

  const preview_request = assertMixedCheckoutPreviewRequest(raw.preview_request)

  return {
    checkout_session_id,
    ...(isNonEmptyString(raw.customer_id) ? { customer_id: raw.customer_id.trim() } : {}),
    customer_email,
    preview_request,
    payment_provider: raw.payment_provider as PaymentProviderCode,
    payment_mode: raw.payment_mode as PaymentMode,
    idempotency_key,
  }
}
