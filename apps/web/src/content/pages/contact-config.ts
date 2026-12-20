export interface ContactChannelDefinition {
  readonly id: 'sms' | 'whatsapp' | 'phone' | 'email' | 'instagram'
  readonly label: string
  readonly shortLabel: string
  readonly displayValue: string
  readonly e164?: string
  readonly href: string
  readonly external?: boolean
  readonly helper: string
}

export interface SmsConsentLinkConfig {
  readonly label: string
  readonly href: '/sms-consent'
  readonly tcpaNotice: string
}

const SUPPORT_EMAIL = 'support@365d4u.com'

/**
 * Authoritative single static source of truth for all 365D4U storefront
 * customer contact channels (iMessage/SMS, WhatsApp, Phone, Email, Instagram,
 * and TCPA SMS Opt-In & Consent disclosures).
 */
export const SITE_CONTACT_CONFIG = {
  imessageSms: {
    id: 'sms',
    label: 'iMessage / SMS',
    shortLabel: 'iMessage / SMS',
    displayValue: '+1 (929) 872-7151',
    e164: '+19298727151',
    href: 'sms:+19298727151',
    external: false,
    helper:
      'Text our concierge via iMessage or SMS for custom quotes, sizing guidance, and order updates.',
  },
  whatsapp: {
    id: 'whatsapp',
    label: 'WhatsApp',
    shortLabel: 'WhatsApp',
    displayValue: '+1 (617) 309-7363',
    e164: '+16173097363',
    href: 'https://wa.me/16173097363',
    external: true,
    helper:
      'Direct WhatsApp messaging for custom quotes, design previews, and production videos.',
  },
  call: {
    id: 'phone',
    label: 'Call Us',
    shortLabel: 'Phone Support',
    displayValue: '+1 (617) 309-7891',
    e164: '+16173097891',
    href: 'tel:+16173097891',
    external: false,
    helper:
      'Call our client service line directly for urgent order assistance.',
  },
  smsConsent: {
    label: 'SMS Opt-In & Consent',
    href: '/sms-consent',
    tcpaNotice:
      'Message & data rates may apply. Reply STOP to opt out, HELP for help.',
  } satisfies SmsConsentLinkConfig,
  email: {
    id: 'email',
    label: 'Email Support',
    shortLabel: 'Email',
    displayValue: SUPPORT_EMAIL,
    href: `mailto:${SUPPORT_EMAIL}`,
    external: false,
    helper:
      'Best for order inquiries, invoices, design files, and warranty requests.',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram Direct',
    shortLabel: 'Instagram',
    displayValue: '@custom365d',
    href: 'https://instagram.com/custom365d',
    external: true,
    helper:
      'Share reference images and browse recent completed custom commissions.',
  },
} as const satisfies {
  readonly imessageSms: ContactChannelDefinition
  readonly whatsapp: ContactChannelDefinition
  readonly call: ContactChannelDefinition
  readonly smsConsent: SmsConsentLinkConfig
  readonly email: ContactChannelDefinition
  readonly instagram: ContactChannelDefinition
}

/**
 * Ordered primary concierge channels displayed inside the global
 * bottom-right floating contact widget.
 */
export const FLOATING_CONTACT_CHANNELS: readonly ContactChannelDefinition[] = [
  SITE_CONTACT_CONFIG.imessageSms,
  SITE_CONTACT_CONFIG.whatsapp,
  SITE_CONTACT_CONFIG.call,
] as const

export const FLOATING_CONTACT_SILENT_PREFIXES = [
  '/checkout',
  '/pay',
  '/payit',
  '/account',
  '/cart',
  '/_not-found',
] as const

export const FLOATING_CONTACT_LISTING_PREFIXES = [
  '/shop',
  '/product-category',
  '/ready-to-ship',
  '/full-custom',
  '/semi-custom',
  '/search',
] as const

export const FLOATING_CONTACT_PRODUCT_PREFIX = '/product' as const

export type FloatingContactLayoutMode = 'hidden' | 'pdp' | 'listing' | 'default'

export function normalizeContactPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (withoutQuery === '/') return '/'
  return withoutQuery.replace(/\/+$/, '') || '/'
}

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return (
    normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
  )
}

/**
 * Controls global visibility of the bottom-right floating contact widget.
 * Strictly hidden on payment, checkout, cart, and private account routes
 * (`/checkout`, `/pay`, `/pay/*`, `/payit/*`, `/account/*`, `/cart`),
 * and shown across all public storefront browsing routes.
 */
export function shouldShowFloatingContact(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeContactPathname(pathname)
  if (!normalized) return false
  return !FLOATING_CONTACT_SILENT_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Returns `true` on catalog listing routes that display the centered bottom
 * `Filter & Sort` floating pill on mobile viewports.
 */
export function isFloatingContactListingPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeContactPathname(pathname)
  if (!normalized) return false
  return FLOATING_CONTACT_LISTING_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Returns `true` on product detail routes (`/product/*`) that display a sticky
 * bottom purchase / custom-quote bar.
 */
export function isFloatingContactProductPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeContactPathname(pathname)
  if (!normalized) return false
  return matchesRoutePrefix(normalized, FLOATING_CONTACT_PRODUCT_PREFIX)
}

/**
 * Resolves positioning mode for the floating contact widget so it cleanly
 * clears PDP sticky bars and mobile listing `Filter & Sort` pills.
 */
export function getFloatingContactLayoutMode(
  pathname: string | null | undefined
): FloatingContactLayoutMode {
  if (!shouldShowFloatingContact(pathname)) return 'hidden'
  if (isFloatingContactProductPath(pathname)) return 'pdp'
  if (isFloatingContactListingPath(pathname)) return 'listing'
  return 'default'
}

/**
 * Dual-source client route guard combining Next.js `usePathname()` and real
 * `window.location.pathname`. Guarantees that static 404 fallback pages served
 * on silent URLs (e.g. `/payit/legacy-token/?q=1`, `/pay/a/b/?test=1`,
 * `/account/missing`) always resolve to `'hidden'`.
 */
export function resolveFloatingContactLayoutMode(
  routerPathname: string | null | undefined,
  browserPathname: string | null | undefined
): FloatingContactLayoutMode {
  const normalizedRouter = normalizeContactPathname(routerPathname)
  const normalizedBrowser = normalizeContactPathname(browserPathname)

  if (!normalizedRouter && !normalizedBrowser) return 'hidden'
  if (normalizedRouter && !shouldShowFloatingContact(normalizedRouter)) {
    return 'hidden'
  }
  if (normalizedBrowser && !shouldShowFloatingContact(normalizedBrowser)) {
    return 'hidden'
  }

  return getFloatingContactLayoutMode(normalizedRouter || normalizedBrowser)
}
