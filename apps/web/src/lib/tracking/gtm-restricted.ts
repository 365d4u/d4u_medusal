import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { isSensitiveTrackingValue } from './attribution.ts'
import { hasSensitiveQueryParams, hasSensitiveReferrer, isSensitivePrivacyRoute } from './clarity.ts'
import {
  getRuntimeTrackingConfig,
  resolveRuntimeChannelState,
} from './runtime-config.ts'
import type { DispatchedWebEvent, WebTrackingAdapter } from './types.ts'

export const GTM_SCRIPT_ORIGIN = 'https://www.googletagmanager.com'

export const GTM_CSP_ALLOWLIST = {
  scriptSrc: ['https://www.googletagmanager.com'],
  connectSrc: ['https://www.googletagmanager.com'],
  imgSrc: ['https://www.googletagmanager.com'],
} as const

const GTM_CONTAINER_ID_PATTERN = /^GTM-[A-Z0-9]{4,20}$/
const GTM_SCRIPT_ATTR = 'data-d4u-gtm'
const GTM_INIT_SYMBOL = Symbol.for('d4u.web.tracking.gtmRestricted.initialized')

/**
 * HARDCODED, NON-OVERRIDABLE SECURITY RED LINE:
 * GTM MUST NEVER load a script OR push to `dataLayer` on payment, checkout,
 * account, auth, password-reset, preview, invoice, payment-card, share-collection,
 * or order-tracking routes — regardless of runtime DB configuration.
 */
const GTM_HARD_BLOCKED_ROUTE_PATTERN =
  /^\/(?:checkout|pay|payit|account|auth|reset-password|preview|invoices|payment-cards|share-collection|track)(?:\/|$)/i

const GTM_BLOCKED_PAGE_TYPES = new Set([
  'checkout',
  'payment_card',
  'payment_card_custom',
  'payment_card_invoice',
  'account',
  'share_collection',
])

const GTM_BLOCKED_EVENTS = new Set([
  'payment_card_viewed',
  'begin_checkout',
  'add_payment_info',
])

export interface GtmBrowserWindow {
  dataLayer?: unknown[]
  d4uGtmContainer?: string
  location?: {
    href?: string
    origin?: string
    pathname?: string
    search?: string
    hash?: string
  }
  [GTM_INIT_SYMBOL]?: Set<string>
}

export interface GtmRestrictedAdapterConfig {
  enabled?: boolean
  containerId?: string
  env?: Record<string, string | undefined>
}

export interface GtmRestrictedRuntimeOverrides {
  getWindow?: () => GtmBrowserWindow | null
  getDocument?: () => Document | null
}

export function isValidGtmContainerId(value: unknown): value is string {
  return typeof value === 'string' && GTM_CONTAINER_ID_PATTERN.test(value.trim())
}

function readStaticGtmEnv(env?: Record<string, string | undefined>): string | undefined {
  if (env) return env.NEXT_PUBLIC_GTM_CONTAINER_ID
  return typeof process !== 'undefined'
    ? process.env.NEXT_PUBLIC_GTM_CONTAINER_ID
    : undefined
}

export function resolveGtmRestrictedConfig(config: GtmRestrictedAdapterConfig = {}): {
  enabled: boolean
  containerId: string
} {
  if (
    config.containerId !== undefined ||
    config.enabled !== undefined ||
    config.env !== undefined
  ) {
    const rawId = (config.containerId ?? readStaticGtmEnv(config.env) ?? '').trim()
    const validId = isValidGtmContainerId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    return { enabled, containerId: validId }
  }

  const runtimeChannel = getRuntimeTrackingConfig()?.channels.gtm_restricted
  const resolved = resolveRuntimeChannelState(
    runtimeChannel,
    'container_id',
    readStaticGtmEnv(),
    isValidGtmContainerId
  )
  return { enabled: resolved.enabled, containerId: resolved.id }
}

/**
 * Permanently blocks sensitive routes (including double-encoded path segments).
 * Fails closed (`true`) on empty or malformed paths.
 */
export function isGtmRestrictedBlockedPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string' || !pathname.trim()) return true
  const rawPath = pathname.split(/[?#]/, 1)[0]?.trim() || ''
  if (!rawPath) return true

  const candidates = new Set<string>([rawPath])
  let current = rawPath
  for (let pass = 0; pass < 2; pass += 1) {
    if (!current.includes('%')) break
    try {
      const next = decodeURIComponent(current)
      candidates.add(next)
      if (next === current) break
      current = next
    } catch {
      return true
    }
  }

  for (const candidate of candidates) {
    const normalized = (candidate.startsWith('/') ? candidate : `/${candidate}`).replace(/\/{2,}/g, '/')
    if (
      GTM_HARD_BLOCKED_ROUTE_PATTERN.test(normalized) ||
      isStorefrontPreviewPath(normalized) ||
      isOrderTrackPath(normalized) ||
      isSensitivePrivacyRoute(normalized)
    ) {
      return true
    }
  }
  return false
}

function isGtmRestrictedBlockedContext(
  event: DispatchedWebEvent,
  win: GtmBrowserWindow,
  doc: Document
): boolean {
  if (GTM_BLOCKED_EVENTS.has(event.event_name)) return true
  const pageType = event.metadata.page_type
  if (
    typeof pageType === 'string' &&
    (GTM_BLOCKED_PAGE_TYPES.has(pageType) || pageType.startsWith('payment_card'))
  ) {
    return true
  }
  const pathname = win.location?.pathname ?? ''
  const search = win.location?.search ?? ''
  const hash = win.location?.hash ?? ''
  if (isGtmRestrictedBlockedPath(pathname)) return true
  if (hasSensitiveQueryParams(search) || hasSensitiveReferrer(doc.referrer)) return true
  if (isSensitiveTrackingValue(hash) || isSensitiveTrackingValue(pathname)) return true
  if (
    typeof event.properties.path === 'string' &&
    isGtmRestrictedBlockedPath(event.properties.path)
  ) {
    return true
  }
  if (
    typeof event.properties.path_group === 'string' &&
    isGtmRestrictedBlockedPath(event.properties.path_group)
  ) {
    return true
  }
  return false
}

function getDefaultWindow(): GtmBrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as GtmBrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function ensureGtmBootstrapped(
  win: GtmBrowserWindow,
  doc: Document,
  containerId: string
): unknown[] | null {
  if (!Array.isArray(win.dataLayer)) {
    win.dataLayer = []
  }
  if (!win[GTM_INIT_SYMBOL]) {
    win[GTM_INIT_SYMBOL] = new Set<string>()
  }
  const initialized = win[GTM_INIT_SYMBOL]!
  if (!initialized.has(containerId)) {
    win.dataLayer.push({
      'gtm.start': Date.now(),
      event: 'gtm.js',
    })

    const selector = `script[${GTM_SCRIPT_ATTR}="${containerId}"]`
    const existing =
      typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null
    if (!existing && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.referrerPolicy = 'no-referrer'
      script.src = `${GTM_SCRIPT_ORIGIN}/gtm.js?id=${encodeURIComponent(containerId)}`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(GTM_SCRIPT_ATTR, containerId)
        script.setAttribute('referrerpolicy', 'no-referrer')
      }
      const mount = doc.head ?? doc.documentElement
      if (mount && typeof mount.appendChild === 'function') {
        mount.appendChild(script)
      }
    }
    win.d4uGtmContainer = containerId
    initialized.add(containerId)
  }
  return win.dataLayer
}

/**
 * Restricted Google Tag Manager adapter.
 * Permanently blocked on payment, checkout, account, auth, preview, invoice,
 * payment-card, share-collection, and order-tracking routes.
 */
export function createGtmRestrictedAdapter(
  config: GtmRestrictedAdapterConfig = {},
  runtime: GtmRestrictedRuntimeOverrides = {}
): WebTrackingAdapter {
  return {
    name: 'gtm_restricted',
    isEnabled: () => resolveGtmRestrictedConfig(config).enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolveGtmRestrictedConfig(config)
        if (!cfg.enabled || !cfg.containerId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        // Hard security red line: NEVER load script or touch dataLayer on blocked routes.
        if (isGtmRestrictedBlockedContext(event, win, doc)) return

        const dataLayer = ensureGtmBootstrapped(win, doc, cfg.containerId)
        if (!dataLayer) return

        dataLayer.push({
          event: `d4u_${event.event_name}`,
          event_id: event.event_id,
          ...(event.metadata.page_type ? { page_type: event.metadata.page_type } : {}),
          ...(event.metadata.product_id ? { product_id: event.metadata.product_id } : {}),
          ...(event.currency && /^[A-Z]{3}$/.test(event.currency)
            ? { currency: event.currency }
            : {}),
          ...(typeof event.value_cents === 'number' &&
          Number.isSafeInteger(event.value_cents) &&
          event.value_cents >= 0
            ? { value: event.value_cents / 100 }
            : {}),
        })
      } catch {
        // Isolate GTM failures from storefront UX.
      }
    },
  }
}

export function resetGtmRestrictedRuntimeForTests(win?: GtmBrowserWindow | null): void {
  const target = win ?? getDefaultWindow()
  if (target) {
    target[GTM_INIT_SYMBOL]?.clear()
    delete target.d4uGtmContainer
  }
}
