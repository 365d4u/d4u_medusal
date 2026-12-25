import type { PaymentBrandBadgeId } from '../components/payments/PaymentBrandBadges.tsx'

export type BnplMethodKey = 'klarna' | 'afterpay'

export interface BnplMethodFlags {
  readonly klarna: boolean
  readonly afterpay: boolean
}

/** Display flags only. The backend controls checkout availability. */
export const ENABLED_BNPL_METHODS: BnplMethodFlags = {
  klarna: true,
  afterpay: true,
} as const

export interface FooterPaymentBadgeConfig {
  readonly id: PaymentBrandBadgeId
  readonly alt: string
  readonly category: 'wallet' | 'card' | 'bnpl' | 'trust'
  readonly enabled: boolean
  readonly bnplKey?: BnplMethodKey
}

/**
 * Canonical footer payment & security badge strip (12 payment + 2 security = 14 vector badges),
 * aligned 1:1 with the unified checkout payment brand badges.
 */
export const FOOTER_PAYMENT_BADGES: readonly FooterPaymentBadgeConfig[] = [
  {
    id: 'paypal',
    alt: 'PayPal',
    category: 'wallet',
    enabled: true,
  },
  {
    id: 'apple-pay',
    alt: 'Apple Pay',
    category: 'wallet',
    enabled: true,
  },
  {
    id: 'visa',
    alt: 'Visa',
    category: 'card',
    enabled: true,
  },
  {
    id: 'mastercard',
    alt: 'Mastercard',
    category: 'card',
    enabled: true,
  },
  {
    id: 'maestro',
    alt: 'Maestro',
    category: 'card',
    enabled: true,
  },
  {
    id: 'amex',
    alt: 'American Express',
    category: 'card',
    enabled: true,
  },
  {
    id: 'jcb',
    alt: 'JCB',
    category: 'card',
    enabled: true,
  },
  {
    id: 'diners',
    alt: 'Diners Club International',
    category: 'card',
    enabled: true,
  },
  {
    id: 'discover',
    alt: 'Discover',
    category: 'card',
    enabled: true,
  },
  {
    id: 'unionpay',
    alt: 'UnionPay',
    category: 'card',
    enabled: true,
  },
  {
    id: 'klarna',
    alt: 'Klarna',
    category: 'bnpl',
    bnplKey: 'klarna',
    enabled: ENABLED_BNPL_METHODS.klarna,
  },
  {
    id: 'afterpay',
    alt: 'Afterpay',
    category: 'bnpl',
    bnplKey: 'afterpay',
    enabled: ENABLED_BNPL_METHODS.afterpay,
  },
  {
    id: 'ssl-secure',
    alt: 'SSL Secure',
    category: 'trust',
    enabled: true,
  },
  {
    id: 'secure-checkout',
    alt: 'Secure Checkout',
    category: 'trust',
    enabled: true,
  },
] as const

/**
 * Returns the active footer payment badges in canonical visual order.
 */
export function getActiveFooterPaymentBadges(
  overrides?: Partial<BnplMethodFlags>
): readonly FooterPaymentBadgeConfig[] {
  return FOOTER_PAYMENT_BADGES.filter((badge) => {
    if (badge.bnplKey) {
      if (overrides && typeof overrides[badge.bnplKey] === 'boolean') {
        return overrides[badge.bnplKey]
      }
      return ENABLED_BNPL_METHODS[badge.bnplKey]
    }
    return badge.enabled
  })
}
