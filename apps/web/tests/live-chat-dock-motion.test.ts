import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  LIVE_CHAT_BUTTON_BOUNCE_DURATION_MS,
  LIVE_CHAT_BUTTON_HALO_DURATION_MS,
  LIVE_CHAT_CLOSE_DURATION_MS,
  LIVE_CHAT_DOCKED_EVENT,
  LIVE_CHAT_DOCK_IMPACT_DELAY_MS,
  LIVE_CHAT_FALLBACK_DESKTOP_ORIGIN,
  LIVE_CHAT_FALLBACK_MOBILE_ORIGIN,
  LIVE_CHAT_OPEN_DURATION_MS,
  computeDockTransformOriginFromRects,
  dispatchLiveChatDocked,
  prefersReducedMotion,
  resolveLiveChatDockOrigin,
  scheduleLiveChatDockClose,
  subscribeLiveChatDocked,
  type LiveChatDockedEventDetail,
} from '../src/lib/live-chat/dock-motion.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

function makeMockElement(
  kind: 'mobile' | 'desktop',
  rect: { left: number; top: number; width: number; height: number }
) {
  return {
    getAttribute: (name: string) =>
      name === 'data-live-chat-dock-target' ? kind : null,
    getBoundingClientRect: () => rect,
  }
}

describe('Live Chat dock-motion utility: coordinates, fallbacks, reduced motion & event bus', () => {
  it('computes exact transform-origin relative to drawer bounding rect', () => {
    // Full-screen mobile drawer (393x852) shrinking to centered 48x48 Message Us medallion
    const mobileOrigin = computeDockTransformOriginFromRects(
      { left: 0, top: 0, width: 393, height: 852 },
      { left: 172.5, top: 774, width: 48, height: 48 }
    )
    assert.equal(mobileOrigin, '196.5px 798px')

    // Desktop floating drawer (right-aligned) shrinking to bottom-right desktop button
    const desktopOrigin = computeDockTransformOriginFromRects(
      { left: 992, top: 192, width: 412, height: 680 },
      { left: 1210, top: 740, width: 194, height: 62 }
    )
    assert.equal(desktopOrigin, '315px 579px')
  })

  it('resolves visible mobile/desktop dock targets and ignores zero-size hidden targets', () => {
    const mobileDrawer = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 393, height: 852 }),
    }
    const docWithBoth = {
      querySelectorAll: () => [
        makeMockElement('desktop', { left: 0, top: 0, width: 0, height: 0 }),
        makeMockElement('mobile', { left: 172.5, top: 774, width: 48, height: 48 }),
      ],
    }

    const mobileResolved = resolveLiveChatDockOrigin({
      drawerElement: mobileDrawer,
      isMobileViewport: true,
      doc: docWithBoth,
    })
    assert.deepEqual(mobileResolved, {
      transformOrigin: '196.5px 798px',
      target: 'mobile',
    })

    const desktopDrawer = {
      getBoundingClientRect: () => ({ left: 992, top: 192, width: 412, height: 680 }),
    }
    const docDesktop = {
      querySelectorAll: () => [
        makeMockElement('mobile', { left: 0, top: 0, width: 0, height: 0 }),
        makeMockElement('desktop', { left: 1210, top: 740, width: 194, height: 62 }),
      ],
    }
    const desktopResolved = resolveLiveChatDockOrigin({
      drawerElement: desktopDrawer,
      isMobileViewport: false,
      doc: docDesktop,
    })
    assert.deepEqual(desktopResolved, {
      transformOrigin: '315px 579px',
      target: 'desktop',
    })
  })

  it('falls back gracefully when no visible dock target exists (e.g. payment or special routes)', () => {
    const emptyDoc = { querySelectorAll: () => [] }
    const hiddenDoc = {
      querySelectorAll: () => [
        makeMockElement('mobile', { left: 0, top: 0, width: 0, height: 0 }),
        makeMockElement('desktop', { left: 0, top: 0, width: 0, height: 0 }),
      ],
    }
    const drawer = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 393, height: 852 }),
    }

    assert.deepEqual(
      resolveLiveChatDockOrigin({ drawerElement: drawer, isMobileViewport: true, doc: emptyDoc }),
      { transformOrigin: LIVE_CHAT_FALLBACK_MOBILE_ORIGIN, target: 'fallback' }
    )
    assert.deepEqual(
      resolveLiveChatDockOrigin({ drawerElement: drawer, isMobileViewport: false, doc: hiddenDoc }),
      { transformOrigin: LIVE_CHAT_FALLBACK_DESKTOP_ORIGIN, target: 'fallback' }
    )
    assert.deepEqual(
      resolveLiveChatDockOrigin({ drawerElement: null, isMobileViewport: true, doc: emptyDoc }),
      { transformOrigin: '50% calc(100% - 44px)', target: 'fallback' }
    )
    assert.deepEqual(
      resolveLiveChatDockOrigin({ drawerElement: null, isMobileViewport: false, doc: emptyDoc }),
      { transformOrigin: 'calc(100% - 48px) calc(100% - 44px)', target: 'fallback' }
    )
  })

  it('detects prefers-reduced-motion accurately and degrades close scheduling immediately', () => {
    assert.equal(
      prefersReducedMotion({ matchMedia: () => ({ matches: true }) }),
      true
    )
    assert.equal(
      prefersReducedMotion({ matchMedia: () => ({ matches: false }) }),
      false
    )
    assert.equal(prefersReducedMotion(null), false)

    const order: string[] = []
    const cancel = scheduleLiveChatDockClose({
      reducedMotion: true,
      onDockImpact: () => order.push('impact'),
      onComplete: () => order.push('complete'),
    })
    // Synchronous immediate close, zero dock impact / ripple
    assert.deepEqual(order, ['complete'])
    cancel()
  })

  it('schedules dock impact before close completion and supports safe timer cancellation', async () => {
    assert.equal(LIVE_CHAT_OPEN_DURATION_MS, 240)
    assert.equal(LIVE_CHAT_DOCK_IMPACT_DELAY_MS, 270)
    assert.equal(LIVE_CHAT_CLOSE_DURATION_MS, 320)
    assert.equal(LIVE_CHAT_BUTTON_BOUNCE_DURATION_MS, 340)
    assert.equal(LIVE_CHAT_BUTTON_HALO_DURATION_MS, 480)

    const order: string[] = []
    await new Promise<void>((resolve) => {
      scheduleLiveChatDockClose({
        reducedMotion: false,
        impactDelayMs: 25,
        closeDurationMs: 50,
        onDockImpact: () => order.push('impact'),
        onComplete: () => {
          order.push('complete')
          resolve()
        },
      })
    })
    assert.deepEqual(order, ['impact', 'complete'])

    // Cancellation before timers fire prevents both impact and completion callbacks
    const cancelledOrder: string[] = []
    const cancel = scheduleLiveChatDockClose({
      reducedMotion: false,
      impactDelayMs: 20,
      closeDurationMs: 40,
      onDockImpact: () => cancelledOrder.push('impact'),
      onComplete: () => cancelledOrder.push('complete'),
    })
    cancel()
    await new Promise((r) => setTimeout(r, 70))
    assert.deepEqual(cancelledOrder, [])
  })

  it('dispatches and unsubscribes d4u:live-chat-docked events cleanly', () => {
    const target = new EventTarget()
    const received: Array<LiveChatDockedEventDetail | undefined> = []

    const unsub = subscribeLiveChatDocked((detail) => {
      received.push(detail)
    }, target)

    dispatchLiveChatDocked({ target: 'mobile', source: 'live-chat' }, target)
    dispatchLiveChatDocked({ target: 'desktop', source: 'notice-chat' }, target)
    unsub()
    dispatchLiveChatDocked({ target: 'mobile', source: 'live-chat' }, target)

    assert.equal(LIVE_CHAT_DOCKED_EVENT, 'd4u:live-chat-docked')
    assert.deepEqual(received, [
      { target: 'mobile', source: 'live-chat' },
      { target: 'desktop', source: 'notice-chat' },
    ])
  })
})

describe('Live Chat Plan 1 dock animation integration contracts', () => {
  it('marks both mobile and desktop Message Us targets and wires bounce + champagne gold halo', () => {
    const mobileTabBarSrc = readSrc('components/layout/MobileBottomTabBar.tsx')
    const floatingWidgetSrc = readSrc('components/storefront/FloatingContactWidget.tsx')

    assert.match(mobileTabBarSrc, /data-live-chat-dock-target="mobile"/)
    assert.match(mobileTabBarSrc, /subscribeLiveChatDocked/)
    assert.match(mobileTabBarSrc, /d4u-live-chat-dock-bounce/)
    assert.match(mobileTabBarSrc, /d4u-live-chat-dock-halo/)
    assert.match(mobileTabBarSrc, /#C9A96E/)

    assert.match(floatingWidgetSrc, /data-live-chat-dock-target="desktop"/)
    assert.match(floatingWidgetSrc, /subscribeLiveChatDocked/)
    assert.match(floatingWidgetSrc, /d4u-live-chat-dock-bounce/)
    assert.match(floatingWidgetSrc, /d4u-live-chat-dock-halo/)
    assert.match(floatingWidgetSrc, /#C9A96E/)
    assert.equal(
      floatingWidgetSrc.includes('backdrop-blur'),
      false,
      'FloatingContactWidget must keep zero backdrop-blur'
    )
  })

  it('wires both LiveChatDesktopDrawer and NoticeLiveChatDrawer with motion hook, Escape/× close, zero backdrop-blur, and guest cleanup', () => {
    const desktopDrawerSrc = readSrc('components/live-chat/LiveChatDesktopDrawer.tsx')
    const noticeDrawerSrc = readSrc('components/live-chat/NoticeLiveChatDrawer.tsx')
    const motionHookSrc = readSrc('components/live-chat/useLiveChatDrawerMotion.ts')
    const globalsCss = readSrc('app/globals.css')

    // LiveChatDesktopDrawer
    assert.match(desktopDrawerSrc, /useLiveChatDrawerMotion/)
    assert.match(desktopDrawerSrc, /source:\s*'live-chat'/)
    assert.match(desktopDrawerSrc, /onClose:\s*liveChat\.closeLiveChat/)
    assert.match(desktopDrawerSrc, /onClose=\{requestClose\}/)
    assert.match(desktopDrawerSrc, /event\.key === 'Escape'[\s\S]{0,120}requestClose\(\)/)
    assert.equal(
      desktopDrawerSrc.includes('backdrop-blur'),
      false,
      'LiveChatDesktopDrawer must contain zero backdrop-blur'
    )

    // NoticeLiveChatDrawer
    assert.match(noticeDrawerSrc, /useLiveChatDrawerMotion/)
    assert.match(noticeDrawerSrc, /source:\s*'notice-chat'/)
    assert.match(noticeDrawerSrc, /data-testid="notice-chat-drawer-close"[\s\S]{0,120}onClick=\{requestClose\}/)
    assert.match(noticeDrawerSrc, /event\.key === 'Escape'[\s\S]{0,120}requestClose\(\)/)
    // Guest session memory + SSE cleanup remains intact on unmount
    assert.match(noticeDrawerSrc, /wipeLocalGuestState/)
    assert.match(noticeDrawerSrc, /controller\?\.abort\(\)/)
    assert.equal(
      noticeDrawerSrc.includes('backdrop-blur'),
      false,
      'NoticeLiveChatDrawer must contain zero backdrop-blur'
    )

    // Motion hook dispatches d4u:live-chat-docked, disables pointer-events while closing, and invokes real onClose
    assert.match(motionHookSrc, /dispatchLiveChatDocked/)
    assert.match(motionHookSrc, /scheduleLiveChatDockClose/)
    assert.match(motionHookSrc, /d4u-live-chat-dock-close pointer-events-none/)
    assert.match(motionHookSrc, /d4u-live-chat-dock-open/)
    assert.match(motionHookSrc, /prefersReducedMotion/)

    // CSS keyframes & reduced motion overrides
    assert.match(globalsCss, /@keyframes d4u-live-chat-dock-open/)
    assert.match(globalsCss, /@keyframes d4u-live-chat-dock-close/)
    assert.match(globalsCss, /scale\(0\.11\)/)
    assert.match(globalsCss, /320ms cubic-bezier\(0\.32, 0\.72, 0, 1\)/)
    assert.match(globalsCss, /240ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/)
    assert.match(globalsCss, /@keyframes d4u-live-chat-dock-bounce/)
    assert.match(globalsCss, /scale\(1\.15\)/)
    assert.match(globalsCss, /scale\(0\.96\)/)
    assert.match(globalsCss, /340ms/)
    assert.match(globalsCss, /@keyframes d4u-live-chat-dock-halo/)
    assert.match(globalsCss, /480ms ease-out/)
    assert.match(globalsCss, /prefers-reduced-motion: reduce[\s\S]*\.d4u-live-chat-dock-close/)
  })
})
