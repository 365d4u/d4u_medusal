'use client'

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
} from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  ChevronRight,
  House,
  Package,
  ShoppingBag,
  User,
  X,
} from 'lucide-react'
import { MessageBubbleIcon } from '@/components/live-chat/ChatIcons'
import { useOptionalCart } from '@/components/cart/CartProvider'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import { MobileMessageGuestSheet } from '@/components/layout/MobileMessageGuestSheet'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import {
  fetchAccountSession,
  getAccountAuthEpoch,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import { attachLocalCartAfterLogin } from '@/lib/cart-api'
import { studioOrderNumber } from '@d4u/contracts/studio-order'
import {
  FLOATING_CONTACT_OPEN_EVENT,
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
  type FloatingContactOpenDetail,
} from '@/lib/floating-contact-bus'
import {
  CONTACT_URL_OPEN_SOURCE,
  MOBILE_BOTTOM_TABBAR_MEDIA_QUERY,
  shouldMobileTabBarClaimContactOpen,
  shouldTrackFloatingContactOpen,
} from '@/lib/contact-url-trigger'
import {
  LIVE_CHAT_BUTTON_PULSE_RESET_MS,
  prefersReducedMotion,
  subscribeLiveChatDocked,
} from '@/lib/live-chat/dock-motion'
import {
  MOBILE_TABBAR_BAG_HREF,
  MOBILE_TABBAR_HOME_HREF,
  MOBILE_TABBAR_ME_HREF,
  MOBILE_TABBAR_MESSAGE_HREF,
  MOBILE_TABBAR_MESSAGES_LIVE_HREF,
  MOBILE_TABBAR_ORDERS_HREF,
  MOBILE_TABBAR_ORDERS_TOOLTIP_DELAY_MS,
  MOBILE_TABBAR_ORDERS_TOOLTIP_DURATION_MS,
  MOBILE_TABBAR_ORDERS_TOOLTIP_EXIT_MS,
  MOBILE_TABBAR_ORDERS_TOOLTIP_SCROLL_THRESHOLD_PX,
  getActiveMobileTabId,
  hasPreviewOrdersTooltipParam,
  hasSeenOrdersTabTooltip,
  markOrdersTabTooltipSeen,
  normalizeMobileTabPathname,
  resolveMobileBottomTabBarVisibility,
  shouldShowOrdersTabTooltip,
} from '@/lib/mobile-tabbar'
import {
  createOtpCooldownState,
  type OtpCooldownState,
} from '@/lib/otp-cooldown-state'
import { subscribeSessionChanges } from '@/lib/store-api'
import {
  navigateRespectingPrivacyBoundary,
  trackOpenContactWidget,
} from '@/lib/tracking'

function isUnmodifiedPrimaryClick(
  event: MouseEvent<HTMLAnchorElement>
): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

function smoothScrollToTop(): void {
  if (typeof window === 'undefined') return
  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({
    top: 0,
    behavior: prefersReducedMotion ? 'auto' : 'smooth',
  })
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
 * Mobile-only (< 768px / `md:hidden`) 5-Tab Bottom Navigation Bar — Option C (Transparent Floating Pill).
 *
 * - Outer fixed wrapper is `pointer-events-none bg-transparent` with zero white tray or gradient
 *   curtain, so storefront products and videos remain completely visible around and beneath the pill.
 * - Centered floating frosted-glass capsule island (`pointer-events-auto transform-gpu rounded-full
 *   border border-white/70 bg-white/95 supports-[backdrop-filter:blur(1px)]:bg-white/76
 *   supports-[-webkit-backdrop-filter:blur(1px)]:bg-white/76 backdrop-blur-md backdrop-saturate-150
 *   ring-1 ring-[#0B0B0B]/[0.07] shadow-[0_10px_30px_rgba(11,11,11,0.12),inset_0_1px_0_rgba(255,255,255,0.85)]`)
 *   — the sole approved light frosted-glass exception site-wide. All drawers, menus, sheets,
 *   tooltips, and the center obsidian medallion remain strictly opaque solid surfaces with zero blur.
 * - 5 symmetric items: Home · Bag · [Message Us] · Orders · Me.
 * - Center `Message Us` medallion features a raised obsidian disc with 3px pure-white inner
 *   ring + 1.5px champagne-gold ring (`#C5A059`), gold/green indicator, and distinct
 *   current-page state (`aria-current="page"` + active halo/indicator) on `/account/chat-history`.
 * - Strictly viewport-gated (< 768px) and isolated from shared `feedback-auth-session` so
 *   desktop (>= 768px) and PDP/review components experience zero interference.
 * - Crosses public -> private `/account/chat-history` boundary via `navigateRespectingPrivacyBoundary`
 *   so zero sensitive URL history entries occur while Clarity / d4uPixel is active.
 */
export function MobileBottomTabBar() {
  const pathname = usePathname()
  const router = useRouter()
  const cart = useOptionalCart()
  const liveChat = useOptionalLiveChat()

  const [mounted, setMounted] = useState(false)
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  const [guestSheetOpen, setGuestSheetOpen] = useState(false)
  const [authMenuOpen, setAuthMenuOpen] = useState(false)
  const [referenceOrderNo, setReferenceOrderNo] = useState<string | null>(null)
  const [checkingMessageSession, setCheckingMessageSession] = useState(false)
  const [ordersTooltipPhase, setOrdersTooltipPhase] = useState<
    'hidden' | 'entering' | 'visible' | 'exiting'
  >('hidden')
  const [otpState, setOtpState] = useState<OtpCooldownState>(() =>
    createOtpCooldownState()
  )
  const [dockPulseActive, setDockPulseActive] = useState(false)
  const [dockPulseSeq, setDockPulseSeq] = useState(0)

  const messageButtonRef = useRef<HTMLButtonElement | null>(null)
  const returnFocusElRef = useRef<HTMLElement | null>(null)
  const dockPulseTimerRef = useRef<number | null>(null)
  const dockPulseRafRef = useRef<number | null>(null)
  const messageOpSeqRef = useRef(0)
  const messageProbeControllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const wasSheetOpenRef = useRef(false)
  const suppressNextOpenTrackRef = useRef(false)
  const ordersTooltipPhaseRef = useRef<'hidden' | 'entering' | 'visible' | 'exiting'>('hidden')
  ordersTooltipPhaseRef.current = ordersTooltipPhase
  const inMemoryTooltipSeenRef = useRef(false)
  const previewOrdersTipRef = useRef(false)
  const tooltipDelayTimerRef = useRef<number | null>(null)
  const tooltipHideTimerRef = useRef<number | null>(null)
  const tooltipExitTimerRef = useRef<number | null>(null)
  const tooltipRafRef = useRef<number | null>(null)
  const sheetId = useId()
  const authMenuId = useId()

  useEffect(() => {
    mountedRef.current = true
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
    const syncViewport = () => {
      setIsMobileViewport(mql ? mql.matches : false)
    }
    syncViewport()
    mql?.addEventListener('change', syncViewport)

    return () => {
      mountedRef.current = false
      messageOpSeqRef.current += 1
      messageProbeControllerRef.current?.abort()
      messageProbeControllerRef.current = null
      window.removeEventListener('popstate', syncBrowserPath)
      mql?.removeEventListener('change', syncViewport)
    }
  }, [])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setBrowserPathname(window.location.pathname)
    }
  }, [pathname])

  const normalizedRouterPathname = normalizeMobileTabPathname(pathname)
  const effectivePathname =
    normalizedRouterPathname && normalizedRouterPathname !== '/_not-found'
      ? normalizedRouterPathname
      : normalizeMobileTabPathname(browserPathname)

  const visible =
    mounted &&
    isMobileViewport &&
    resolveMobileBottomTabBarVisibility(pathname, browserPathname)

  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const effectivePathnameRef = useRef(effectivePathname)
  effectivePathnameRef.current = effectivePathname

  const clearOrdersTooltipTimers = useCallback(() => {
    if (typeof window === 'undefined') return
    if (tooltipDelayTimerRef.current !== null) {
      window.clearTimeout(tooltipDelayTimerRef.current)
      tooltipDelayTimerRef.current = null
    }
    if (tooltipHideTimerRef.current !== null) {
      window.clearTimeout(tooltipHideTimerRef.current)
      tooltipHideTimerRef.current = null
    }
    if (tooltipExitTimerRef.current !== null) {
      window.clearTimeout(tooltipExitTimerRef.current)
      tooltipExitTimerRef.current = null
    }
    if (tooltipRafRef.current !== null) {
      window.cancelAnimationFrame(tooltipRafRef.current)
      tooltipRafRef.current = null
    }
  }, [])

  const dismissOrdersTooltip = useCallback(
    (recordSeen = true, immediate = false) => {
      clearOrdersTooltipTimers()
      if (recordSeen && !previewOrdersTipRef.current) {
        inMemoryTooltipSeenRef.current = true
        markOrdersTabTooltipSeen()
      }
      const current = ordersTooltipPhaseRef.current
      if (current === 'hidden') return
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (immediate || prefersReducedMotion || current === 'entering') {
        if (mountedRef.current) setOrdersTooltipPhase('hidden')
        return
      }
      if (mountedRef.current) setOrdersTooltipPhase('exiting')
      if (typeof window !== 'undefined') {
        tooltipExitTimerRef.current = window.setTimeout(() => {
          tooltipExitTimerRef.current = null
          if (mountedRef.current) setOrdersTooltipPhase('hidden')
        }, MOBILE_TABBAR_ORDERS_TOOLTIP_EXIT_MS)
      }
    },
    [clearOrdersTooltipTimers]
  )

  const cancelPendingMessageOps = useCallback(() => {
    messageOpSeqRef.current += 1
    messageProbeControllerRef.current?.abort()
    messageProbeControllerRef.current = null
    suppressNextOpenTrackRef.current = false
    if (mountedRef.current) {
      setCheckingMessageSession(false)
    }
  }, [])

  useEffect(() => {
    return () => {
      clearOrdersTooltipTimers()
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
  }, [clearOrdersTooltipTimers])

  useEffect(() => {
    if (!visible) {
      setDockPulseActive(false)
      return
    }
    return subscribeLiveChatDocked((detail) => {
      if (!mountedRef.current || !visibleRef.current) return
      if (detail?.target === 'desktop') return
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
        if (!mountedRef.current || !visibleRef.current) return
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
  }, [visible])

  // Cancel any in-flight Message check/post-login redirect and close message menus when route or visibility changes.
  useEffect(() => {
    cancelPendingMessageOps()
    setGuestSheetOpen(false)
    setAuthMenuOpen(false)
    setReferenceOrderNo(null)
    returnFocusElRef.current = null
  }, [pathname, visible, cancelPendingMessageOps])

  // Subscribe to contact menu bus and session changes strictly while visible on mobile (< 768px).
  // Never registers focus/visibility listeners and never touches shared feedback-auth-session.
  useEffect(() => {
    if (!visible) return

    const unsubscribeContact = subscribeContactMenuOpened(
      'mobile_tabbar_message',
      () => {
        setGuestSheetOpen(false)
        setAuthMenuOpen(false)
        setReferenceOrderNo(null)
        returnFocusElRef.current = null
        dismissOrdersTooltip(true)
      }
    )
    const unsubscribeSession = subscribeSessionChanges(() => {
      if (!mountedRef.current) return
      cancelPendingMessageOps()
      setGuestSheetOpen(false)
      setAuthMenuOpen(false)
      setReferenceOrderNo(null)
      returnFocusElRef.current = null
      setOtpState(createOtpCooldownState())
    })
    return () => {
      unsubscribeContact()
      unsubscribeSession()
    }
  }, [visible, cancelPendingMessageOps, dismissOrdersTooltip])

  const bagDrawerOpen = Boolean(cart?.drawerOpen)
  const liveChatDrawerOpen = Boolean(liveChat?.drawerOpen)

  // Auto-hiding "Find your order" lightweight tooltip anchored above the Orders tab (client-only, 0 CLS).
  useEffect(() => {
    if (!visible || !shouldShowOrdersTabTooltip(effectivePathname)) {
      dismissOrdersTooltip(false, true)
      return
    }
    if (guestSheetOpen || authMenuOpen || bagDrawerOpen || liveChatDrawerOpen) {
      dismissOrdersTooltip(true)
      return
    }

    const isPreview =
      typeof window !== 'undefined' &&
      hasPreviewOrdersTooltipParam(window.location.search)
    previewOrdersTipRef.current = isPreview

    if (
      !isPreview &&
      (inMemoryTooltipSeenRef.current || hasSeenOrdersTabTooltip())
    ) {
      return
    }

    if (
      typeof window !== 'undefined' &&
      window.scrollY > MOBILE_TABBAR_ORDERS_TOOLTIP_SCROLL_THRESHOLD_PX
    ) {
      if (!isPreview) {
        inMemoryTooltipSeenRef.current = true
        markOrdersTabTooltipSeen()
      }
      return
    }

    const handleScroll = () => {
      if (window.scrollY > MOBILE_TABBAR_ORDERS_TOOLTIP_SCROLL_THRESHOLD_PX) {
        dismissOrdersTooltip(true)
      }
    }

    const handleDialogFocusIn = (event: FocusEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('[role="dialog"]')) {
        dismissOrdersTooltip(true)
      }
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    document.addEventListener('focusin', handleDialogFocusIn)

    tooltipDelayTimerRef.current = window.setTimeout(() => {
      tooltipDelayTimerRef.current = null
      if (!mountedRef.current || !visibleRef.current) return
      if (window.scrollY > MOBILE_TABBAR_ORDERS_TOOLTIP_SCROLL_THRESHOLD_PX) {
        dismissOrdersTooltip(true)
        return
      }
      if (!isPreview) {
        inMemoryTooltipSeenRef.current = true
        markOrdersTabTooltipSeen()
      }

      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches

      if (prefersReducedMotion) {
        setOrdersTooltipPhase('visible')
      } else {
        setOrdersTooltipPhase('entering')
        tooltipRafRef.current = window.requestAnimationFrame(() => {
          tooltipRafRef.current = null
          if (mountedRef.current && ordersTooltipPhaseRef.current === 'entering') {
            setOrdersTooltipPhase('visible')
          }
        })
      }

      tooltipHideTimerRef.current = window.setTimeout(() => {
        tooltipHideTimerRef.current = null
        dismissOrdersTooltip(true)
      }, MOBILE_TABBAR_ORDERS_TOOLTIP_DURATION_MS)
    }, MOBILE_TABBAR_ORDERS_TOOLTIP_DELAY_MS)

    return () => {
      window.removeEventListener('scroll', handleScroll)
      document.removeEventListener('focusin', handleDialogFocusIn)
      clearOrdersTooltipTimers()
    }
  }, [
    visible,
    effectivePathname,
    guestSheetOpen,
    authMenuOpen,
    bagDrawerOpen,
    liveChatDrawerOpen,
    dismissOrdersTooltip,
    clearOrdersTooltipTimers,
  ])

  const anyMessageMenuOpen = guestSheetOpen || authMenuOpen

  // Item 455 analytics contract: fire OpenContactWidget (widget_open) strictly on closed -> open while visible
  // Skip when triggered automatically via URL (`?contact=1` / `#open-contact`, `source === 'url'`).
  useEffect(() => {
    const opening = anyMessageMenuOpen && !wasSheetOpenRef.current
    wasSheetOpenRef.current = anyMessageMenuOpen
    if (opening && visible) {
      if (suppressNextOpenTrackRef.current) {
        suppressNextOpenTrackRef.current = false
        return
      }
      trackOpenContactWidget('widget_open', 'mobile_chat_drawer')
    } else if (!anyMessageMenuOpen) {
      suppressNextOpenTrackRef.current = false
    }
  }, [anyMessageMenuOpen, visible])

  const navigateToChatDestination = useCallback(
    (destination: string, refreshOnSpa = false) => {
      navigateRespectingPrivacyBoundary(destination, (href) => {
        router.push(href)
        if (refreshOnSpa) {
          router.refresh()
        }
      })
    },
    [router]
  )

  const restoreFocusAfterClose = useCallback((restoreFocus: boolean) => {
    const preferredTarget = returnFocusElRef.current
    returnFocusElRef.current = null
    if (restoreFocus && typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const target = isElementFocusableAndVisible(preferredTarget)
          ? preferredTarget
          : messageButtonRef.current
        target?.focus({ preventScroll: true })
      })
    }
  }, [])

  const closeGuestSheet = useCallback(
    (restoreFocus = false) => {
      setGuestSheetOpen(false)
      setReferenceOrderNo(null)
      restoreFocusAfterClose(restoreFocus)
    },
    [restoreFocusAfterClose]
  )

  const closeAuthMenu = useCallback(
    (restoreFocus = false) => {
      setAuthMenuOpen(false)
      setReferenceOrderNo(null)
      restoreFocusAfterClose(restoreFocus)
    },
    [restoreFocusAfterClose]
  )

  useEffect(() => {
    if (!authMenuOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeAuthMenu(true)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [authMenuOpen, closeAuthMenu])

  const openMessageMenu = useCallback(
    async (options?: { suppressOpenTrack?: boolean }) => {
      const suppressOpenTrack = Boolean(options?.suppressOpenTrack)
      if (checkingMessageSession || !visibleRef.current) return

      // Fast path: already verified authenticated (eligible or order-gated) -> open multi-channel menu!
      if (
        liveChat?.availability === 'enabled' ||
        liveChat?.availability === 'order_required'
      ) {
        setGuestSheetOpen(false)
        cart?.setDrawerOpen(false)
        notifyContactMenuOpened('mobile_tabbar_message')
        suppressNextOpenTrackRef.current = suppressOpenTrack
        setAuthMenuOpen(true)
        return
      }

      messageProbeControllerRef.current?.abort()
      const controller =
        typeof AbortController !== 'undefined' ? new AbortController() : null
      messageProbeControllerRef.current = controller

      const opSeq = ++messageOpSeqRef.current
      const startPath = effectivePathnameRef.current
      const startAuthEpoch = getAccountAuthEpoch()

      const isOpStillActive = () =>
        mountedRef.current &&
        visibleRef.current &&
        messageOpSeqRef.current === opSeq &&
        effectivePathnameRef.current === startPath &&
        !(controller?.signal.aborted ?? false)

      setCheckingMessageSession(true)
      try {
        // Isolated fresh session check (does NOT touch or abort shared feedback-auth-session).
        let session = await fetchAccountSession(
          undefined,
          controller ? { signal: controller.signal } : undefined
        )
        if (!isOpStillActive()) return

        // If fetchAccountSession itself observed a silent expiry or server-side account switch
        // (bumping accountAuthEpoch without an external session-change event) or raced with
        // another silent probe, re-verify at most once before branching so the first tap acts
        // immediately on the latest verified state while still dropping externally cancelled ops.
        if (getAccountAuthEpoch() !== startAuthEpoch) {
          const recheckEpoch = getAccountAuthEpoch()
          session = await fetchAccountSession(
            undefined,
            controller ? { signal: controller.signal } : undefined
          )
          if (!isOpStillActive() || getAccountAuthEpoch() !== recheckEpoch) return
        }

        if (session.authenticated && session.customer) {
          setGuestSheetOpen(false)
          cart?.setDrawerOpen(false)
          if (session.customer.live_chat_eligible === false) {
            liveChat?.syncCustomerEligibility(false)
            notifyContactMenuOpened('mobile_tabbar_message')
            suppressNextOpenTrackRef.current = suppressOpenTrack
            setAuthMenuOpen(true)
            return
          }
          if (liveChat) {
            if (liveChat.availability === 'disabled') {
              navigateToChatDestination(MOBILE_TABBAR_MESSAGE_HREF, false)
              return
            }
            const status = await liveChat.refreshAvailability({ force: false })
            if (!isOpStillActive()) return
            if (status === 'enabled' || status === 'order_required') {
              notifyContactMenuOpened('mobile_tabbar_message')
              suppressNextOpenTrackRef.current = suppressOpenTrack
              setAuthMenuOpen(true)
              return
            }
          }
          navigateToChatDestination(MOBILE_TABBAR_MESSAGE_HREF, false)
          return
        }

        if (session.authenticated === false) {
          cart?.setDrawerOpen(false)
          notifyContactMenuOpened('mobile_tabbar_message')
          suppressNextOpenTrackRef.current = suppressOpenTrack
          setGuestSheetOpen(true)
        }
      } catch {
        // Network/abort failure is NOT a confirmed guest session: unlock so user can retry cleanly
        // without opening the guest contact sheet or firing OpenContactWidget.
      } finally {
        if (messageProbeControllerRef.current === controller) {
          messageProbeControllerRef.current = null
        }
        if (mountedRef.current && messageOpSeqRef.current === opSeq) {
          setCheckingMessageSession(false)
        }
      }
    },
    [cart, checkingMessageSession, liveChat, navigateToChatDestination]
  )

  const handleMessageClick = useCallback(async () => {
    dismissOrdersTooltip(true)
    if (guestSheetOpen) {
      returnFocusElRef.current = messageButtonRef.current
      closeGuestSheet(true)
      return
    }
    if (authMenuOpen) {
      returnFocusElRef.current = messageButtonRef.current
      closeAuthMenu(true)
      return
    }
    if (liveChat?.drawerOpen) {
      liveChat.closeLiveChat()
      return
    }
    const currentNormalized = normalizeMobileTabPathname(effectivePathnameRef.current)
    if (
      currentNormalized === MOBILE_TABBAR_MESSAGE_HREF ||
      currentNormalized === MOBILE_TABBAR_MESSAGES_LIVE_HREF
    ) {
      smoothScrollToTop()
      return
    }
    returnFocusElRef.current = messageButtonRef.current
    setReferenceOrderNo(null)
    suppressNextOpenTrackRef.current = false
    await openMessageMenu({ suppressOpenTrack: false })
  }, [
    authMenuOpen,
    closeAuthMenu,
    closeGuestSheet,
    dismissOrdersTooltip,
    guestSheetOpen,
    liveChat,
    openMessageMenu,
  ])

  // Claim all `365d4u:floating-contact:open` events (URL triggers, HeroBanner, catalog quote
  // cards, etc.) while MobileBottomTabBar is visible (< 768px) so mobile always opens the
  // native centered bottom sheet/menu rather than the desktop right-aligned floating card.
  useEffect(() => {
    if (!visible) return

    const handleExternalContactOpen = (event: Event) => {
      if (event.defaultPrevented) return
      const detail =
        event instanceof CustomEvent
          ? (event.detail as FloatingContactOpenDetail | undefined)
          : undefined
      if (
        !shouldMobileTabBarClaimContactOpen({
          visible: visibleRef.current,
          source: detail?.source,
        })
      ) {
        return
      }
      event.preventDefault()
      dismissOrdersTooltip(true)

      const safeOrderNo =
        typeof detail?.orderNo === 'string' &&
        studioOrderNumber.test(detail.orderNo.trim()) &&
        !/^pt_/i.test(detail.orderNo.trim())
          ? detail.orderNo.trim()
          : null

      if (guestSheetOpen || authMenuOpen || liveChat?.drawerOpen) {
        if (safeOrderNo) {
          setReferenceOrderNo(safeOrderNo)
        }
        if (detail?.returnFocusEl) {
          returnFocusElRef.current = detail.returnFocusEl
        }
        return
      }

      const currentNormalized = normalizeMobileTabPathname(
        effectivePathnameRef.current
      )
      if (
        (currentNormalized === MOBILE_TABBAR_MESSAGE_HREF ||
          currentNormalized === MOBILE_TABBAR_MESSAGES_LIVE_HREF) &&
        detail?.source === CONTACT_URL_OPEN_SOURCE
      ) {
        return
      }

      returnFocusElRef.current =
        detail?.returnFocusEl ?? messageButtonRef.current
      setReferenceOrderNo(safeOrderNo)
      const suppressOpenTrack = !shouldTrackFloatingContactOpen(detail?.source)
      void openMessageMenu({ suppressOpenTrack })
    }

    window.addEventListener(
      FLOATING_CONTACT_OPEN_EVENT,
      handleExternalContactOpen
    )
    return () => {
      window.removeEventListener(
        FLOATING_CONTACT_OPEN_EVENT,
        handleExternalContactOpen
      )
    }
  }, [
    authMenuOpen,
    dismissOrdersTooltip,
    guestSheetOpen,
    liveChat?.drawerOpen,
    openMessageMenu,
    visible,
  ])

  const handleGuestAuthenticated = useCallback(
    async (customer: AccountCustomerProfile) => {
      const opSeq = ++messageOpSeqRef.current
      const startPath = effectivePathnameRef.current
      const authEpochAfterLogin = getAccountAuthEpoch()
      const cartEpoch = cart ? cart.beginCartWrite() : null

      const sessionOrRouteChanged = () =>
        !mountedRef.current ||
        !visibleRef.current ||
        messageOpSeqRef.current !== opSeq ||
        effectivePathnameRef.current !== startPath ||
        getAccountAuthEpoch() !== authEpochAfterLogin ||
        (cart !== null &&
          cartEpoch !== null &&
          cart.getSessionEpoch() !== cartEpoch)

      if (cart && cartEpoch !== null) {
        try {
          await attachLocalCartAfterLogin({
            nextPath: MOBILE_TABBAR_MESSAGE_HREF,
            sessionChanged: () =>
              cart.getSessionEpoch() !== cartEpoch ||
              getAccountAuthEpoch() !== authEpochAfterLogin,
            setCartDirect: (nextCart) => cart.setCartDirect(nextCart, cartEpoch),
            refreshCart: cart.refreshCart,
            clearCartLocal: (reason) =>
              reason === 'conflict'
                ? cart.setCartDirect(null, cartEpoch)
                : cart.clearCartLocal(),
          })
        } catch {
          // Do not block post-login chat entry on non-fatal cart sync errors.
        }
      }

      if (sessionOrRouteChanged()) return
      setGuestSheetOpen(false)
      setReferenceOrderNo(null)
      returnFocusElRef.current = null
      if (customer.live_chat_eligible === false) {
        liveChat?.syncCustomerEligibility(false)
        navigateToChatDestination(MOBILE_TABBAR_MESSAGES_LIVE_HREF, true)
        return
      }
      if (liveChat) {
        const status = await liveChat.refreshAvailability({ force: true })
        if (sessionOrRouteChanged()) return
        if (status === 'enabled') {
          liveChat.openLiveChat(null)
          return
        }
        if (status === 'order_required') {
          navigateToChatDestination(MOBILE_TABBAR_MESSAGES_LIVE_HREF, true)
          return
        }
      }
      navigateToChatDestination(MOBILE_TABBAR_MESSAGE_HREF, true)
    },
    [cart, liveChat, navigateToChatDestination]
  )

  if (!visible) return null

  const itemCount = cart?.itemCount ?? 0
  const bagOpen = Boolean(cart?.drawerOpen)
  const normalizedEffective = normalizeMobileTabPathname(effectivePathname)
  const isOnChatHistoryRoute =
    normalizedEffective === MOBILE_TABBAR_MESSAGE_HREF ||
    normalizedEffective === MOBILE_TABBAR_MESSAGES_LIVE_HREF
  const isMessageCurrent = isOnChatHistoryRoute && !anyMessageMenuOpen
  const isMessageHighlighted = isMessageCurrent || liveChatDrawerOpen
  const unreadMessagesCount =
    liveChat?.enabled && liveChat.isAuthenticated ? liveChat.unreadCount : 0
  const activeTab = getActiveMobileTabId(effectivePathname, {
    bagOpen,
    messageMenuOpen: anyMessageMenuOpen,
    liveChatOpen: liveChatDrawerOpen,
  })

  const dismissMessageMenus = () => {
    setGuestSheetOpen(false)
    setAuthMenuOpen(false)
    setReferenceOrderNo(null)
    returnFocusElRef.current = null
  }

  const handleHomeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    dismissOrdersTooltip(true)
    cancelPendingMessageOps()
    dismissMessageMenus()
    liveChat?.closeLiveChat()
    if (
      activeTab === 'home' &&
      isUnmodifiedPrimaryClick(event) &&
      typeof window !== 'undefined'
    ) {
      event.preventDefault()
      smoothScrollToTop()
    }
  }

  const handleBagClick = (event: MouseEvent<HTMLAnchorElement>) => {
    dismissOrdersTooltip(true)
    cancelPendingMessageOps()
    dismissMessageMenus()
    liveChat?.closeLiveChat()
    cart?.setDrawerOpen(false)
    if (
      normalizeMobileTabPathname(effectivePathname) === MOBILE_TABBAR_BAG_HREF &&
      isUnmodifiedPrimaryClick(event) &&
      typeof window !== 'undefined'
    ) {
      event.preventDefault()
      smoothScrollToTop()
    }
  }

  const handleProductsClick = (event: MouseEvent<HTMLAnchorElement>) => {
    dismissOrdersTooltip(true)
    cancelPendingMessageOps()
    dismissMessageMenus()
    liveChat?.closeLiveChat()
    if (
      normalizeMobileTabPathname(effectivePathname) === MOBILE_TABBAR_ORDERS_HREF &&
      isUnmodifiedPrimaryClick(event) &&
      typeof window !== 'undefined'
    ) {
      event.preventDefault()
      smoothScrollToTop()
    }
  }

  const handleOrdersTooltipClick = () => {
    dismissOrdersTooltip(true, true)
    cancelPendingMessageOps()
    dismissMessageMenus()
    liveChat?.closeLiveChat()
    cart?.setDrawerOpen(false)
    router.push(MOBILE_TABBAR_ORDERS_HREF)
  }

  const handleMeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    dismissOrdersTooltip(true)
    cancelPendingMessageOps()
    dismissMessageMenus()
    liveChat?.closeLiveChat()
    if (
      normalizeMobileTabPathname(effectivePathname) === MOBILE_TABBAR_ME_HREF &&
      isUnmodifiedPrimaryClick(event) &&
      typeof window !== 'undefined'
    ) {
      event.preventDefault()
      smoothScrollToTop()
    }
  }

  return (
    <>
      {guestSheetOpen ? (
        <MobileMessageGuestSheet
          id={sheetId}
          otpState={otpState}
          setOtpState={setOtpState}
          onClose={closeGuestSheet}
          onAuthenticated={handleGuestAuthenticated}
        />
      ) : null}

      {authMenuOpen ? (
        <>
          <div
            aria-hidden="true"
            data-testid="mobile-auth-message-backdrop"
            onClick={() => closeAuthMenu(true)}
            className="fixed inset-0 z-[46] bg-[#0B0B0B]/45 md:hidden d4u-overlay-animate"
          />
          <div
            className="pointer-events-none fixed inset-x-0 z-[47] px-3 md:hidden"
            style={{
              bottom: 'calc(max(0.5rem, env(safe-area-inset-bottom, 0px)) + 88px)',
            }}
          >
            <div className="pointer-events-auto relative mx-auto w-full max-w-[396px]">
              <ContactChannelMenuPanel
                id={authMenuId}
                heading="Message Us"
                referenceOrderNo={referenceOrderNo}
                pageType="mobile_chat_drawer"
                trackingPlacement="mobile_chat_drawer"
                testIdPrefix="mobile-auth-message"
                onMoreOptionsClick={() =>
                  trackOpenContactWidget('more_options', 'mobile_chat_drawer')
                }
                onNavigateLinkClick={() => closeAuthMenu(false)}
                className="max-h-[calc(100dvh-8.5rem)] w-full rounded-2xl shadow-[0_14px_34px_rgba(11,11,11,0.22)]"
              />
              <span
                aria-hidden="true"
                data-testid="mobile-auth-message-pointer"
                className="pointer-events-none absolute left-1/2 -bottom-[6px] h-[12px] w-[12px] -translate-x-1/2 rotate-45 border-r border-b border-[#E5E2DC] bg-white"
              />
            </div>
          </div>
        </>
      ) : null}

      <div
        data-testid="mobile-bottom-tabbar"
        data-variant="option-c"
        data-message-open={anyMessageMenuOpen || liveChatDrawerOpen ? 'true' : 'false'}
        className={`pointer-events-none fixed inset-x-0 bottom-0 ${
          anyMessageMenuOpen ? 'z-[48]' : 'z-[44]'
        } bg-transparent px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden`}
      >
        <nav
          aria-label="Mobile bottom navigation"
          data-testid="mobile-bottom-tabbar-dock"
          style={{ WebkitBackdropFilter: 'blur(12px) saturate(150%)' }}
          className="pointer-events-auto relative mx-auto grid h-[56px] w-full max-w-[420px] transform-gpu grid-cols-5 items-center rounded-full border border-white/70 bg-white/95 px-1.5 ring-1 ring-[#0B0B0B]/[0.07] shadow-[0_10px_30px_rgba(11,11,11,0.12),inset_0_1px_0_rgba(255,255,255,0.85)] backdrop-blur-md backdrop-saturate-150 supports-[backdrop-filter:blur(1px)]:bg-white/76 supports-[-webkit-backdrop-filter:blur(1px)]:bg-white/76"
        >
          {ordersTooltipPhase !== 'hidden' ? (
            <div
              data-testid="mobile-tab-orders-tooltip-container"
              data-phase={ordersTooltipPhase}
              className={`pointer-events-none absolute inset-x-0 bottom-[calc(100%+16px)] z-[1] transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none ${
                ordersTooltipPhase === 'visible'
                  ? 'opacity-100 translate-y-0'
                  : 'opacity-0 translate-y-1.5'
              }`}
            >
              <button
                type="button"
                role="status"
                aria-label="Find My Order — Track orders, CAD & shipping"
                data-testid="mobile-tab-orders-tooltip"
                data-phase={ordersTooltipPhase}
                onClick={handleOrdersTooltipClick}
                className={`relative ml-auto flex w-[244px] max-w-full items-center gap-2.5 overflow-hidden rounded-2xl border border-[#2C2720] bg-[#0B0B0B] px-3 py-2.5 text-left text-white shadow-[0_12px_32px_rgba(0,0,0,0.22)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C5A059] focus-visible:ring-offset-2 cursor-pointer ${
                  ordersTooltipPhase === 'visible'
                    ? 'pointer-events-auto'
                    : 'pointer-events-none'
                }`}
              >
                <span
                  aria-hidden="true"
                  data-testid="mobile-tab-orders-tooltip-badge"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#C5A059]/45 bg-[#191714] text-[#C5A059]"
                >
                  <Package className="h-[15px] w-[15px]" strokeWidth={1.9} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-semibold leading-tight tracking-[0.01em] text-white">
                    Find My Order
                  </span>
                  <span className="mt-0.5 block truncate text-[10.5px] leading-snug text-[#B8B3AA]">
                    Track orders, CAD &amp; shipping
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-[#C5A059]"
                  strokeWidth={2}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[#1F1C17]"
                >
                  <span
                    data-testid="mobile-tab-orders-tooltip-progress"
                    style={{
                      transitionProperty: 'transform',
                      transitionDuration: `${MOBILE_TABBAR_ORDERS_TOOLTIP_DURATION_MS}ms`,
                      transitionTimingFunction: 'linear',
                      transform:
                        ordersTooltipPhase === 'visible' ? 'scaleX(0)' : 'scaleX(1)',
                    }}
                    className="block h-full w-full origin-left bg-[#C5A059] motion-reduce:transition-none motion-reduce:!transform-none"
                  />
                </span>
              </button>
              <span
                aria-hidden="true"
                data-testid="mobile-tab-orders-tooltip-arrow"
                className="pointer-events-none absolute -bottom-[5px] left-[calc(6px+(100%-12px)*0.7)] h-[10px] w-[10px] -translate-x-1/2 rotate-45 border-r border-b border-[#2C2720] bg-[#0B0B0B]"
              />
            </div>
          ) : null}
          {/* Left 1: Home */}
          <Link
            href={MOBILE_TABBAR_HOME_HREF}
            prefetch={false}
            onClick={handleHomeClick}
            aria-current={activeTab === 'home' ? 'page' : undefined}
            data-testid="mobile-tab-home"
            data-active={activeTab === 'home' ? 'true' : 'false'}
            className={`flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
              activeTab === 'home'
                ? 'bg-[#0B0B0B]/[0.06] text-[#0B0B0B]'
                : 'text-[#524E48] hover:text-[#0B0B0B]'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <House
                aria-hidden="true"
                className="h-[19px] w-[19px] shrink-0"
                strokeWidth={activeTab === 'home' ? 2.15 : 1.7}
              />
            </span>
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                activeTab === 'home' ? 'font-bold text-[#0B0B0B]' : 'font-medium'
              }`}
            >
              Home
            </span>
          </Link>

          {/* Left 2: Bag (navigates to /cart on mobile for native TabBar consistency; desktop header preserves CartDrawer) */}
          <Link
            href={MOBILE_TABBAR_BAG_HREF}
            prefetch={false}
            onClick={handleBagClick}
            aria-label={
              itemCount > 0
                ? `Shopping bag (${itemCount} item${itemCount === 1 ? '' : 's'})`
                : 'Shopping bag'
            }
            aria-current={activeTab === 'bag' ? 'page' : undefined}
            data-testid="mobile-tab-bag"
            data-active={activeTab === 'bag' ? 'true' : 'false'}
            className={`flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
              activeTab === 'bag'
                ? 'bg-[#0B0B0B]/[0.06] text-[#0B0B0B]'
                : 'text-[#524E48] hover:text-[#0B0B0B]'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <ShoppingBag
                aria-hidden="true"
                className="h-[19px] w-[19px] shrink-0"
                strokeWidth={activeTab === 'bag' ? 2.15 : 1.7}
              />
              {itemCount > 0 ? (
                <span
                  data-testid="mobile-tab-bag-badge"
                  className="pointer-events-none absolute -top-1.5 -right-2 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full border-[1.5px] border-white bg-[#0B0B0B] px-1 text-[9.5px] font-bold leading-none text-white tabular-nums"
                >
                  {itemCount > 99 ? '99+' : itemCount}
                </span>
              ) : null}
            </span>
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                activeTab === 'bag' ? 'font-bold text-[#0B0B0B]' : 'font-medium'
              }`}
            >
              Bag
            </span>
          </Link>

          {/* Center Hero Medallion: Message Us */}
          <button
            ref={messageButtonRef}
            type="button"
            onPointerEnter={() => liveChat?.preloadLiveChat()}
            onFocus={() => liveChat?.preloadLiveChat()}
            onTouchStart={() => liveChat?.preloadLiveChat()}
            onClick={() => void handleMessageClick()}
            aria-label={
              anyMessageMenuOpen || liveChatDrawerOpen
                ? 'Close Message Us menu'
                : 'Message Us'
            }
            aria-current={isMessageCurrent ? 'page' : undefined}
            aria-expanded={
              isOnChatHistoryRoute
                ? undefined
                : anyMessageMenuOpen || liveChatDrawerOpen
            }
            aria-haspopup={isOnChatHistoryRoute ? undefined : 'dialog'}
            aria-controls={
              guestSheetOpen ? sheetId : authMenuOpen ? authMenuId : undefined
            }
            aria-busy={checkingMessageSession || undefined}
            data-testid="mobile-tab-message"
            data-active={activeTab === 'message' ? 'true' : 'false'}
            data-current-page={isMessageCurrent ? 'true' : 'false'}
            className="group -mt-[22px] flex flex-col items-center justify-end gap-[3px] bg-transparent p-0 focus-visible:outline-none cursor-pointer"
          >
            <span
              data-testid="mobile-tab-message-medallion"
              data-live-chat-dock-target="mobile"
              data-dock-pulsing={dockPulseActive ? 'true' : 'false'}
              className={`relative inline-flex h-[48px] w-[48px] items-center justify-center rounded-full border-[3px] border-white bg-[#0B0B0B] transition-transform duration-150 group-active:scale-95 group-focus-visible:ring-2 group-focus-visible:ring-[#0B0B0B] group-focus-visible:ring-offset-2 ${
                isMessageHighlighted
                  ? 'text-white shadow-[0_10px_24px_rgba(11,11,11,0.32),0_0_0_2px_#C5A059]'
                  : 'text-white shadow-[0_8px_20px_rgba(11,11,11,0.24),0_0_0_1.5px_#C5A059]'
              } ${checkingMessageSession ? 'opacity-85' : ''} ${
                dockPulseActive ? 'd4u-live-chat-dock-bounce' : ''
              }`}
            >
              {dockPulseActive ? (
                <span
                  key={dockPulseSeq}
                  aria-hidden="true"
                  data-testid="mobile-tab-message-dock-halo"
                  className="d4u-live-chat-dock-halo pointer-events-none absolute -inset-[4px] rounded-full border-[2px] border-[#C9A96E] shadow-[0_0_14px_rgba(201,169,110,0.45)] motion-reduce:hidden"
                />
              ) : null}
              {anyMessageMenuOpen ? (
                <X
                  aria-hidden="true"
                  data-testid="mobile-tab-message-close-icon"
                  className="h-[20px] w-[20px] shrink-0 text-white"
                  strokeWidth={2.25}
                />
              ) : (
                <>
                  <MessageBubbleIcon
                    data-testid="mobile-tab-message-icon"
                    className="h-[24px] w-[24px] shrink-0 text-white"
                    strokeWidth={isMessageHighlighted ? 1.85 : 1.6}
                  />
                  {unreadMessagesCount > 0 ? (
                    <span
                      data-testid="mobile-tab-message-unread-badge"
                      className="pointer-events-none absolute -top-1 -right-1 inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full border-[1.5px] border-white bg-[#C81E1E] px-1 text-[9.5px] font-bold leading-none text-white tabular-nums"
                    >
                      {unreadMessagesCount > 99 ? '99+' : unreadMessagesCount}
                    </span>
                  ) : (
                    <span
                      data-testid="mobile-tab-message-online-dot"
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-[1px] -right-[1px] inline-flex h-[11px] w-[11px] items-center justify-center"
                    >
                      <span className="d4u-support-dot-halo absolute inset-[-2px] rounded-full bg-[#22c55e]/55 motion-reduce:hidden" />
                      <span className="relative h-[11px] w-[11px] rounded-full border-[2px] border-white bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.9)]" />
                    </span>
                  )}
                </>
              )}
            </span>
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                isMessageHighlighted || anyMessageMenuOpen
                  ? 'font-bold text-[#0B0B0B]'
                  : 'font-semibold text-[#4A4640]'
              }`}
            >
              Message Us
            </span>
            {isMessageHighlighted ? (
              <span
                aria-hidden="true"
                data-testid="mobile-tab-message-active-indicator"
                className="mt-[1px] h-[2px] w-4 rounded-full bg-[#C5A059]"
              />
            ) : null}
          </button>

          {/* Right 1: Orders */}
          <Link
            href={MOBILE_TABBAR_ORDERS_HREF}
            prefetch={false}
            onClick={handleProductsClick}
            aria-current={activeTab === 'orders' ? 'page' : undefined}
            data-testid="mobile-tab-orders"
            data-active={activeTab === 'orders' ? 'true' : 'false'}
            className={`flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
              activeTab === 'orders'
                ? 'bg-[#0B0B0B]/[0.06] text-[#0B0B0B]'
                : 'text-[#524E48] hover:text-[#0B0B0B]'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <Package
                aria-hidden="true"
                className="h-[19px] w-[19px] shrink-0"
                strokeWidth={activeTab === 'orders' ? 2.15 : 1.7}
              />
            </span>
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                activeTab === 'orders'
                  ? 'font-bold text-[#0B0B0B]'
                  : 'font-medium'
              }`}
            >
              Orders
            </span>
          </Link>

          {/* Right 2: Me */}
          <Link
            href={MOBILE_TABBAR_ME_HREF}
            prefetch={false}
            onClick={handleMeClick}
            aria-current={activeTab === 'me' ? 'page' : undefined}
            data-testid="mobile-tab-me"
            data-active={activeTab === 'me' ? 'true' : 'false'}
            className={`flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
              activeTab === 'me'
                ? 'bg-[#0B0B0B]/[0.06] text-[#0B0B0B]'
                : 'text-[#524E48] hover:text-[#0B0B0B]'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <User
                aria-hidden="true"
                className="h-[19px] w-[19px] shrink-0"
                strokeWidth={activeTab === 'me' ? 2.15 : 1.7}
              />
            </span>
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                activeTab === 'me' ? 'font-bold text-[#0B0B0B]' : 'font-medium'
              }`}
            >
              Me
            </span>
          </Link>
        </nav>
      </div>
    </>
  )
}
