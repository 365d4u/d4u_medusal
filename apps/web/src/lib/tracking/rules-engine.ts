import {
  TRACKING_AD_KEYS,
  isTrackingPublicPath,
  parsePublishedTrackingRules,
  trackingRuleContext,
  trackingRuleMismatch,
  trackingRuleParams,
  type PublishedTrackingRule,
  type TrackingRuleQuery,
} from '../../../../../packages/contracts/src/tracking-rules.ts'
import type { StoreTrackingRuleEventRequest } from '../../../../../packages/contracts/src/tracking.ts'
import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { getAttributionSnapshot } from './attribution.ts'
import { dispatchGa4RuleEvent } from './ga4.ts'
import { dispatchMetaRuleEvent } from './meta-pixel.ts'
import { dispatchPinterestRuleEvent } from './pinterest.ts'
import type { StoreAttributionSnapshot } from './types.ts'

export const TRACKING_RULES_PAGES_SESSION_KEY = 'd4u_tr_pages_v1'
export const TRACKING_RULES_PRODUCTS_SESSION_KEY = 'd4u_tr_products_v1'
export const TRACKING_RULES_SESSION_FIRED_KEY = 'd4u_tr_sess_fired_v1'
export const TRACKING_RULES_DEDUPE_KEY = 'd4u_tr_dedupe_v1'
const MAX_SESSION_DEPTH_ENTRIES = 50
const MAX_DEDUPE_ENTRIES = 200

export interface TrackingRuleDispatchRecord {
  ruleId: string
  eventName: string
  eventId: string
  targets: readonly string[]
  params: Record<string, string | number | boolean>
  pageUrl: string
  query: TrackingRuleQuery
  firstPartyPayload?: StoreTrackingRuleEventRequest
}

export interface TrackingRuleEmitters {
  ga4?: (input: {
    eventName: string
    eventId: string
    ruleId: string
    params: Record<string, string | number | boolean>
    value?: number
    currency?: string
  }) => void
  meta?: (input: {
    eventName: string
    customEvent?: boolean
    eventId: string
    params: Record<string, string | number | boolean>
    value?: number
    currency?: string
  }) => void
  pinterest?: (input: {
    eventName: string
    eventId: string
    params: Record<string, string | number | boolean>
    value?: number
    currency?: string
  }) => void
  firstParty?: (payload: StoreTrackingRuleEventRequest) => void
}

export interface TrackingRulesEngineOptions {
  rules: readonly PublishedTrackingRule[] | unknown
  url?: string
  origin?: string
  fallbackQuery?: TrackingRuleQuery
  isReload?: boolean
  isRedirect?: boolean
  pageFiredIds?: Set<string>
  eventsEndpoint?: string
  emitters?: TrackingRuleEmitters
  fetchImpl?: typeof fetch
  window?: Window
  document?: Document
  sessionStorage?: Storage | null
  now?: () => number
  setTimeout?: typeof globalThis.setTimeout
  clearTimeout?: typeof globalThis.clearTimeout
  IntersectionObserver?: typeof IntersectionObserver
  MutationObserver?: typeof MutationObserver
  onEmit?: (record: TrackingRuleDispatchRecord) => void
}

export interface TrackingRulesEngineHandle {
  active: boolean
  path: string | null
  matchedRuleIds: string[]
  destroy(): void
}

interface MemorySessionFallback {
  pages: string[]
  products: string[]
  sessionFired: Record<string, number>
  dedupe: Record<string, number>
}

const MEMORY_SESSION_SYMBOL = Symbol.for('d4u.web.tracking.rules.memorySession')

function getMemorySession(): MemorySessionFallback {
  const g = globalThis as Record<symbol, MemorySessionFallback | undefined>
  if (!g[MEMORY_SESSION_SYMBOL]) {
    g[MEMORY_SESSION_SYMBOL] = {
      pages: [],
      products: [],
      sessionFired: {},
      dedupe: {},
    }
  }
  return g[MEMORY_SESSION_SYMBOL]!
}

export function resetTrackingRulesEngineMemoryForTests(): void {
  const g = globalThis as Record<symbol, MemorySessionFallback | undefined>
  g[MEMORY_SESSION_SYMBOL] = {
    pages: [],
    products: [],
    sessionFired: {},
    dedupe: {},
  }
}

export function canonicalizeRulePublicPath(path: string): string {
  if (!path || path === '/') return '/'
  const trimmed = path.replace(/\/+$/, '')
  return (trimmed || '/').toLowerCase()
}

export function extractRuleProductHandle(path: string): string | null {
  const match = /^\/products?\/([^/]+)\/?$/i.exec(path)
  return match?.[1] ? match[1].toLowerCase() : null
}

export function extractSafeAttributionFallbackQuery(
  snapshot?: StoreAttributionSnapshot | null
): TrackingRuleQuery {
  const out: TrackingRuleQuery = {}
  if (!snapshot) return out
  const touches = [snapshot.last_touch, snapshot.first_touch]
  for (const key of TRACKING_AD_KEYS) {
    for (const touch of touches) {
      const val = touch?.[key as keyof typeof touch]
      if (typeof val === 'string' && val.trim()) {
        out[key] = val.trim()
        break
      }
    }
    if (!out[key]) {
      const topLevel = snapshot[key as keyof StoreAttributionSnapshot]
      if (typeof topLevel === 'string' && topLevel.trim()) {
        out[key] = topLevel.trim()
      }
    }
  }
  return out
}

export function buildCleanRulePageUrl(
  rawUrl: string,
  origin: string,
  resolvedPath: string
): string {
  const base = `${origin.replace(/\/+$/, '')}${resolvedPath}`
  try {
    const parsedRaw = new URL(rawUrl, origin)
    const clean = new URL(base)
    for (const key of TRACKING_AD_KEYS) {
      if (parsedRaw.searchParams.getAll(key).length !== 1) continue
      const val = parsedRaw.searchParams.get(key)
      if (val) clean.searchParams.set(key, val)
    }
    return clean.href
  } catch {
    return base
  }
}

export function generateRuleEventId(ruleId: string, nowMs: number): string {
  const safeRule = ruleId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'rule'
  const ts = Math.max(0, Math.floor(nowMs)).toString(36)
  let rand = ''
  try {
    const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const bytes = new Uint8Array(6)
      cryptoObj.getRandomValues(bytes)
      rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    // Fallback below
  }
  if (!rand) {
    rand = Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0')
  }
  // Underscore separators guarantee no 13-19 contiguous digit sequences (Luhn safe)
  // and prefix `rule_` never collides with reserved server prefixes.
  return `rule_${safeRule}_${ts}_${rand}`
}

function readJsonArray(storage: Storage | null, key: string, fallback: string[]): string[] {
  if (!storage) return [...fallback]
  try {
    const raw = storage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string').slice(-MAX_SESSION_DEPTH_ENTRIES)
  } catch {
    return [...fallback]
  }
}

function writeJsonArray(
  storage: Storage | null,
  key: string,
  values: string[],
  assignFallback: (next: string[]) => void
): void {
  const bounded = values.slice(-MAX_SESSION_DEPTH_ENTRIES)
  assignFallback(bounded)
  if (!storage) return
  try {
    storage.setItem(key, JSON.stringify(bounded))
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

function readNumberMap(
  storage: Storage | null,
  key: string,
  fallback: Record<string, number>
): Record<string, number> {
  if (!storage) return { ...fallback }
  try {
    const raw = storage.getItem(key)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    }
    return out
  } catch {
    return { ...fallback }
  }
}

function writeNumberMap(
  storage: Storage | null,
  key: string,
  values: Record<string, number>,
  assignFallback: (next: Record<string, number>) => void
): void {
  const entries = Object.entries(values)
  const bounded =
    entries.length <= MAX_DEDUPE_ENTRIES
      ? values
      : Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_DEDUPE_ENTRIES))
  assignFallback(bounded)
  if (!storage) return
  try {
    storage.setItem(key, JSON.stringify(bounded))
  } catch {
    // Ignore storage quota/private-mode errors
  }
}

function detectReloadNavigation(win: Window | undefined): boolean {
  try {
    const entries = win?.performance?.getEntriesByType?.('navigation') as
      | Array<{ type?: string }>
      | undefined
    return entries?.[0]?.type === 'reload'
  } catch {
    return false
  }
}

function defaultFirstPartySender(
  endpoint: string,
  fetchImpl: typeof fetch
): (payload: StoreTrackingRuleEventRequest) => void {
  return (payload) => {
    try {
      void fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {
        // Never block UX on telemetry transport failure
      })
    } catch {
      // Never block UX
    }
  }
}

function defaultRuleEmitters(
  endpoint: string,
  fetchImpl: typeof fetch
): Required<TrackingRuleEmitters> {
  return {
    ga4: (input) => {
      dispatchGa4RuleEvent(input)
    },
    meta: (input) => {
      dispatchMetaRuleEvent(input)
    },
    pinterest: (input) => {
      dispatchPinterestRuleEvent(input)
    },
    firstParty: defaultFirstPartySender(endpoint, fetchImpl),
  }
}

function resolveEventTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') return null
  if ('closest' in target && typeof (target as Element).closest === 'function') {
    return target as Element
  }
  if ('parentElement' in target) {
    const parent = (target as Node).parentElement
    if (parent && typeof parent.closest === 'function') return parent
  }
  return null
}

function isVideoElement(el: Element): el is HTMLVideoElement {
  return typeof el.tagName === 'string' && el.tagName.toUpperCase() === 'VIDEO'
}

export function mountTrackingRulesEngine(
  options: TrackingRulesEngineOptions
): TrackingRulesEngineHandle {
  const noopHandle: TrackingRulesEngineHandle = {
    active: false,
    path: null,
    matchedRuleIds: [],
    destroy() {},
  }

  try {
    const win = options.window ?? (typeof window !== 'undefined' ? window : undefined)
    const doc = options.document ?? (typeof document !== 'undefined' ? document : undefined)
    if (!win || !doc) return noopHandle

    const origin =
      options.origin ??
      (win.location?.origin && win.location.origin !== 'null'
        ? win.location.origin
        : 'https://www.365d4u.com')
    const rawUrl = options.url ?? win.location?.href ?? win.location?.pathname ?? '/'

    let parsedRaw: URL
    try {
      parsedRaw = new URL(rawUrl, origin)
    } catch {
      return noopHandle
    }

    // Hard privacy gate: immediately abort before reading storage or binding any listener
    // on preview paths, order track paths, or any path in TRACKING_RESTRICTED_PATHS
    // (including /checkout, /pay, /payit, /account, /auth, /reset-password, /preview,
    // /invoices, /payment-cards, /share-collection, /track, /sms-consent).
    if (
      isStorefrontPreviewPath(parsedRaw.pathname) ||
      isOrderTrackPath(parsedRaw.pathname) ||
      parsedRaw.searchParams.get('preview') === '1' ||
      parsedRaw.searchParams.get('__no_track') === '1'
    ) {
      return noopHandle
    }

    const rawFallback =
      options.fallbackQuery ??
      (() => {
        try {
          return extractSafeAttributionFallbackQuery(getAttributionSnapshot())
        } catch {
          return {}
        }
      })()

    const safeFallback: TrackingRuleQuery = {}
    for (const key of TRACKING_AD_KEYS) {
      // Never override or conflict with keys already present in the current URL.
      if (parsedRaw.searchParams.has(key)) continue
      const val = rawFallback[key]
      if (typeof val === 'string' && val.trim()) {
        safeFallback[key] = val.trim()
      }
    }

    let context: ReturnType<typeof trackingRuleContext>
    try {
      context = trackingRuleContext(rawUrl, safeFallback)
    } catch {
      return noopHandle
    }

    if (!isTrackingPublicPath(context.path)) {
      return noopHandle
    }

    const allRules = parsePublishedTrackingRules(options.rules)
    const storage =
      options.sessionStorage !== undefined
        ? options.sessionStorage
        : (() => {
            try {
              return win.sessionStorage ?? null
            } catch {
              return null
            }
          })()

    const memory = getMemorySession()
    const canonicalPath = canonicalizeRulePublicPath(context.path)
    const isReload = options.isReload ?? detectReloadNavigation(win)
    const isRedirect = options.isRedirect === true

    // Record distinct canonical public pages for `page_depth` rules (excluding reload,
    // automatic redirects, and query/hash-only changes).
    let visitedPages = readJsonArray(storage, TRACKING_RULES_PAGES_SESSION_KEY, memory.pages)
    if (allRules.some((r) => r.trigger.type === 'page_depth')) {
      if (isReload) {
        if (visitedPages.length === 0) {
          visitedPages = [canonicalPath]
          writeJsonArray(storage, TRACKING_RULES_PAGES_SESSION_KEY, visitedPages, (next) => {
            memory.pages = next
          })
        }
      } else if (isRedirect) {
        const withoutCurrent = visitedPages.filter((p) => p !== canonicalPath)
        if (withoutCurrent.length > 0) {
          withoutCurrent[withoutCurrent.length - 1] = canonicalPath
        } else {
          withoutCurrent.push(canonicalPath)
        }
        visitedPages = withoutCurrent
        writeJsonArray(storage, TRACKING_RULES_PAGES_SESSION_KEY, visitedPages, (next) => {
          memory.pages = next
        })
      } else if (!visitedPages.includes(canonicalPath)) {
        visitedPages = [...visitedPages, canonicalPath]
        writeJsonArray(storage, TRACKING_RULES_PAGES_SESSION_KEY, visitedPages, (next) => {
          memory.pages = next
        })
      }
    }

    // Record distinct canonical product handles for `product_depth` rules.
    let visitedProducts = readJsonArray(
      storage,
      TRACKING_RULES_PRODUCTS_SESSION_KEY,
      memory.products
    )
    const productHandle = extractRuleProductHandle(context.path)
    if (allRules.some((r) => r.trigger.type === 'product_depth') && productHandle) {
      if (!visitedProducts.includes(productHandle) && (!isReload || visitedProducts.length === 0)) {
        visitedProducts = [...visitedProducts, productHandle]
        writeJsonArray(storage, TRACKING_RULES_PRODUCTS_SESSION_KEY, visitedProducts, (next) => {
          memory.products = next
        })
      }
    }

    const matchedRules = allRules.filter(
      (rule) => trackingRuleMismatch(rule, context) === undefined
    )

    if (matchedRules.length === 0) {
      return {
        active: true,
        path: context.path,
        matchedRuleIds: [],
        destroy() {},
      }
    }

    const nowFn = options.now ?? Date.now
    const scheduleTimeout =
      options.setTimeout ??
      ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms))
    const cancelTimeout =
      options.clearTimeout ??
      ((id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id))
    const fetchImpl = options.fetchImpl ?? globalThis.fetch
    const eventsEndpoint = options.eventsEndpoint ?? '/api/tracking/events'
    const defaults = defaultRuleEmitters(eventsEndpoint, fetchImpl)
    const emitters: Required<TrackingRuleEmitters> = {
      ga4: options.emitters?.ga4 ?? defaults.ga4,
      meta: options.emitters?.meta ?? defaults.meta,
      pinterest: options.emitters?.pinterest ?? defaults.pinterest,
      firstParty: options.emitters?.firstParty ?? defaults.firstParty,
    }

    const cleanPageUrl = buildCleanRulePageUrl(rawUrl, origin, context.path)
    const pageFired = options.pageFiredIds ?? new Set<string>()
    const cleanups: Array<() => void> = []
    let destroyed = false

    const oncePerPageEnabled = (rule: PublishedTrackingRule): boolean => {
      switch (rule.trigger.type) {
        case 'click':
          return rule.trigger.once_per_page === true
        case 'view':
        case 'scroll':
        case 'video_play':
          return rule.trigger.once_per_page !== false
        case 'dwell':
          return true
        case 'product_depth':
        case 'page_depth':
          return true
      }
    }

    const oncePerSessionEnabled = (rule: PublishedTrackingRule): boolean => {
      switch (rule.trigger.type) {
        case 'dwell':
          return rule.trigger.once_per_session === true
        case 'product_depth':
        case 'page_depth':
          return rule.trigger.once_per_session !== false
        default:
          return false
      }
    }

    const canFireRule = (rule: PublishedTrackingRule, nowMs: number): boolean => {
      if (destroyed) return false
      if (oncePerPageEnabled(rule) && pageFired.has(rule.id)) return false

      if (oncePerSessionEnabled(rule)) {
        const sessionFired = readNumberMap(
          storage,
          TRACKING_RULES_SESSION_FIRED_KEY,
          memory.sessionFired
        )
        if (sessionFired[rule.id] !== undefined) return false
      }

      const dedupeSec = rule.emit.dedupe_window_sec
      if (typeof dedupeSec === 'number' && dedupeSec > 0) {
        const dedupeMap = readNumberMap(storage, TRACKING_RULES_DEDUPE_KEY, memory.dedupe)
        const prev = dedupeMap[rule.id]
        if (prev !== undefined && nowMs - prev < dedupeSec * 1000) return false
      }

      return true
    }

    const markRuleFired = (rule: PublishedTrackingRule, nowMs: number): void => {
      if (oncePerPageEnabled(rule)) {
        pageFired.add(rule.id)
      }
      if (oncePerSessionEnabled(rule)) {
        const sessionFired = readNumberMap(
          storage,
          TRACKING_RULES_SESSION_FIRED_KEY,
          memory.sessionFired
        )
        sessionFired[rule.id] = nowMs
        writeNumberMap(storage, TRACKING_RULES_SESSION_FIRED_KEY, sessionFired, (next) => {
          memory.sessionFired = next
        })
      }
      const dedupeSec = rule.emit.dedupe_window_sec
      if (typeof dedupeSec === 'number' && dedupeSec > 0) {
        const dedupeMap = readNumberMap(storage, TRACKING_RULES_DEDUPE_KEY, memory.dedupe)
        dedupeMap[rule.id] = nowMs
        writeNumberMap(storage, TRACKING_RULES_DEDUPE_KEY, dedupeMap, (next) => {
          memory.dedupe = next
        })
      }
    }

    const fireRule = (rule: PublishedTrackingRule): boolean => {
      try {
        const nowMs = nowFn()
        if (!canFireRule(rule, nowMs)) return false
        markRuleFired(rule, nowMs)

        const eventId = generateRuleEventId(rule.id, nowMs)
        const resolvedParams = trackingRuleParams(rule, context)
        const targets = rule.emit.targets
        let firstPartyPayload: StoreTrackingRuleEventRequest | undefined

        for (const target of targets) {
          try {
            if (target === 'ga4') {
              emitters.ga4({
                eventName: rule.emit.event_name,
                eventId,
                ruleId: rule.id,
                params: resolvedParams,
                value: rule.emit.value,
                currency: rule.emit.currency,
              })
            } else if (target === 'meta') {
              emitters.meta({
                eventName: rule.emit.meta_event_name || rule.emit.event_name,
                customEvent: rule.emit.meta_custom_event,
                eventId,
                params: resolvedParams,
                value: rule.emit.value,
                currency: rule.emit.currency,
              })
            } else if (target === 'pinterest') {
              emitters.pinterest({
                eventName: rule.emit.event_name,
                eventId,
                params: resolvedParams,
                value: rule.emit.value,
                currency: rule.emit.currency,
              })
            } else if (target === 'first_party') {
              firstPartyPayload = {
                rule_id: rule.id,
                event_name: rule.emit.event_name,
                event_id: eventId,
                source: 'web',
                page_url: cleanPageUrl,
                event_time: new Date(nowMs).toISOString(),
                ...(Object.keys(context.ads).length > 0 ? { query: { ...context.ads } } : {}),
                ...(Object.keys(resolvedParams).length > 0 ? { params: resolvedParams } : {}),
              }
              emitters.firstParty(firstPartyPayload)
            }
          } catch {
            // Isolate individual target failures
          }
        }

        try {
          options.onEmit?.({
            ruleId: rule.id,
            eventName: rule.emit.event_name,
            eventId,
            targets,
            params: resolvedParams,
            pageUrl: cleanPageUrl,
            query: { ...context.ads },
            ...(firstPartyPayload ? { firstPartyPayload } : {}),
          })
        } catch {
          // Ignore callback error
        }

        return true
      } catch {
        return false
      }
    }

    // 1. Immediate depth checks: `page_depth` and `product_depth`
    for (const rule of matchedRules) {
      if (rule.trigger.type === 'page_depth') {
        if (visitedPages.length >= rule.trigger.min_pages) {
          fireRule(rule)
        }
      } else if (rule.trigger.type === 'product_depth') {
        if (visitedProducts.length >= rule.trigger.min_products) {
          fireRule(rule)
        }
      }
    }

    // 2. `click` trigger (delegated matching `[data-track-id="<track_id>"]`)
    const clickRules = matchedRules.filter(
      (r): r is PublishedTrackingRule & { trigger: { type: 'click'; track_id: string } } =>
        r.trigger.type === 'click'
    )
    if (clickRules.length > 0 && typeof doc.addEventListener === 'function') {
      const onClick = (event: Event) => {
        try {
          const el = resolveEventTargetElement(event.target)
          if (!el) return
          for (const rule of clickRules) {
            if (el.closest(`[data-track-id="${rule.trigger.track_id}"]`)) {
              fireRule(rule)
            }
          }
        } catch {
          // Never block clicks
        }
      }
      doc.addEventListener('click', onClick, { capture: true, passive: true })
      cleanups.push(() => {
        try {
          doc.removeEventListener('click', onClick, { capture: true })
        } catch {
          // Ignore
        }
      })
    }

    // 3. `scroll` trigger (passive scroll depth percent)
    const scrollRules = matchedRules.filter(
      (r): r is PublishedTrackingRule & { trigger: { type: 'scroll'; percent: number } } =>
        r.trigger.type === 'scroll'
    )
    if (scrollRules.length > 0 && typeof win.addEventListener === 'function') {
      const onScroll = () => {
        try {
          const docEl = doc.documentElement
          const body = doc.body
          const scrollHeight = Math.max(docEl?.scrollHeight ?? 0, body?.scrollHeight ?? 0)
          const viewportHeight = win.innerHeight || docEl?.clientHeight || 0
          const scrollTop = Math.max(
            win.scrollY ?? 0,
            docEl?.scrollTop ?? 0,
            body?.scrollTop ?? 0
          )
          const maxScrollable = scrollHeight - viewportHeight
          if (scrollTop <= 0 || maxScrollable <= 0) return
          const percent = Math.min(100, Math.max(0, (scrollTop / maxScrollable) * 100))
          for (const rule of scrollRules) {
            if (percent >= rule.trigger.percent) {
              fireRule(rule)
            }
          }
        } catch {
          // Never block scrolling
        }
      }
      win.addEventListener('scroll', onScroll, { passive: true })
      cleanups.push(() => {
        try {
          win.removeEventListener('scroll', onScroll)
        } catch {
          // Ignore
        }
      })
    }

    // Shared visibilitychange subscriber list for `dwell` and `view`
    const visibilityListeners: Array<() => void> = []

    // 4. `dwell` trigger (accumulated foreground visible duration, pauses when hidden)
    const dwellRules = matchedRules.filter(
      (r): r is PublishedTrackingRule & { trigger: { type: 'dwell'; seconds: number } } =>
        r.trigger.type === 'dwell'
    )
    for (const rule of dwellRules) {
      const targetMs = Math.round(rule.trigger.seconds * 1000)
      let accumulatedMs = 0
      let visibleSinceMs: number | null = null
      let timer: ReturnType<typeof globalThis.setTimeout> | null = null
      let completed = !canFireRule(rule, nowFn())

      const clearDwellTimer = () => {
        if (timer !== null) {
          cancelTimeout(timer)
          timer = null
        }
      }

      const pause = () => {
        if (visibleSinceMs !== null) {
          accumulatedMs += Math.max(0, nowFn() - visibleSinceMs)
          visibleSinceMs = null
        }
        clearDwellTimer()
      }

      const schedule = () => {
        if (destroyed || completed) return
        if (doc.visibilityState !== 'visible') return
        if (visibleSinceMs !== null) return
        const remaining = Math.max(0, targetMs - accumulatedMs)
        visibleSinceMs = nowFn()
        if (remaining === 0) {
          completed = true
          visibleSinceMs = null
          fireRule(rule)
          return
        }
        timer = scheduleTimeout(() => {
          timer = null
          if (destroyed || completed) return
          if (visibleSinceMs !== null) {
            accumulatedMs += Math.max(0, nowFn() - visibleSinceMs)
            visibleSinceMs = null
          }
          if (doc.visibilityState !== 'visible') return
          if (accumulatedMs + 50 >= targetMs) {
            completed = true
            fireRule(rule)
          } else {
            schedule()
          }
        }, remaining)
      }

      visibilityListeners.push(() => {
        if (doc.visibilityState === 'visible') schedule()
        else pause()
      })
      cleanups.push(() => {
        completed = true
        pause()
      })

      if (!completed && doc.visibilityState === 'visible') {
        schedule()
      }
    }

    // 5. `view` trigger (IntersectionObserver + continuous visibility min_ms,
    // resets continuous timer immediately whenever tab becomes hidden or element leaves viewport)
    const viewRules = matchedRules.filter(
      (
        r
      ): r is PublishedTrackingRule & {
        trigger: { type: 'view'; track_id: string; threshold?: number; min_ms?: number }
      } => r.trigger.type === 'view'
    )
    const IO =
      options.IntersectionObserver ??
      (win as unknown as { IntersectionObserver?: typeof IntersectionObserver })
        .IntersectionObserver ??
      (typeof IntersectionObserver !== 'undefined' ? IntersectionObserver : undefined)

    const scanCallbacks: Array<() => void> = []

    if (viewRules.length > 0 && typeof IO === 'function') {
      for (const rule of viewRules) {
        const threshold = rule.trigger.threshold ?? 0.5
        const minMs = rule.trigger.min_ms ?? 0
        const observed = new Set<Element>()
        const states = new Map<
          Element,
          { intersecting: boolean; armed: boolean; timer: ReturnType<typeof globalThis.setTimeout> | null }
        >()

        const clearElementTimer = (el: Element) => {
          const st = states.get(el)
          if (st?.timer !== null && st?.timer !== undefined) {
            cancelTimeout(st.timer)
            st.timer = null
          }
        }

        const startElementTimer = (el: Element) => {
          if (destroyed) return
          const st = states.get(el)
          if (!st || !st.intersecting || !st.armed) return
          if (doc.visibilityState !== 'visible') return
          if (st.timer !== null) return
          if (!canFireRule(rule, nowFn())) return

          if (minMs <= 0) {
            st.armed = false
            fireRule(rule)
            return
          }

          st.timer = scheduleTimeout(() => {
            st.timer = null
            if (destroyed || !st.intersecting || !st.armed) return
            if (doc.visibilityState !== 'visible') return
            st.armed = false
            fireRule(rule)
          }, minMs)
        }

        const observer = new IO(
          (entries) => {
            try {
              for (const entry of entries) {
                const el = entry.target
                let st = states.get(el)
                if (!st) {
                  st = { intersecting: false, armed: true, timer: null }
                  states.set(el, st)
                }
                const visibleEnough =
                  entry.isIntersecting && entry.intersectionRatio >= threshold
                if (visibleEnough) {
                  st.intersecting = true
                  startElementTimer(el)
                } else {
                  st.intersecting = false
                  st.armed = true
                  clearElementTimer(el)
                }
              }
            } catch {
              // Isolate observer callback errors
            }
          },
          { threshold }
        )

        const scan = () => {
          try {
            if (destroyed || typeof doc.querySelectorAll !== 'function') return
            const nodes = doc.querySelectorAll(`[data-track-id="${rule.trigger.track_id}"]`)
            for (const el of Array.from(nodes)) {
              if (observed.has(el)) continue
              observed.add(el)
              states.set(el, { intersecting: false, armed: true, timer: null })
              observer.observe(el)
            }
          } catch {
            // Ignore DOM query errors
          }
        }

        visibilityListeners.push(() => {
          if (doc.visibilityState !== 'visible') {
            for (const el of states.keys()) {
              clearElementTimer(el)
            }
          } else {
            for (const el of states.keys()) {
              startElementTimer(el)
            }
          }
        })

        scanCallbacks.push(scan)
        scan()

        cleanups.push(() => {
          for (const el of states.keys()) {
            clearElementTimer(el)
          }
          states.clear()
          observed.clear()
          try {
            observer.disconnect()
          } catch {
            // Ignore
          }
        })
      }
    }

    // 6. `video_play` trigger (`[data-track-id="<track_id>"]` itself or inner `<video>`)
    const videoRules = matchedRules.filter(
      (
        r
      ): r is PublishedTrackingRule & {
        trigger: { type: 'video_play'; track_id: string; milestone_percent?: number }
      } => r.trigger.type === 'video_play'
    )
    if (videoRules.length > 0) {
      for (const rule of videoRules) {
        const milestone = rule.trigger.milestone_percent ?? 0
        const boundVideos = new Set<HTMLVideoElement>()

        const bindVideo = (video: HTMLVideoElement) => {
          if (boundVideos.has(video)) return
          boundVideos.add(video)

          if (milestone <= 0) {
            const onPlay = () => {
              fireRule(rule)
            }
            video.addEventListener('play', onPlay, { passive: true })
            cleanups.push(() => {
              try {
                video.removeEventListener('play', onPlay)
              } catch {
                // Ignore
              }
            })
          } else {
            let milestoneHit = false
            const checkProgress = () => {
              try {
                if (milestoneHit) return
                const duration = video.duration
                if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
                  const pct = (video.currentTime / duration) * 100
                  if (pct >= milestone) {
                    milestoneHit = true
                    fireRule(rule)
                  }
                }
              } catch {
                // Ignore
              }
            }
            const onEnded = () => {
              if (!milestoneHit && milestone <= 100) {
                milestoneHit = true
                fireRule(rule)
              }
            }
            video.addEventListener('timeupdate', checkProgress, { passive: true })
            video.addEventListener('ended', onEnded, { passive: true })
            cleanups.push(() => {
              try {
                video.removeEventListener('timeupdate', checkProgress)
                video.removeEventListener('ended', onEnded)
              } catch {
                // Ignore
              }
            })
          }
        }

        const scanVideos = () => {
          try {
            if (destroyed || typeof doc.querySelectorAll !== 'function') return
            const containers = doc.querySelectorAll(`[data-track-id="${rule.trigger.track_id}"]`)
            for (const container of Array.from(containers)) {
              if (isVideoElement(container)) {
                bindVideo(container)
              } else if (typeof container.querySelectorAll === 'function') {
                for (const video of Array.from(container.querySelectorAll('video'))) {
                  if (isVideoElement(video)) bindVideo(video)
                }
              }
            }
          } catch {
            // Ignore
          }
        }

        scanCallbacks.push(scanVideos)
        scanVideos()
      }
    }

    // Register shared visibilitychange listener if needed
    if (visibilityListeners.length > 0 && typeof doc.addEventListener === 'function') {
      const onVisibilityChange = () => {
        for (const fn of visibilityListeners) {
          try {
            fn()
          } catch {
            // Isolate
          }
        }
      }
      doc.addEventListener('visibilitychange', onVisibilityChange)
      cleanups.push(() => {
        try {
          doc.removeEventListener('visibilitychange', onVisibilityChange)
        } catch {
          // Ignore
        }
      })
    }

    // Observe dynamically mounted nodes (deferred sections / hydrated islands)
    const MO =
      options.MutationObserver ??
      (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
      (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined)
    if (scanCallbacks.length > 0 && typeof MO === 'function' && doc.body) {
      const mutationObserver = new MO(() => {
        for (const scan of scanCallbacks) {
          try {
            scan()
          } catch {
            // Isolate
          }
        }
      })
      try {
        mutationObserver.observe(doc.body, { childList: true, subtree: true })
        cleanups.push(() => {
          try {
            mutationObserver.disconnect()
          } catch {
            // Ignore
          }
        })
      } catch {
        // Ignore
      }
    }

    return {
      active: true,
      path: context.path,
      matchedRuleIds: matchedRules.map((r) => r.id),
      destroy() {
        if (destroyed) return
        destroyed = true
        for (const cleanup of cleanups) {
          try {
            cleanup()
          } catch {
            // Ignore
          }
        }
        cleanups.length = 0
      },
    }
  } catch {
    return noopHandle
  }
}
