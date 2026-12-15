import type {
  ClarityAdapterConfig,
  DispatchedWebEvent,
  WebTrackingAdapter,
} from './types.ts'

export const CLARITY_SCRIPT_ORIGIN = 'https://www.clarity.ms'

export const CLARITY_CSP_ALLOWLIST = {
  scriptSrc: ['https://www.clarity.ms', 'https://*.clarity.ms'],
  connectSrc: ['https://www.clarity.ms', 'https://*.clarity.ms'],
  imgSrc: ['https://www.clarity.ms', 'https://*.clarity.ms'],
} as const

const CLARITY_PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/
const CLARITY_SCRIPT_ATTR = 'data-d4u-clarity'
const CLARITY_INIT_SYMBOL = Symbol.for('d4u.web.tracking.clarity.initialized')

const SENSITIVE_PRIVACY_ROUTE_PATTERN = /^\/(?:pay|payit|account|checkout)(?:\/|$)/i
const SENSITIVE_PAGE_TYPES = new Set([
  'payment_card',
  'payment_card_custom',
  'payment_card_invoice',
  'account',
  'checkout',
])
const SENSITIVE_EVENT_NAMES = new Set(['payment_card_viewed', 'begin_checkout'])

const SAFE_CLARITY_SLUG_PATTERN = /^[a-z0-9_-]{1,40}$/
const ALLOWED_LEAD_TYPES = new Set([
  'custom_inquiry',
  'contact_channel',
  'newsletter',
  'product_question',
])

export type ClarityFunction = ((...args: unknown[]) => void) & {
  q?: unknown[]
}

interface ClarityBrowserWindow {
  clarity?: ClarityFunction
  location?: {
    pathname?: string
  }
  [CLARITY_INIT_SYMBOL]?: Set<string>
}

export interface ClarityRuntimeOverrides {
  getWindow?: () => ClarityBrowserWindow | null
  getDocument?: () => Document | null
  readEnv?: (env?: Record<string, string | undefined>) => {
    clarityProjectId?: string
    clarityAllowSensitiveRoutes?: string
  }
}

export function isValidClarityProjectId(value: unknown): value is string {
  return typeof value === 'string' && CLARITY_PROJECT_ID_PATTERN.test(value.trim())
}

/**
 * Returns true for sensitive privacy/payment/account routes where Microsoft Clarity
 * MUST NOT load by default and where DOM containers carry `data-clarity-mask="true"`:
 * - `/pay`, `/pay/*`, `/payit/*`
 * - `/account`, `/account/*`
 * - `/checkout`, `/checkout/*`
 */
export function isSensitivePrivacyRoute(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false
  const cleanPath = pathname.split(/[?#]/, 1)[0]?.trim() || ''
  if (!cleanPath) return false
  const normalized = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`
  return SENSITIVE_PRIVACY_ROUTE_PATTERN.test(normalized)
}

export function isClaritySensitiveEvent(
  event: DispatchedWebEvent,
  currentPathname?: string | null
): boolean {
  if (SENSITIVE_EVENT_NAMES.has(event.event_name)) {
    return true
  }
  const pageType = event.metadata.page_type
  if (
    typeof pageType === 'string' &&
    (SENSITIVE_PAGE_TYPES.has(pageType) || pageType.startsWith('payment_card'))
  ) {
    return true
  }
  if (isSensitivePrivacyRoute(currentPathname)) {
    return true
  }
  if (
    typeof event.properties.path === 'string' &&
    isSensitivePrivacyRoute(event.properties.path)
  ) {
    return true
  }
  if (
    typeof event.properties.path_group === 'string' &&
    isSensitivePrivacyRoute(event.properties.path_group)
  ) {
    return true
  }
  return false
}

function sanitizeClaritySlug(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const lower = value.trim().toLowerCase()
  if (!SAFE_CLARITY_SLUG_PATTERN.test(lower)) return undefined
  return lower
}

export interface ClarityCommands {
  tags: Array<[string, string]>
  events: string[]
}

/**
 * Builds strictly non-PII Clarity tags & events for public storefront browsing.
 * Never includes customer email, phone, name, order/cart ID, payment token, or raw search text.
 */
export function buildClarityCommands(event: DispatchedWebEvent): ClarityCommands | null {
  const tags: Array<[string, string]> = []
  const events: string[] = []

  switch (event.event_name) {
    case 'page_view': {
      const pageType = sanitizeClaritySlug(event.metadata.page_type)
      if (pageType) {
        tags.push(['page_type', pageType])
      }
      return tags.length > 0 ? { tags, events } : null
    }

    case 'view_item': {
      const pricingMode =
        event.properties.is_custom === true ? 'custom_quote' : 'standard'
      const pageType =
        sanitizeClaritySlug(event.metadata.page_type) ??
        (pricingMode === 'custom_quote' ? 'pdp_custom' : 'pdp_standard')
      tags.push(['page_type', pageType])
      tags.push(['pricing_mode', pricingMode])
      events.push('view_item')
      return { tags, events }
    }

    case 'add_to_cart': {
      tags.push(['cart_activity', 'added_to_cart'])
      events.push('add_to_cart')
      return { tags, events }
    }

    case 'add_to_wishlist': {
      if (typeof event.properties.is_custom === 'boolean') {
        tags.push([
          'pricing_mode',
          event.properties.is_custom ? 'custom_quote' : 'standard',
        ])
      }
      tags.push(['wishlist_activity', 'saved'])
      events.push('add_to_wishlist')
      return { tags, events }
    }

    case 'lead': {
      const leadType = sanitizeClaritySlug(event.properties.lead_type)
      if (leadType && ALLOWED_LEAD_TYPES.has(leadType)) {
        tags.push(['lead_type', leadType])
      }
      events.push('lead')
      return { tags, events }
    }

    case 'search': {
      // Never forward raw search_term text to Clarity to eliminate accidental PII capture.
      tags.push(['used_search', 'true'])
      events.push('search')
      return { tags, events }
    }

    default:
      return null
  }
}

function getDefaultWindow(): ClarityBrowserWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as ClarityBrowserWindow)
    : null
}

function getDefaultDocument(): Document | null {
  return typeof document !== 'undefined' ? document : null
}

function getInitializedSet(win: ClarityBrowserWindow): Set<string> {
  if (!win[CLARITY_INIT_SYMBOL]) {
    win[CLARITY_INIT_SYMBOL] = new Set<string>()
  }
  return win[CLARITY_INIT_SYMBOL]!
}

function readStaticClarityEnv(env?: Record<string, string | undefined>): {
  clarityProjectId?: string
  clarityAllowSensitiveRoutes?: string
} {
  if (env) {
    return {
      clarityProjectId: env.NEXT_PUBLIC_CLARITY_PROJECT_ID,
      clarityAllowSensitiveRoutes: env.NEXT_PUBLIC_CLARITY_ALLOW_SENSITIVE_ROUTES,
    }
  }
  return {
    clarityProjectId:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID
        : undefined,
    clarityAllowSensitiveRoutes:
      typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_CLARITY_ALLOW_SENSITIVE_ROUTES
        : undefined,
  }
}

function ensureClarityBootstrapped(
  win: ClarityBrowserWindow,
  doc: Document,
  projectId: string
): ClarityFunction | null {
  if (typeof win.clarity !== 'function') {
    const stub: ClarityFunction = function clarityStub() {
      // Official Microsoft Clarity queue stub contract.
      // eslint-disable-next-line prefer-rest-params
      ;(stub.q = stub.q || []).push(arguments)
    }
    win.clarity = stub
  }

  const initialized = getInitializedSet(win)
  if (!initialized.has(projectId)) {
    const scriptSelector = `script[${CLARITY_SCRIPT_ATTR}="${projectId}"]`
    const existingScript =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(scriptSelector)
        : null

    if (!existingScript && typeof doc.createElement === 'function') {
      const script = doc.createElement('script')
      script.async = true
      script.src = `${CLARITY_SCRIPT_ORIGIN}/tag/${encodeURIComponent(projectId)}`
      if (typeof script.setAttribute === 'function') {
        script.setAttribute(CLARITY_SCRIPT_ATTR, projectId)
      }
      const mountTarget = doc.head ?? doc.documentElement
      if (mountTarget && typeof mountTarget.appendChild === 'function') {
        mountTarget.appendChild(script)
      }
    }
    initialized.add(projectId)
  }

  return win.clarity
}

export function resetClarityRuntimeForTests(win?: ClarityBrowserWindow | null): void {
  const target = win ?? getDefaultWindow()
  if (target && target[CLARITY_INIT_SYMBOL]) {
    target[CLARITY_INIT_SYMBOL]!.clear()
  }
}

/**
 * Direct Microsoft Clarity heatmap & session replay adapter (zero Zernio dependency).
 *
 * Privacy & safety guardrails:
 * - Strictly DISABLED by default when `NEXT_PUBLIC_CLARITY_PROJECT_ID` is empty:
 *   0 `<script>` injections, 0 `window.clarity` calls, 0 external network requests.
 * - Excludes sensitive routes (`/pay`, `/pay/*`, `/payit/*`, `/account`, `/account/*`,
 *   `/checkout`, `/checkout/*`) by default: direct landings perform 0 script injection,
 *   and SPA navigations into sensitive routes stop sending custom events while DOM
 *   containers carry `data-clarity-mask="true"`.
 * - Never calls `clarity('identify', ...)` and never passes email, phone, name,
 *   order ID, card token, or free-text search terms to Clarity.
 */
export function createClarityAdapter(
  config: ClarityAdapterConfig = {},
  runtime: ClarityRuntimeOverrides = {}
): WebTrackingAdapter {
  const resolveConfig = () => {
    const envSnap = (runtime.readEnv ?? readStaticClarityEnv)(config.env)
    const rawId = (config.projectId ?? envSnap.clarityProjectId ?? '').trim()
    const validId = isValidClarityProjectId(rawId) ? rawId : ''
    const enabled = config.enabled === false ? false : Boolean(validId)
    const allowSensitiveRoutes =
      config.allowSensitiveRoutes ??
      envSnap.clarityAllowSensitiveRoutes?.trim().toLowerCase() === 'true'
    return {
      enabled,
      projectId: validId,
      allowSensitiveRoutes,
    }
  }

  return {
    name: 'clarity',
    isEnabled: () => resolveConfig().enabled,
    track(event: DispatchedWebEvent): void {
      try {
        const cfg = resolveConfig()
        if (!cfg.enabled || !cfg.projectId) return

        const win = (runtime.getWindow ?? getDefaultWindow)()
        const doc = (runtime.getDocument ?? getDefaultDocument)()
        if (!win || !doc) return

        const currentPath = win.location?.pathname ?? '/'
        const isSensitive = isClaritySensitiveEvent(event, currentPath)
        if (isSensitive && !cfg.allowSensitiveRoutes) {
          return
        }

        // Even if `allowSensitiveRoutes` is explicitly enabled, never emit sensitive events
        // (`payment_card_viewed`, `begin_checkout`) or PII to Clarity.
        if (SENSITIVE_EVENT_NAMES.has(event.event_name)) {
          return
        }

        const clarity = ensureClarityBootstrapped(win, doc, cfg.projectId)
        if (!clarity) return

        const commands = buildClarityCommands(event)
        if (!commands) return

        for (const [key, value] of commands.tags) {
          clarity('set', key, value)
        }
        for (const eventName of commands.events) {
          clarity('event', eventName)
        }
      } catch {
        // Strictly isolate Clarity runtime failures from shopper UX.
      }
    },
  }
}
