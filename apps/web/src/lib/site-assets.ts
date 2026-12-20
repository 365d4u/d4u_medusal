export const ALLOWED_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  'img.3654u.top',
  'img.365d4u.com',
])

// Keep direct <img> sources and validated editorial media on the same trusted origins.
const configuredOrigin = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim().replace(/\/+$/, '')
const origin =
  configuredOrigin && [...ALLOWED_MEDIA_HOSTS].some((host) => configuredOrigin === `https://${host}`)
    ? configuredOrigin
    : 'https://img.3654u.top'
const brand = `${origin}/c365/brand`
const ui = `${origin}/c365/site-assets`

export const SITE_BRAND_ASSETS = {
  logoDark: `${brand}/logo-365d4u-dark.png`,
  logoLight: `${brand}/logo-365d4u-light.png`,
  favicon: `${brand}/favicon.ico`,
  appleTouchIcon: `${brand}/apple-touch-icon.png`,
} as const

export const SITE_UI_ASSETS = {
  jewelryPlaceholder: `${ui}/placeholders/jewelry-placeholder.svg`,
  // The marquee and editorial pages have different labels for the same artwork.
  // Number by original file order so both can keep their own mapping.
  settings: {
    '01': `${ui}/settings/setting-01.png`,
    '02': `${ui}/settings/setting-02.png`,
    '03': `${ui}/settings/setting-03.png`,
    '04': `${ui}/settings/setting-04.png`,
    '05': `${ui}/settings/setting-05.png`,
    '06': `${ui}/settings/setting-06.png`,
    '07': `${ui}/settings/setting-07.png`,
    '08': `${ui}/settings/setting-08.png`,
  },
  paymentBadges: {
    paypal: `${ui}/payment-badges/paypal.png`,
    applePay: `${ui}/payment-badges/apple-pay.png`,
    visa: `${ui}/payment-badges/visa.png`,
    mastercard: `${ui}/payment-badges/mastercard.png`,
    maestro: `${ui}/payment-badges/maestro.png`,
    jcb: `${ui}/payment-badges/jcb.png`,
    amex: `${ui}/payment-badges/amex.png`,
    dinersClub: `${ui}/payment-badges/diners-club.png`,
    discover: `${ui}/payment-badges/discover.png`,
    /** Reserved BNPL slot — kept hidden by default until backend Klarna integration is live. */
    klarna: `${ui}/payment-badges/klarna.png`,
    debitCard: `${ui}/payment-badges/debit-card.png`,
    sslSecure: `${ui}/payment-badges/ssl-secure.png`,
    secureCheckout: `${ui}/payment-badges/secure-checkout.png`,
  },
  live: {
    iconWhite: `${ui}/live/live-icon-white.png`,
    posterDesktop: `${ui}/live/live-poster-desktop.png`,
    posterMobile: `${ui}/live/live-poster-mobile.png`,
  },
} as const
