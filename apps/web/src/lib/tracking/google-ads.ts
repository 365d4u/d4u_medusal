import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { isSensitiveTrackingValue } from './attribution.ts'
import { hasSensitiveQueryParams, hasSensitiveReferrer, isSensitivePrivacyRoute } from './clarity.ts'
import { GA4_SCRIPT_ORIGIN, type GtagFunction } from './ga4.ts'
import {
  getRuntimeTrackingConfig,
  resolveRuntimeChannelState,
} from './runtime-config.ts'
import {
  purchaseSignals,
  type DispatchedWebEvent,
  type WebTrackingAdapter,
} from './types.ts'

export const GOOGLE_ADS_CSP_ALLOWLIST = {
  scriptSrc: ['https://www.googletagmanager.com', 'https://www.googleadservices.com'],
  connectSrc: [
    'https://www.googleadservices.com',
    'https://googleads.g.doubleclick.net',
    'https://www.googletagmanager.com',
  ],
  imgSrc: [
    'https://www.googleadservices.com',
    'https://googleads.g.doubleclick.net',
  ],
} as const

const GOOGLE_ADS_ID_PATTERN = /^AW-\d{4,20}$/
const GOOGLE_ADS_LABEL_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/
const GOOGLE_ADS_SCRIPT_ATTR = 'data-d4u-gads'
const GOOGLE_ADS_INIT_SYMBOL = Symbol.for('d4u.web.tracking.googleAds.initialized')

export type GoogleAdsLabelKey = 'purchase' | 'lead' | 'begin_checkout' | 'add_to_cart' | 'sign_up'

export interface GoogleAdsBrowserWindow {
  dataLayer?: unknown[]
  gtag?: GtagFunction
  location?: {
    href?: string
    origin?: string
    pathname?: string
    search?: string
    hash?: string
  }
  localStorage?: Storage
  sessionStorage?: Storage
  [GOOGLE_ADS_INIT_SYMBOL]?: Set<string>
}

export interface GoogleAdsAdapterConfig {
  enabled?: boolean
  conversionId?: string
  enhancedConversionsEnabled?: boolean
  labels?: Partial<Record<GoogleAdsLabelKey, string>>
  env?: Record<string, string | undefined>
}

export interface GoogleAdsRuntimeOverrides {
  getWindow?: () => GoogleAdsBrowserWindow | null
  getDocument?: () => Document | null
}

export interface GoogleAdsMappedConversion {
  send_to: string
  event_id: string
  transaction_id: string
  currency?: string
  value?: number
}

export function isValidGoogleAdsConversionId(value: unknown): value is string {
  return typeof value === 'string' && GOOGLE_ADS_ID_PATTERN.test(value.trim())
}

function sanitizeLabels(
  raw: Partial<Record<GoogleAdsLabelKey, string>> | undefined
): Partial<Record<GoogleAdsLabelKey, string>> {
  if (!raw) return {}
  const out: Partial<Record<GoogleAdsLabelKey, string>> = {}
  for (const key of ['purchase', 'lead', 'begin_checkout', 'add_to_cart', 'sign_up'] as const) {
    const val = raw[key]
    if (typeof val === 'string' && GOOGLE_ADS_LABEL_PATTERN.test(val.trim())) {
      out[key] = val.trim()
    }
  }
  return out
}

function readStaticGoogleAdsEnv(env?: Record<string, string | undefined>): string | undefined {
  if (env) return env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID
  return typeof process !== 'undefined'
    ? process.env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID
    : undefined
}

export function resolveGoogleAdsConfig(config: GoogleAdsAdapterConfig = {}): {
  enabled: boolean
  conversionId: string
  enhancedConversionsEnabled: boolean
  labels: Partial<Record<GoogleAdsLabelKey, string>>
} {
  if (
    config.conversionId !== undefined ||
    config.enabled !== undefined ||
    config.env !== undefined ||
    config.labels !== undefined ||
    config.enhancedConversionsEnabled !== undefined
  ) {
    const rawId = (config.conversionId ?? readStaticGoogleAdsEnv(config.env) ?? '').trim()
    const validId = isValidGoogleAdsConversionId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    return {
      enabled,
      conversionId: validId,
      enhancedConversionsEnabled: Boolean(config.enhancedConversionsEnabled),
      labels: sanitizeLabels(config.labels),
    }
  }

  const runtimeChannel = getRuntimeTrackingConfig()?.channels.google_ads
  const resolved = resolveRuntimeChannelState(
    runtimeChannel,
    'conversion_id',
    readStaticGoogleAdsEnv(),
    isValidGoogleAdsConversionId
  )
  return {
    enabled: resolved.enabled,
    conversionId: resolved.id,
    enhancedConversionsEnabled: Boolean(runtimeChannel?.enhanced_conversions_enabled),
    labels: sanitizeLabels(runtimeChannel?.labels),
  }
}

export function isGoogleAdsBlockedRoute(
  pathname: string | null | undefined,
  options: { allowCheckout?: boolean; allowCheckoutSuccess?: boolean } = {}
): boolean {
  if (typeof pathname !== 'string' || !pathname.trim()) return true
  const clean = pathname.split(/[?#]/, 1)[0]?.trim() || '/'
  if (isStorefrontPreviewPath(clean) || isOrderTrackPath(clean)) return true
  if (/^\/(?:pay|payit|checkout\/(?:callback|return)|reset-password|auth|account|invoices|payment-cards|share-collection)(?:\/|$)/i.test(clean)) {
    return true
  }
  if (options.allowCheckoutSuccess && /^\/checkout\/success\/?$/i.test(clean)) {
    return false
  }
  if (options.allowCheckout && /^\/checkout\/?$/i.test(clean)) {
    return false
  }
  return isSensitivePrivacyRoute(clean)
}

function isGoogleAdsSafeContext(
  win: GoogleAdsBrowserWindow,
  doc: Document,
  options: { allowCheckout?: boolean; allowCheckoutSuccess?: boolean } = {}
): boolean {
  const pathname = win.location?.pathname ?? '/'
  const search = win.location?.search ?? ''
  const hash = win.location?.hash ?? ''
  if (isGoogleAdsBlockedRoute(pathname, options)) return false
  if (hasSensitiveQueryParams(search) || hasSensitiveReferrer(doc.referrer)) return false
  if (isSensitiveTrackingValue(hash)) return false
  if (isSensitiveTrackingValue(pathname) && !pathname.startsWith('/checkout')) return false
  return true
}

export function mapWebEventToGoogleAds(
  event: Pick<
    DispatchedWebEvent,
    'event_id' | 'event_name' | 'currency' | 'value_cents' | 'metadata'
  > | {
    event_id: string
    event_name: 'complete_registration'
    currency?: string
    value_cents?: number
    metadata?: DispatchedWebEvent['metadata']
  },
  resolved: {
    conversionId: string
    labels: Partial<Record<GoogleAdsLabelKey, string>>
  }
): GoogleAdsMappedConversion | null {
  if (!isValidGoogleAdsConversionId(resolved.conversionId)) return null

  let labelKey: GoogleAdsLabelKey | null = null
  let includeValue = false

  switch (event.event_name) {
    case 'add_to_cart':
      labelKey = 'add_to_cart'
      includeValue = true
      break
    case 'begin_checkout':
      labelKey = 'begin_checkout'
      includeValue = true
      break
    case 'lead':
    case 'contact': {
      const leadType = event.metadata?.lead_type
      if (leadType === 'newsletter' || leadType === 'contact_channel') return null
      labelKey = 'lead'
      break
    }
    case 'complete_registration':
      labelKey = 'sign_up'
      break
    default:
      return null
  }

  const label = resolved.labels[labelKey]
  if (!label) return null

  const currency =
    includeValue && typeof event.currency === 'string' && /^[A-Z]{3}$/.test(event.currency)
      ? event.currency
      : undefined
  const value =
    includeValue &&
    typeof event.value_cents === 'number' &&
    Number.isSafeInteger(event.value_cents) &&
    event.value_cents >= 0
      ? event.value_cents / 100
      : undefined

  return {
    send_to: `${resolved.conversionId}/${label}`,
    event_id: event.event_id,
    transaction_id: event.event_id,
    ...(currency ? { currency } : {}),
    ...(value !== undefined ? { value } : {}),
  }
}

function getDefaultWindow(): GoogleAdsBrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as GoogleAdsBrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function ensureGoogleAdsBootstrapped(
  win: GoogleAdsBrowserWindow,
  doc: Document,
  conversionId: string,
  enhancedConversionsEnabled: boolean
): GtagFunction | null {
  const hasExistingGtag = typeof win.gtag === 'function'
  if (!Array.isArray(win.dataLayer)) {
    win.dataLayer = []
  }
  if (typeof win.gtag !== 'function') {
    const dataLayer = win.dataLayer
    win.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      dataLayer.push(arguments)
    }
  }

  if (!win[GOOGLE_ADS_INIT_SYMBOL]) {
    win[GOOGLE_ADS_INIT_SYMBOL] = new Set<string>()
  }
  const initialized = win[GOOGLE_ADS_INIT_SYMBOL]!
  if (!initialized.has(conversionId)) {
    // Reuse shared gtag.js if GA4 (or an earlier Google Ads init) already loaded it.
    const existingGtagScript =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(`script[src^="${GA4_SCRIPT_ORIGIN}/gtag/js"]`)
        : null
    const existingAdsScript =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(`script[${GOOGLE_ADS_SCRIPT_ATTR}="${conversionId}"]`)
        : null

    if (!hasExistingGtag && !existingGtagScript && !existingAdsScript && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = `${GA4_SCRIPT_ORIGIN}/gtag/js?id=${encodeURIComponent(conversionId)}`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(GOOGLE_ADS_SCRIPT_ATTR, conversionId)
        script.setAttribute('referrerpolicy', 'no-referrer')
      }
      const mount = doc.head ?? doc.documentElement
      if (mount && typeof mount.appendChild === 'function') {
        mount.appendChild(script)
      }
      win.gtag('js', new Date())
    }

    win.gtag('config', conversionId, {
      allow_enhanced_conversions: enhancedConversionsEnabled,
    })
    initialized.add(conversionId)
  }

  return win.gtag
}

export function createGoogleAdsTagAdapter(
  config: GoogleAdsAdapterConfig = {},
  runtime: GoogleAdsRuntimeOverrides = {}
): WebTrackingAdapter {
  return {
    name: 'google_ads',
    isEnabled: () => resolveGoogleAdsConfig(config).enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolveGoogleAdsConfig(config)
        if (!cfg.enabled || !cfg.conversionId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        if (event.metadata.page_type?.startsWith('payment_card')) return
        const allowCheckout = event.event_name === 'begin_checkout'
        if (!isGoogleAdsSafeContext(win, doc, { allowCheckout })) return

        if (event.event_name === 'page_view') {
          if (
            typeof event.properties.path === 'string' &&
            isGoogleAdsBlockedRoute(event.properties.path)
          ) {
            return
          }
          // Bootstrap conversion linker on public page views so gclid/gbraid/wbraid persist.
          ensureGoogleAdsBootstrapped(
            win,
            doc,
            cfg.conversionId,
            cfg.enhancedConversionsEnabled
          )
          return
        }

        const mapped = mapWebEventToGoogleAds(event, cfg)
        if (!mapped) return

        const gtag = ensureGoogleAdsBootstrapped(
          win,
          doc,
          cfg.conversionId,
          cfg.enhancedConversionsEnabled
        )
        if (!gtag) return
        gtag('event', 'conversion', mapped)
      } catch {
        // Strictly isolate Google Ads failures from storefront UX.
      }
    },
  }
}

const submittedGoogleAdsPurchases = new Set<string>()

function hasPersistedGoogleAdsPurchase(win: GoogleAdsBrowserWindow, key: string): boolean {
  try {
    if (win.localStorage?.getItem(key)) return true
  } catch { /* ignore */ }
  try {
    if (win.sessionStorage?.getItem(key)) return true
  } catch { /* ignore */ }
  return false
}

function persistGoogleAdsPurchase(win: GoogleAdsBrowserWindow, key: string): void {
  try {
    win.localStorage?.setItem(key, '1')
    return
  } catch { /* fallback */ }
  try {
    win.sessionStorage?.setItem(key, '1')
  } catch { /* ignore */ }
}

export function trackGoogleAdsConfirmedPurchases(
  raw: unknown,
  isolated = false,
  config: GoogleAdsAdapterConfig = {},
  runtime: GoogleAdsRuntimeOverrides = {}
): void {
  try {
    if (isolated) return
    const cfg = resolveGoogleAdsConfig(config)
    const purchaseLabel = cfg.labels.purchase
    if (!cfg.enabled || !cfg.conversionId || !purchaseLabel) return

    const win = (runtime.getWindow ?? getDefaultWindow)()
    const doc = (runtime.getDocument ?? getDefaultDocument)()
    if (!win || !doc) return
    if (!isGoogleAdsSafeContext(win, doc, { allowCheckoutSuccess: true })) return

    const signals = purchaseSignals(raw)
    if (signals.length === 0) return

    const gtag = ensureGoogleAdsBootstrapped(
      win,
      doc,
      cfg.conversionId,
      cfg.enhancedConversionsEnabled
    )
    if (!gtag) return

    for (const signal of signals) {
      const key = 'd4u.gads.purchase.' + signal.event_id
      if (
        submittedGoogleAdsPurchases.has(key) ||
        hasPersistedGoogleAdsPurchase(win, key)
      ) {
        submittedGoogleAdsPurchases.add(key)
        continue
      }
      gtag('event', 'conversion', {
        send_to: `${cfg.conversionId}/${purchaseLabel}`,
        value: signal.value_cents / 100,
        currency: signal.currency,
        transaction_id: signal.event_id,
        event_id: signal.event_id,
      })
      submittedGoogleAdsPurchases.add(key)
      persistGoogleAdsPurchase(win, key)
    }
  } catch {
    // Receipt rendering never depends on tracking.
  }
}

export function resetGoogleAdsRuntimeForTests(win?: GoogleAdsBrowserWindow | null): void {
  submittedGoogleAdsPurchases.clear()
  const target = win ?? getDefaultWindow()
  if (target) {
    target[GOOGLE_ADS_INIT_SYMBOL]?.clear()
  }
}
