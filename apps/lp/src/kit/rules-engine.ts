import {
  TRACKING_AD_KEYS,
  isTrackingPublicPath,
  parsePublishedTrackingRules,
  trackingRuleContext,
  trackingRuleMismatch,
  trackingRuleParams,
  type PublishedTrackingRule,
  type TrackingRuleQuery,
} from '../../../../packages/contracts/src/tracking-rules'
import type { StoreTrackingRuleEventRequest } from '../../../../packages/contracts/src/tracking'

export const LP_RULES_PAGES_SESSION_KEY = 'd4u_tr_pages_v1'
export const LP_RULES_PRODUCTS_SESSION_KEY = 'd4u_tr_products_v1'
export const LP_RULES_SESSION_FIRED_KEY = 'd4u_tr_sess_fired_v1'
export const LP_RULES_DEDUPE_KEY = 'd4u_tr_dedupe_v1'
const MAX_ENTRIES = 50
const MAX_DEDUPE = 200

export interface LpRuleEmitters {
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

export interface LpRulesEngineOptions {
  rules: unknown
  url?: string
  origin?: string
  fallbackQuery?: TrackingRuleQuery
  eventsEndpoint?: string
  emitters?: LpRuleEmitters
}

export interface LpRulesEngineHandle {
  active: boolean
  matchedRuleIds: string[]
  destroy(): void
}

function canonicalPath(path: string): string {
  if (!path || path === '/') return '/'
  return (path.replace(/\/+$/, '') || '/').toLowerCase()
}

function productHandle(path: string): string | null {
  const match = /^\/products?\/([^/]+)\/?$/i.exec(path)
  return match?.[1] ? match[1].toLowerCase() : null
}

function buildCleanPageUrl(rawUrl: string, origin: string, path: string): string {
  const base = `${origin.replace(/\/+$/, '')}${path}`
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

function generateRuleEventId(ruleId: string, nowMs: number): string {
  const safeRule = ruleId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'rule'
  const ts = Math.max(0, Math.floor(nowMs)).toString(36)
  let rand = ''
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(6)
      crypto.getRandomValues(bytes)
      rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    // fallback
  }
  if (!rand) {
    rand = Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0')
  }
  return `rule_${safeRule}_${ts}_${rand}`
}

function readList(key: string): string[] {
  try {
    const raw = window.sessionStorage?.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string').slice(-MAX_ENTRIES)
      : []
  } catch {
    return []
  }
}

function writeList(key: string, list: string[]): void {
  try {
    window.sessionStorage?.setItem(key, JSON.stringify(list.slice(-MAX_ENTRIES)))
  } catch {
    // ignore storage errors
  }
}

function readNumMap(key: string): Record<string, number> {
  try {
    const raw = window.sessionStorage?.getItem(key)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

function writeNumMap(key: string, map: Record<string, number>): void {
  try {
    const entries = Object.entries(map)
    const bounded =
      entries.length <= MAX_DEDUPE
        ? map
        : Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_DEDUPE))
    window.sessionStorage?.setItem(key, JSON.stringify(bounded))
  } catch {
    // ignore storage errors
  }
}

function isReloadNav(): boolean {
  try {
    const entries = window.performance?.getEntriesByType?.('navigation') as
      | Array<{ type?: string }>
      | undefined
    return entries?.[0]?.type === 'reload'
  } catch {
    return false
  }
}

export function mountLpTrackingRulesEngine(options: LpRulesEngineOptions): LpRulesEngineHandle {
  const noop: LpRulesEngineHandle = { active: false, matchedRuleIds: [], destroy() {} }
  if (typeof window === 'undefined' || typeof document === 'undefined') return noop

  try {
    const origin =
      options.origin ??
      (window.location.origin && window.location.origin !== 'null'
        ? window.location.origin
        : 'https://www.365d4u.com')
    const rawUrl = options.url ?? window.location.href
    const parsedRaw = new URL(rawUrl, origin)

    if (
      parsedRaw.searchParams.get('preview') === '1' ||
      parsedRaw.searchParams.get('__no_track') === '1'
    ) {
      return noop
    }

    const safeFallback: TrackingRuleQuery = {}
    if (options.fallbackQuery) {
      for (const key of TRACKING_AD_KEYS) {
        if (parsedRaw.searchParams.has(key)) continue
        const val = options.fallbackQuery[key]
        if (typeof val === 'string' && val.trim()) safeFallback[key] = val.trim()
      }
    }

    let context: ReturnType<typeof trackingRuleContext>
    try {
      context = trackingRuleContext(rawUrl, safeFallback)
    } catch {
      return noop
    }
    if (!isTrackingPublicPath(context.path)) return noop

    const allRules = parsePublishedTrackingRules(options.rules)
    const isReload = isReloadNav()
    const pathKey = canonicalPath(context.path)

    let visitedPages = readList(LP_RULES_PAGES_SESSION_KEY)
    if (allRules.some((r) => r.trigger.type === 'page_depth')) {
      if (isReload) {
        if (visitedPages.length === 0) {
          visitedPages = [pathKey]
          writeList(LP_RULES_PAGES_SESSION_KEY, visitedPages)
        }
      } else if (!visitedPages.includes(pathKey)) {
        visitedPages = [...visitedPages, pathKey]
        writeList(LP_RULES_PAGES_SESSION_KEY, visitedPages)
      }
    }

    let visitedProducts = readList(LP_RULES_PRODUCTS_SESSION_KEY)
    const handle = productHandle(context.path)
    if (allRules.some((r) => r.trigger.type === 'product_depth') && handle) {
      if (!visitedProducts.includes(handle) && (!isReload || visitedProducts.length === 0)) {
        visitedProducts = [...visitedProducts, handle]
        writeList(LP_RULES_PRODUCTS_SESSION_KEY, visitedProducts)
      }
    }

    const matchedRules = allRules.filter((rule) => trackingRuleMismatch(rule, context) === undefined)
    if (matchedRules.length === 0) {
      return { active: true, matchedRuleIds: [], destroy() {} }
    }

    const cleanPageUrl = buildCleanPageUrl(rawUrl, origin, context.path)
    const eventsEndpoint = options.eventsEndpoint ?? '/api/tracking/events'
    const pageFired = new Set<string>()
    const cleanups: Array<() => void> = []
    let destroyed = false

    const oncePerPage = (rule: PublishedTrackingRule) =>
      rule.trigger.type === 'click'
        ? rule.trigger.once_per_page === true
        : rule.trigger.type === 'view' ||
            rule.trigger.type === 'scroll' ||
            rule.trigger.type === 'video_play'
          ? rule.trigger.once_per_page !== false
          : true

    const oncePerSession = (rule: PublishedTrackingRule) =>
      rule.trigger.type === 'dwell'
        ? rule.trigger.once_per_session === true
        : rule.trigger.type === 'product_depth' || rule.trigger.type === 'page_depth'
          ? rule.trigger.once_per_session !== false
          : false

    const canFire = (rule: PublishedTrackingRule, nowMs: number) => {
      if (destroyed) return false
      if (oncePerPage(rule) && pageFired.has(rule.id)) return false
      if (oncePerSession(rule)) {
        const sess = readNumMap(LP_RULES_SESSION_FIRED_KEY)
        if (sess[rule.id] !== undefined) return false
      }
      const dedupeSec = rule.emit.dedupe_window_sec
      if (typeof dedupeSec === 'number' && dedupeSec > 0) {
        const dedupe = readNumMap(LP_RULES_DEDUPE_KEY)
        const prev = dedupe[rule.id]
        if (prev !== undefined && nowMs - prev < dedupeSec * 1000) return false
      }
      return true
    }

    const markFired = (rule: PublishedTrackingRule, nowMs: number) => {
      if (oncePerPage(rule)) pageFired.add(rule.id)
      if (oncePerSession(rule)) {
        const sess = readNumMap(LP_RULES_SESSION_FIRED_KEY)
        sess[rule.id] = nowMs
        writeNumMap(LP_RULES_SESSION_FIRED_KEY, sess)
      }
      const dedupeSec = rule.emit.dedupe_window_sec
      if (typeof dedupeSec === 'number' && dedupeSec > 0) {
        const dedupe = readNumMap(LP_RULES_DEDUPE_KEY)
        dedupe[rule.id] = nowMs
        writeNumMap(LP_RULES_DEDUPE_KEY, dedupe)
      }
    }

    const fireRule = (rule: PublishedTrackingRule) => {
      try {
        const nowMs = Date.now()
        if (!canFire(rule, nowMs)) return
        markFired(rule, nowMs)

        const eventId = generateRuleEventId(rule.id, nowMs)
        const params = trackingRuleParams(rule, context)

        for (const target of rule.emit.targets) {
          try {
            if (target === 'ga4') {
              if (options.emitters?.ga4) {
                options.emitters.ga4({
                  eventName: rule.emit.event_name,
                  eventId,
                  ruleId: rule.id,
                  params,
                  value: rule.emit.value,
                  currency: rule.emit.currency,
                })
              } else if (typeof window.gtag === 'function') {
                window.gtag('event', rule.emit.event_name, {
                  ...params,
                  event_id: eventId,
                  rule_id: rule.id,
                  ...(rule.emit.value !== undefined
                    ? { value: rule.emit.value, currency: rule.emit.currency ?? 'USD' }
                    : {}),
                })
              }
            } else if (target === 'meta') {
              const metaName = rule.emit.meta_event_name || rule.emit.event_name
              if (options.emitters?.meta) {
                options.emitters.meta({
                  eventName: metaName,
                  customEvent: rule.emit.meta_custom_event,
                  eventId,
                  params,
                  value: rule.emit.value,
                  currency: rule.emit.currency,
                })
              } else if (typeof window.fbq === 'function') {
                window.fbq(
                  rule.emit.meta_custom_event === false ? 'track' : 'trackCustom',
                  metaName,
                  {
                    ...params,
                    ...(rule.emit.value !== undefined
                      ? { value: rule.emit.value, currency: rule.emit.currency ?? 'USD' }
                      : {}),
                  },
                  { eventID: eventId }
                )
              }
            } else if (target === 'pinterest') {
              if (options.emitters?.pinterest) {
                options.emitters.pinterest({
                  eventName: rule.emit.event_name,
                  eventId,
                  params,
                  value: rule.emit.value,
                  currency: rule.emit.currency,
                })
              } else if (typeof window.pintrk === 'function') {
                window.pintrk('track', rule.emit.event_name, {
                  event_id: eventId,
                  ...params,
                  ...(rule.emit.value !== undefined
                    ? { value: rule.emit.value, currency: rule.emit.currency ?? 'USD' }
                    : {}),
                })
              }
            } else if (target === 'first_party') {
              const payload: StoreTrackingRuleEventRequest = {
                rule_id: rule.id,
                event_name: rule.emit.event_name,
                event_id: eventId,
                source: 'web',
                page_url: cleanPageUrl,
                event_time: new Date(nowMs).toISOString(),
                ...(Object.keys(context.ads).length > 0 ? { query: { ...context.ads } } : {}),
                ...(Object.keys(params).length > 0 ? { params } : {}),
              }
              if (options.emitters?.firstParty) {
                options.emitters.firstParty(payload)
              } else {
                void fetch(eventsEndpoint, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload),
                  keepalive: true,
                  credentials: 'same-origin',
                }).catch(() => {})
              }
            }
          } catch {
            // Isolate individual target failures
          }
        }
      } catch {
        // Isolate rule execution failures
      }
    }

    for (const rule of matchedRules) {
      if (rule.trigger.type === 'page_depth' && visitedPages.length >= rule.trigger.min_pages) {
        fireRule(rule)
      } else if (
        rule.trigger.type === 'product_depth' &&
        visitedProducts.length >= rule.trigger.min_products
      ) {
        fireRule(rule)
      }
    }

    const clickRules = matchedRules.filter(
      (r): r is PublishedTrackingRule & { trigger: { type: 'click'; track_id: string } } =>
        r.trigger.type === 'click'
    )
    if (clickRules.length > 0) {
      const onClick = (event: Event) => {
        try {
          const target = event.target
          const el =
            target instanceof Element
              ? target
              : target instanceof Node
                ? target.parentElement
                : null
          if (!el) return
          for (const rule of clickRules) {
            if (el.closest(`[data-track-id="${rule.trigger.track_id}"]`)) {
              fireRule(rule)
            }
          }
        } catch {
          // Never block click
        }
      }
      document.addEventListener('click', onClick, { capture: true, passive: true })
      cleanups.push(() => document.removeEventListener('click', onClick, { capture: true }))
    }

    const scrollRules = matchedRules.filter(
      (r): r is PublishedTrackingRule & { trigger: { type: 'scroll'; percent: number } } =>
        r.trigger.type === 'scroll'
    )
    if (scrollRules.length > 0) {
      const onScroll = () => {
        try {
          const docEl = document.documentElement
          const scrollHeight = Math.max(docEl?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0)
          const viewportHeight = window.innerHeight || docEl?.clientHeight || 0
          const scrollTop = Math.max(window.scrollY ?? 0, docEl?.scrollTop ?? 0)
          const maxScrollable = scrollHeight - viewportHeight
          if (scrollTop <= 0 || maxScrollable <= 0) return
          const pct = Math.min(100, Math.max(0, (scrollTop / maxScrollable) * 100))
          for (const rule of scrollRules) {
            if (pct >= rule.trigger.percent) fireRule(rule)
          }
        } catch {
          // Never block scroll
        }
      }
      window.addEventListener('scroll', onScroll, { passive: true })
      cleanups.push(() => window.removeEventListener('scroll', onScroll))
    }

    const visibilityListeners: Array<() => void> = []

    const dwellRules = matchedRules.filter(
      (r): r is PublishedTrackingRule & { trigger: { type: 'dwell'; seconds: number } } =>
        r.trigger.type === 'dwell'
    )
    for (const rule of dwellRules) {
      const targetMs = Math.round(rule.trigger.seconds * 1000)
      let accumulatedMs = 0
      let visibleSince: number | null = null
      let timer: ReturnType<typeof setTimeout> | null = null
      let done = !canFire(rule, Date.now())

      const pause = () => {
        if (visibleSince !== null) {
          accumulatedMs += Math.max(0, Date.now() - visibleSince)
          visibleSince = null
        }
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
      }

      const schedule = () => {
        if (destroyed || done || document.visibilityState !== 'visible' || visibleSince !== null) {
          return
        }
        const remaining = Math.max(0, targetMs - accumulatedMs)
        visibleSince = Date.now()
        if (remaining === 0) {
          done = true
          visibleSince = null
          fireRule(rule)
          return
        }
        timer = setTimeout(() => {
          timer = null
          if (destroyed || done) return
          if (visibleSince !== null) {
            accumulatedMs += Math.max(0, Date.now() - visibleSince)
            visibleSince = null
          }
          if (document.visibilityState !== 'visible') return
          if (accumulatedMs + 50 >= targetMs) {
            done = true
            fireRule(rule)
          } else {
            schedule()
          }
        }, remaining)
      }

      visibilityListeners.push(() => {
        if (document.visibilityState === 'visible') schedule()
        else pause()
      })
      cleanups.push(() => {
        done = true
        pause()
      })
      if (!done && document.visibilityState === 'visible') schedule()
    }

    const scanCallbacks: Array<() => void> = []

    const viewRules = matchedRules.filter(
      (
        r
      ): r is PublishedTrackingRule & {
        trigger: { type: 'view'; track_id: string; threshold?: number; min_ms?: number }
      } => r.trigger.type === 'view'
    )
    if (viewRules.length > 0 && typeof IntersectionObserver === 'function') {
      for (const rule of viewRules) {
        const threshold = rule.trigger.threshold ?? 0.5
        const minMs = rule.trigger.min_ms ?? 0
        const observed = new Set<Element>()
        const states = new Map<
          Element,
          { intersecting: boolean; armed: boolean; timer: ReturnType<typeof setTimeout> | null }
        >()

        const clearElTimer = (el: Element) => {
          const st = states.get(el)
          if (st?.timer !== null && st?.timer !== undefined) {
            clearTimeout(st.timer)
            st.timer = null
          }
        }

        const startElTimer = (el: Element) => {
          const st = states.get(el)
          if (
            destroyed ||
            !st ||
            !st.intersecting ||
            !st.armed ||
            document.visibilityState !== 'visible' ||
            st.timer !== null ||
            !canFire(rule, Date.now())
          ) {
            return
          }
          if (minMs <= 0) {
            st.armed = false
            fireRule(rule)
            return
          }
          st.timer = setTimeout(() => {
            st.timer = null
            if (destroyed || !st.intersecting || !st.armed || document.visibilityState !== 'visible') {
              return
            }
            st.armed = false
            fireRule(rule)
          }, minMs)
        }

        const observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const el = entry.target
              let st = states.get(el)
              if (!st) {
                st = { intersecting: false, armed: true, timer: null }
                states.set(el, st)
              }
              if (entry.isIntersecting && entry.intersectionRatio >= threshold) {
                st.intersecting = true
                startElTimer(el)
              } else {
                st.intersecting = false
                st.armed = true
                clearElTimer(el)
              }
            }
          },
          { threshold }
        )

        const scan = () => {
          if (destroyed) return
          for (const el of Array.from(
            document.querySelectorAll(`[data-track-id="${rule.trigger.track_id}"]`)
          )) {
            if (observed.has(el)) continue
            observed.add(el)
            states.set(el, { intersecting: false, armed: true, timer: null })
            observer.observe(el)
          }
        }

        visibilityListeners.push(() => {
          if (document.visibilityState !== 'visible') {
            for (const el of states.keys()) clearElTimer(el)
          } else {
            for (const el of states.keys()) startElTimer(el)
          }
        })

        scanCallbacks.push(scan)
        scan()
        cleanups.push(() => {
          for (const el of states.keys()) clearElTimer(el)
          states.clear()
          observed.clear()
          observer.disconnect()
        })
      }
    }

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
        const bound = new Set<HTMLVideoElement>()

        const bindVideo = (video: HTMLVideoElement) => {
          if (bound.has(video)) return
          bound.add(video)
          if (milestone <= 0) {
            const onPlay = () => fireRule(rule)
            video.addEventListener('play', onPlay, { passive: true })
            cleanups.push(() => video.removeEventListener('play', onPlay))
          } else {
            let hit = false
            const onUpdate = () => {
              if (hit) return
              if (Number.isFinite(video.duration) && video.duration > 0) {
                if ((video.currentTime / video.duration) * 100 >= milestone) {
                  hit = true
                  fireRule(rule)
                }
              }
            }
            const onEnded = () => {
              if (!hit && milestone <= 100) {
                hit = true
                fireRule(rule)
              }
            }
            video.addEventListener('timeupdate', onUpdate, { passive: true })
            video.addEventListener('ended', onEnded, { passive: true })
            cleanups.push(() => {
              video.removeEventListener('timeupdate', onUpdate)
              video.removeEventListener('ended', onEnded)
            })
          }
        }

        const scanVideos = () => {
          if (destroyed) return
          for (const el of Array.from(
            document.querySelectorAll(`[data-track-id="${rule.trigger.track_id}"]`)
          )) {
            if (el.tagName.toUpperCase() === 'VIDEO') {
              bindVideo(el as HTMLVideoElement)
            } else {
              for (const video of Array.from(el.querySelectorAll('video'))) {
                bindVideo(video)
              }
            }
          }
        }

        scanCallbacks.push(scanVideos)
        scanVideos()
      }
    }

    if (visibilityListeners.length > 0) {
      const onVis = () => {
        for (const fn of visibilityListeners) {
          try {
            fn()
          } catch {
            // isolate
          }
        }
      }
      document.addEventListener('visibilitychange', onVis)
      cleanups.push(() => document.removeEventListener('visibilitychange', onVis))
    }

    if (scanCallbacks.length > 0 && typeof MutationObserver === 'function' && document.body) {
      const mo = new MutationObserver(() => {
        for (const fn of scanCallbacks) {
          try {
            fn()
          } catch {
            // isolate
          }
        }
      })
      mo.observe(document.body, { childList: true, subtree: true })
      cleanups.push(() => mo.disconnect())
    }

    return {
      active: true,
      matchedRuleIds: matchedRules.map((r) => r.id),
      destroy() {
        if (destroyed) return
        destroyed = true
        for (const fn of cleanups) {
          try {
            fn()
          } catch {
            // ignore
          }
        }
        cleanups.length = 0
      },
    }
  } catch {
    return noop
  }
}
