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
 * Immutable protected contact constants for legal policies, 10DLC SMS consent
 * disclosures, historical brand notices, payment/checkout recovery, and auth
 * recovery copy. Operational storefront channels are resolved dynamically by
 * `ContactChannelsProvider` and MUST NEVER mutate or override these constants.
 */
export const PROTECTED_CONTACT_CONFIG = Object.freeze({
  imessageSms: Object.freeze({
    id: 'sms' as const,
    label: 'iMessage',
    shortLabel: 'iMessage',
    displayValue: '+1 (929) 872-7151',
    e164: '+19298727151',
    href: 'imessage:+19298727151',
    external: false,
    helper:
      'Message our concierge via iMessage for custom quotes, sizing guidance, and order updates.',
  }),
  whatsapp: Object.freeze({
    id: 'whatsapp' as const,
    label: 'WhatsApp',
    shortLabel: 'WhatsApp',
    displayValue: '+1 (617) 309-7363',
    e164: '+16173097363',
    href: 'https://wa.me/16173097363',
    external: true,
    helper:
      'Direct WhatsApp messaging for custom quotes, design previews, and production videos.',
  }),
  call: Object.freeze({
    id: 'phone' as const,
    label: 'Call Us',
    shortLabel: 'Phone Support',
    displayValue: '+1 (617) 309-7891',
    e164: '+16173097891',
    href: 'tel:+16173097891',
    external: false,
    helper:
      'Call our client service line directly for urgent order assistance.',
  }),
  smsConsent: Object.freeze({
    label: 'SMS Opt-In & Consent',
    href: '/sms-consent' as const,
    tcpaNotice:
      'Message & data rates may apply. Reply STOP to opt out, HELP for help.',
  } satisfies SmsConsentLinkConfig),
  email: Object.freeze({
    id: 'email' as const,
    label: 'Email Support',
    shortLabel: 'Email',
    displayValue: SUPPORT_EMAIL,
    href: `mailto:${SUPPORT_EMAIL}`,
    external: false,
    helper:
      'Best for order inquiries, invoices, design files, and warranty requests.',
  }),
  instagram: Object.freeze({
    id: 'instagram' as const,
    label: 'Instagram Direct',
    shortLabel: 'Instagram',
    displayValue: '@365d4u',
    href: 'https://www.instagram.com/365d4u/',
    external: true,
    helper:
      'Share reference images and browse recent completed custom commissions.',
  }),
}) satisfies {
  readonly imessageSms: ContactChannelDefinition
  readonly whatsapp: ContactChannelDefinition
  readonly call: ContactChannelDefinition
  readonly smsConsent: SmsConsentLinkConfig
  readonly email: ContactChannelDefinition
  readonly instagram: ContactChannelDefinition
}

/**
 * Default static channel definitions & fallback metadata.
 * Protected pages and recovery error messages bind to `PROTECTED_CONTACT_CONFIG`
 * (aliased here for backwards-compatible static imports), whereas operational
 * surfaces derive live values from `ContactChannelsProvider`.
 */
export const SITE_CONTACT_CONFIG = PROTECTED_CONTACT_CONFIG

export const CONTACT_CHANNEL_DEFAULT_HELPERS: Readonly<
  Record<ContactChannelDefinition['id'], string>
> = Object.freeze({
  sms: PROTECTED_CONTACT_CONFIG.imessageSms.helper,
  whatsapp: PROTECTED_CONTACT_CONFIG.whatsapp.helper,
  phone: PROTECTED_CONTACT_CONFIG.call.helper,
  email: PROTECTED_CONTACT_CONFIG.email.helper,
  instagram: PROTECTED_CONTACT_CONFIG.instagram.helper,
})

/**
 * Default ordered primary concierge channels used as the initial deterministic
 * fallback before live `ContactChannelsProvider` state resolves.
 */
export const FLOATING_CONTACT_CHANNELS: readonly ContactChannelDefinition[] = [
  SITE_CONTACT_CONFIG.imessageSms,
  SITE_CONTACT_CONFIG.whatsapp,
  SITE_CONTACT_CONFIG.call,
  SITE_CONTACT_CONFIG.email,
] as const

export const FLOATING_CONTACT_SILENT_PREFIXES = [
  '/checkout',
  '/pay',
  '/payit',
  '/account',
  '/cart',
  '/tracking',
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
