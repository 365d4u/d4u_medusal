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
  House,
  MessageCircle,
  Package,
  ShoppingBag,
  User,
  X,
} from 'lucide-react'
import { useOptionalCart } from '@/components/cart/CartProvider'
import {
  useCrispUiState,
  useIsCrispEnabled,
} from '@/components/chat/CrispChatProvider'
import { MobileMessageGuestSheet } from '@/components/layout/MobileMessageGuestSheet'
import type { AccountCustomerProfile } from '@/lib/account-api'
import { attachLocalCartAfterLogin } from '@/lib/cart-api'
import {
  invalidateFeedbackSessionCache,
  probeFeedbackSession,
  subscribeSessionChangesWithCache,
} from '@/lib/feedback-auth-session'
import {
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
} from '@/lib/floating-contact-bus'
import {
  MOBILE_TABBAR_BAG_HREF,
  MOBILE_TABBAR_HOME_HREF,
  MOBILE_TABBAR_ME_HREF,
  MOBILE_TABBAR_MESSAGE_HREF,
  MOBILE_TABBAR_ORDERS_HREF,
  getActiveMobileTabId,
  normalizeMobileTabPathname,
  resolveMobileBottomTabBarVisibility,
} from '@/lib/mobile-tabbar'
import { trackOpenContactWidget } from '@/lib/tracking'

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

/**
 * Mobile-only (< 768px / `md:hidden`) 5-Tab Bottom Navigation Bar — Option C.
 *
 * - Solid pure-white bottom tray (`bg-white border-t border-[#F3F1EC]`) eliminates bottom
 *   content bleed-through, framing a centered floating white capsule island
 *   (`rounded-full bg-white border border-[#E5E2DC] shadow-[0_8px_22px_rgba(11,11,11,0.10)]`).
 * - Strictly opaque solid surfaces with zero glassmorphism.
 * - 5 symmetric items: Home · Bag · [Message] · Products · Me.
 * - Center `Message` medallion features a raised obsidian disc with 3px pure-white inner
 *   ring + 1.5px champagne-gold ring (`#C5A059`) and gold indicator dot.
 * - Authenticated tap on `Message` navigates directly to `/account/chat-history`; guest tap
 *   opens Layout 2 Contact us + direct email verification sheet with on-demand session
 *   verification (zero idle `/account/api/auth/session` probes on page load).
 */
export function MobileBottomTabBar() {
  const pathname = usePathname()
  const router = useRouter()
  const cart = useOptionalCart()
  const isCrispEnabled = useIsCrispEnabled()
  const { unreadCount: rawUnreadCount } = useCrispUiState()
  const unreadCount = isCrispEnabled ? rawUnreadCount : 0

  const [mounted, setMounted] = useState(false)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  const [guestSheetOpen, setGuestSheetOpen] = useState(false)
  const [checkingMessageSession, setCheckingMessageSession] = useState(false)

  const messageButtonRef = useRef<HTMLButtonElement | null>(null)
  const messageTapInFlightRef = useRef(false)
  const mountedRef = useRef(true)
  const wasSheetOpenRef = useRef(false)
  const sheetId = useId()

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
    return () => {
      mountedRef.current = false
      window.removeEventListener('popstate', syncBrowserPath)
    }
  }, [pathname])

  const normalizedRouterPathname = normalizeMobileTabPathname(pathname)
  const effectivePathname =
    normalizedRouterPathname && normalizedRouterPathname !== '/_not-found'
      ? normalizedRouterPathname
      : browserPathname

  const visible =
    mounted && resolveMobileBottomTabBarVisibility(pathname, browserPathname)

  // Close guest popup cleanly on route change and invalidate stale auth cache
  // so logins completed on /account/login or external redirects are recognized immediately.
  useEffect(() => {
    setGuestSheetOpen(false)
    invalidateFeedbackSessionCache()
  }, [pathname])

  // Close guest popup if another contact menu opens (e.g. HeroBanner -> FloatingContactWidget)
  useEffect(() => {
    return subscribeContactMenuOpened('mobile_tabbar_message', () => {
      setGuestSheetOpen(false)
    })
  }, [])

  // Keep auth awareness synchronized across same-tab/cross-tab logins, focus, and visibility changes
  // without issuing idle /account/api/auth/session probes on anonymous storefront pages.
  useEffect(() => {
    const unsubscribeSession = subscribeSessionChangesWithCache(() => {
      if (!mountedRef.current) return
      setGuestSheetOpen(false)
    })
    const handleFocusOrVisible = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return
      }
      invalidateFeedbackSessionCache()
    }
    window.addEventListener('focus', handleFocusOrVisible)
    document.addEventListener('visibilitychange', handleFocusOrVisible)
    return () => {
      unsubscribeSession()
      window.removeEventListener('focus', handleFocusOrVisible)
      document.removeEventListener('visibilitychange', handleFocusOrVisible)
    }
  }, [])

  // Item 455 analytics contract: fire OpenContactWidget (widget_open) strictly on closed -> open
  useEffect(() => {
    const opening = guestSheetOpen && !wasSheetOpenRef.current
    wasSheetOpenRef.current = guestSheetOpen
    if (opening && visible) {
      trackOpenContactWidget('widget_open')
    }
  }, [guestSheetOpen, visible])

  const closeGuestSheet = useCallback((restoreFocus = false) => {
    setGuestSheetOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        messageButtonRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  const handleMessageClick = useCallback(async () => {
    if (guestSheetOpen) {
      closeGuestSheet(true)
      return
    }
    if (normalizeMobileTabPathname(effectivePathname) === MOBILE_TABBAR_MESSAGE_HREF) {
      smoothScrollToTop()
      return
    }
    if (messageTapInFlightRef.current) return

    messageTapInFlightRef.current = true
    setCheckingMessageSession(true)
    try {
      // Always verify live session state on user tap so customers who signed in via
      // /account/login, Google OAuth, another tab, or the in-sheet flow go straight to /account/chat-history.
      const result = await probeFeedbackSession({ force: true })
      if (!mountedRef.current) return
      if (result.status === 'authenticated') {
        setGuestSheetOpen(false)
        cart?.setDrawerOpen(false)
        router.push(MOBILE_TABBAR_MESSAGE_HREF)
        return
      }
      cart?.setDrawerOpen(false)
      notifyContactMenuOpened('mobile_tabbar_message')
      setGuestSheetOpen(true)
    } catch {
      if (!mountedRef.current) return
      cart?.setDrawerOpen(false)
      notifyContactMenuOpened('mobile_tabbar_message')
      setGuestSheetOpen(true)
    } finally {
      messageTapInFlightRef.current = false
      if (mountedRef.current) {
        setCheckingMessageSession(false)
      }
    }
  }, [cart, closeGuestSheet, effectivePathname, guestSheetOpen, router])

  const handleGuestAuthenticated = useCallback(
    async (_customer: AccountCustomerProfile) => {
      invalidateFeedbackSessionCache()
      if (cart) {
        try {
          const epoch = cart.beginCartWrite()
          const sessionChanged = () => cart.getSessionEpoch() !== epoch
          await attachLocalCartAfterLogin({
            nextPath: MOBILE_TABBAR_MESSAGE_HREF,
            sessionChanged,
            setCartDirect: (nextCart) => cart.setCartDirect(nextCart, epoch),
            refreshCart: cart.refreshCart,
            clearCartLocal: (reason) =>
              reason === 'conflict'
                ? cart.setCartDirect(null, epoch)
                : cart.clearCartLocal(),
          })
        } catch {
          // Do not block post-login chat history redirect on cart sync errors.
        }
      }
      if (!mountedRef.current) return
      setGuestSheetOpen(false)
      router.push(MOBILE_TABBAR_MESSAGE_HREF)
      router.refresh()
    },
    [cart, router]
  )

  if (!visible) return null

  const itemCount = cart?.itemCount ?? 0
  const bagOpen = Boolean(cart?.drawerOpen)
  const activeTab = getActiveMobileTabId(effectivePathname, {
    bagOpen,
    messageMenuOpen: guestSheetOpen,
  })

  const handleHomeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    setGuestSheetOpen(false)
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
    setGuestSheetOpen(false)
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
    setGuestSheetOpen(false)
    if (
      normalizeMobileTabPathname(effectivePathname) === MOBILE_TABBAR_ORDERS_HREF &&
      isUnmodifiedPrimaryClick(event) &&
      typeof window !== 'undefined'
    ) {
      event.preventDefault()
      smoothScrollToTop()
    }
  }

  const handleMeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    setGuestSheetOpen(false)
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
          onClose={closeGuestSheet}
          onAuthenticated={handleGuestAuthenticated}
        />
      ) : null}

      <div
        data-testid="mobile-bottom-tabbar"
        data-variant="option-c"
        data-message-open={guestSheetOpen ? 'true' : 'false'}
        className={`fixed inset-x-0 bottom-0 ${
          guestSheetOpen ? 'z-[48]' : 'z-[44]'
        } md:hidden border-t border-[#F3F1EC] bg-white px-3 pt-[14px] pb-[max(0.5rem,env(safe-area-inset-bottom))]`}
      >
        <nav
          aria-label="Mobile bottom navigation"
          data-testid="mobile-bottom-tabbar-dock"
          className="relative mx-auto grid h-[56px] w-full max-w-[420px] grid-cols-5 items-center rounded-full border border-[#E5E2DC] bg-white px-1.5 shadow-[0_8px_22px_rgba(11,11,11,0.10)]"
        >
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
                ? 'bg-[#F4F2EE] text-[#0B0B0B]'
                : 'text-[#6E6A63] hover:text-[#0B0B0B]'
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
                ? 'bg-[#F4F2EE] text-[#0B0B0B]'
                : 'text-[#6E6A63] hover:text-[#0B0B0B]'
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

          {/* Center Hero Medallion: Message */}
          <button
            ref={messageButtonRef}
            type="button"
            onClick={() => void handleMessageClick()}
            aria-label={
              guestSheetOpen
                ? 'Close message menu'
                : unreadCount > 0
                  ? `Message (${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'})`
                  : 'Message'
            }
            aria-expanded={guestSheetOpen}
            aria-haspopup="dialog"
            aria-controls={guestSheetOpen ? sheetId : undefined}
            aria-busy={checkingMessageSession || undefined}
            data-testid="mobile-tab-message"
            data-active={activeTab === 'message' ? 'true' : 'false'}
            className="group -mt-[22px] flex flex-col items-center justify-end gap-[3px] bg-transparent p-0 focus-visible:outline-none cursor-pointer"
          >
            <span
              data-testid="mobile-tab-message-medallion"
              className={`relative inline-flex h-[46px] w-[46px] items-center justify-center rounded-full border-[3px] border-white bg-[#0B0B0B] text-white shadow-[0_8px_20px_rgba(11,11,11,0.22),0_0_0_1.5px_#C5A059] transition-transform duration-150 group-active:scale-95 group-focus-visible:ring-2 group-focus-visible:ring-[#0B0B0B] group-focus-visible:ring-offset-2 ${
                checkingMessageSession ? 'opacity-85' : ''
              }`}
            >
              {guestSheetOpen ? (
                <X
                  aria-hidden="true"
                  data-testid="mobile-tab-message-close-icon"
                  className="h-[20px] w-[20px] shrink-0 text-white"
                  strokeWidth={2.25}
                />
              ) : (
                <>
                  <MessageCircle
                    aria-hidden="true"
                    data-testid="mobile-tab-message-icon"
                    className="h-[20px] w-[20px] shrink-0 text-white"
                    strokeWidth={1.95}
                  />
                  {unreadCount > 0 ? (
                    <span
                      data-testid="mobile-tab-message-unread-badge"
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-1 -right-1 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full border-[1.5px] border-white bg-[#C5A059] px-1 text-[9px] font-bold leading-none text-[#0B0B0B] tabular-nums"
                    >
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                  ) : (
                    <span
                      data-testid="mobile-tab-message-gold-dot"
                      aria-hidden="true"
                      className="pointer-events-none absolute top-[4px] right-[4px] h-[6.5px] w-[6.5px] rounded-full border-[1.25px] border-[#0B0B0B] bg-[#C5A059]"
                    />
                  )}
                </>
              )}
            </span>
            <span className="whitespace-nowrap text-[10px] font-bold leading-none tracking-[0.01em] text-[#0B0B0B]">
              Message
            </span>
          </button>

          {/* Right 1: Products */}
          <Link
            href={MOBILE_TABBAR_ORDERS_HREF}
            prefetch={false}
            onClick={handleProductsClick}
            aria-current={activeTab === 'orders' ? 'page' : undefined}
            data-testid="mobile-tab-orders"
            data-active={activeTab === 'orders' ? 'true' : 'false'}
            className={`flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
              activeTab === 'orders'
                ? 'bg-[#F4F2EE] text-[#0B0B0B]'
                : 'text-[#6E6A63] hover:text-[#0B0B0B]'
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
              Products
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
                ? 'bg-[#F4F2EE] text-[#0B0B0B]'
                : 'text-[#6E6A63] hover:text-[#0B0B0B]'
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
