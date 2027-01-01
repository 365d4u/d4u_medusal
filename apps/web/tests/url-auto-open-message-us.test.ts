import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CONTACT_URL_OPEN_SOURCE,
  MOBILE_BOTTOM_TABBAR_MAX_WIDTH_PX,
  MOBILE_BOTTOM_TABBAR_MEDIA_QUERY,
  MOBILE_BOTTOM_TABBAR_SELECTOR,
  cleanContactUrlTrigger,
  isAutoOpenContactExcludedPath,
  parseContactUrlTrigger,
  shouldAutoOpenFloatingContact,
  shouldFloatingContactYieldToMobileTabBar,
  shouldMobileTabBarClaimContactOpen,
  shouldTrackFloatingContactOpen,
} from '../src/lib/contact-url-trigger.ts'
import {
  consumeNoticeHandoff,
  hasPendingNoticeHandoff,
  rememberNoticeHandoff,
} from '../src/lib/chat-notice.ts'
import {
  openContactMenu,
  openFloatingContactWidget,
} from '../src/lib/floating-contact-bus.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

describe('URL auto-open Message Us trigger & silent replaceState cleanup (apps/web)', () => {
  it('detects ?contact=1 and cleans only contact while preserving attribution queries and unrelated hash', () => {
    const parsed = parseContactUrlTrigger({
      pathname: '/product/custom-pendant',
      search:
        '?contact=1&utm_source=ig_test&utm_medium=bio&utm_campaign=spring&fbclid=fb_123&gclid=g_456&epik=ep_789',
      hash: '#reviews',
    })
    assert.equal(parsed.triggered, true)
    assert.equal(parsed.hasQueryTrigger, true)
    assert.equal(parsed.hasHashTrigger, false)
    assert.equal(
      parsed.cleanedUrl,
      '/product/custom-pendant?utm_source=ig_test&utm_medium=bio&utm_campaign=spring&fbclid=fb_123&gclid=g_456&epik=ep_789#reviews'
    )

    const replaced: Array<{ state: unknown; unused: string; url: unknown }> = []
    const fakeState = { page: 'pdp' }
    const win = {
      location: {
        pathname: '/',
        search: '?contact=1&utm_source=ig_test',
        hash: '',
      },
      history: {
        state: fakeState,
        replaceState(state: unknown, unused: string, url?: string | URL | null) {
          replaced.push({ state, unused, url })
        },
      },
    }
    const res = cleanContactUrlTrigger(win)
    assert.equal(res.triggered, true)
    assert.equal(res.cleanedUrl, '/?utm_source=ig_test')
    assert.deepEqual(replaced, [
      { state: fakeState, unused: '', url: '/?utm_source=ig_test' },
    ])
  })

  it('detects #open-contact (case-insensitive) and removes only the hash while preserving all query params', () => {
    const parsed = parseContactUrlTrigger({
      pathname: '/shop',
      search: '?utm_source=ig&fbclid=fb_abc&gclid=g_xyz',
      hash: '#OPEN-CONTACT',
    })
    assert.equal(parsed.triggered, true)
    assert.equal(parsed.hasQueryTrigger, false)
    assert.equal(parsed.hasHashTrigger, true)
    assert.equal(
      parsed.cleanedUrl,
      '/shop?utm_source=ig&fbclid=fb_abc&gclid=g_xyz'
    )
  })

  it('cleans both ?contact=1 and #open-contact when both are present', () => {
    const parsed = parseContactUrlTrigger({
      pathname: '/',
      search: '?utm_source=ig&contact=1&fbclid=fb_999',
      hash: '#open-contact',
    })
    assert.equal(parsed.triggered, true)
    assert.equal(parsed.hasQueryTrigger, true)
    assert.equal(parsed.hasHashTrigger, true)
    assert.equal(parsed.cleanedUrl, '/?utm_source=ig&fbclid=fb_999')
  })

  it('ignores non-trigger URLs and does not call history.replaceState', () => {
    for (const loc of [
      { pathname: '/', search: '', hash: '' },
      { pathname: '/', search: '?contact=0&utm_source=ig', hash: '' },
      { pathname: '/', search: '?contact=true', hash: '' },
      { pathname: '/shop', search: '?utm_source=ig', hash: '#reviews' },
    ]) {
      let called = false
      const res = cleanContactUrlTrigger({
        location: loc,
        history: {
          state: null,
          replaceState() {
            called = true
          },
        },
      })
      assert.equal(res.triggered, false)
      assert.equal(called, false)
    }
  })

  it('strictly excludes all forbidden paths, hidden layoutMode, and 404 pages', () => {
    const forbiddenPaths = [
      '/checkout',
      '/checkout/return',
      '/pay',
      '/pay/tok_123',
      '/payit',
      '/payit/42/tok_abc',
      '/account',
      '/account/login',
      '/account/messages',
      '/cart',
      '/preview',
      '/preview/landing/spring',
      '/preview/category/chains',
      '/track',
      '/track/D4U-1001',
      '/tracking',
      '/tracking/order-123',
      '/sms-consent',
      '/_not-found',
      '/404',
      '',
    ]

    for (const route of forbiddenPaths) {
      assert.equal(
        isAutoOpenContactExcludedPath(route),
        true,
        `Expected ${route || '(empty)'} to be excluded`
      )
      assert.equal(
        shouldAutoOpenFloatingContact({
          mounted: true,
          layoutMode: 'default',
          routerPathname: route,
          browserPathname: route,
          location: { pathname: route || '/', search: '?contact=1', hash: '' },
        }),
        false,
        `Expected auto-open to be blocked on ${route || '(empty)'}`
      )
    }

    // Hidden layoutMode or 404 document also blocked on otherwise public path
    assert.equal(
      shouldAutoOpenFloatingContact({
        mounted: true,
        layoutMode: 'hidden',
        routerPathname: '/',
        browserPathname: '/',
        location: { pathname: '/', search: '?contact=1', hash: '' },
      }),
      false
    )
    assert.equal(
      shouldAutoOpenFloatingContact({
        mounted: true,
        layoutMode: 'default',
        routerPathname: '/missing-page',
        browserPathname: '/missing-page',
        location: { pathname: '/missing-page', search: '?contact=1', hash: '' },
        isNotFoundDocument: true,
      }),
      false
    )

    // Allowed storefront paths open cleanly
    for (const route of ['/', '/shop', '/product/custom-chain', '/contact', '/about']) {
      assert.equal(isAutoOpenContactExcludedPath(route), false)
      assert.equal(
        shouldAutoOpenFloatingContact({
          mounted: true,
          layoutMode: route === '/shop' ? 'listing' : route.startsWith('/product') ? 'pdp' : 'default',
          routerPathname: route,
          browserPathname: route,
          location: { pathname: route, search: '?contact=1', hash: '' },
        }),
        true,
        `Expected auto-open to succeed on ${route}`
      )
    }
  })

  it('yields to active/pending notice drawer and Live Chat drawer without consuming notice handoff', () => {
    const store = createMemoryStorage()
    const now = 1_700_000_000_000
    const token = 'G'.repeat(43)

    assert.equal(hasPendingNoticeHandoff(store, now), false)
    assert.equal(rememberNoticeHandoff(token, store, now), true)

    // Non-consuming peek detects pending handoff and leaves it intact for LiveChatProvider
    assert.equal(hasPendingNoticeHandoff(store, now + 5_000), true)
    assert.equal(store.map.size, 1)
    assert.deepEqual(consumeNoticeHandoff(store, now + 5_000), {
      kind: 'token',
      token,
    })
    assert.equal(hasPendingNoticeHandoff(store, now + 5_000), false)

    // Expired handoff returns false
    rememberNoticeHandoff(token, store, now)
    assert.equal(hasPendingNoticeHandoff(store, now + 121_000), false)

    // Gate skips auto-open when either Live Chat drawer or Notice drawer is active/pending
    assert.equal(
      shouldAutoOpenFloatingContact({
        mounted: true,
        layoutMode: 'default',
        routerPathname: '/',
        browserPathname: '/',
        location: { pathname: '/', search: '?contact=1', hash: '' },
        liveChatDrawerOpen: true,
        noticeDrawerActiveOrPending: false,
      }),
      false
    )
    assert.equal(
      shouldAutoOpenFloatingContact({
        mounted: true,
        layoutMode: 'default',
        routerPathname: '/',
        browserPathname: '/',
        location: { pathname: '/', search: '?contact=1', hash: '' },
        liveChatDrawerOpen: false,
        noticeDrawerActiveOrPending: true,
      }),
      false
    )
  })

  it('skips open_contact_widget tracking for source=url while preserving manual and other external opens', () => {
    assert.equal(shouldTrackFloatingContactOpen(CONTACT_URL_OPEN_SOURCE), false)
    assert.equal(shouldTrackFloatingContactOpen('url'), false)
    assert.equal(shouldTrackFloatingContactOpen(undefined), true)
    assert.equal(shouldTrackFloatingContactOpen(null), true)
    assert.equal(shouldTrackFloatingContactOpen('hero_banner'), true)
    assert.equal(shouldTrackFloatingContactOpen('manual'), true)
  })

  it('wires FloatingContactWidget and LiveChatProvider cleanly with zero backdrop-blur', () => {
    const widgetSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    const providerSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/live-chat/LiveChatProvider.tsx'),
      'utf8'
    )
    const helperSrc = readFileSync(
      path.join(WEB_ROOT, 'src/lib/contact-url-trigger.ts'),
      'utf8'
    )

    assert.match(widgetSrc, /shouldAutoOpenFloatingContact/)
    assert.match(widgetSrc, /cleanContactUrlTrigger/)
    assert.match(widgetSrc, /shouldTrackFloatingContactOpen/)
    assert.match(widgetSrc, /source:\s*CONTACT_URL_OPEN_SOURCE/)
    assert.match(providerSrc, /noticeDrawerOpen:\s*Boolean\(activeNoticeHandoff\)/)
    assert.match(providerSrc, /hasPendingNoticeHandoff:\s*\(\)\s*=>\s*hasPendingNoticeHandoff\(\)/)
    assert.doesNotMatch(widgetSrc, /backdrop-blur|backdrop-filter/i)
    assert.doesNotMatch(helperSrc, /backdrop-blur|backdrop-filter/i)
  })

  it('routes all contact open sources to MobileBottomTabBar on <768px with exact breakpoint parity, fallback when unmounted, and zero double-open', () => {
    // Exact Tailwind `md:hidden` (< 768px) breakpoint parity: no 768-1023px gap or double-open
    assert.equal(MOBILE_BOTTOM_TABBAR_MAX_WIDTH_PX, 767)
    assert.equal(MOBILE_BOTTOM_TABBAR_MEDIA_QUERY, '(max-width: 767px)')
    assert.equal(
      MOBILE_BOTTOM_TABBAR_SELECTOR,
      '[data-testid="mobile-bottom-tabbar"]'
    )
    assert.equal(openContactMenu, openFloatingContactWidget)

    // MobileBottomTabBar claims ALL sources whenever visible (<768px and allowed route)
    for (const source of [
      CONTACT_URL_OPEN_SOURCE,
      'hero_banner',
      'catalog_quote',
      'order_help',
      'manual',
      undefined,
      null,
    ]) {
      assert.equal(
        shouldMobileTabBarClaimContactOpen({
          visible: true,
          source,
        }),
        true,
        `Expected MobileBottomTabBar to claim source=${String(source)} when visible`
      )
      assert.equal(
        shouldMobileTabBarClaimContactOpen({
          visible: false,
          source,
        }),
        false,
        `Expected MobileBottomTabBar not to claim source=${String(source)} when hidden`
      )
    }

    // FloatingContactWidget yields whenever already defaultPrevented OR mobile TabBar is mounted & active (ALL sources)
    for (const source of [
      CONTACT_URL_OPEN_SOURCE,
      'hero_banner',
      'catalog_quote',
      'order_help',
      undefined,
    ]) {
      assert.equal(
        shouldFloatingContactYieldToMobileTabBar({
          defaultPrevented: true,
          source,
          isMobileViewport: false,
          hideTriggerForMobileTabBar: false,
          mobileTabBarMounted: false,
        }),
        true
      )
      assert.equal(
        shouldFloatingContactYieldToMobileTabBar({
          defaultPrevented: false,
          source,
          isMobileViewport: true,
          hideTriggerForMobileTabBar: true,
          mobileTabBarMounted: true,
        }),
        true,
        `Expected FloatingContactWidget to yield source=${String(source)} on mobile when TabBar is mounted`
      )

      // Desktop (>= 768px, including 768-1023px tablet and 1440px) does NOT yield -> opens desktop card
      assert.equal(
        shouldFloatingContactYieldToMobileTabBar({
          defaultPrevented: false,
          source,
          isMobileViewport: false,
          hideTriggerForMobileTabBar: true,
          mobileTabBarMounted: false,
        }),
        false
      )

      // Fallback: on mobile routes where TabBar is hidden (e.g. /track/*) or unmounted, FloatingContactWidget still opens
      assert.equal(
        shouldFloatingContactYieldToMobileTabBar({
          defaultPrevented: false,
          source,
          isMobileViewport: true,
          hideTriggerForMobileTabBar: true,
          mobileTabBarMounted: false,
        }),
        false
      )
      assert.equal(
        shouldFloatingContactYieldToMobileTabBar({
          defaultPrevented: false,
          source,
          isMobileViewport: true,
          hideTriggerForMobileTabBar: false,
          mobileTabBarMounted: true,
        }),
        false
      )
    }

    // Source wiring verification in MobileBottomTabBar and FloatingContactWidget
    const tabBarSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/MobileBottomTabBar.tsx'),
      'utf8'
    )
    const widgetSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )

    assert.match(tabBarSrc, /FLOATING_CONTACT_OPEN_EVENT/)
    assert.match(tabBarSrc, /MOBILE_BOTTOM_TABBAR_MEDIA_QUERY/)
    assert.match(tabBarSrc, /shouldMobileTabBarClaimContactOpen/)
    assert.match(tabBarSrc, /shouldTrackFloatingContactOpen/)
    assert.match(tabBarSrc, /suppressNextOpenTrackRef/)
    assert.match(tabBarSrc, /returnFocusElRef/)
    assert.match(tabBarSrc, /referenceOrderNo=\{referenceOrderNo\}/)
    assert.match(tabBarSrc, /event\.preventDefault\(\)/)
    assert.match(widgetSrc, /MOBILE_BOTTOM_TABBAR_MEDIA_QUERY/)
    assert.match(widgetSrc, /MOBILE_BOTTOM_TABBAR_SELECTOR/)
    assert.match(widgetSrc, /shouldFloatingContactYieldToMobileTabBar/)
    assert.match(widgetSrc, /queueMicrotask\(tryAutoOpenFromUrl\)/)
    assert.match(widgetSrc, /if \(!open \|\| !isMobileViewport \|\| !hideTriggerForMobileTabBar\) return/)
  })
})
