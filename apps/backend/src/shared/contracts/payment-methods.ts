// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { PaymentCardChannel } from './combined-payment'
import type { UnifiedPaymentChannel } from './unified-payment'

export const STORE_PAYMENT_METHODS = [
  {
    id: 'pp_paypal_paypal',
    channel: 'paypal',
    cardProvider: 'paypal_ppcp',
    group: 'standard',
    defaultLabel: 'PayPal',
    marketScope: 'global',
  },
  {
    id: 'pp_oceanpayment_oceanpayment',
    channel: 'ocean_card',
    cardProvider: 'ocean_card',
    group: 'standard',
    defaultLabel: 'Debit or Credit Card Payment',
    marketScope: 'global',
  },
  {
    id: 'pp_oceanpayment-applepay_oceanpayment',
    channel: 'applepay_hosted',
    cardProvider: 'ocean_applepay',
    group: 'standard',
    defaultLabel: 'Apple Pay',
    marketScope: 'global',
  },
  {
    id: 'pp_oceanpayment-klarna_oceanpayment',
    channel: 'klarna',
    cardProvider: 'klarna',
    group: 'bnpl',
    defaultLabel: 'Pay with Klarna',
    marketScope: 'us_usd',
  },
  {
    id: 'pp_oceanpayment-afterpay_oceanpayment',
    channel: 'afterpay',
    cardProvider: 'afterpay',
    group: 'bnpl',
    defaultLabel: 'Afterpay',
    marketScope: 'us_usd',
  },
] as const satisfies ReadonlyArray<{
  readonly id: string
  readonly channel: UnifiedPaymentChannel
  readonly cardProvider: PaymentCardChannel
  readonly group: 'standard' | 'bnpl'
  readonly defaultLabel: string
  readonly marketScope: 'global' | 'us_usd'
}>

export type StorePaymentMethodDefinition = (typeof STORE_PAYMENT_METHODS)[number]
export type StorePaymentMethodId = StorePaymentMethodDefinition['id']
export type StorePaymentMethodGroup = StorePaymentMethodDefinition['group']
export type StorePaymentMethodMarketScope = StorePaymentMethodDefinition['marketScope']

export const STORE_PAYMENT_METHOD_IDS = STORE_PAYMENT_METHODS.map(
  (method) => method.id
) as readonly StorePaymentMethodId[]

export type StorePaymentMethodAvailabilityStatus =
  | 'ready'
  | 'gateway_disabled'
  | 'credentials_incomplete'
  | 'public_key_missing'
  | 'ocean_disabled'
  | 'env_disabled'
  | 'terminal_missing'

export interface StorePaymentMethodAvailability {
  gateway_ready: boolean
  status: StorePaymentMethodAvailabilityStatus
  reason_zh: string
  reason_en: string
}

export type StorePaymentMethodAvailabilityMap = Record<
  StorePaymentMethodId,
  StorePaymentMethodAvailability
>

const BY_ID = new Map<string, StorePaymentMethodDefinition>(
  STORE_PAYMENT_METHODS.map((method) => [method.id, method])
)
const BY_CHANNEL = new Map<UnifiedPaymentChannel, StorePaymentMethodDefinition>(
  STORE_PAYMENT_METHODS.map((method) => [method.channel, method])
)
const BY_CARD_PROVIDER = new Map<PaymentCardChannel, StorePaymentMethodDefinition>(
  STORE_PAYMENT_METHODS.map((method) => [method.cardProvider, method])
)

export function isStorePaymentMethodId(value: unknown): value is StorePaymentMethodId {
  return typeof value === 'string' && BY_ID.has(value)
}

export function storePaymentMethodById(id: string): StorePaymentMethodDefinition | undefined {
  return BY_ID.get(id)
}

export function storePaymentMethodByChannel(
  channel: UnifiedPaymentChannel
): StorePaymentMethodDefinition | undefined {
  return BY_CHANNEL.get(channel)
}

export function storePaymentMethodByCardProvider(
  cardProvider: PaymentCardChannel
): StorePaymentMethodDefinition | undefined {
  return BY_CARD_PROVIDER.get(cardProvider)
}

export function defaultStorePaymentLabel(id: string): string {
  return BY_ID.get(id)?.defaultLabel ?? id
}
