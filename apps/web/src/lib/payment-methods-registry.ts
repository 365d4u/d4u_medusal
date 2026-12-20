import { SITE_UI_ASSETS } from './site-assets.ts'

export type BnplMethodKey = 'klarna'

export interface BnplMethodFlags {
  readonly klarna: boolean
}

/** Display flags only. The backend controls checkout availability. */
export const ENABLED_BNPL_METHODS: BnplMethodFlags = {
  klarna: true,
} as const

export interface PaymentBadgeImage {
  readonly id: string
  readonly alt: string
  readonly src: string
}

export interface FooterPaymentBadgeConfig extends PaymentBadgeImage {
  readonly category: 'wallet' | 'card' | 'bnpl' | 'trust'
  readonly enabled: boolean
  readonly bnplKey?: BnplMethodKey
}

/**
 * Canonical footer trust & payment badge order aligned with the legacy 365d4u.com strip.
 */
export const FOOTER_PAYMENT_BADGES: readonly FooterPaymentBadgeConfig[] = [
  {
    id: 'paypal',
    alt: 'PayPal',
    src: SITE_UI_ASSETS.paymentBadges.paypal,
    category: 'wallet',
    enabled: true,
  },
  {
    id: 'apple-pay',
    alt: 'Apple Pay',
    src: SITE_UI_ASSETS.paymentBadges.applePay,
    category: 'wallet',
    enabled: true,
  },
  {
    id: 'visa',
    alt: 'VISA',
    src: SITE_UI_ASSETS.paymentBadges.visa,
    category: 'card',
    enabled: true,
  },
  {
    id: 'mastercard',
    alt: 'Mastercard',
    src: SITE_UI_ASSETS.paymentBadges.mastercard,
    category: 'card',
    enabled: true,
  },
  {
    id: 'maestro',
    alt: 'Maestro',
    src: SITE_UI_ASSETS.paymentBadges.maestro,
    category: 'card',
    enabled: true,
  },
  {
    id: 'jcb',
    alt: 'JCB',
    src: SITE_UI_ASSETS.paymentBadges.jcb,
    category: 'card',
    enabled: true,
  },
  {
    id: 'amex',
    alt: 'American Express',
    src: SITE_UI_ASSETS.paymentBadges.amex,
    category: 'card',
    enabled: true,
  },
  {
    id: 'diners-club',
    alt: 'Diners Club International',
    src: SITE_UI_ASSETS.paymentBadges.dinersClub,
    category: 'card',
    enabled: true,
  },
  {
    id: 'discover',
    alt: 'Discover',
    src: SITE_UI_ASSETS.paymentBadges.discover,
    category: 'card',
    enabled: true,
  },
  {
    id: 'klarna',
    alt: 'Klarna',
    src: SITE_UI_ASSETS.paymentBadges.klarna,
    category: 'bnpl',
    bnplKey: 'klarna',
    enabled: ENABLED_BNPL_METHODS.klarna,
  },
  {
    id: 'unionpay-debit',
    alt: 'UnionPay Debit Card',
    src: SITE_UI_ASSETS.paymentBadges.debitCard,
    category: 'card',
    enabled: true,
  },
  {
    id: 'ssl-secure',
    alt: 'SSL Secure',
    src: SITE_UI_ASSETS.paymentBadges.sslSecure,
    category: 'trust',
    enabled: true,
  },
  {
    id: 'secure-checkout',
    alt: 'Secure Checkout',
    src: SITE_UI_ASSETS.paymentBadges.secureCheckout,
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
