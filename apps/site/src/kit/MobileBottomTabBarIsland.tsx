import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from 'react'
import { House, Package, ShoppingBag, User, X } from 'lucide-react'
import { useLpContactChannels } from './contact-channels'
import {
  cleanLpContactUrlTrigger,
  shouldAutoOpenLpMessageUs,
} from './contact-url-trigger'
import {
  FLOATING_CONTACT_OPEN_EVENT,
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
  type FloatingContactOpenDetail,
  type FloatingContactProductContext,
} from './floating-contact-bus'
import { isAppleIMessageDevice } from './imessage-device'
import {
  ContactChannelMenuContent,
  MessageBubbleIcon,
  resolveSiteContactChannelItems,
} from './MessageUsIsland'
import { useStorefrontClientSession } from './storefront-session'

export interface MobileBottomTabBarIslandProps {
  currentPath?: string
  slug?: string
  disableTracking?: boolean
}

const noopSubscribe = () => () => {}

/**
 * Mobile-only (< 768px / `md:hidden`) 5-Tab Bottom Navigation Bar — Option C (Item 1085).
 *
 * The floating `<nav>` capsule is the SOLE approved light frosted-glass exception site-wide.
 * Every sheet, menu panel, backdrop, and the center obsidian medallion remains strictly opaque solid.
 */
export default function MobileBottomTabBarIsland({
  currentPath = '/',
  slug = 'home',
  disableTracking = false,
}: MobileBottomTabBarIslandProps) {
  const settings = useLpContactChannels()
  const session = useStorefrontClientSession()
  const supportsIMessage = useSyncExternalStore(
    noopSubscribe,
    () => isAppleIMessageDevice(),
    () => true,
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const [productContext, setProductContext] =
    useState<FloatingContactProductContext | null>(null)
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const handledUrlTriggerKeyRef = useRef<string | null>(null)
  const panelId = useId()
  const titleId = useId()

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(max-width: 767px)')
    const sync = () => {
      setIsMobileViewport(mql.matches)
      if (!mql.matches) setMenuOpen(false)
    }
    sync()
    mql.addEventListener('change', sync)
    return () => mql.removeEventListener('change', sync)
  }, [])

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        buttonRef.current?.focus({ preventScroll: true })
      })
    }
  }, [])

  // Handle external floating-contact triggers on mobile (< 768px)
  useEffect(() => {
    if (!isMobileViewport || !settings.surfaces.floating_enabled || typeof window === 'undefined') {
      return
    }
    const onExternalOpen = (event: Event) => {
      event.preventDefault()
      const detail =
        event instanceof CustomEvent
          ? (event.detail as FloatingContactOpenDetail | undefined)
          : undefined
      setProductContext(detail?.productContext ?? null)
      notifyContactMenuOpened('mobile_bottom_tabbar')
      setMenuOpen(true)
    }
    window.addEventListener(FLOATING_CONTACT_OPEN_EVENT, onExternalOpen)
    return () => {
      window.removeEventListener(FLOATING_CONTACT_OPEN_EVENT, onExternalOpen)
    }
  }, [isMobileViewport, settings.surfaces.floating_enabled])

  useEffect(() => {
    return subscribeContactMenuOpened('mobile_bottom_tabbar', () => {
      setMenuOpen(false)
    })
  }, [])

  // Auto-open on mobile when URL carries `?contact=1` or `#open-contact`
  useEffect(() => {
    if (!settings.surfaces.floating_enabled || typeof window === 'undefined') {
      return
    }
    const mobileNow =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 767px)').matches
    if (!mobileNow) {
      return
    }
    const tryAutoOpen = () => {
      const loc = window.location
      const currentKey = `${loc.pathname}${loc.search}${loc.hash}`
      if (handledUrlTriggerKeyRef.current === currentKey) return
      if (
        !shouldAutoOpenLpMessageUs({
          floatingEnabled: settings.surfaces.floating_enabled,
          slug,
          location: loc,
        })
      ) {
        return
      }
      handledUrlTriggerKeyRef.current = currentKey
      notifyContactMenuOpened('mobile_bottom_tabbar')
      setMenuOpen(true)
      cleanLpContactUrlTrigger(window)
    }

    tryAutoOpen()
    window.addEventListener('hashchange', tryAutoOpen)
    return () => {
      window.removeEventListener('hashchange', tryAutoOpen)
    }
  }, [isMobileViewport, settings.surfaces.floating_enabled, slug])

  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        closeMenu(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen, closeMenu])

  const channels = useMemo(
    () => resolveSiteContactChannelItems(settings, supportsIMessage),
    [settings, supportsIMessage],
  )

  const normalizedPath = currentPath.replace(/\/+$/, '') || '/'
  const isHome = normalizedPath === '/'
  const itemCount = session.cartItemCount

  const handleHomeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    setMenuOpen(false)
    if (isHome && typeof window !== 'undefined') {
      event.preventDefault()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const handleToggleMessage = () => {
    if (!menuOpen) {
      notifyContactMenuOpened('mobile_bottom_tabbar')
      if (!disableTracking) {
        window.__d4uTrackLpEvent?.({
          event_name: 'open_contact_widget',
          action: 'widget_open',
          slug,
          cta_id: 'mobile_tab_message_open',
          placement: 'mobile_chat_drawer',
        })
      }
    }
    setMenuOpen((prev) => !prev)
  }

  return (
    <>
      {menuOpen ? (
        <>
          <div
            aria-hidden="true"
            data-testid="mobile-message-backdrop"
            onClick={() => closeMenu(true)}
            className="fixed inset-0 z-[46] bg-[#0B0B0B]/45 md:hidden d4u-overlay-animate"
          />
          <div
            className="pointer-events-none fixed inset-x-0 z-[47] px-3 md:hidden"
            style={{
              bottom: 'calc(max(0.5rem, env(safe-area-inset-bottom, 0px)) + 88px)',
            }}
          >
            <div className="pointer-events-auto relative mx-auto w-full max-w-[396px]">
              <div
                id={panelId}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid="site-message-us-panel"
                className="flex flex-col overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white text-[#111111] shadow-[0_14px_34px_rgba(11,11,11,0.22)] max-h-[calc(100dvh-8.5rem)]"
              >
                <ContactChannelMenuContent
                  channels={channels}
                  chatAccess={session.chatAccess}
                  titleId={titleId}
                  productContext={productContext}
                  onSelectChannel={() => closeMenu(false)}
                />
              </div>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 -bottom-[6px] h-[12px] w-[12px] -translate-x-1/2 rotate-45 border-r border-b border-[#E5E2DC] bg-white"
              />
            </div>
          </div>
        </>
      ) : null}

      <div
        data-testid="mobile-bottom-tabbar"
        data-variant="option-c"
        data-message-open={menuOpen ? 'true' : 'false'}
        className={`pointer-events-none fixed inset-x-0 bottom-0 ${
          menuOpen ? 'z-[48]' : 'z-[44]'
        } bg-transparent px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden`}
      >
        {/* Sole approved light frosted-glass capsule exception site-wide (Item 1085) */}
        <nav
          aria-label="Mobile bottom navigation"
          data-testid="mobile-bottom-tabbar-dock"
          style={{ WebkitBackdropFilter: 'blur(12px) saturate(150%)' }}
          className="pointer-events-auto relative mx-auto grid h-[56px] w-full max-w-[420px] transform-gpu grid-cols-5 items-center rounded-full border border-white/70 bg-white/95 px-1.5 ring-1 ring-[#0B0B0B]/[0.07] shadow-[0_10px_30px_rgba(11,11,11,0.12),inset_0_1px_0_rgba(255,255,255,0.85)] backdrop-blur-md backdrop-saturate-150 supports-[backdrop-filter:blur(1px)]:bg-white/76 supports-[-webkit-backdrop-filter:blur(1px)]:bg-white/76"
        >
          {/* Left 1: Home */}
          <a
            href="/"
            onClick={handleHomeClick}
            aria-current={isHome && !menuOpen ? 'page' : undefined}
            data-testid="mobile-tab-home"
            data-active={isHome && !menuOpen ? 'true' : 'false'}
            className={`flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
              isHome && !menuOpen
                ? 'bg-[#0B0B0B]/[0.06] text-[#0B0B0B]'
                : 'text-[#524E48] hover:text-[#0B0B0B]'
            }`}
          >
            <House
              aria-hidden="true"
              className="h-[19px] w-[19px] shrink-0"
              strokeWidth={isHome && !menuOpen ? 2.15 : 1.7}
            />
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                isHome && !menuOpen ? 'font-bold text-[#0B0B0B]' : 'font-medium'
              }`}
            >
              Home
            </span>
          </a>

          {/* Left 2: Bag */}
          <a
            href="/cart"
            onClick={() => setMenuOpen(false)}
            aria-label={itemCount > 0 ? `Shopping bag (${itemCount} items)` : 'Shopping bag'}
            data-testid="mobile-tab-bag"
            className="flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full text-[#524E48] hover:text-[#0B0B0B] no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
          >
            <span className="relative inline-flex items-center justify-center">
              <ShoppingBag aria-hidden="true" className="h-[19px] w-[19px] shrink-0" strokeWidth={1.7} />
              {itemCount > 0 ? (
                <span
                  data-testid="mobile-tab-bag-badge"
                  className="pointer-events-none absolute -top-1.5 -right-2 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full border-[1.5px] border-white bg-[#0B0B0B] px-1 text-[9.5px] font-bold leading-none text-white tabular-nums"
                >
                  {itemCount > 99 ? '99+' : itemCount}
                </span>
              ) : null}
            </span>
            <span className="whitespace-nowrap text-[10px] font-medium leading-none tracking-[0.01em]">
              Bag
            </span>
          </a>

          {/* Center Hero Medallion: Message Us */}
          <button
            ref={buttonRef}
            type="button"
            onClick={handleToggleMessage}
            aria-label={menuOpen ? 'Close Message Us menu' : 'Message Us'}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            aria-controls={menuOpen ? panelId : undefined}
            data-testid="mobile-tab-message"
            data-active={menuOpen ? 'true' : 'false'}
            data-track-id="contact_widget_open"
            className="group -mt-[22px] flex flex-col items-center justify-end gap-[3px] bg-transparent p-0 focus-visible:outline-none cursor-pointer"
          >
            <span
              data-testid="mobile-tab-message-medallion"
              className={`relative inline-flex h-[48px] w-[48px] items-center justify-center rounded-full border-[3px] border-white bg-[#0B0B0B] text-white transition-transform duration-150 group-active:scale-95 group-focus-visible:ring-2 group-focus-visible:ring-[#0B0B0B] group-focus-visible:ring-offset-2 ${
                menuOpen
                  ? 'shadow-[0_10px_24px_rgba(11,11,11,0.32),0_0_0_2px_#C5A059]'
                  : 'shadow-[0_8px_20px_rgba(11,11,11,0.24),0_0_0_1.5px_#C5A059]'
              }`}
            >
              {menuOpen ? (
                <X aria-hidden="true" className="h-[20px] w-[20px] shrink-0 text-white" strokeWidth={2.25} />
              ) : (
                <>
                  <MessageBubbleIcon className="h-[24px] w-[24px] shrink-0 text-white" strokeWidth={1.6} />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-[1px] -right-[1px] inline-flex h-[11px] w-[11px] items-center justify-center"
                  >
                    <span className="d4u-support-dot-halo absolute inset-[-2px] rounded-full bg-[#22c55e]/55 motion-reduce:hidden" />
                    <span className="relative h-[11px] w-[11px] rounded-full border-[2px] border-white bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.9)]" />
                  </span>
                </>
              )}
            </span>
            <span
              className={`whitespace-nowrap text-[10px] leading-none tracking-[0.01em] ${
                menuOpen ? 'font-bold text-[#0B0B0B]' : 'font-semibold text-[#4A4640]'
              }`}
            >
              Message Us
            </span>
          </button>

          {/* Right 1: Orders */}
          <a
            href="/account/orders"
            onClick={() => setMenuOpen(false)}
            data-testid="mobile-tab-orders"
            className="flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full text-[#524E48] hover:text-[#0B0B0B] no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
          >
            <Package aria-hidden="true" className="h-[19px] w-[19px] shrink-0" strokeWidth={1.7} />
            <span className="whitespace-nowrap text-[10px] font-medium leading-none tracking-[0.01em]">
              Orders
            </span>
          </a>

          {/* Right 2: Me */}
          <a
            href="/account"
            onClick={() => setMenuOpen(false)}
            data-testid="mobile-tab-me"
            className="flex h-[44px] flex-col items-center justify-center gap-[3px] rounded-full text-[#524E48] hover:text-[#0B0B0B] no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
          >
            <User aria-hidden="true" className="h-[19px] w-[19px] shrink-0" strokeWidth={1.7} />
            <span className="whitespace-nowrap text-[10px] font-medium leading-none tracking-[0.01em]">
              Me
            </span>
          </a>
        </nav>
      </div>
    </>
  )
}
