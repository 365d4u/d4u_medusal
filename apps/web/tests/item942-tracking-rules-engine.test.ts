import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { describe, it, beforeEach } from 'node:test'
import { handleTrackingEventsPost } from '../src/lib/tracking/bff.ts'
import {
  TRACKING_COMPONENT_REGISTRY,
  TRACKING_RESTRICTED_PATHS,
  mountTrackingRulesEngine,
  resetRuntimeTrackingConfigForTests,
  resetTrackingRulesEngineMemoryForTests,
  sanitizeStoreTrackingPublicConfig,
  setRuntimeTrackingConfig,
  subscribeRuntimeTrackingConfig,
  type PublishedTrackingRule,
  type StoreTrackingRuleEventRequest,
  type TrackingRuleDispatchRecord,
} from '../src/lib/tracking/index.ts'

class FakeStorage implements Storage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value))
  }
}

class FakeClock {
  nowMs = 1_700_000_000_000
  private nextId = 1
  private timers = new Map<number, { fireAt: number; fn: () => void }>()

  now = () => this.nowMs

  setTimeout = ((fn: () => void, ms: number) => {
    const id = this.nextId++
    this.timers.set(id, { fireAt: this.nowMs + Math.max(0, ms), fn })
    return id as unknown as ReturnType<typeof setTimeout>
  }) as typeof globalThis.setTimeout

  clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    this.timers.delete(id as unknown as number)
  }) as typeof globalThis.clearTimeout

  advance(ms: number) {
    const target = this.nowMs + ms
    while (true) {
      let earliestId: number | null = null
      let earliestTime = Infinity
      for (const [id, entry] of this.timers.entries()) {
        if (entry.fireAt <= target && entry.fireAt < earliestTime) {
          earliestTime = entry.fireAt
          earliestId = id
        }
      }
      if (earliestId === null) break
      const entry = this.timers.get(earliestId)!
      this.timers.delete(earliestId)
      this.nowMs = entry.fireAt
      entry.fn()
    }
    this.nowMs = target
  }
}

interface FakeElement {
  tagName: string
  trackId?: string
  parent: FakeElement | null
  children: FakeElement[]
  duration: number
  currentTime: number
  listeners: Map<string, Set<(e: Event) => void>>
  closest(selector: string): FakeElement | null
  querySelectorAll(selector: string): FakeElement[]
  addEventListener(type: string, fn: (e: Event) => void): void
  removeEventListener(type: string, fn: (e: Event) => void): void
  dispatchEvent(type: string): void
}

function makeElement(
  tagName: string,
  trackId?: string,
  parent: FakeElement | null = null
): FakeElement {
  const el: FakeElement = {
    tagName: tagName.toUpperCase(),
    trackId,
    parent,
    children: [],
    duration: 100,
    currentTime: 0,
    listeners: new Map(),
    closest(selector: string) {
      const m = /^\[data-track-id="([^"]+)"\]$/.exec(selector)
      const wanted = m?.[1]
      let cur: FakeElement | null = this
      while (cur) {
        if (wanted && cur.trackId === wanted) return cur
        cur = cur.parent
      }
      return null
    },
    querySelectorAll(selector: string) {
      const out: FakeElement[] = []
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (selector === 'video' && child.tagName === 'VIDEO') out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    },
    addEventListener(type: string, fn: (e: Event) => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      this.listeners.get(type)?.delete(fn)
    },
    dispatchEvent(type: string) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) {
        fn({ target: this } as unknown as Event)
      }
    },
  }
  if (parent) parent.children.push(el)
  return el
}

function createFakeEnv(url: string) {
  const parsed = new URL(url, 'https://www.365d4u.com')
  const docListeners = new Map<string, Set<(e: Event) => void>>()
  const winListeners = new Map<string, Set<(e: Event) => void>>()
  const elements: FakeElement[] = []
  let visibilityState: DocumentVisibilityState = 'visible'
  let scrollY = 0
  let scrollHeight = 2000
  let innerHeight = 800
  let addListenerCalls = 0
  let ioCreated = 0

  const ioObservers: Array<{
    threshold: number
    observed: Set<Element>
    trigger: (target: Element, isIntersecting: boolean, ratio: number) => void
  }> = []

  class FakeIntersectionObserver {
    private cb: IntersectionObserverCallback
    private record: (typeof ioObservers)[number]
    constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
      ioCreated += 1
      this.cb = cb
      const threshold =
        typeof opts?.threshold === 'number'
          ? opts.threshold
          : Array.isArray(opts?.threshold)
            ? (opts.threshold[0] ?? 0.5)
            : 0.5
      this.record = {
        threshold,
        observed: new Set(),
        trigger: (target, isIntersecting, intersectionRatio) => {
          this.cb(
            [{ target, isIntersecting, intersectionRatio } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          )
        },
      }
      ioObservers.push(this.record)
    }
    observe(el: Element) {
      this.record.observed.add(el)
    }
    unobserve(el: Element) {
      this.record.observed.delete(el)
    }
    disconnect() {
      this.record.observed.clear()
    }
    takeRecords() {
      return []
    }
  }

  const doc = {
    get visibilityState() {
      return visibilityState
    },
    documentElement: {
      get scrollHeight() {
        return scrollHeight
      },
      get clientHeight() {
        return innerHeight
      },
      get scrollTop() {
        return scrollY
      },
    },
    body: {
      get scrollHeight() {
        return scrollHeight
      },
      get scrollTop() {
        return scrollY
      },
    },
    addEventListener(type: string, fn: (e: Event) => void) {
      addListenerCalls += 1
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      docListeners.get(type)?.delete(fn)
    },
    querySelectorAll(selector: string) {
      const m = /^\[data-track-id="([^"]+)"\]$/.exec(selector)
      const wanted = m?.[1]
      return elements.filter((el) => el.trackId === wanted)
    },
  } as unknown as Document

  const win = {
    location: {
      href: parsed.href,
      origin: parsed.origin,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    get innerHeight() {
      return innerHeight
    },
    get scrollY() {
      return scrollY
    },
    addEventListener(type: string, fn: (e: Event) => void) {
      addListenerCalls += 1
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      winListeners.get(type)?.delete(fn)
    },
  } as unknown as Window

  return {
    win,
    doc,
    elements,
    ioObservers,
    FakeIntersectionObserver: FakeIntersectionObserver as unknown as typeof IntersectionObserver,
    getListenerCount: () => addListenerCalls,
    getIoCount: () => ioCreated,
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next
      for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) {
        fn({} as Event)
      }
    },
    click(target: FakeElement) {
      for (const fn of [...(docListeners.get('click') ?? [])]) {
        fn({ target } as unknown as Event)
      }
    },
    scrollTo(nextY: number, nextScrollHeight = scrollHeight, nextInnerHeight = innerHeight) {
      scrollY = nextY
      scrollHeight = nextScrollHeight
      innerHeight = nextInnerHeight
      for (const fn of [...(winListeners.get('scroll') ?? [])]) {
        fn({} as Event)
      }
    },
  }
}

beforeEach(() => {
  resetRuntimeTrackingConfigForTests()
  resetTrackingRulesEngineMemoryForTests()
})

describe('Item 942 Stage 2 — Declarative Tracking Rules Engine', () => {
  it('hard-blocks every restricted path (including /checkout, /pay, /sms-consent) with zero listeners and zero storage writes', () => {
    const storage = new FakeStorage()
    const emitted: TrackingRuleDispatchRecord[] = []
    const rules: PublishedTrackingRule[] = [
      {
        id: 'all-public-dwell',
        enabled: true,
        scope: { surfaces: ['web', 'lp'] },
        trigger: { type: 'dwell', seconds: 5 },
        emit: { event_name: 'engaged_time', targets: ['ga4', 'meta', 'first_party'] },
      },
      {
        id: 'all-public-next-page',
        enabled: true,
        scope: { surfaces: ['web', 'lp'] },
        trigger: { type: 'page_depth', min_pages: 2, once_per_session: true },
        emit: { event_name: 'next_page', targets: ['ga4', 'first_party'] },
      },
    ]

    const blockedUrls = [
      ...TRACKING_RESTRICTED_PATHS.map((p) => `https://www.365d4u.com${p}`),
      'https://www.365d4u.com/pay/tok_abc123',
      'https://www.365d4u.com/en/checkout/step-2',
      'https://www.365d4u.com/%73ms-consent',
      'https://www.365d4u.com/custom365d?preview=1',
      'https://www.365d4u.com/custom365d?__no_track=1',
    ]

    for (const url of blockedUrls) {
      const env = createFakeEnv(url)
      const handle = mountTrackingRulesEngine({
        rules,
        url,
        window: env.win,
        document: env.doc,
        sessionStorage: storage,
        IntersectionObserver: env.FakeIntersectionObserver,
        onEmit: (rec) => emitted.push(rec),
      })
      assert.equal(handle.active, false, `Expected restricted URL blocked: ${url}`)
      assert.deepEqual(handle.matchedRuleIds, [])
      assert.equal(env.getListenerCount(), 0, `Expected zero listeners on ${url}`)
      assert.equal(env.getIoCount(), 0, `Expected zero IO on ${url}`)
      handle.destroy()
    }

    assert.equal(storage.length, 0)
    assert.equal(emitted.length, 0)
  })

  it('filters rules per ad_match dimensions (AND across dimensions, OR within each list) and ignores duplicate URL ad keys', () => {
    const storage = new FakeStorage()
    const rule: PublishedTrackingRule = {
      id: 'meta-spring-cta',
      enabled: true,
      scope: {
        surfaces: ['web'],
        path_patterns: ['/custom365d'],
        ad_match: {
          utm_sources: ['meta'],
          utm_campaigns: ['spring_942'],
          ad_ids: ['ad_100', 'ad_200'],
        },
      },
      trigger: { type: 'click', track_id: 'whatsapp_cta', once_per_page: false },
      emit: {
        event_name: 'wa_spring_click',
        targets: ['ga4', 'meta', 'first_party'],
        params: { ad: '{{ad_id}}', campaign: '{{utm_campaign}}', comp: '{{track_id}}' },
      },
    }

    // Mismatched ad_id -> 0 matches
    const mismatchEnv = createFakeEnv(
      'https://www.365d4u.com/custom365d?utm_source=meta&utm_campaign=spring_942&ad_id=ad_999'
    )
    const mismatchHandle = mountTrackingRulesEngine({
      rules: [rule],
      window: mismatchEnv.win,
      document: mismatchEnv.doc,
      sessionStorage: storage,
    })
    assert.deepEqual(mismatchHandle.matchedRuleIds, [])
    mismatchHandle.destroy()

    // Duplicate ad_id in URL -> ignored -> does NOT match
    const dupEnv = createFakeEnv(
      'https://www.365d4u.com/custom365d?utm_source=meta&utm_campaign=spring_942&ad_id=ad_100&ad_id=ad_200'
    )
    const dupHandle = mountTrackingRulesEngine({
      rules: [rule],
      window: dupEnv.win,
      document: dupEnv.doc,
      sessionStorage: storage,
    })
    assert.deepEqual(dupHandle.matchedRuleIds, [])
    dupHandle.destroy()

    // Exact match via URL + attribution fallback -> fires with resolved placeholders
    const matchEnv = createFakeEnv('https://www.365d4u.com/custom365d?utm_source=meta')
    const linkEl = makeElement('a', 'whatsapp_cta')
    const spanChild = makeElement('span', undefined, linkEl)
    matchEnv.elements.push(linkEl)
    const emitted: TrackingRuleDispatchRecord[] = []
    const handle = mountTrackingRulesEngine({
      rules: [rule],
      fallbackQuery: { utm_campaign: 'spring_942', ad_id: 'ad_200' },
      window: matchEnv.win,
      document: matchEnv.doc,
      sessionStorage: storage,
      emitters: { ga4() {}, meta() {}, pinterest() {}, firstParty() {} },
      onEmit: (r) => emitted.push(r),
    })
    assert.deepEqual(handle.matchedRuleIds, ['meta-spring-cta'])
    matchEnv.click(spanChild)
    assert.equal(emitted.length, 1)
    assert.deepEqual(emitted[0].params, {
      ad: 'ad_200',
      campaign: 'spring_942',
      comp: 'whatsapp_cta',
    })
    assert.deepEqual(emitted[0].query, {
      utm_source: 'meta',
      utm_campaign: 'spring_942',
      ad_id: 'ad_200',
    })
    handle.destroy()
  })

  it('pauses and resets view continuous visibility timer immediately on hidden tab (process_view 50% / 3s)', () => {
    const clock = new FakeClock()
    const storage = new FakeStorage()
    const env = createFakeEnv('https://www.365d4u.com/custom365d')
    const section = makeElement('section', 'custom_process_section')
    env.elements.push(section)
    const emitted: TrackingRuleDispatchRecord[] = []

    const rule: PublishedTrackingRule = {
      id: 'process-view-3s',
      enabled: true,
      scope: { surfaces: ['web'], path_patterns: ['/custom365d'] },
      trigger: {
        type: 'view',
        track_id: 'custom_process_section',
        threshold: 0.5,
        min_ms: 3000,
        once_per_page: true,
      },
      emit: { event_name: 'process_view', targets: ['ga4', 'meta', 'first_party'] },
    }

    const handle = mountTrackingRulesEngine({
      rules: [rule],
      window: env.win,
      document: env.doc,
      sessionStorage: storage,
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      IntersectionObserver: env.FakeIntersectionObserver,
      emitters: { ga4() {}, meta() {}, pinterest() {}, firstParty() {} },
      onEmit: (r) => emitted.push(r),
    })

    assert.equal(env.ioObservers.length, 1)
    const io = env.ioObservers[0]!
    // Below threshold -> does not start timer
    io.trigger(section as unknown as Element, true, 0.3)
    clock.advance(5000)
    assert.equal(emitted.length, 0)

    // Intersecting >= 0.5 for 2000ms, then tab switches to hidden -> continuous timer resets to 0
    io.trigger(section as unknown as Element, true, 0.65)
    clock.advance(2000)
    assert.equal(emitted.length, 0)
    env.setVisibility('hidden')
    clock.advance(5000)
    assert.equal(emitted.length, 0)

    // Returning to visible starts a fresh 3000ms continuous timer
    env.setVisibility('visible')
    clock.advance(2500)
    assert.equal(emitted.length, 0)
    clock.advance(500)
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0]!.eventName, 'process_view')

    // Leaving and re-entering does not double-fire when once_per_page: true
    io.trigger(section as unknown as Element, false, 0)
    io.trigger(section as unknown as Element, true, 0.9)
    clock.advance(4000)
    assert.equal(emitted.length, 1)

    handle.destroy()
  })

  it('accumulates dwell foreground duration, pauses in background, resumes on visible, and fires once (engaged_time 30s)', () => {
    const clock = new FakeClock()
    const storage = new FakeStorage()
    const env = createFakeEnv('https://www.365d4u.com/product-category/high-custom')
    const emitted: TrackingRuleDispatchRecord[] = []

    const rule: PublishedTrackingRule = {
      id: 'engaged-30s',
      enabled: true,
      scope: { surfaces: ['web'] },
      trigger: { type: 'dwell', seconds: 30, once_per_session: true },
      emit: { event_name: 'engaged_time', targets: ['ga4', 'meta', 'first_party'] },
    }

    const handle = mountTrackingRulesEngine({
      rules: [rule],
      window: env.win,
      document: env.doc,
      sessionStorage: storage,
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      emitters: { ga4() {}, meta() {}, pinterest() {}, firstParty() {} },
      onEmit: (r) => emitted.push(r),
    })

    // 20s visible -> not yet 30s
    clock.advance(20_000)
    assert.equal(emitted.length, 0)

    // 60s hidden -> paused, must NOT fire
    env.setVisibility('hidden')
    clock.advance(60_000)
    assert.equal(emitted.length, 0)

    // Return to visible -> needs remaining 10s
    env.setVisibility('visible')
    clock.advance(9_000)
    assert.equal(emitted.length, 0)
    clock.advance(1_000)
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0]!.eventName, 'engaged_time')

    // Extra time does not re-fire
    clock.advance(60_000)
    assert.equal(emitted.length, 1)
    handle.destroy()
  })

  it('tracks page_depth (next_page) strictly excluding reload, auto-redirect, and query/hash-only changes', () => {
    const storage = new FakeStorage()
    const emitted: TrackingRuleDispatchRecord[] = []
    const rule: PublishedTrackingRule = {
      id: 'next-page-2',
      enabled: true,
      scope: { surfaces: ['web'] },
      trigger: { type: 'page_depth', min_pages: 2, once_per_session: true },
      emit: {
        event_name: 'next_page',
        targets: ['ga4', 'meta', 'first_party'],
        params: { path: '{{page_path}}' },
      },
    }

    const visit = (url: string, extra?: { isReload?: boolean; isRedirect?: boolean }) => {
      const env = createFakeEnv(url)
      const h = mountTrackingRulesEngine({
        rules: [rule],
        url,
        isReload: extra?.isReload,
        isRedirect: extra?.isRedirect,
        window: env.win,
        document: env.doc,
        sessionStorage: storage,
        emitters: { ga4() {}, meta() {}, pinterest() {}, firstParty() {} },
        onEmit: (r) => emitted.push(r),
      })
      h.destroy()
    }

    // 1. Entry page
    visit('https://www.365d4u.com/custom365d')
    assert.equal(emitted.length, 0)

    // 2. Query-only change -> same canonical path, still 1
    visit('https://www.365d4u.com/custom365d?utm_campaign=spring&sort=price')
    assert.equal(emitted.length, 0)

    // 3. Hash-only + trailing slash -> same canonical path, still 1
    visit('https://www.365d4u.com/custom365d/#contact')
    assert.equal(emitted.length, 0)

    // 4. Page refresh -> still 1
    visit('https://www.365d4u.com/custom365d', { isReload: true })
    assert.equal(emitted.length, 0)

    // 5. Automatic redirect -> replaces previous entry, still 1
    visit('https://www.365d4u.com/product-category/high-custom', { isRedirect: true })
    assert.equal(emitted.length, 0)

    // 6. Genuine 2nd distinct public page -> fires ONCE!
    visit('https://www.365d4u.com/product-category/high-custom/pendant')
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0]!.eventName, 'next_page')
    assert.deepEqual(emitted[0]!.params, { path: '/product-category/high-custom/pendant' })

    // 7. 3rd distinct page -> suppressed by once_per_session
    visit('https://www.365d4u.com/shop')
    assert.equal(emitted.length, 1)
  })

  it('supports scroll, product_depth (for /product/* and /products/*), video_play milestones, dedupe_window_sec, and error isolation', () => {
    const clock = new FakeClock()
    const storage = new FakeStorage()
    const emitted: TrackingRuleDispatchRecord[] = []
    const rules: PublishedTrackingRule[] = [
      {
        id: 'scroll-50',
        enabled: true,
        scope: { surfaces: ['web'] },
        trigger: { type: 'scroll', percent: 50, once_per_page: true },
        emit: { event_name: 'scroll_half', targets: ['ga4'] },
      },
      {
        id: 'prod-depth-2',
        enabled: true,
        scope: { surfaces: ['web'] },
        trigger: { type: 'product_depth', min_products: 2, once_per_session: true },
        emit: {
          event_name: 'deep_product_browse',
          targets: ['ga4'],
          params: { handle: '{{product_handle}}' },
        },
      },
      {
        id: 'video-50',
        enabled: true,
        scope: { surfaces: ['web'] },
        trigger: { type: 'video_play', track_id: 'product_video', milestone_percent: 50, once_per_page: true },
        emit: { event_name: 'video_midpoint', targets: ['ga4'] },
      },
      {
        id: 'deduped-click',
        enabled: true,
        scope: { surfaces: ['web'] },
        trigger: { type: 'click', track_id: 'get_price_cta', once_per_page: false },
        emit: { event_name: 'quote_tap', targets: ['ga4'], dedupe_window_sec: 10 },
      },
    ]

    const env1 = createFakeEnv('https://www.365d4u.com/product/iced-pendant')
    const videoWrap = makeElement('div', 'product_video')
    const videoEl = makeElement('video', undefined, videoWrap)
    const ctaBtn = makeElement('button', 'get_price_cta')
    env1.elements.push(videoWrap, ctaBtn)

    const h1 = mountTrackingRulesEngine({
      rules,
      window: env1.win,
      document: env1.doc,
      sessionStorage: storage,
      now: clock.now,
      emitters: {
        ga4() {
          throw new Error('simulated vendor error must not break execution')
        },
        meta() {},
        pinterest() {},
        firstParty() {},
      },
      onEmit: (r) => emitted.push(r),
    })

    // Scroll 40% -> no fire; scroll 55% -> fires once
    env1.scrollTo(480, 2000, 800) // 480 / 1200 = 40%
    assert.equal(emitted.length, 0)
    env1.scrollTo(660, 2000, 800) // 660 / 1200 = 55%
    assert.equal(emitted.filter((e) => e.eventName === 'scroll_half').length, 1)

    // Video timeupdate 30% -> no fire; 55% -> fires once
    videoEl.duration = 100
    videoEl.currentTime = 30
    videoEl.dispatchEvent('timeupdate')
    assert.equal(emitted.filter((e) => e.eventName === 'video_midpoint').length, 0)
    videoEl.currentTime = 55
    videoEl.dispatchEvent('timeupdate')
    assert.equal(emitted.filter((e) => e.eventName === 'video_midpoint').length, 1)

    // Click dedupe_window_sec = 10s
    env1.click(ctaBtn)
    clock.advance(5_000)
    env1.click(ctaBtn) // suppressed within 10s window
    assert.equal(emitted.filter((e) => e.eventName === 'quote_tap').length, 1)
    clock.advance(6_000)
    env1.click(ctaBtn) // allowed after 11s
    assert.equal(emitted.filter((e) => e.eventName === 'quote_tap').length, 2)
    h1.destroy()

    // 2nd distinct product -> product_depth triggers with resolved {{product_handle}}
    const env2 = createFakeEnv('https://www.365d4u.com/product/cuban-chain')
    const h2 = mountTrackingRulesEngine({
      rules,
      window: env2.win,
      document: env2.doc,
      sessionStorage: storage,
      now: clock.now,
      emitters: { ga4() {}, meta() {}, pinterest() {}, firstParty() {} },
      onEmit: (r) => emitted.push(r),
    })
    const depthEvents = emitted.filter((e) => e.eventName === 'deep_product_browse')
    assert.equal(depthEvents.length, 1)
    assert.deepEqual(depthEvents[0]!.params, { handle: 'cuban-chain' })
    h2.destroy()
  })

  it('dispatches clean first_party StoreTrackingRuleEventRequest payload and BFF proxy validates & forwards anonymously', async () => {
    const storage = new FakeStorage()
    const env = createFakeEnv(
      'https://www.365d4u.com/custom365d?utm_campaign=spring&ad_id=ad7&secret=never_leak'
    )
    const btn = makeElement('a', 'whatsapp_cta')
    env.elements.push(btn)

    const gaCalls: unknown[] = []
    const metaCalls: unknown[] = []
    const pinCalls: unknown[] = []
    const fpPayloads: StoreTrackingRuleEventRequest[] = []

    const rule: PublishedTrackingRule = {
      id: 'wa-lead',
      enabled: true,
      scope: { surfaces: ['web'], path_patterns: ['/custom365d'] },
      trigger: { type: 'click', track_id: 'whatsapp_cta', once_per_page: true },
      emit: {
        event_name: 'wa_custom_tap',
        meta_event_name: 'Lead',
        meta_custom_event: false,
        targets: ['ga4', 'meta', 'pinterest', 'first_party'],
        params: { campaign: '{{utm_campaign}}', comp: '{{track_id}}' },
      },
    }

    const handle = mountTrackingRulesEngine({
      rules: [rule],
      window: env.win,
      document: env.doc,
      sessionStorage: storage,
      emitters: {
        ga4: (x) => gaCalls.push(x),
        meta: (x) => metaCalls.push(x),
        pinterest: (x) => pinCalls.push(x),
        firstParty: (p) => fpPayloads.push(p),
      },
    })

    env.click(btn)
    handle.destroy()

    assert.equal(gaCalls.length, 1)
    assert.equal(metaCalls.length, 1)
    assert.equal((metaCalls[0] as { customEvent?: boolean; eventName: string }).customEvent, false)
    assert.equal((metaCalls[0] as { eventName: string }).eventName, 'Lead')
    assert.equal(pinCalls.length, 1)
    assert.equal(fpPayloads.length, 1)

    const payload = fpPayloads[0]!
    assert.equal(payload.rule_id, 'wa-lead')
    assert.equal(payload.event_name, 'wa_custom_tap')
    assert.equal(payload.source, 'web')
    assert.match(payload.event_id, /^rule_/)
    assert.doesNotMatch(payload.page_url, /secret|never_leak/)
    assert.equal('metadata' in payload, false)
    assert.equal('items' in payload, false)
    assert.equal('attribution' in payload, false)

    // Verify BFF POST /api/tracking/events accepts StoreTrackingRuleEventRequest and forwards anonymously
    const captured: { body: Record<string, unknown> | null; headers: Headers | null } = {
      body: null,
      headers: null,
    }
    const mockFetch: typeof fetch = async (_url, init) => {
      captured.body = JSON.parse(String(init?.body))
      captured.headers = new Headers(init?.headers)
      return Response.json({ event_id: payload.event_id, queued: true }, { status: 202 })
    }
    const bffEnv = {
      APP_ORIGIN: 'https://www.365d4u.com',
      MEDUSA_BACKEND_URL: 'https://api.365d4u.com',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
    }
    const okRes = await handleTrackingEventsPost(
      new Request('https://www.365d4u.com/api/tracking/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://www.365d4u.com',
          Cookie: 'd4u_access_token=should_not_be_forwarded',
        },
        body: JSON.stringify(payload),
      }),
      { env: bffEnv, fetchImpl: mockFetch }
    )
    assert.equal(okRes.status, 202)
    assert.deepEqual(await okRes.json(), { event_id: payload.event_id, queued: true })
    assert.equal(captured.body?.['rule_id'], 'wa-lead')
    assert.equal(captured.headers?.get('authorization'), null)

    // BFF must reject restricted paths, standard metadata/items, server events, and reserved event_ids
    for (const [badPatch, expectedStatus] of [
      [{ metadata: { channel: 'whatsapp' } }, 400],
      [{ items: [{ item_id: 'v1', quantity: 1 }] }, 400],
      [{ page_url: 'https://www.365d4u.com/sms-consent' }, 400],
      [{ page_url: 'https://www.365d4u.com/checkout' }, 400],
      [{ event_name: 'purchase' }, 403],
      [{ event_id: 'std_pay_forged' }, 403],
    ] as const) {
      const badRes = await handleTrackingEventsPost(
        new Request('https://www.365d4u.com/api/tracking/events', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://www.365d4u.com',
          },
          body: JSON.stringify({ ...payload, ...badPatch }),
        }),
        { env: bffEnv, fetchImpl: mockFetch }
      )
      assert.equal(badRes.status, expectedStatus, JSON.stringify(badPatch))
    }
  })

  it('sanitizes tracking config backward-compatibly and notifies runtime subscribers on refresh', () => {
    const legacy = sanitizeStoreTrackingPublicConfig({
      version: 3,
      updated_at: '2026-12-28T00:00:00.000Z',
      environment: 'production',
      channels: {},
      site_verifications: [],
    })
    assert.equal(legacy.rules_version, 0)
    assert.deepEqual(legacy.rules, [])

    const withRules = sanitizeStoreTrackingPublicConfig({
      version: 4,
      rules_version: 2,
      rules: [
        {
          id: 'ok-rule',
          enabled: true,
          scope: { surfaces: ['web'] },
          trigger: { type: 'page_depth', min_pages: 2, once_per_session: true },
          emit: { event_name: 'next_page', targets: ['ga4'] },
        },
        {
          id: 'bad-restricted',
          enabled: true,
          scope: { surfaces: ['web'], path_patterns: ['/sms-consent'] },
          trigger: { type: 'dwell', seconds: 30 },
          emit: { event_name: 'engaged_time', targets: ['ga4'] },
        },
      ],
      updated_at: '2026-12-28T00:00:00.000Z',
      environment: 'production',
      channels: {},
      site_verifications: [],
    })
    assert.equal(withRules.rules_version, 2)
    assert.deepEqual(withRules.rules?.map((r) => r.id), ['ok-rule'])

    const seenVersions: Array<number | undefined> = []
    const unsub = subscribeRuntimeTrackingConfig((cfg) => {
      seenVersions.push(cfg?.rules_version)
    })
    setRuntimeTrackingConfig(withRules)
    unsub()
    assert.deepEqual(seenVersions, [2])
  })

  it('verifies all 18 TRACKING_COMPONENT_REGISTRY IDs are mounted across apps/web and apps/lp', () => {
    assert.equal(TRACKING_COMPONENT_REGISTRY.length, 18)
    for (const component of TRACKING_COMPONENT_REGISTRY) {
      const root = component.surface === 'lp' ? '../lp/src' : './src'
      const out = execFileSync('grep', ['-rn', component.id, root], {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
      })
      assert.ok(out.trim().length > 0, `Missing data-track-id="${component.id}" in ${root}`)
    }
    // Verify /custom365d explicitly carries custom_process_section
    const custom365d = readFileSync(
      new URL('../src/app/custom365d/page.tsx', import.meta.url),
      'utf8'
    )
    assert.match(custom365d, /data-track-id="custom_process_section"/)
  })
})
