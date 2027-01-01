'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { usePathname } from 'next/navigation'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import { shouldShowDesktopAccountLiveChatLauncher } from '@/lib/live-chat'
import {
  LIVE_CHAT_BUTTON_PULSE_RESET_MS,
  prefersReducedMotion,
  subscribeLiveChatDocked,
} from '@/lib/live-chat/dock-motion'
import { MessageBubbleIcon } from '@/components/live-chat/ChatIcons'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { OrderHelp } from './OrderHelp'
import orderHelpStyles from './OrderHelp.module.css'
import { isContactChannelsExcludedRoute } from '@/lib/contact-channels-routes'
import { studioOrderNumber } from '@d4u/contracts/studio-order'
import { isOrderTrackPath } from '@/lib/order-progress-track'
import {
  FLOATING_CONTACT_OPEN_EVENT,
  isFloatingContactExternalTriggerTarget,
  notifyContactMenuOpened,
  openFloatingContactWidget,
  shouldSuppressAccidentalChannelClick,
  subscribeContactMenuOpened,
  type FloatingContactGuardState,
  type FloatingContactOpenDetail,
} from '@/lib/floating-contact-bus'
import {
  CONTACT_URL_OPEN_SOURCE,
  MOBILE_BOTTOM_TABBAR_MEDIA_QUERY,
  MOBILE_BOTTOM_TABBAR_SELECTOR,
  cleanContactUrlTrigger,
  shouldAutoOpenFloatingContact,
  shouldFloatingContactYieldToMobileTabBar,
  shouldTrackFloatingContactOpen,
} from '@/lib/contact-url-trigger'
import { hasPendingNoticeHandoff } from '@/lib/chat-notice'
import { trackOpenContactWidget } from '@/lib/tracking'
import {
  shouldHideFloatingContactOnMobile,
  shouldHideOrderHelpOnMobile,
} from '@/lib/mobile-tabbar'
import {
  getFloatingContactLayoutMode,
  normalizeContactPathname,
  resolveFloatingContactLayoutMode,
  type FloatingContactLayoutMode,
} from '@/content/pages/contact-config'

export { openFloatingContactWidget }

export interface OfficialVideoDockLayout {
  state: 'hidden' | 'expanded' | 'minimized'
  width: number
  height: number
}

const OFFICIAL_VIDEO_TOAST_GAP_PX = 12

const StorefrontDockContext = createContext<{
  orderHelpExpanded: boolean
  reportOfficialVideoLayout: (layout: OfficialVideoDockLayout) => void
}>({
  orderHelpExpanded: false,
  reportOfficialVideoLayout: () => {},
})

export function useStorefrontDockState() {
  return useContext(StorefrontDockContext)
}

function SupportOnlineDot({
  testId,
  className = '',
}: {
  testId?: string
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      className={`relative inline-flex h-[8px] w-[8px] lg:h-[9px] lg:w-[9px] shrink-0 items-center justify-center ${className}`}
    >
      <span className="d4u-support-dot-halo pointer-events-none absolute inset-[-3px] lg:inset-[-3.5px] rounded-full bg-[#22c55e]/55 motion-reduce:hidden" />
      <span className="relative h-[8px] w-[8px] lg:h-[9px] lg:w-[9px] rounded-full bg-[#22c55e] shadow-[0_0_10px_rgba(34,197,94,0.9),0_0_3px_rgba(134,239,172,0.85)]" />
    </span>
  )
}

function MobileMedallionGlyph({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-testid="floating-contact-mobile-badge"
      className="relative inline-flex sm:hidden h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-[#0b0b0b] text-white"
    >
      {open ? (
        <ChevronDown
          aria-hidden="true"
          data-testid="floating-contact-mobile-close-icon"
          className="h-[19px] w-[19px] shrink-0 text-white"
          strokeWidth={2.4}
        />
      ) : (
        <>
          <MessageBubbleIcon
            data-testid="floating-contact-mobile-chat-icon"
            className="h-[23px] w-[23px] shrink-0 text-white"
            strokeWidth={1.6}
          />
          <span
            aria-hidden="true"
            data-testid="floating-contact-mobile-online-dot"
            className="pointer-events-none absolute -top-[1px] -right-[1px] inline-flex h-[10px] w-[10px] items-center justify-center rounded-full border-[1.75px] border-[#0b0b0b] bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.85)]"
          />
        </>
      )}
    </span>
  )
}

function getPositionClasses(
  layoutMode: Exclude<FloatingContactLayoutMode, 'hidden'>,
  mobileTabBarVisible: boolean
): string {
  if (layoutMode === 'pdp') {
    // Sit cleanly above the mobile TabBar (88px) / PDP sticky bottom bar on mobile and desktop (~72px),
    // and elevate into the desktop widescreen right-middle focal zone on >= 1024px.
    return mobileTabBarVisible
      ? 'right-3 sm:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-[84px] lg:bottom-[clamp(120px,16vh,184px)]'
      : 'right-3 sm:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+78px)] md:bottom-[84px] lg:bottom-[clamp(120px,16vh,184px)]'
  }
  if (layoutMode === 'listing') {
    // On mobile listing routes, lift strictly above the centered Filter & Sort pill (which clears the 5-tab bar)
    return mobileTabBarVisible
      ? 'right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+146px)] md:right-6 md:bottom-6 lg:right-[32px] xl:right-[36px] lg:bottom-[clamp(120px,16vh,184px)]'
      : 'right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+82px)] md:right-6 md:bottom-6 lg:right-[32px] xl:right-[36px] lg:bottom-[clamp(120px,16vh,184px)]'
  }
  return mobileTabBarVisible
    ? 'right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-6 lg:bottom-[clamp(120px,16vh,184px)]'
    : 'right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+12px)] md:bottom-6 lg:bottom-[clamp(120px,16vh,184px)]'
}

function getDockPositionClasses(
  layoutMode: Exclude<FloatingContactLayoutMode, 'hidden'>,
  mobileTabBarVisible: boolean
): string {
  if (layoutMode === 'pdp') {
    return mobileTabBarVisible
      ? 'right-3 sm:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-[84px]'
      : 'right-3 sm:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+78px)] md:bottom-[84px]'
  }
  if (layoutMode === 'listing') {
    return mobileTabBarVisible
      ? 'right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+146px)] md:right-6 md:bottom-6 lg:right-[32px] xl:right-[36px] lg:bottom-[28px]'
      : 'right-3 bottom-[calc(env(safe-area-inset-bottom,0px)+82px)] md:right-6 md:bottom-6 lg:right-[32px] xl:right-[36px] lg:bottom-[28px]'
  }
  return mobileTabBarVisible
    ? 'right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-6 lg:bottom-[28px]'
    : 'right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+12px)] md:bottom-6 lg:bottom-[28px]'
}

function getPanelMaxHeightClasses(
  layoutMode: Exclude<FloatingContactLayoutMode, 'hidden'>,
  mobileTabBarVisible: boolean
): string {
  if (layoutMode === 'pdp') {
    // Reserves mobile bottom offset + trigger + gap + top margin so panel stays inside viewport
    return mobileTabBarVisible
      ? 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-168px)] md:max-h-[calc(100dvh-156px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
      : 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-150px)] md:max-h-[calc(100dvh-156px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
  }
  if (layoutMode === 'listing') {
    return mobileTabBarVisible
      ? 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-168px)] md:max-h-[calc(100dvh-110px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
      : 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-154px)] md:max-h-[calc(100dvh-110px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
  }
  return mobileTabBarVisible
    ? 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-112px)] md:max-h-[calc(100dvh-110px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
    : 'max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-84px)] md:max-h-[calc(100dvh-110px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
}

function isElementFocusableAndVisible(
  el: HTMLElement | null
): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if (el.closest('[hidden], [aria-hidden="true"]')) return false
  if (el.tabIndex < 0) return false
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) {
    return false
  }
  const style = window.getComputedStyle(el)
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.pointerEvents === 'none'
  ) {
    return false
  }
  const rect = el.getBoundingClientRect()
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  )
}

/**
 * Global storefront bottom-right concierge floating contact widget (M1 monochrome edition).
 * - Strictly solid monochrome + warm-stone aesthetic (#FFFFFF / #111111 / #555555 / #E5E2DC / #EFECE6 / #F7F6F3),
 *   zero glassmorphism.
 * - Single static configuration source (`SITE_CONTACT_CONFIG`) for iMessage/SMS,
 *   WhatsApp, Call us, and `/sms-consent` opt-in link.
 * - Silently omitted on `/checkout`, `/pay`, `/pay/*`, `/payit/*`, `/account/*`, `/cart`,
 *   and static 404 fallback routes for silent prefixes.
 * - Smart mobile anti-overlap positioning on `/product/*` (above sticky bar), catalog
 *   listing routes (above centered `Filter & Sort` pill), and default routes (below the orders card).
 */
export function FloatingContactWidget({ children }: { children?: ReactNode }) {
  const pathname = usePathname()
  const contactChannels = useContactChannels()
  const liveChat = useOptionalLiveChat()
  const [mounted, setMounted] = useState(false)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  const [open, setOpen] = useState(false)
  const [referenceOrderNo, setReferenceOrderNo] = useState<string | null>(null)
  const [orderHelpExpanded, setOrderHelpExpanded] = useState(false)
  const [officialVideoLayout, setOfficialVideoLayout] =
    useState<OfficialVideoDockLayout>({
      state: 'hidden',
      width: 0,
      height: 0,
    })
  const [focusSeq, setFocusSeq] = useState(0)
  const [pdpBottomOffsetPx, setPdpBottomOffsetPx] = useState<number | null>(null)
  const [pdpMobileZoneHidden, setPdpMobileZoneHidden] = useState(false)
  const [dockPulseActive, setDockPulseActive] = useState(false)
  const [dockPulseSeq, setDockPulseSeq] = useState(0)
  const mountedRef = useRef(true)
  const dockPulseTimerRef = useRef<number | null>(null)
  const dockPulseRafRef = useRef<number | null>(null)

  // Keep client-mount flag, mobile viewport flag, and fallback browser pathname synced after commit
  // (never read stale window.location.pathname synchronously during render).
  useEffect(() => {
    setMounted(true)
    const syncBrowserPath = () => {
      if (typeof window !== 'undefined') {
        setBrowserPathname(window.location.pathname)
      }
    }
    syncBrowserPath()
    window.addEventListener('popstate', syncBrowserPath)

    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(MOBILE_BOTTOM_TABBAR_MEDIA_QUERY)
        : null
    const syncViewport = () => setIsMobileViewport(mql ? mql.matches : false)
    syncViewport()
    mql?.addEventListener('change', syncViewport)

    return () => {
      window.removeEventListener('popstate', syncBrowserPath)
      mql?.removeEventListener('change', syncViewport)
    }
  }, [pathname])

  const normalizedRouterPathname = normalizeContactPathname(pathname)
  const hasConcreteRouterPathname =
    normalizedRouterPathname.length > 0 &&
    normalizedRouterPathname !== '/_not-found'

  const isHardIsolatedPath =
    isContactChannelsExcludedRoute(pathname) ||
    isContactChannelsExcludedRoute(browserPathname)
  const isTrackPath =
    isOrderTrackPath(pathname) || isOrderTrackPath(browserPathname)

  const routeLayoutMode: FloatingContactLayoutMode = !mounted
    ? 'hidden'
    : hasConcreteRouterPathname
      ? getFloatingContactLayoutMode(normalizedRouterPathname)
      : resolveFloatingContactLayoutMode(pathname, browserPathname)

  // On `/track/*`, ContactChannelsProvider intentionally skips network fetches and cookies,
  // exposing the deterministic default direct channels without cookies.
  const floatingEnabledByConfig = isTrackPath
    ? contactChannels.surfaces.floating_enabled
    : contactChannels.loaded && contactChannels.surfaces.floating_enabled
  const layoutMode: FloatingContactLayoutMode =
    (isHardIsolatedPath && !isTrackPath) || !floatingEnabledByConfig
      ? 'hidden'
      : routeLayoutMode

  const liveChatActiveDesktop =
    Boolean(liveChat?.enabled && liveChat.isAuthenticated && !isMobileViewport)
  const showDesktopAccountLiveChat =
    mounted &&
    liveChatActiveDesktop &&
    shouldShowDesktopAccountLiveChatLauncher(pathname, browserPathname)

  // Order lookup is available even if the shop has disabled the contact menu.
  const dockMode = isHardIsolatedPath ? 'hidden' : routeLayoutMode
  const mobileTabBarRoute = hasConcreteRouterPathname
    ? normalizedRouterPathname
    : pathname
  const hideTriggerForMobileTabBar = shouldHideFloatingContactOnMobile(
    mobileTabBarRoute,
    browserPathname
  )
  const hideOrderHelpForMobileTabBar =
    isMobileViewport &&
    shouldHideOrderHelpOnMobile(mobileTabBarRoute, browserPathname)
  const updatesRef = useRef<HTMLDivElement>(null)
  const [updatesOverlap, setUpdatesOverlap] = useState(false)
  const rootRef = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const returnFocusElRef = useRef<HTMLElement | null>(null)
  const externalOpenGuardRef = useRef<FloatingContactGuardState | null>(null)

  // The external open bus also fires on refocus. Count only a committed panel mount.
  const wasOpen = useRef(false)
  const suppressNextOpenTrackRef = useRef(false)
  const handledUrlTriggerKeyRef = useRef<string | null>(null)
  useEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (opening && layoutMode !== 'hidden' && panelRef.current) {
      if (suppressNextOpenTrackRef.current) {
        suppressNextOpenTrackRef.current = false
        return
      }
      trackOpenContactWidget('widget_open')
    } else if (!open) {
      suppressNextOpenTrackRef.current = false
    }
  }, [open, layoutMode])

  const panelId = useId()

  const closePanel = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    setReferenceOrderNo(null)
    externalOpenGuardRef.current = null
    const preferredTarget = returnFocusElRef.current
    returnFocusElRef.current = null
    if (restoreFocus) {
      requestAnimationFrame(() => {
        const target = isElementFocusableAndVisible(preferredTarget)
          ? preferredTarget
          : triggerRef.current
        target?.focus({ preventScroll: true })
      })
    }
  }, [])

  // Collapse cleanly on route changes or if the floating widget is disabled live
  useEffect(() => {
    setOpen(false)
    setReferenceOrderNo(null)
    externalOpenGuardRef.current = null
    returnFocusElRef.current = null
  }, [pathname, floatingEnabledByConfig])

  // Mutual exclusion: close floating widget immediately if an in-place PDP contact menu opens
  useEffect(() => {
    return subscribeContactMenuOpened('floating_contact_widget', () => {
      closePanel(false)
    })
  }, [closePanel])

  // Viewport resize / orientation guard: if the desktop floating menu was open and the
  // viewport shrinks into the mobile TabBar range (< 768px) with the TabBar mounted,
  // close it immediately so a right-aligned desktop card never lingers on mobile.
  useEffect(() => {
    if (!open || !isMobileViewport || !hideTriggerForMobileTabBar) return
    const closeIfTabBarMounted = () => {
      const mobileTabBarMounted =
        typeof document !== 'undefined' &&
        Boolean(document.querySelector(MOBILE_BOTTOM_TABBAR_SELECTOR))
      if (mobileTabBarMounted) {
        closePanel(false)
        return true
      }
      return false
    }
    if (closeIfTabBarMounted()) return
    const frameId = window.requestAnimationFrame(() => {
      closeIfTabBarMounted()
    })
    return () => window.cancelAnimationFrame(frameId)
  }, [open, isMobileViewport, hideTriggerForMobileTabBar, closePanel])

  // Allow external triggers to open or re-focus the floating widget when explicitly requested
  useEffect(() => {
    if (layoutMode === 'hidden' && !showDesktopAccountLiveChat) return
    const handleExternalOpen = (event: Event) => {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as FloatingContactOpenDetail | undefined)
          : undefined
      const mobileTabBarMounted =
        typeof document !== 'undefined' &&
        Boolean(document.querySelector(MOBILE_BOTTOM_TABBAR_SELECTOR))
      if (
        shouldFloatingContactYieldToMobileTabBar({
          defaultPrevented: event.defaultPrevented,
          source: detail?.source,
          isMobileViewport,
          hideTriggerForMobileTabBar,
          mobileTabBarMounted,
        })
      ) {
        return
      }
      event.preventDefault()
      if (
        typeof detail?.clientX === 'number' &&
        Number.isFinite(detail.clientX) &&
        typeof detail?.clientY === 'number' &&
        Number.isFinite(detail.clientY)
      ) {
        externalOpenGuardRef.current = {
          openedAt: performance.now(),
          x: detail.clientX,
          y: detail.clientY,
        }
      } else {
        externalOpenGuardRef.current = null
      }
      const safeOrderNo =
        typeof detail?.orderNo === 'string' &&
        studioOrderNumber.test(detail.orderNo.trim()) &&
        !/^pt_/i.test(detail.orderNo.trim())
          ? detail.orderNo.trim()
          : null
      suppressNextOpenTrackRef.current = !shouldTrackFloatingContactOpen(
        detail?.source
      )
      setReferenceOrderNo(safeOrderNo)
      returnFocusElRef.current = detail?.returnFocusEl ?? triggerRef.current
      notifyContactMenuOpened('floating_contact_widget')
      setOpen(true)
      setFocusSeq((seq) => seq + 1)
    }
    window.addEventListener(FLOATING_CONTACT_OPEN_EVENT, handleExternalOpen)
    return () => {
      window.removeEventListener(FLOATING_CONTACT_OPEN_EVENT, handleExternalOpen)
    }
  }, [
    hideTriggerForMobileTabBar,
    isMobileViewport,
    layoutMode,
    liveChat,
    showDesktopAccountLiveChat,
  ])

  // Auto-open Message Us when URL carries `?contact=1` (preferred) or `#open-contact`,
  // then immediately remove only the trigger parameter via silent `history.replaceState`.
  useEffect(() => {
    if (!mounted || layoutMode === 'hidden' || typeof window === 'undefined') {
      return
    }

    let cancelled = false

    const tryAutoOpenFromUrl = () => {
      if (cancelled) return
      const loc = window.location
      const currentKey = `${loc.pathname}${loc.search}${loc.hash}`
      if (handledUrlTriggerKeyRef.current === currentKey) {
        return
      }

      const isNotFoundDocument =
        typeof document !== 'undefined' &&
        Boolean(
          document.querySelector('meta[name="next-error"][content="not-found"]')
        )
      const liveChatDrawerOpen = Boolean(liveChat?.drawerOpen)
      const noticeDrawerActiveOrPending =
        Boolean(liveChat?.noticeDrawerOpen) ||
        Boolean(liveChat?.hasPendingNoticeHandoff()) ||
        hasPendingNoticeHandoff()

      if (
        !shouldAutoOpenFloatingContact({
          mounted,
          layoutMode,
          routerPathname: pathname,
          browserPathname: loc.pathname,
          location: loc,
          liveChatDrawerOpen,
          noticeDrawerActiveOrPending,
          isNotFoundDocument,
        })
      ) {
        if (liveChatDrawerOpen || noticeDrawerActiveOrPending) {
          handledUrlTriggerKeyRef.current = currentKey
        }
        return
      }

      const claimed = openFloatingContactWidget({
        source: CONTACT_URL_OPEN_SOURCE,
      })
      if (claimed) {
        handledUrlTriggerKeyRef.current = currentKey
        cleanContactUrlTrigger(window)
      }
    }

    // Schedule initial dispatch on a microtask so sibling <MobileBottomTabBar />
    // finishes registering its FLOATING_CONTACT_OPEN_EVENT listener in the same commit.
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(tryAutoOpenFromUrl)
    } else {
      window.setTimeout(tryAutoOpenFromUrl, 0)
    }
    window.addEventListener('hashchange', tryAutoOpenFromUrl)
    return () => {
      cancelled = true
      window.removeEventListener('hashchange', tryAutoOpenFromUrl)
    }
  }, [layoutMode, liveChat, mounted, pathname])

  // Reset panel body scroll position to top and move focus to the first channel row inside the panel
  useEffect(() => {
    if (!open) return
    const frameId = requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0
      }
      const firstChannel = panelRef.current?.querySelector<HTMLElement>(
        '[data-contact-channel-action="true"], [data-contact-channel-more-options="true"]'
      )
      firstChannel?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frameId)
  }, [open, focusSeq])

  const handlePanelClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('a, button')) return
      const pointerType =
        typeof (event.nativeEvent as PointerEvent).pointerType === 'string'
          ? (event.nativeEvent as PointerEvent).pointerType
          : ''
      if (
        shouldSuppressAccidentalChannelClick(externalOpenGuardRef.current, {
          now: performance.now(),
          detail: event.detail,
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType,
        })
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    []
  )

  // Escape key & outside-click dismissal with focus restoration
  useEffect(() => {
    if (!open) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closePanel(true)
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (isFloatingContactExternalTriggerTarget(target)) return
      const clickedInteractive = Boolean(
        target.closest(
          'a, button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'
        )
      )
      closePanel(!clickedInteractive)
    }

    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open, closePanel])

  // Dynamic PDP anti-overlap tracking:
  // 1. Syncs bottom offset to the actual rendered height of any visible PDP sticky action bar
  //    (so wrapped high-value custom estimate bars on 360px never overlap the S2 medallion).
  // 2. On mobile (< 768px) custom PDP while the sticky bar is hidden, protects BOTH the primary
  //    CTA/wishlist row AND any long estimate note text (`[data-pdp-quote-protected-zone="true"]`):
  //    tries resting at `78px`, then `14px` below the CTA row; if neither fits without touching
  //    CTA/wishlist OR note text (e.g. 360x800 with 240-char note), temporarily hides S2 cleanly
  //    (`opacity-0 pointer-events-none`) until the user scrolls past the protected zone, then
  //    reappears immediately above the sticky bar with 14px clearance.
  useEffect(() => {
    if (dockMode !== 'pdp' || typeof window === 'undefined') {
      setPdpBottomOffsetPx(null)
      setUpdatesOverlap(false)
      setPdpMobileZoneHidden(false)
      return
    }

    let rafId: number | null = null
    let observedStickyEl: HTMLElement | null = null
    let observedCtaEl: HTMLElement | null = null
    let observedZoneEl: HTMLElement | null = null

    const evaluate = () => {
      rafId = null
      const vw = window.innerWidth
      const vh = window.innerHeight
      const isMobile = vw < 768
      const baseBottom = isMobile
        ? hideTriggerForMobileTabBar
          ? 88
          : 78
        : vw >= 1024
          ? Math.max(120, Math.min(184, Math.round(vh * 0.16)))
          : 84

      const stickyBarEl = document.querySelector<HTMLElement>(
        '[data-pdp-sticky-bar="true"]'
      )
      const stickyVisible =
        stickyBarEl?.getAttribute('data-pdp-sticky-visible') === 'true'
      let nextBottom = baseBottom
      let nextHidden = false

      if (stickyBarEl && stickyVisible) {
        const stickyRect = stickyBarEl.getBoundingClientRect()
        const stickyTopFromBottom = vh - stickyRect.top
        const stickyClearance =
          Number.isFinite(stickyTopFromBottom) && stickyTopFromBottom > 0
            ? stickyTopFromBottom
            : stickyRect.height
        if (Number.isFinite(stickyClearance) && stickyClearance > 0) {
          nextBottom = Math.max(baseBottom, Math.ceil(stickyClearance) + 14)
        }
      }

      const primaryCtaRow = document.querySelector<HTMLElement>(
        '[data-pdp-primary-cta-row="true"]'
      )
      const priceNoteEl = document.querySelector<HTMLElement>(
        '[data-testid="pdp-custom-price-note"]'
      )

      if (isMobile && primaryCtaRow && !stickyVisible) {
        const ctaRect = primaryCtaRow.getBoundingClientRect()
        const noteRect = priceNoteEl?.getBoundingClientRect() ?? null

        if (ctaRect.width > 0 && ctaRect.height > 0) {
          const s2Size = 48
          const bufferPx = 10
          const s2Right = vw - 12
          const s2Left = s2Right - s2Size

          const rectIntersectsAtBottom = (rect: DOMRect, bottomPx: number) => {
            const s2Bottom = vh - bottomPx
            const s2Top = s2Bottom - s2Size
            return (
              rect.bottom + bufferPx > s2Top &&
              rect.top - bufferPx < s2Bottom &&
              rect.right + bufferPx > s2Left &&
              rect.left - bufferPx < s2Right
            )
          }

          const overlapsProtected = (bottomPx: number) => {
            if (rectIntersectsAtBottom(ctaRect, bottomPx)) return true
            if (
              noteRect &&
              noteRect.width > 0 &&
              noteRect.height > 0 &&
              rectIntersectsAtBottom(noteRect, bottomPx)
            ) {
              return true
            }
            return false
          }

          if (overlapsProtected(nextBottom)) {
            if (!hideTriggerForMobileTabBar && !overlapsProtected(14)) {
              nextBottom = 14
            } else {
              // Resting bottom position intersects the CTA/wishlist row or estimate note text
              // (or mobile TabBar occupies the lower band). Temporarily hide cleanly until
              // the user scrolls past the protected zone.
              nextHidden = true
            }
          }
        }
      }

      // Keep the purchase controls clickable as they scroll behind the floating updates.
      const protectedRects = [primaryCtaRow, priceNoteEl]
        .map(el => el?.getBoundingClientRect())
        .filter((rect): rect is DOMRect => !!rect && rect.width > 0 && rect.height > 0)
      const overlap = !stickyVisible && Array.from(updatesRef.current?.children ?? []).some(el => {
        const box = el.getBoundingClientRect()
        return protectedRects.some(rect =>
          rect.left < box.right && rect.right > box.left &&
          rect.top < box.bottom && rect.bottom > box.top
        )
      })
      setUpdatesOverlap(overlap)

      const overrideValue = nextBottom !== baseBottom ? nextBottom : null
      setPdpBottomOffsetPx((prev) =>
        prev === overrideValue ? prev : overrideValue
      )
      setPdpMobileZoneHidden((prev) => (prev === nextHidden ? prev : nextHidden))
    }

    const schedule = () => {
      if (rafId !== null) return
      rafId = window.requestAnimationFrame(evaluate)
    }

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(schedule)
        : null

    const syncObservedElements = () => {
      const nextSticky = document.querySelector<HTMLElement>(
        '[data-pdp-sticky-bar="true"]'
      )
      const nextCta = document.querySelector<HTMLElement>(
        '[data-pdp-primary-cta-row="true"]'
      )
      const nextZone = document.querySelector<HTMLElement>(
        '[data-pdp-quote-protected-zone="true"]'
      )
      if (resizeObserver) {
        if (observedStickyEl && observedStickyEl !== nextSticky) {
          resizeObserver.unobserve(observedStickyEl)
        }
        if (nextSticky && nextSticky !== observedStickyEl) {
          resizeObserver.observe(nextSticky)
        }
        if (observedCtaEl && observedCtaEl !== nextCta) {
          resizeObserver.unobserve(observedCtaEl)
        }
        if (nextCta && nextCta !== observedCtaEl) {
          resizeObserver.observe(nextCta)
        }
        if (observedZoneEl && observedZoneEl !== nextZone) {
          resizeObserver.unobserve(observedZoneEl)
        }
        if (nextZone && nextZone !== observedZoneEl) {
          resizeObserver.observe(nextZone)
        }
      }
      observedStickyEl = nextSticky
      observedCtaEl = nextCta
      observedZoneEl = nextZone
    }

    syncObservedElements()
    evaluate()

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            syncObservedElements()
            schedule()
          })
        : null

    mutationObserver?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-pdp-sticky-visible', 'class', 'style'],
    })

    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    }
  }, [dockMode, hideTriggerForMobileTabBar, pathname])

  const reportOfficialVideoLayout = useCallback(
    (next: OfficialVideoDockLayout) => {
      const normalized: OfficialVideoDockLayout = {
        state: next.state,
        width: Number.isFinite(next.width) ? Math.max(0, Math.ceil(next.width)) : 0,
        height: Number.isFinite(next.height) ? Math.max(0, Math.ceil(next.height)) : 0,
      }
      setOfficialVideoLayout((prev) =>
        prev.state === normalized.state &&
        prev.width === normalized.width &&
        prev.height === normalized.height
          ? prev
          : normalized
      )
    },
    []
  )

  const showContact = layoutMode !== 'hidden' || showDesktopAccountLiveChat
  const showOrderHelp =
    dockMode !== 'hidden' &&
    !hideOrderHelpForMobileTabBar
  const dockContextValue = useMemo(
    () => ({
      orderHelpExpanded: showOrderHelp && orderHelpExpanded,
      reportOfficialVideoLayout,
    }),
    [showOrderHelp, orderHelpExpanded, reportOfficialVideoLayout]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (typeof window !== 'undefined') {
        if (dockPulseTimerRef.current !== null) {
          window.clearTimeout(dockPulseTimerRef.current)
          dockPulseTimerRef.current = null
        }
        if (dockPulseRafRef.current !== null) {
          window.cancelAnimationFrame(dockPulseRafRef.current)
          dockPulseRafRef.current = null
        }
      }
    }
  }, [])

  useEffect(() => {
    if (!showOrderHelp) {
      setOrderHelpExpanded(false)
    }
  }, [showOrderHelp])

  useEffect(() => {
    if (!mounted || !showContact || isMobileViewport) {
      setDockPulseActive(false)
      return
    }
    return subscribeLiveChatDocked((detail) => {
      if (!mountedRef.current) return
      if (detail?.target === 'mobile') return
      if (prefersReducedMotion()) return

      if (dockPulseTimerRef.current !== null) {
        window.clearTimeout(dockPulseTimerRef.current)
        dockPulseTimerRef.current = null
      }
      if (dockPulseRafRef.current !== null) {
        window.cancelAnimationFrame(dockPulseRafRef.current)
        dockPulseRafRef.current = null
      }

      setDockPulseActive(false)
      dockPulseRafRef.current = window.requestAnimationFrame(() => {
        dockPulseRafRef.current = null
        if (!mountedRef.current) return
        setDockPulseSeq((n) => n + 1)
        setDockPulseActive(true)
        dockPulseTimerRef.current = window.setTimeout(() => {
          dockPulseTimerRef.current = null
          if (mountedRef.current) {
            setDockPulseActive(false)
          }
        }, LIVE_CHAT_BUTTON_PULSE_RESET_MS)
      })
    })
  }, [isMobileViewport, mounted, showContact])

  if (!mounted) return null
  const positionClasses = isTrackPath
    ? 'right-3 sm:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+68px)] sm:bottom-6 lg:bottom-[clamp(120px,16vh,184px)]'
    : dockMode !== 'hidden'
      ? getPositionClasses(dockMode, hideTriggerForMobileTabBar)
      : /^\/(pay|payit|checkout)(\/|$)/.test(normalizedRouterPathname)
        ? 'right-3 md:right-6 bottom-[calc(env(safe-area-inset-bottom,0px)+104px)] lg:bottom-6'
        : hideTriggerForMobileTabBar
          ? 'right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-6 lg:bottom-[clamp(120px,16vh,184px)]'
          : 'right-3 md:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+12px)] md:bottom-6 lg:bottom-[clamp(120px,16vh,184px)]'
  const dockPositionClasses = isTrackPath
    ? 'right-3 sm:right-6 lg:right-[32px] xl:right-[36px] bottom-[calc(env(safe-area-inset-bottom,0px)+68px)] sm:bottom-6 lg:bottom-[28px]'
    : dockMode !== 'hidden'
      ? getDockPositionClasses(dockMode, hideTriggerForMobileTabBar)
      : positionClasses
  const panelMaxHeightClasses =
    layoutMode !== 'hidden'
      ? getPanelMaxHeightClasses(layoutMode, hideTriggerForMobileTabBar)
      : 'max-h-[calc(100dvh-110px)] lg:max-h-[calc(100dvh-clamp(120px,16vh,184px)-98px)]'
  const hideForMobileProtectedZone =
    dockMode === 'pdp' && pdpMobileZoneHidden && !open
  const dynamicBottomStyle =
    dockMode === 'pdp' && pdpBottomOffsetPx !== null
      ? {
          bottom: `calc(env(safe-area-inset-bottom, 0px) + ${pdpBottomOffsetPx}px)`,
        }
      : undefined
  const dynamicPanelMaxHeightStyle =
    dockMode === 'pdp' && pdpBottomOffsetPx !== null
      ? {
          maxHeight: `calc(100dvh - env(safe-area-inset-bottom, 0px) - ${pdpBottomOffsetPx + 72}px)`,
        }
      : undefined

  const officialVideoOffsetPx =
    officialVideoLayout.state === 'expanded' && officialVideoLayout.width > 0
      ? officialVideoLayout.width + OFFICIAL_VIDEO_TOAST_GAP_PX
      : 0
  const officialVideoBottomOffsetPx =
    officialVideoLayout.state === 'minimized' && officialVideoLayout.height > 0
      ? officialVideoLayout.height + OFFICIAL_VIDEO_TOAST_GAP_PX
      : 0
  const dockStyle = {
    ...dynamicBottomStyle,
    '--official-video-offset': `${officialVideoOffsetPx}px`,
    '--official-video-bottom-offset': `${officialVideoBottomOffsetPx}px`,
  } as CSSProperties

  const liveChatUnread =
    liveChat?.enabled && liveChat.isAuthenticated ? liveChat.unreadCount : 0
  const hideTriggerForLiveChatDrawer =
    liveChatActiveDesktop && Boolean(liveChat?.drawerOpen) && !dockPulseActive
  const accountDesktopOnlyLauncher =
    layoutMode === 'hidden' && showDesktopAccountLiveChat

  const contact = showContact && (
    <aside
      ref={rootRef}
      aria-label={
        accountDesktopOnlyLauncher
          ? '365D4U Support Live Chat launcher'
          : '365D4U direct contact concierge'
      }
      aria-hidden={hideForMobileProtectedZone || hideTriggerForLiveChatDrawer || undefined}
      data-testid="floating-contact-widget"
      data-layout-mode={accountDesktopOnlyLauncher ? 'account-live-chat' : layoutMode}
      data-open={open ? 'true' : 'false'}
      data-mobile-tabbar-suppressed={hideTriggerForMobileTabBar ? 'true' : 'false'}
      data-pdp-mobile-avoidance={hideForMobileProtectedZone ? 'hidden' : 'visible'}
      style={dynamicBottomStyle}
      className={`fixed ${positionClasses} ${
        open ? 'z-[44]' : 'z-[38]'
      } ${
        (hideTriggerForMobileTabBar && !open) || accountDesktopOnlyLauncher
          ? 'hidden md:flex'
          : 'flex'
      } flex-col items-end gap-3 transition-opacity duration-150 motion-reduce:transition-none ${
        hideForMobileProtectedZone || hideTriggerForLiveChatDrawer
          ? 'opacity-0 pointer-events-none invisible'
          : 'opacity-100'
      }`}
    >
      {open ? (
        <ContactChannelMenuPanel
          id={panelId}
          panelRef={panelRef}
          bodyRef={bodyRef}
          referenceOrderNo={referenceOrderNo}
          pageType="floating_contact_widget"
          trackingPlacement="floating_contact_widget"
          testIdPrefix="floating-contact"
          onClickCapture={handlePanelClickCapture}
          onMoreOptionsClick={() => trackOpenContactWidget('more_options')}
          onNavigateLinkClick={() => closePanel(false)}
          style={dynamicPanelMaxHeightStyle}
          className={`${panelMaxHeightClasses} w-[312px] sm:w-[320px] max-w-[calc(100vw-24px)]`}
        />
      ) : null}

      {/* Obsidian Pill Trigger (Desktop >=640px: Chat Bubble + Message Us + glowing green dot + 24/7 Support + Chevron) / Compact 48x48 Chat-Bubble Medallion (Mobile <640px; hidden on mobile TabBar pages) */}
      <button
        ref={triggerRef}
        type="button"
        tabIndex={hideForMobileProtectedZone || hideTriggerForLiveChatDrawer ? -1 : 0}
        onPointerEnter={() => {
          if (liveChatActiveDesktop) liveChat?.preloadLiveChat()
        }}
        onFocus={() => {
          if (liveChatActiveDesktop) liveChat?.preloadLiveChat()
        }}
        onClick={() => {
          if (liveChat?.drawerOpen) {
            setOpen(false)
            liveChat.closeLiveChat()
            return
          }
          if (open) {
            returnFocusElRef.current = triggerRef.current
            closePanel(true)
          } else {
            suppressNextOpenTrackRef.current = false
            externalOpenGuardRef.current = null
            returnFocusElRef.current = triggerRef.current
            notifyContactMenuOpened('floating_contact_widget')
            setOpen(true)
          }
        }}
        aria-label={
          open
            ? 'Close Message Us'
            : liveChat?.drawerOpen
              ? 'Close Live Chat'
              : liveChatActiveDesktop && liveChatUnread > 0
                ? `Message Us (${liveChatUnread} unread)`
                : 'Message Us'
        }
        aria-expanded={open || Boolean(liveChat?.drawerOpen)}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        data-testid="floating-contact-trigger"
        data-live-chat-dock-target="desktop"
        data-dock-pulsing={dockPulseActive ? 'true' : 'false'}
        data-track-id="contact_widget_open"
        className={`relative ${
          hideTriggerForMobileTabBar ? 'hidden md:inline-flex' : 'inline-flex'
        } h-12 w-12 sm:h-[56px] lg:h-[62px] sm:w-auto sm:pl-[16px] sm:pr-[16px] lg:pl-[20px] lg:pr-[20px] items-center justify-center sm:gap-[11px] lg:gap-[13px] rounded-full border border-[#2d2d2d] bg-[#0b0b0b] text-white shadow-[0_14px_34px_rgba(11,11,11,0.34),0_4px_10px_rgba(11,11,11,0.18)] transition-[background-color,border-color,transform,box-shadow] duration-150 hover:bg-[#171717] hover:border-[#423f3a] hover:-translate-y-0.5 hover:shadow-[0_18px_40px_rgba(11,11,11,0.38),0_6px_14px_rgba(11,11,11,0.20)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b0b0b] focus-visible:ring-offset-2 cursor-pointer ${
          dockPulseActive ? 'd4u-live-chat-dock-bounce' : ''
        }`}
      >
        {dockPulseActive ? (
          <span
            key={dockPulseSeq}
            aria-hidden="true"
            data-testid="floating-contact-dock-halo"
            className="d4u-live-chat-dock-halo pointer-events-none absolute -inset-[3px] rounded-full border-[2px] border-[#C9A96E] shadow-[0_0_16px_rgba(201,169,110,0.42)] motion-reduce:hidden"
          />
        ) : null}
        <MobileMedallionGlyph open={open} />
        <MessageBubbleIcon
          data-testid="floating-contact-chat-icon"
          className="hidden sm:inline-block h-[27px] w-[27px] lg:h-[29px] lg:w-[29px] shrink-0 text-white"
          strokeWidth={1.55}
        />
        <span className="hidden sm:flex flex-col items-start text-left leading-none">
          <span
            data-testid="floating-contact-label"
            className="text-[14.5px] lg:text-[15.5px] font-semibold leading-[1.15] tracking-[-0.012em] text-white whitespace-nowrap"
          >
            Message Us
          </span>
          <span
            data-testid="floating-contact-support-status"
            className="mt-[4px] lg:mt-[4.5px] inline-flex items-center gap-[6px] lg:gap-[7px] text-[11.5px] lg:text-[12px] font-medium leading-none tracking-[0.005em] text-[#DEDAD4] whitespace-nowrap"
          >
            <SupportOnlineDot testId="floating-contact-online-dot" />
            <span>24/7 Support</span>
          </span>
        </span>
        {liveChatActiveDesktop && liveChatUnread > 0 ? (
          <span
            data-testid="floating-contact-unread-badge"
            className="hidden sm:inline-flex ml-0.5 h-[20px] min-w-[20px] items-center justify-center rounded-full bg-[#C81E1E] px-1.5 text-[10.5px] font-bold leading-none text-white tabular-nums"
          >
            {liveChatUnread > 99 ? '99+' : liveChatUnread}
          </span>
        ) : null}
        <ChevronUp
          aria-hidden="true"
          data-testid="floating-contact-trigger-chevron"
          className={`hidden sm:inline-block h-[16px] w-[16px] lg:h-[17px] lg:w-[17px] shrink-0 text-white/90 transition-transform duration-200 ${
            open ? 'rotate-180' : 'rotate-0'
          }`}
          strokeWidth={2.2}
        />
      </button>
    </aside>
  )

  return (
    <StorefrontDockContext.Provider value={dockContextValue}>
      {!isHardIsolatedPath ? (
        <div
          ref={updatesRef}
          data-official-video-state={officialVideoLayout.state}
          style={dockStyle}
          className={`${orderHelpStyles.dock} pointer-events-none fixed left-3 md:left-6 z-[35] flex h-0 items-end ${dockPositionClasses} ${
            showContact || showOrderHelp
              ? dockMode === 'pdp'
                ? '[--order-offset:68px] lg:[--order-offset:calc(clamp(120px,16vh,184px)-8px)]'
                : '[--order-offset:68px] lg:[--order-offset:calc(clamp(120px,16vh,184px)+48px)]'
              : '[--order-offset:0px]'
          } ${open || hideForMobileProtectedZone || updatesOverlap ? 'invisible' : ''}`}
        >
          {children}
          {showOrderHelp && (
            <OrderHelp key={pathname} onExpandedChange={setOrderHelpExpanded} />
          )}
        </div>
      ) : null}
      {contact}
    </StorefrontDockContext.Provider>
  )
}
