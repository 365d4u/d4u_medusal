import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import ts from 'typescript'
import {
  parseSiteBehaviorIngestRequest,
  type SiteBehaviorEvent,
} from '../../../packages/contracts/src/inquiry-tracking.ts'
import { DEFAULT_CONTACT_CHANNELS_VIEW } from '../src/lib/contact-channels.ts'
import { handleTrackingBehaviorPost } from '../src/lib/tracking/behavior-bff.ts'
import {
  SITE_BEHAVIOR_SESSION_IDLE_MS,
  classifyContactLinkTarget,
  classifyCopyContactBehavior,
  classifyPanelOpenBehavior,
  createModuleVisibilityTracker,
  getActiveBehaviorVisitForTests,
  isBehaviorSensitivePath,
  recordBehaviorNavigation,
  recordContactLinkBehavior,
  recordCopyContactBehavior,
  recordPanelOpenBehavior,
  resetSiteBehaviorCollectorForTests,
  type BehaviorStorageAdapter,
} from '../src/lib/tracking/behavior.ts'
import { contactCopyListener } from '../src/lib/tracking/contact-copy.ts'
import {
  resetAttributionSyncCacheForTests,
  resetMetaPixelStateForTests,
  setTrackingAdaptersForTests,
  trackOpenContactWidget,
  type DispatchedWebEvent,
} from '../src/lib/tracking/index.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

function createMemoryStorage(): BehaviorStorageAdapter & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

function loadTsxModule<T>(relPath: string, mocks: Record<string, unknown> = {}): T {
  const source = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as T }
  const req = (spec: string) => {
    if (spec === 'react') return React
    if (spec in mocks) return mocks[spec]
    throw new Error(`Unexpected import ${spec} in ${relPath}`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(
    req,
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

const VALID_ANON_ID = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  resetSiteBehaviorCollectorForTests()
  resetAttributionSyncCacheForTests()
  resetMetaPixelStateForTests()
  Object.assign(globalThis, {
    window: {
      location: {
        origin: 'https://testmedusa.365d4u.com',
        hostname: 'testmedusa.365d4u.com',
        pathname: '/custom365d',
        search: '',
        hash: '',
      },
    },
    document: {
      cookie: '',
      referrer: '',
      visibilityState: 'visible',
    },
  })
})

it('records the in-app order support drawer once per DOM click as a direct live chat inquiry', () => {
  const input = { opensLiveChatDrawer: true, placement: 'pdp_custom_cta', pathname: '/product/ring',
    domEvent: new Event('click'), storage: createMemoryStorage(), anonymousId: VALID_ANON_ID, onEvent() {} }
  const click = recordContactLinkBehavior(input)
  assert.equal(click?.event_name, 'inquiry_click')
  assert.equal(click?.channel, 'live_chat')
  assert.equal(click?.target_type, 'direct_chat')
  assert.equal(click?.action, 'click')
  assert.equal(recordContactLinkBehavior(input), null)
})

describe('Item 951 Stage 2: Contact target classification & StatementVideo / TrackedContactLink', () => {
  it('classifies StatementVideo livestream links strictly as live_stream (never social_profile or direct_chat)', () => {
    const urls = [
      'https://www.tiktok.com/@365d4u/live',
      'https://www.tiktok.com/@365d4u',
      'https://www.instagram.com/365d4u/',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://live.example.test/room/42',
    ]
    for (const href of urls) {
      const result = classifyContactLinkTarget({
        href,
        targetHint: 'live_stream',
        placement: 'livestream_widget',
      })
      assert.equal(result.event_name, 'contact_other', `livestream ${href} must not be inquiry_click`)
      assert.equal(result.action, 'click')
      assert.equal(result.target_type, 'live_stream')
    }

    // Even without targetHint, placement="livestream_widget" classifies as live_stream.
    const byPlacement = classifyContactLinkTarget({
      href: 'https://www.tiktok.com/@365d4u',
      placement: 'livestream_widget',
    })
    assert.equal(byPlacement.event_name, 'contact_other')
    assert.equal(byPlacement.target_type, 'live_stream')
    assert.equal(byPlacement.channel, 'social')

    // Recorded official update video classifies as video.
    const video = classifyContactLinkTarget({
      href: 'https://img.3654u.top/c365/r2/15372874/2026/12/official-account-update-web.mp4',
      targetHint: 'video',
      placement: 'statement_video',
    })
    assert.equal(video.event_name, 'contact_other')
    assert.equal(video.target_type, 'video')
  })

  it('classifies SMS, WhatsApp, Instagram DM vs profile, Messenger, phone, email, video, live, panel, copy, and unknown strictly by verified href', () => {
    // Verified direct_chat (inquiry_click)
    assert.deepEqual(classifyContactLinkTarget({ href: 'sms:+19298727151' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'sms',
      target_type: 'direct_chat',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'imessage:+19298727151' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'sms',
      target_type: 'direct_chat',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://wa.me/16173097363' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'whatsapp',
      target_type: 'direct_chat',
    })
    assert.deepEqual(
      classifyContactLinkTarget({ href: 'https://api.whatsapp.com/send?phone=16173097363' }),
      {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'whatsapp',
        target_type: 'direct_chat',
      }
    )
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://ig.me/m/365d4u' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'instagram',
      target_type: 'direct_chat',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.instagram.com/direct/t/12345/' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'instagram',
      target_type: 'direct_chat',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://m.me/365d4u' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'messenger',
      target_type: 'direct_chat',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.messenger.com/t/365d4u' }), {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'messenger',
      target_type: 'direct_chat',
    })

    // Social profiles MUST NEVER be classified as direct_chat
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.instagram.com/365d4u/' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'instagram',
      target_type: 'social_profile',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.instagram.com/p/ABC123/' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'instagram',
      target_type: 'social_profile',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.tiktok.com/@365d4u' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'social_profile',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.facebook.com/365d4u' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'social_profile',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.youtube.com/@365d4u' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'social_profile',
    })

    // Livestream & video URLs
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.instagram.com/365d4u/live/' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'instagram',
      target_type: 'live_stream',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.tiktok.com/@365d4u/live' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'live_stream',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.youtube.com/live/xyz123' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'live_stream',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'https://www.youtube.com/watch?v=abc' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'video',
    })

    // Phone & Email
    assert.deepEqual(classifyContactLinkTarget({ href: 'tel:+16173097891' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'phone',
      target_type: 'phone',
    })
    assert.deepEqual(classifyContactLinkTarget({ href: 'mailto:support@365d4u.com' }), {
      event_name: 'contact_other',
      action: 'click',
      channel: 'email',
      target_type: 'email',
    })

    // Unverified / unknown links (including bare whatsapp.com / messenger.com roots)
    for (const href of [
      'https://linktr.ee/365d4u',
      'https://www.whatsapp.com/',
      'https://wa.me/',
      'https://www.messenger.com/',
      'https://ig.me/',
      '/contact',
      'not-a-url',
    ]) {
      const classified = classifyContactLinkTarget({ href })
      assert.equal(classified.event_name, 'contact_other', `expected contact_other for ${href}`)
      assert.equal(classified.target_type, 'unknown', `expected unknown target_type for ${href}`)
    }

    // Panel open & copy
    assert.deepEqual(classifyPanelOpenBehavior(), {
      event_name: 'contact_other',
      action: 'open_panel',
      channel: 'unknown',
      target_type: 'panel_open',
    })
    assert.deepEqual(classifyCopyContactBehavior(), {
      event_name: 'contact_other',
      action: 'copy',
      channel: 'unknown',
      target_type: 'copy',
    })
  })

  it('TrackedContactLink preserves legacy GA4/Meta trackContact untouched while emitting v2 behavior without duplicating inquiry_click to GA4/Meta', () => {
    const legacyContacts: unknown[] = []
    const behaviorCalls: unknown[] = []
    const { TrackedContactLink } = loadTsxModule<{
      TrackedContactLink: (props: Record<string, unknown>) => React.ReactElement<{
        onClick?: (event: unknown) => void
      }>
    }>('src/components/tracking/TrackedContactLink.tsx', {
      '@/lib/tracking': {
        contactChannelForHref: (href: string) =>
          href.includes('tiktok.com')
            ? 'tiktok'
            : href.includes('instagram.com')
              ? 'instagram'
              : href.startsWith('sms:')
                ? 'sms'
                : undefined,
        trackContact: (payload: unknown) => {
          legacyContacts.push(payload)
        },
        recordContactLinkBehavior: (payload: unknown) => {
          behaviorCalls.push(payload)
        },
      },
    })

    // 1. StatementVideo livestream link: legacy keeps existing social channel, v2 receives targetHint='live_stream'
    const liveEl = TrackedContactLink({
      placement: 'livestream_widget',
      targetType: 'live_stream',
      href: 'https://www.tiktok.com/@365d4u/live',
    })
    liveEl.props.onClick?.({ nativeEvent: {} })
    assert.equal(legacyContacts.length, 1)
    assert.deepEqual(legacyContacts[0], {
      channel: 'social',
      placement: 'livestream_widget',
      pageType: undefined,
      productId: undefined,
      productHandle: undefined,
    })
    assert.equal(behaviorCalls.length, 1)
    assert.equal((behaviorCalls[0] as Record<string, unknown>).targetHint, 'live_stream')

    // 2. Instagram profile link with channel='instagram': still classified as social_profile in v2!
    const igEl = TrackedContactLink({
      placement: 'header_footer',
      channel: 'instagram',
      href: 'https://www.instagram.com/365d4u/',
    })
    igEl.props.onClick?.({ nativeEvent: {} })
    assert.equal(legacyContacts.length, 2)
    assert.equal(behaviorCalls.length, 2)
    assert.equal(
      classifyContactLinkTarget({
        href: (behaviorCalls[1] as { href: string }).href,
        placement: 'header_footer',
      }).target_type,
      'social_profile'
    )

    // 3. Direct SMS click: never emits inquiry_click to GA4/Meta adapters
    const gaEvents: DispatchedWebEvent[] = []
    setTrackingAdaptersForTests([
      {
        name: 'ga4',
        isEnabled: () => true,
        track(ev) {
          gaEvents.push(ev)
        },
      },
    ])
    const storage = createMemoryStorage()
    const behaviorEvents: SiteBehaviorEvent[] = []
    const clickDomEvent = new Event('click')
    recordContactLinkBehavior({
      href: 'sms:+19298727151',
      placement: 'custom365d_notice',
      pathname: '/custom365d',
      domEvent: clickDomEvent,
      storage,
      anonymousId: VALID_ANON_ID,
      onEvent: (ev) => behaviorEvents.push(ev),
    })
    // Same DOM click event fired by a second listener -> deduplicated!
    recordContactLinkBehavior({
      href: 'sms:+19298727151',
      placement: 'custom365d_notice',
      pathname: '/custom365d',
      domEvent: clickDomEvent,
      storage,
      anonymousId: VALID_ANON_ID,
      onEvent: (ev) => behaviorEvents.push(ev),
    })
    // Second genuine user click -> new event_key!
    recordContactLinkBehavior({
      href: 'sms:+19298727151',
      placement: 'custom365d_notice',
      pathname: '/custom365d',
      domEvent: new Event('click'),
      storage,
      anonymousId: VALID_ANON_ID,
      onEvent: (ev) => behaviorEvents.push(ev),
    })

    const clicks = behaviorEvents.filter((e) => e.event_name === 'inquiry_click')
    assert.equal(clicks.length, 2)
    assert.notEqual(clicks[0].event_key, clicks[1].event_key)
    assert.equal(gaEvents.length, 0)
  })
})

describe('Item 951 Stage 2: Frozen attribution, sessions, module_view & next_page', () => {
  it('freezes Ad A across pages, starts independent session on Ad B, never inherits ad on organic return, and splits session after 30 min idle', () => {
    const storage = createMemoryStorage()
    const events: SiteBehaviorEvent[] = []
    let now = Date.parse('2026-12-28T10:00:00+08:00')
    const opts = {
      storage,
      anonymousId: VALID_ANON_ID,
      nowMs: () => now,
      origin: 'https://testmedusa.365d4u.com',
      onEvent: (ev: SiteBehaviorEvent) => events.push(ev),
    }

    // 1. Arrive from Ad A on /custom365d
    recordBehaviorNavigation({
      ...opts,
      pathname: '/custom365d',
      search: '?ad_account_id=10001&ad_id=20001&utm_source=ig&utm_medium=paid&utm_campaign=custom',
      isDocumentEntry: true,
      navigationType: 'navigate',
    })
    const adASessionId = getActiveBehaviorVisitForTests()!.session_id

    // 2. Navigate cross-page to /product/ring without ad query -> retains Ad A + landing_page=/custom365d + emits next_page
    now += 5_000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product/ring',
      search: '',
      isDocumentEntry: false,
      navigationType: 'navigate',
    })
    assert.equal(events.length, 3) // page_view(/custom365d), page_view(/product/ring), next_page(/product/ring)
    assert.equal(events[1].event_name, 'page_view')
    assert.equal(events[1].session_id, adASessionId)
    assert.equal(events[1].landing_page, '/custom365d')
    assert.equal(events[1].page_path, '/product/ring')
    assert.equal(events[1].ad_account_id, '10001')
    assert.equal(events[1].ad_id, '20001')
    assert.equal(events[1].visit_kind, 'ad')
    assert.equal(events[2].event_name, 'next_page')
    assert.equal(events[2].sequence, 3)

    // 3. Click WhatsApp on /product/ring -> carries frozen Ad A and sequence 4
    now += 2_000
    recordContactLinkBehavior({
      ...opts,
      href: 'https://wa.me/16173097363',
      placement: 'pdp_custom_cta',
      pathname: '/product/ring',
    })
    assert.equal(events[3].event_name, 'inquiry_click')
    assert.equal(events[3].ad_id, '20001')
    assert.equal(events[3].landing_page, '/custom365d')
    assert.equal(events[3].page_path, '/product/ring')
    assert.equal(events[3].sequence, 4)

    // 4. New Ad B arrival -> starts brand new session with frozen Ad B
    now += 10_000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product-category/high-custom',
      search: '?ad_account_id=10001&ad_id=20002',
      isDocumentEntry: false,
      navigationType: 'navigate',
    })
    const adBSessionId = getActiveBehaviorVisitForTests()!.session_id
    assert.notEqual(adBSessionId, adASessionId)
    assert.equal(events[4].session_id, adBSessionId)
    assert.equal(events[4].sequence, 1)
    assert.equal(events[4].ad_id, '20002')
    assert.equal(events[4].landing_page, '/product-category/high-custom')

    // 5. Organic document return (empty/external referrer, no ad params) -> new organic session, ZERO ad fields
    now += 10_000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/custom365d',
      search: '',
      referrer: 'https://www.google.com/',
      isDocumentEntry: true,
      navigationType: 'navigate',
    })
    const organicSessionId = getActiveBehaviorVisitForTests()!.session_id
    assert.notEqual(organicSessionId, adBSessionId)
    assert.equal(events[5].visit_kind, 'organic')
    assert.equal(events[5].ad_id, undefined)
    assert.equal(events[5].ad_account_id, undefined)
    assert.equal(events[5].utm_source, undefined)

    // 6. 30-minute idle timeout -> starts a new session
    now += SITE_BEHAVIOR_SESSION_IDLE_MS
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product-category/high-custom/pendant',
      search: '',
      isDocumentEntry: false,
      navigationType: 'navigate',
    })
    const idleSplitSessionId = getActiveBehaviorVisitForTests()!.session_id
    assert.notEqual(idleSplitSessionId, organicSessionId)
    assert.equal(events[6].sequence, 1)
    assert.equal(events[6].visit_kind, 'organic')

    // Every single emitted event passes strict Stage 1 contract validation
    assert.equal(parseSiteBehaviorIngestRequest({ events }).length, events.length)
  })

  it('interrupts and resets module_view dwell timer when document goes to background (visibilityState !== visible)', () => {
    let visibility: DocumentVisibilityState = 'visible'
    let clockMs = 0
    const scheduled = new Map<number, { due: number; fn: () => void }>()
    let nextTimerId = 1
    const exposed: string[] = []

    const advance = (ms: number) => {
      clockMs += ms
      for (const [id, entry] of Array.from(scheduled.entries())) {
        if (entry.due <= clockMs) {
          scheduled.delete(id)
          entry.fn()
        }
      }
    }

    const tracker = createModuleVisibilityTracker({
      pathname: '/custom365d',
      dwellMs: 1000,
      getVisibilityState: () => visibility,
      setTimer: ((fn: () => void, delay: number) => {
        const id = nextTimerId++
        scheduled.set(id, { due: clockMs + delay, fn })
        return id as unknown as ReturnType<typeof setTimeout>
      }) as typeof setTimeout,
      clearTimer: ((id: ReturnType<typeof setTimeout>) => {
        scheduled.delete(id as unknown as number)
      }) as typeof clearTimeout,
      onModuleExposed: (id) => exposed.push(id),
    })

    // Below 50% visible -> does not start timer
    tracker.updateVisibility({
      componentId: 'first_screen',
      isIntersecting: true,
      intersectionRatio: 0.49,
    })
    advance(1500)
    assert.deepEqual(exposed, [])

    // Reach 50% visible -> starts 1000ms timer
    tracker.updateVisibility({
      componentId: 'first_screen',
      isIntersecting: true,
      intersectionRatio: 0.55,
    })
    advance(700)
    assert.deepEqual(exposed, [])

    // Switch tab to background at 700ms -> immediately cancels & resets timer to 0!
    visibility = 'hidden'
    tracker.handleVisibilityChange()
    advance(2000)
    assert.deepEqual(exposed, [])

    // Return to foreground -> must dwell a FULL 1000ms again (not remaining 300ms!)
    visibility = 'visible'
    tracker.handleVisibilityChange()
    advance(700)
    assert.deepEqual(exposed, [])
    advance(300)
    assert.deepEqual(exposed, ['first_screen'])

    // Subsequent re-entry does not duplicate first_screen on same page
    tracker.updateVisibility({
      componentId: 'first_screen',
      isIntersecting: false,
      intersectionRatio: 0,
    })
    tracker.updateVisibility({
      componentId: 'first_screen',
      isIntersecting: true,
      intersectionRatio: 1,
    })
    advance(1500)
    assert.deepEqual(exposed, ['first_screen'])
    tracker.dispose()
  })

  it('excludes page reload, automatic redirect (replace), and query/hash-only changes from next_page', () => {
    const storage = createMemoryStorage()
    const events: SiteBehaviorEvent[] = []
    let now = Date.parse('2026-12-28T11:00:00+08:00')
    const opts = {
      storage,
      anonymousId: VALID_ANON_ID,
      nowMs: () => now,
      onEvent: (ev: SiteBehaviorEvent) => events.push(ev),
    }

    // Initial landing
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product-category/high-custom',
      search: '?ad_account_id=10001&ad_id=20001',
      isDocumentEntry: true,
      navigationType: 'navigate',
    })

    // Query-only change (sort/filter) -> zero new events
    now += 1000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product-category/high-custom',
      search: '?sort=newest&sub=pendant',
      isDocumentEntry: false,
      navigationType: 'navigate',
    })
    assert.equal(events.length, 1)

    // Page reload on same page -> page_view only, NO next_page
    now += 1000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product-category/high-custom',
      search: '',
      isDocumentEntry: true,
      navigationType: 'reload',
    })
    assert.equal(events.length, 2)
    assert.equal(events.filter((e) => e.event_name === 'next_page').length, 0)

    // Automatic redirect (replace) to another path -> NO next_page
    now += 1000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product-category/high-custom/pendant',
      search: '',
      isDocumentEntry: false,
      navigationType: 'replace',
    })
    assert.equal(events.filter((e) => e.event_name === 'next_page').length, 0)

    // Genuine user navigation to a third page -> triggers next_page ONCE
    now += 1000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/product/diamond-cross',
      search: '',
      isDocumentEntry: false,
      navigationType: 'navigate',
    })
    assert.equal(events.filter((e) => e.event_name === 'next_page').length, 1)

    // Further navigation does not emit a second next_page
    now += 1000
    recordBehaviorNavigation({
      ...opts,
      pathname: '/custom365d',
      search: '',
      isDocumentEntry: false,
      navigationType: 'navigate',
    })
    assert.equal(events.filter((e) => e.event_name === 'next_page').length, 1)
  })
})

describe('Item 951 Stage 2: Strict sensitive route silence & BFF validation', () => {
  it('emits ZERO behavior events on /checkout, /pay, /payit, /account, /sms-consent, and all other sensitive routes', () => {
    const sensitiveRoutes = [
      '/checkout',
      '/checkout/return',
      '/pay',
      '/pay/secret-token-123',
      '/payit/abc',
      '/account',
      '/account/orders',
      '/auth/login',
      '/reset-password/tok',
      '/preview/landing',
      '/invoices/inv_1',
      '/payment-cards/card_1',
      '/share-collection/col_1',
      '/track/order_1',
      '/sms-consent',
      '/sms-consent/',
    ]
    const events: SiteBehaviorEvent[] = []
    const storage = createMemoryStorage()
    const onEvent = (ev: SiteBehaviorEvent) => events.push(ev)

    for (const pathname of sensitiveRoutes) {
      assert.equal(isBehaviorSensitivePath(pathname), true, `${pathname} must be sensitive`)
      ;(window.location as { pathname: string }).pathname = pathname
      recordBehaviorNavigation({ pathname, storage, onEvent })
      recordContactLinkBehavior({
        href: 'sms:+19298727151',
        placement: 'sms_consent',
        pathname,
        storage,
        onEvent,
      })
      recordPanelOpenBehavior({ placement: 'floating_contact_widget', pathname, storage, onEvent })
      recordCopyContactBehavior({ placement: 'sms_consent', pathname, storage, onEvent })
    }

    assert.deepEqual(events, [])

    // Verify contactCopyListener also emits zero behavior events on /sms-consent
    ;(window.location as { pathname: string }).pathname = '/sms-consent'
    let fetchCalls = 0
    ;(window as unknown as { fetch: typeof fetch }).fetch = (async () => {
      fetchCalls++
      return new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
    }) as typeof fetch
    const target = {
      closest: (selector: string) =>
        selector === '[data-contact-placement]' ? { getAttribute: () => 'sms_consent' } : null,
    }
    Object.assign(globalThis, { Element: function () {} })
    ;(window as unknown as { getSelection: () => unknown }).getSelection = () => ({
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: () => ({ commonAncestorContainer: target }),
      toString: () => '+1 (929) 872-7151',
    })
    const copyHandler = contactCopyListener(DEFAULT_CONTACT_CHANNELS_VIEW)
    copyHandler({ target, defaultPrevented: false } as unknown as ClipboardEvent)
    trackOpenContactWidget('widget_open')
    assert.equal(fetchCalls, 0)
  })

  it('BFF /api/tracking/behavior forwards pure validated JSON anonymously and blocks sensitive paths, PII, DNT/GPC, and env mismatches', async () => {
    const env = {
      APP_ORIGIN: 'https://testmedusa.365d4u.com',
      MEDUSA_BACKEND_URL: 'https://backend.invalid',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_behavior',
      BUSINESS_ENVIRONMENT: 'test',
    }
    const validEvent: SiteBehaviorEvent = {
      environment: 'test',
      event_key: '22222222-2222-4222-8222-222222222222',
      event_name: 'inquiry_click',
      occurred_at: '2026-12-28T10:00:00.000Z',
      anonymous_id: VALID_ANON_ID,
      session_id: '33333333-3333-4333-8333-333333333333',
      sequence: 2,
      landing_page: '/custom365d',
      page_path: '/custom365d',
      page_version: 'v2',
      component_id: 'custom365d_notice',
      action: 'click',
      channel: 'whatsapp',
      target_type: 'direct_chat',
      visit_kind: 'ad',
      ad_account_id: '10001',
      ad_id: '20001',
    }

    const makeReq = (body: unknown, extraHeaders: Record<string, string> = {}) =>
      new Request('https://testmedusa.365d4u.com/api/tracking/behavior', {
        method: 'POST',
        headers: {
          Origin: 'https://testmedusa.365d4u.com',
          'Content-Type': 'application/json',
          Cookie: 'd4u_cust_at=secret_token; d4u_cust_rt=secret_refresh',
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      })

    // 1. Valid payload (single, array, { events }) forwarded anonymously without cookies
    const forwarded: Array<{ url: string; headers: Record<string, string>; body: unknown }> = []
    const mockFetch: typeof fetch = (async (input, init) => {
      forwarded.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? '{}')),
      })
      return new Response(JSON.stringify({ accepted: 1 }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch

    for (const payload of [validEvent, [validEvent], { events: [validEvent] }]) {
      const res = await handleTrackingBehaviorPost(makeReq(payload), { env, fetchImpl: mockFetch })
      assert.equal(res.status, 202)
      assert.deepEqual(await res.json(), { accepted: 1 })
    }
    assert.equal(forwarded.length, 3)
    assert.equal(forwarded[0].url, 'https://backend.invalid/store/tracking/behavior')
    assert.equal(forwarded[0].headers['x-publishable-api-key'], 'pk_test_behavior')
    assert.equal(forwarded[0].headers.cookie, undefined)
    assert.equal(forwarded[0].headers.authorization, undefined)

    // 2. Reject sensitive paths (including /sms-consent) in body OR Referer
    for (const badPath of ['/checkout', '/pay/abc', '/payit/x', '/account', '/sms-consent']) {
      const res = await handleTrackingBehaviorPost(
        makeReq({ ...validEvent, page_path: badPath }),
        { env, fetchImpl: mockFetch }
      )
      assert.equal(res.status, 400, `expected 400 for body path ${badPath}`)

      const refRes = await handleTrackingBehaviorPost(
        makeReq(validEvent, { Referer: `https://testmedusa.365d4u.com${badPath}` }),
        { env, fetchImpl: mockFetch }
      )
      assert.equal(refRes.status, 400, `expected 400 for referer ${badPath}`)
    }

    // 3. Reject PII / extra fields
    for (const badBody of [
      { ...validEvent, email: 'user@example.com' },
      { ...validEvent, phone: '+19298727151' },
      { ...validEvent, customer_id: 'cus_12345' },
      { ...validEvent, href: 'https://wa.me/16173097363' },
      { ...validEvent, anonymous_id: 'customer_secret_1' },
    ]) {
      const res = await handleTrackingBehaviorPost(makeReq(badBody), {
        env,
        fetchImpl: mockFetch,
      })
      assert.equal(res.status, 400)
    }

    // 4. Reject environment mismatch with 403
    const mismatch = await handleTrackingBehaviorPost(
      makeReq({ ...validEvent, environment: 'production' }),
      { env, fetchImpl: mockFetch }
    )
    assert.equal(mismatch.status, 403)

    // 5. DNT / GPC / Preview return 202 { ignored: true } with zero upstream calls
    const countBefore = forwarded.length
    const privacyHeaders: Array<Record<string, string>> = [
      { dnt: '1' },
      { 'sec-gpc': '1' },
      { 'x-d4u-preview-mode': '1' },
    ]
    for (const headers of privacyHeaders) {
      const res = await handleTrackingBehaviorPost(makeReq(validEvent, headers), {
        env,
        fetchImpl: mockFetch,
      })
      assert.equal(res.status, 202)
      assert.deepEqual(await res.json(), { ignored: true })
    }
    assert.equal(forwarded.length, countBefore)
  })

  it('wires stable data-behavior-module markers across all 3 core landing pages and shared PDP components', () => {
    const checks: Array<[string, string[]]> = [
      ['src/app/custom365d/page.tsx', ['data-behavior-module="first_screen"', 'data-behavior-module="custom365d_gift_offer"']],
      ['src/components/hot/HighCustomHotCatalogView.tsx', ['data-behavior-module="first_screen"', 'data-behavior-module="high_custom_feed"', 'data-behavior-module="high_custom_footer_actions"']],
      ['src/components/catalog/CatalogBrowseView.tsx', ["'first_screen'", "'category_product_grid'"]],
      ['src/components/catalog/CategoryPageRenderer.tsx', ["'first_screen'", "'category_product_grid'"]],
      ['src/components/pdp/CustomProductDetailClient.tsx', ['data-behavior-module="first_screen"', 'data-behavior-module="pdp_editorial_details"']],
      ['src/components/pdp/ProductDetailClient.tsx', ['data-behavior-module="first_screen"', 'data-behavior-module="pdp_custom_process"']],
      ['src/components/pdp/ProductDeferredSections.tsx', ['data-behavior-module="pdp_policies"', 'data-behavior-module="pdp_discussion"', 'data-behavior-module="pdp_community"']],
      ['src/components/storefront/StatementVideo.tsx', ['targetType="live_stream"', "targetHint: 'video'"]],
    ]
    for (const [relPath, markers] of checks) {
      const src = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
      for (const marker of markers) {
        assert.ok(src.includes(marker), `Expected ${relPath} to contain ${marker}`)
      }
    }
  })
})
