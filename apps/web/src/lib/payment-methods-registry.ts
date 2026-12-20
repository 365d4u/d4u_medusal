import { SITE_UI_ASSETS } from './site-assets.ts'

export type BnplMethodKey = 'klarna' | 'afterpay'

export interface BnplMethodFlags {
  readonly klarna: boolean
  readonly afterpay: boolean
}

/**
 * Reserved BNPL extension flags for Oceanpayment Klarna & Afterpay.
 *
 * Keep both `false` until the backend providers (`pp_oceanpayment-klarna_oceanpayment`
 * and `pp_oceanpayment-afterpay_oceanpayment`) are live on `main`. Flipping
 * `klarna: true` reveals the reserved Klarna badge in `SiteFooter` immediately.
 * See `docs/oceanpayment-bnpl-extension-slot.md` for the full integration checklist.
 */
export const ENABLED_BNPL_METHODS: BnplMethodFlags = {
  klarna: false,
  afterpay: false,
} as const

export interface PaymentBadgeImage {
  readonly id: string
  readonly alt: string
  readonly src: string
}

export interface FooterPaymentBadgeConfig extends PaymentBadgeImage {
  readonly category: 'wallet' | 'card' | 'bnpl' | 'trust'
  readonly enabled: boolean
  readonly reserved?: boolean
  readonly bnplKey?: BnplMethodKey
}

/**
 * Canonical footer trust & payment badge order aligned with the legacy 365d4u.com strip.
 * Klarna occupies slot #10 as a disabled-by-default extension slot until backend BNPL launches.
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
    reserved: true,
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
 *
 * Defaults to the 12 active badges (Klarna hidden). Passing `{ klarna: true }`
 * (or setting `ENABLED_BNPL_METHODS.klarna = true`) activates slot #10 cleanly.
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

export const CARD_NETWORK_LABELS = [
  'Visa',
  'Mastercard',
  'Maestro',
  'JCB',
  'American Express',
  'Diners Club',
  'Discover',
  'UnionPay',
] as const

export const CARD_NETWORK_SUMMARY =
  'Visa, Mastercard, Maestro, JCB, AMEX, Diners Club, Discover & UnionPay' as const

export const CARD_NETWORK_BADGES: readonly PaymentBadgeImage[] = [
  { id: 'visa', alt: 'VISA', src: SITE_UI_ASSETS.paymentBadges.visa },
  { id: 'mastercard', alt: 'Mastercard', src: SITE_UI_ASSETS.paymentBadges.mastercard },
  { id: 'maestro', alt: 'Maestro', src: SITE_UI_ASSETS.paymentBadges.maestro },
  { id: 'jcb', alt: 'JCB', src: SITE_UI_ASSETS.paymentBadges.jcb },
  { id: 'amex', alt: 'American Express', src: SITE_UI_ASSETS.paymentBadges.amex },
  {
    id: 'diners-club',
    alt: 'Diners Club International',
    src: SITE_UI_ASSETS.paymentBadges.dinersClub,
  },
  { id: 'discover', alt: 'Discover', src: SITE_UI_ASSETS.paymentBadges.discover },
  {
    id: 'unionpay-debit',
    alt: 'UnionPay Debit Card',
    src: SITE_UI_ASSETS.paymentBadges.debitCard,
  },
] as const

export const RESERVED_BNPL_PROVIDER_IDS = [
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
] as const

export type ReservedBnplProviderId = (typeof RESERVED_BNPL_PROVIDER_IDS)[number]

export type KnownPaymentProviderId =
  | 'pp_paypal_paypal'
  | 'pp_oceanpayment-applepay_oceanpayment'
  | 'pp_oceanpayment_oceanpayment'
  | ReservedBnplProviderId
  | 'paypal_ppcp'
  | 'ocean_applepay'
  | 'ocean_card'
  | 'ocean_klarna'
  | 'ocean_afterpay'

export interface PaymentMethodDisplayMeta {
  readonly providerId: string
  readonly defaultLabel: string
  readonly subtitle: string
  readonly hostedSubtitle?: string
  readonly defaultBadge?: string
  readonly category: 'wallet' | 'card' | 'bnpl' | 'other'
  readonly isBnpl: boolean
  readonly reservedSlot?: boolean
  readonly bnplKey?: BnplMethodKey
  /**
   * True only for Oceanpayment Credit/Debit Card and Apple Pay (subject to the
   * store's single-transaction card cap). Legacy Woo Klarna (`oceanpayment_klarana`)
   * and Afterpay (`oceanpayment_afterpay`) do NOT carry the $1000 card cap.
   */
  readonly subjectToOceanCardLimit: boolean
  readonly badges: readonly PaymentBadgeImage[]
  /** Optional text brand pill when an image badge has not yet been published (e.g. Afterpay). */
  readonly brandPillLabel?: string
  readonly brandPillClassName?: string
  readonly ctaVerb: string
}

const PAYPAL_DISPLAY: PaymentMethodDisplayMeta = {
  providerId: 'pp_paypal_paypal',
  defaultLabel: 'PayPal',
  subtitle: 'Express checkout · Pay in Full or Pay Later inside PayPal',
  hostedSubtitle:
    'Express mobile checkout · Pay in Full or Pay Later / Pay in 4 inside PayPal',
  defaultBadge: 'Express',
  category: 'wallet',
  isBnpl: false,
  subjectToOceanCardLimit: false,
  badges: [
    { id: 'paypal', alt: 'PayPal', src: SITE_UI_ASSETS.paymentBadges.paypal },
  ],
  ctaVerb: 'Pay with PayPal',
}

const APPLE_PAY_DISPLAY: PaymentMethodDisplayMeta = {
  providerId: 'pp_oceanpayment-applepay_oceanpayment',
  defaultLabel: 'Apple Pay',
  subtitle: 'Express biometric checkout on Safari & Apple devices',
  hostedSubtitle: 'Express biometric checkout on Safari & Apple devices',
  defaultBadge: 'Express',
  category: 'wallet',
  isBnpl: false,
  subjectToOceanCardLimit: true,
  badges: [
    {
      id: 'apple-pay',
      alt: 'Apple Pay',
      src: SITE_UI_ASSETS.paymentBadges.applePay,
    },
  ],
  ctaVerb: 'Continue with Apple Pay',
}

const CARD_DISPLAY: PaymentMethodDisplayMeta = {
  providerId: 'pp_oceanpayment_oceanpayment',
  defaultLabel: 'Credit or Debit Card',
  subtitle: `${CARD_NETWORK_SUMMARY} · Secure embedded card entry`,
  hostedSubtitle: `${CARD_NETWORK_SUMMARY} · Encrypted hosted checkout`,
  category: 'card',
  isBnpl: false,
  subjectToOceanCardLimit: true,
  badges: CARD_NETWORK_BADGES,
  ctaVerb: 'Continue to Card Payment',
}

const KLARNA_DISPLAY: PaymentMethodDisplayMeta = {
  providerId: 'pp_oceanpayment-klarna_oceanpayment',
  defaultLabel: 'Klarna',
  subtitle: 'Buy now, pay later · Flexible interest-free installments via Klarna',
  hostedSubtitle:
    'Buy now, pay later · Flexible interest-free installments via Klarna',
  defaultBadge: 'Pay Later',
  category: 'bnpl',
  isBnpl: true,
  reservedSlot: true,
  bnplKey: 'klarna',
  subjectToOceanCardLimit: false,
  badges: [
    { id: 'klarna', alt: 'Klarna', src: SITE_UI_ASSETS.paymentBadges.klarna },
  ],
  ctaVerb: 'Continue with Klarna',
}

const AFTERPAY_DISPLAY: PaymentMethodDisplayMeta = {
  providerId: 'pp_oceanpayment-afterpay_oceanpayment',
  defaultLabel: 'Cash App Afterpay',
  subtitle: 'Pay in 4 interest-free installments with Cash App Afterpay',
  hostedSubtitle: 'Pay in 4 interest-free installments with Cash App Afterpay',
  defaultBadge: 'Pay in 4',
  category: 'bnpl',
  isBnpl: true,
  reservedSlot: true,
  bnplKey: 'afterpay',
  subjectToOceanCardLimit: false,
  badges: [],
  brandPillLabel: 'Afterpay',
  brandPillClassName: 'bg-[#B2FCE4] text-[#0B0B0B] border border-[#8AE8CC]',
  ctaVerb: 'Continue with Cash App Afterpay',
}

export function isReservedBnplProvider(
  providerId: string
): providerId is ReservedBnplProviderId {
  return (
    providerId === 'pp_oceanpayment-klarna_oceanpayment' ||
    providerId === 'pp_oceanpayment-afterpay_oceanpayment'
  )
}

export function isOceanCardLimitProvider(providerId: string): boolean {
  return (
    providerId === 'pp_oceanpayment_oceanpayment' ||
    providerId === 'pp_oceanpayment-applepay_oceanpayment' ||
    providerId === 'ocean_card' ||
    providerId === 'ocean_applepay'
  )
}

export function isBnplProviderEnabledByFlag(
  providerId: string,
  overrides?: Partial<BnplMethodFlags>
): boolean {
  if (
    providerId === 'pp_oceanpayment-klarna_oceanpayment' ||
    providerId === 'ocean_klarna'
  ) {
    return overrides?.klarna ?? ENABLED_BNPL_METHODS.klarna
  }
  if (
    providerId === 'pp_oceanpayment-afterpay_oceanpayment' ||
    providerId === 'ocean_afterpay'
  ) {
    return overrides?.afterpay ?? ENABLED_BNPL_METHODS.afterpay
  }
  return false
}

/**
 * Resolves display metadata (label, subtitle, badges, BNPL flags, card-cap rule)
 * for any Medusa `pp_*` or custom-payment provider ID.
 */
export function resolvePaymentMethodDisplay(
  providerId: string
): PaymentMethodDisplayMeta {
  switch (providerId) {
    case 'pp_paypal_paypal':
    case 'paypal_ppcp':
      return PAYPAL_DISPLAY
    case 'pp_oceanpayment-applepay_oceanpayment':
    case 'ocean_applepay':
      return APPLE_PAY_DISPLAY
    case 'pp_oceanpayment_oceanpayment':
    case 'ocean_card':
      return CARD_DISPLAY
    case 'pp_oceanpayment-klarna_oceanpayment':
    case 'ocean_klarna':
      return KLARNA_DISPLAY
    case 'pp_oceanpayment-afterpay_oceanpayment':
    case 'ocean_afterpay':
      return AFTERPAY_DISPLAY
    default:
      return {
        providerId,
        defaultLabel: 'Online Payment',
        subtitle: 'Encrypted online payment',
        category: 'other',
        isBnpl: false,
        subjectToOceanCardLimit: false,
        badges: [],
        ctaVerb: 'Continue to Payment',
      }
  }
}
