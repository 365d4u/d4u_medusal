import { isCardExpired } from '@/lib/format'
import {
  isPaymentCardOceanAllowed,
  type CardRecovery,
  type CustomProvider,
  type PaymentCardPolicy,
  type PublicPaymentCard,
} from '@/lib/store-api'
import type { PaymentAddressFieldMaxLengths } from '../PaymentContactAddressForm'

export interface DepositCheckoutProduct {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  depositCents: number
  estimatedTotalMinCents: number | null
  estimatedTotalMaxCents: number | null
  currencyCode: string
  paymentPolicy?: PaymentCardPolicy
}

export const PENDING_DEPOSIT_ITEM_ID = '__pending_deposit__'

export const CARD_ADDRESS_MAX_LENGTHS: PaymentAddressFieldMaxLengths = {
  first_name: 200,
  last_name: 200,
  address_1: 500,
  address_2: 250,
  city: 500,
  province: 200,
  postal_code: 200,
  phone: 200,
}

export interface ActiveEmbeddedIntent {
  cardToken: string
  cardNo: string
  intentId: string
  intentNo: string
  returnRef: string
  localAttemptRef: string
  provider: 'ocean_card' | 'ocean_applepay'
  method: 'Credit Card' | 'ApplePay'
  sandbox: boolean
  amountCents: number
  currencyCode: string
  formSnapshot: string
  fields: Record<string, string>
  deferred?: boolean
  startedAt: number
  submittedToSdk: boolean
}

export interface PendingEmbeddedVerification extends CardRecovery {
  status?: string
  cardToken: string
  cardNo: string
  intentId: string
  returnRef: string
  localAttemptRef: string
  message?: string
  sdkEvent?: string
  retryStep?: number
  retryAt?: number
}

export function isConfirmedCapturedCardAttempt(
  attempt?: { status?: string; status_classification?: string; manual_review?: boolean } | null
): boolean {
  return Boolean(
    attempt &&
      (attempt.manual_review === true ||
        attempt.status_classification === 'captured' ||
        attempt.status === 'settled' ||
        attempt.status === 'captured_pending_allocation' ||
        attempt.status === 'unallocated_needs_refund')
  )
}

const CARD_PROVIDER_SET: ReadonlySet<string> = new Set([
  'paypal_ppcp',
  'paypal_pay_in_4',
  'ocean_card',
  'ocean_applepay',
  'klarna',
  'afterpay',
])

export function isCustomProviderValue(value: unknown): value is CustomProvider {
  return typeof value === 'string' && CARD_PROVIDER_SET.has(value)
}

export function formatCardProviderName(id: CustomProvider | null): string {
  switch (id) {
    case 'paypal_ppcp':
    case 'paypal_pay_in_4':
      return 'PayPal'
    case 'ocean_card':
      return 'Debit or Credit Card Payment'
    case 'ocean_applepay':
      return 'Apple Pay'
    case 'klarna':
      return 'Klarna'
    case 'afterpay':
      return 'Afterpay'
    default:
      return 'another payment method'
  }
}

export function isTerminalCardState(data: PublicPaymentCard): boolean {
  return (
    data.effective_status === 'paid' ||
    Boolean(data.receipt) ||
    data.effective_status === 'cancelled' ||
    data.effective_status === 'expired' ||
    (data.effective_status === 'open' && isCardExpired(data.expires_at))
  )
}

export function buildDepositPreviewCard(
  product: DepositCheckoutProduct,
  policyOverride?: PaymentCardPolicy | null
): PublicPaymentCard {
  const policy = policyOverride ?? product.paymentPolicy
  const oceanOverLimit = !isPaymentCardOceanAllowed({
    amountCents: product.depositCents,
    currencyCode: product.currencyCode,
    oceanExempt: false,
    policy,
  })
  return {
    card_no: '',
    status: 'open',
    effective_status: 'open',
    currency_code: product.currencyCode,
    total_amount_cents: product.depositCents,
    suggested_total_cents: product.depositCents,
    expires_at: null,
    ocean_over_limit: oceanOverLimit,
    ocean_exempt: false,
    payment_policy: policy,
    receipt: null,
    items: [
      {
        item_type: 'custom_order',
        custom_order_id: PENDING_DEPOSIT_ITEM_ID,
        custom_order_no: '',
        label: product.title,
        ...(product.thumbnail ? { thumbnail: product.thumbnail } : {}),
        item_kind: 'new_draft_deposit',
        target_type: 'custom_draft',
        amount_cents: product.depositCents,
        suggested_amount_cents: product.depositCents,
        allow_customer_deselect: false,
      },
    ],
  }
}
