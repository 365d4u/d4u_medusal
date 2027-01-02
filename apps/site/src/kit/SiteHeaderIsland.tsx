import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react'
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Mail,
  Search,
  ShoppingBag,
  User,
  X,
} from 'lucide-react'
import {
  resolveHeaderContactChannels,
  useLpContactChannels,
} from './contact-channels'
import {
  openCartDrawer,
  useStorefrontClientSession,
} from './storefront-session'

export interface SiteTopAnnouncement {
  text: string
  href: string | null
}

export interface SiteHeaderNavSubItem {
  name: string
  slug: string
  href: string
  children: ReadonlyArray<{
    name: string
    slug: string
    href: string
  }>
}

export interface SiteHeaderNavMenuItem {
  key: string
  name: string
  href: string
  hideShopAll?: boolean
  subtitle?: string | null
  children: readonly SiteHeaderNavSubItem[]
}

export interface SiteHeaderIslandProps {
  announcements?: readonly SiteTopAnnouncement[]
  navItems?: readonly SiteHeaderNavMenuItem[]
  logoSrc?: string
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const DESKTOP_NAV_MIN_WIDTH = 1024
const ANNOUNCEMENT_ROTATE_INTERVAL_MS = 5000
const HEADER_HEIGHT_CSS_VAR = '--d4u-header-height'

const QUICK_SEARCH_TERMS = [
  'Cuban Chain',
  'Custom Pendant',
  'Tennis Chain',
  'Photo Pendant',
  'Clover Bracelet',
  'Moissanite Ring',
] as const

export const CANONICAL_CUSTOM_CHILDREN: readonly SiteHeaderNavSubItem[] = [
  { name: 'Pendant', slug: 'pendant', href: '/product-category/high-custom/pendant', children: [] },
  { name: 'Chain', slug: 'chain', href: '/product-category/high-custom/chain', children: [] },
  { name: 'Ring', slug: 'ring', href: '/product-category/high-custom/ring', children: [] },
  { name: 'Bracelet', slug: 'bracelet', href: '/product-category/high-custom/bracelet', children: [] },
  { name: 'Earrings', slug: 'earrings', href: '/product-category/high-custom/earrings', children: [] },
  { name: 'Grillz', slug: 'grillz', href: '/product-category/high-custom/grillz', children: [] },
  { name: 'Watch', slug: 'watch', href: '/product-category/high-custom/watch', children: [] },
  { name: 'Glasses', slug: 'glasses', href: '/product-category/high-custom/glasses', children: [] },
] as const

export const DEFAULT_STOREFRONT_NAV_ITEMS: readonly SiteHeaderNavMenuItem[] = [
  {
    key: 'full-custom',
    name: 'Custom',
    href: '/product-category/high-custom',
    subtitle: 'Bespoke fine jewelry crafted to your exact specification',
    children: CANONICAL_CUSTOM_CHILDREN,
  },
  {
    key: 'ready-to-ship',
    name: 'Ready To Ship',
    href: '/product-category/ready-to-ship',
    subtitle: 'In-stock favorites with insured express dispatch',
    children: [],
  },
  {
    key: 'woman',
    name: 'Woman',
    href: '/shop?tag=woman',
    hideShopAll: true,
    subtitle: null,
    children: [],
  },
] as const

const MEGA_MENU_SCROLL_CLASSES =
  'max-h-[calc(100dvh-var(--d4u-header-height,105px)-12px)] overflow-y-auto overscroll-contain'

function getMegaMenuGridClass(groupCount: number): string {
  if (groupCount <= 1) return 'grid-cols-1'
  if (groupCount === 2) return 'grid-cols-2'
  if (groupCount === 3) return 'grid-cols-3'
  if (groupCount === 4) return 'grid-cols-2 lg:grid-cols-4'
  if (groupCount === 5) return 'grid-cols-3 lg:grid-cols-5'
  if (groupCount === 6) return 'grid-cols-3 xl:grid-cols-6'
  if (groupCount === 8) return 'grid-cols-4 xl:grid-cols-8'
  return 'grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
}

function WhatsAppHeaderIcon({ size }: { size: number }) {
  return (
    <svg fill="none" height={size} viewBox="0 0 24 24" width={size} aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12.04 2.75c-5.08 0-9.21 4.12-9.21 9.2 0 1.62.42 3.2 1.23 4.59L2.75 21.25l4.84-1.27a9.2 9.2 0 0 0 4.45 1.13h.01c5.08 0 9.21-4.12 9.21-9.2 0-2.46-.96-4.77-2.7-6.51a9.16 9.16 0 0 0-6.52-2.65Zm0 16.8h-.01a7.6 7.6 0 0 1-3.88-1.06l-.28-.16-2.87.75.77-2.8-.18-.29a7.61 7.61 0 0 1-1.17-4.04c0-4.21 3.43-7.64 7.64-7.64 2.04 0 3.96.8 5.4 2.24a7.59 7.59 0 0 1 2.23 5.4c0 4.22-3.43 7.6-7.65 7.6Z"
        fill="currentColor"
      />
      <path
        d="M16.24 13.84c-.23-.12-1.36-.67-1.57-.75-.21-.08-.36-.12-.52.12-.15.23-.59.75-.73.9-.13.15-.27.17-.5.06-.23-.12-.97-.36-1.85-1.14-.68-.61-1.14-1.36-1.28-1.59-.13-.23-.01-.35.1-.47.1-.1.23-.27.35-.4.11-.14.15-.23.23-.39.08-.15.04-.29-.02-.4-.06-.12-.52-1.25-.71-1.71-.19-.45-.38-.39-.52-.4h-.44c-.15 0-.4.06-.61.29-.21.23-.8.78-.8 1.9s.82 2.21.93 2.36c.12.15 1.61 2.46 3.9 3.45.55.24.97.38 1.3.48.55.17 1.05.15 1.44.09.44-.07 1.36-.56 1.55-1.1.19-.54.19-1 .13-1.1-.06-.1-.21-.15-.44-.27Z"
        fill="currentColor"
      />
    </svg>
  )
}

function ContactChannelIcon({ id, size }: { id: 'email' | 'sms' | 'phone' | 'whatsapp'; size: number }) {
  if (id === 'email') {
    return (
      <svg fill="none" height={size} viewBox="0 0 24 24" width={size} aria-hidden="true">
        <path
          d="M4 4H20C21.1 4 22 4.9 22 6V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V6C2 4.9 2.9 4 4 4Z"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
        />
        <polyline
          points="22,6 12,13 2,6"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
        />
      </svg>
    )
  }
  if (id === 'sms') {
    return (
      <svg fill="none" height={size} viewBox="0 0 24 24" width={size} aria-hidden="true">
        <path
          d="M21 11.5C21.0034 12.8199 20.6951 14.1219 20.1 15.3C19.3944 16.7118 18.3098 17.8992 16.9674 18.7293C15.6251 19.5594 14.0782 19.9994 12.5 20C11.1801 20.0035 9.87812 19.6951 8.7 19.1L3 21L4.9 15.3C4.30493 14.1219 3.99656 12.8199 4 11.5C4.00061 9.92179 4.44061 8.37488 5.27072 7.03258C6.10083 5.69028 7.28825 4.6056 8.7 3.90003C9.87812 3.30496 11.1801 2.99659 12.5 3.00003H13C15.0843 3.11502 17.053 3.99479 18.5291 5.47089C20.0052 6.94699 20.885 8.91568 21 11V11.5Z"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
        />
      </svg>
    )
  }
  if (id === 'whatsapp') {
    return <WhatsAppHeaderIcon size={size} />
  }
  return (
    <svg fill="none" height={size} viewBox="-3 -3 30 30" width={size} aria-hidden="true">
      <path
        d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"
        fill="currentColor"
      />
    </svg>
  )
}

function MegaMenuColumn({
  group,
  onSelect,
}: {
  group: SiteHeaderNavSubItem
  onSelect: () => void
}) {
  return (
    <div data-testid="mega-menu-column" className="min-w-0 flex flex-col">
      <a
        href={group.href}
        onClick={onSelect}
        className="block text-[12px] font-semibold uppercase tracking-[0.08em] text-[#111111] pb-2 mb-2.5 border-b border-[#ece9e2] hover:text-[#666057] transition-colors no-underline"
      >
        {group.name}
      </a>
      {group.children.length > 0 ? (
        <ul className="flex flex-col gap-1.5 m-0 p-0 list-none">
          {group.children.map((gc) => (
            <li key={gc.slug}>
              <a
                href={gc.href}
                onClick={onSelect}
                className="block py-0.5 text-[13.5px] leading-snug text-[#4b4843] hover:text-[#111111] hover:translate-x-[2px] transition-[color,transform] duration-150 no-underline"
              >
                {gc.name}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <a
          href={group.href}
          onClick={onSelect}
          className="inline-flex items-center gap-1 py-0.5 text-[13.5px] leading-snug text-[#6e6a63] hover:text-[#111111] hover:translate-x-[2px] transition-[color,transform] duration-150 no-underline"
        >
          <span>Explore {group.name}</span>
          <span aria-hidden="true" className="text-[12px]">
            →
          </span>
        </a>
      )}
    </div>
  )
}

export default function SiteHeaderIsland({
  announcements = [],
  navItems,
  logoSrc = 'https://img.3654u.top/c365/brand/logo-365d4u-dark.png',
}: SiteHeaderIslandProps) {
  const contactSettings = useLpContactChannels()
  const headerChannels = resolveHeaderContactChannels(contactSettings)
  const session = useStorefrontClientSession()

  const menuItems =
    navItems && navItems.length > 0 ? navItems : DEFAULT_STOREFRONT_NAV_ITEMS

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [contactOpen, setContactOpen] = useState(false)
  const [activeMenuKey, setActiveMenuKey] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [adIndex, setAdIndex] = useState(0)
  const [hasAdTransitioned, setHasAdTransitioned] = useState(false)
  const [isAdHovered, setIsAdHovered] = useState(false)
  const [isAdFocused, setIsAdFocused] = useState(false)

  const headerRef = useRef<HTMLElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const closeMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const adsList = announcements.filter(
    (item): item is SiteTopAnnouncement => Boolean(item && item.text.trim()),
  )
  const hasMultipleAds = adsList.length > 1
  const isAdPaused = isAdHovered || isAdFocused

  const activeMenu =
    activeMenuKey !== null
      ? menuItems.find(
          (item) => item.key === activeMenuKey && item.children.length > 0,
        ) ?? null
      : null

  const cancelCloseMenu = useCallback(() => {
    if (closeMenuTimerRef.current !== null) {
      clearTimeout(closeMenuTimerRef.current)
      closeMenuTimerRef.current = null
    }
  }, [])

  const closeMenuImmediately = useCallback(() => {
    cancelCloseMenu()
    setActiveMenuKey(null)
  }, [cancelCloseMenu])

  const openMenu = useCallback(
    (key: string) => {
      cancelCloseMenu()
      setContactOpen(false)
      setActiveMenuKey(key)
    },
    [cancelCloseMenu],
  )

  const scheduleCloseMenu = useCallback(() => {
    cancelCloseMenu()
    closeMenuTimerRef.current = setTimeout(() => {
      closeMenuTimerRef.current = null
      setActiveMenuKey(null)
    }, 140)
  }, [cancelCloseMenu])

  useEffect(() => () => cancelCloseMenu(), [cancelCloseMenu])

  const handlePrevAd = useCallback(() => {
    if (adsList.length <= 1) return
    setHasAdTransitioned(true)
    setAdIndex((prev) => (prev - 1 + adsList.length) % adsList.length)
  }, [adsList.length])

  const handleNextAd = useCallback(() => {
    if (adsList.length <= 1) return
    setHasAdTransitioned(true)
    setAdIndex((prev) => (prev + 1) % adsList.length)
  }, [adsList.length])

  useEffect(() => {
    if (adsList.length <= 1 || isAdPaused) return
    const timer = setTimeout(() => {
      setHasAdTransitioned(true)
      setAdIndex((prev) => (prev + 1) % adsList.length)
    }, ANNOUNCEMENT_ROTATE_INTERVAL_MS)
    return () => clearTimeout(timer)
  }, [adsList.length, isAdPaused, adIndex])

  useEffect(() => {
    if (activeMenuKey === null && !contactOpen && !mobileMenuOpen && !searchOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        closeMenuImmediately()
        setContactOpen(false)
        setMobileMenuOpen(false)
        setSearchOpen(false)
      }
    }

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (
        (activeMenuKey !== null || contactOpen) &&
        headerRef.current &&
        target &&
        !headerRef.current.contains(target)
      ) {
        closeMenuImmediately()
        setContactOpen(false)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [activeMenuKey, contactOpen, mobileMenuOpen, searchOpen, closeMenuImmediately])

  useEffect(() => {
    if (!mobileMenuOpen && !searchOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (searchOpen) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus())
    }
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [mobileMenuOpen, searchOpen])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mql = window.matchMedia(`(min-width: ${DESKTOP_NAV_MIN_WIDTH}px)`)
    const handleChange = (e: MediaQueryListEvent) => {
      if (!e.matches) {
        closeMenuImmediately()
        setContactOpen(false)
      } else {
        setMobileMenuOpen(false)
      }
    }
    mql.addEventListener('change', handleChange)
    return () => mql.removeEventListener('change', handleChange)
  }, [closeMenuImmediately])

  const syncHeaderHeight = useCallback(() => {
    const el = headerRef.current
    if (!el || typeof document === 'undefined') return
    const nextHeight = Math.ceil(el.getBoundingClientRect().height)
    if (nextHeight > 0) {
      document.documentElement.style.setProperty(HEADER_HEIGHT_CSS_VAR, `${nextHeight}px`)
    }
  }, [])

  useIsomorphicLayoutEffect(() => {
    const el = headerRef.current
    if (!el || typeof document === 'undefined') return

    syncHeaderHeight()

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncHeaderHeight)
      observer.observe(el)
    }
    window.addEventListener('resize', syncHeaderHeight, { passive: true })

    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', syncHeaderHeight)
      document.documentElement.style.removeProperty(HEADER_HEIGHT_CSS_VAR)
    }
  }, [syncHeaderHeight])

  const safeAdIndex =
    adsList.length > 0 ? ((adIndex % adsList.length) + adsList.length) % adsList.length : 0
  const activeAd = adsList[safeAdIndex] ?? null
  const activeAdHref = activeAd?.href ?? null
  const shouldAnimateAdSwap = hasAdTransitioned && hasMultipleAds
  const activeAdKey = shouldAnimateAdSwap
    ? `${safeAdIndex}-${activeAd?.text ?? ''}`
    : 'announcement-initial'

  const activeMenuGridClass = activeMenu ? getMegaMenuGridClass(activeMenu.children.length) : ''

  const handleSearchSubmit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = searchQuery.trim()
    setSearchOpen(false)
    window.location.assign(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/shop')
  }

  return (
    <>
      <header
        ref={headerRef}
        data-lp-header-mode="standard"
        data-storefront-header
        className="sticky top-0 z-40 shrink-0 bg-white border-b border-[#ece9e2]"
        onMouseLeave={scheduleCloseMenu}
        onBlur={(e) => {
          const nextFocused = e.relatedTarget as Node | null
          if (
            activeMenuKey !== null &&
            headerRef.current &&
            (!nextFocused || !headerRef.current.contains(nextFocused))
          ) {
            closeMenuImmediately()
          }
        }}
      >
        {/* Top Announcement Bar (#111111 strip) */}
        {activeAd ? (
          <div
            role="region"
            aria-label="Announcement"
            data-testid="top-announcement-bar"
            data-announcement-count={adsList.length}
            data-announcement-index={safeAdIndex}
            data-announcement-paused={hasMultipleAds && isAdPaused ? 'true' : 'false'}
            onMouseEnter={hasMultipleAds ? () => setIsAdHovered(true) : undefined}
            onMouseLeave={hasMultipleAds ? () => setIsAdHovered(false) : undefined}
            onFocus={hasMultipleAds ? () => setIsAdFocused(true) : undefined}
            onBlur={
              hasMultipleAds
                ? (e) => {
                    const nextFocused = e.relatedTarget as Node | null
                    if (!e.currentTarget.contains(nextFocused)) {
                      setIsAdFocused(false)
                    }
                  }
                : undefined
            }
            className="w-full shrink-0 bg-[#111111] text-white"
          >
            <div
              className={`mx-auto flex max-w-[1340px] items-center justify-center min-h-[34px] md:min-h-[36px] py-1 ${
                hasMultipleAds
                  ? 'px-2 sm:px-4 md:px-[20px] gap-1.5 sm:gap-3'
                  : 'px-4 md:px-[20px]'
              }`}
            >
              {hasMultipleAds ? (
                <button
                  type="button"
                  onClick={handlePrevAd}
                  aria-label="Previous announcement"
                  className="inline-flex h-6 w-6 md:h-7 md:w-7 shrink-0 items-center justify-center rounded-full text-white/60 hover:text-white hover:bg-white/10 focus-visible:text-white focus-visible:outline-1 focus-visible:outline-white/70 transition-colors cursor-pointer"
                >
                  <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              ) : null}

              <div
                className="flex min-w-0 flex-1 items-center justify-center text-center"
                aria-live={hasMultipleAds ? (isAdPaused ? 'polite' : 'off') : undefined}
                aria-atomic={hasMultipleAds ? 'true' : undefined}
              >
                {activeAdHref ? (
                  <a
                    key={activeAdKey}
                    href={activeAdHref}
                    onClick={closeMenuImmediately}
                    data-testid="top-announcement-link"
                    className={`${
                      shouldAnimateAdSwap ? 'd4u-announcement-swap ' : ''
                    }group inline-flex max-w-full items-center justify-center gap-1.5 text-center text-[12.5px] leading-[1.4] tracking-[0.015em] md:text-[13px] md:leading-[1.35] md:tracking-[0.02em] font-normal text-white no-underline transition-colors hover:text-white focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-white/70`}
                  >
                    <span
                      data-testid="top-announcement-text"
                      className="min-w-0 break-words text-balance group-hover:underline underline-offset-[3px] decoration-white/60"
                    >
                      {activeAd.text}
                    </span>
                    <ArrowRight
                      aria-hidden="true"
                      data-testid="top-announcement-arrow"
                      className="h-3.5 w-3.5 shrink-0 text-white/75 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-white"
                      strokeWidth={1.75}
                    />
                  </a>
                ) : (
                  <span
                    key={activeAdKey}
                    data-testid="top-announcement-text"
                    className={`${
                      shouldAnimateAdSwap ? 'd4u-announcement-swap ' : ''
                    }block max-w-full break-words text-balance text-center text-[12.5px] leading-[1.4] tracking-[0.015em] md:text-[13px] md:leading-[1.35] md:tracking-[0.02em] font-normal text-white`}
                  >
                    {activeAd.text}
                  </span>
                )}
              </div>

              {hasMultipleAds ? (
                <button
                  type="button"
                  onClick={handleNextAd}
                  aria-label="Next announcement"
                  className="inline-flex h-6 w-6 md:h-7 md:w-7 shrink-0 items-center justify-center rounded-full text-white/60 hover:text-white hover:bg-white/10 focus-visible:text-white focus-visible:outline-1 focus-visible:outline-white/70 transition-colors cursor-pointer"
                >
                  <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Main Navigation Row */}
        <div data-testid="header-main-nav" className="w-full bg-white">
          <div className="mx-auto max-w-[1340px] px-4 sm:px-5 lg:px-6 h-[56px] lg:h-[68px] grid grid-cols-[1fr_auto_1fr] lg:grid-cols-[176px_1fr_176px] items-center gap-2 lg:gap-4">
            {/* Compact/Mobile Left: Hamburger Menu Button (< 1024px) */}
            <div className="flex items-center justify-start lg:hidden">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Menu"
                aria-expanded={mobileMenuOpen}
                data-testid="header-mobile-menu-button"
                className="inline-flex h-9 w-9 -ml-2 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
              >
                <span className="relative block w-[18px] h-[12px]">
                  <span className="absolute left-0 right-0 top-0 h-[1.65px] rounded-full bg-[#111111]" />
                  <span className="absolute left-0 right-0 top-[5.25px] h-[1.65px] rounded-full bg-[#111111]" />
                  <span className="absolute left-0 right-0 bottom-0 h-[1.65px] rounded-full bg-[#111111]" />
                </span>
              </button>
            </div>

            {/* Brand Logo (Centered < 1024px, Left 176px column >= 1024px) */}
            <div className="flex items-center justify-center lg:justify-start">
              <a
                href="/"
                aria-label="365D4U Home"
                onClick={closeMenuImmediately}
                className="inline-flex items-center justify-center focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-[#111111]"
              >
                <img
                  src={logoSrc}
                  alt="365D4U"
                  width={512}
                  height={467}
                  loading="eager"
                  decoding="async"
                  className="block w-auto object-contain select-none h-[34px] lg:h-[38px] xl:h-[40px]"
                />
              </a>
            </div>

            {/* Desktop Center: 3-item Primary Navigation */}
            <nav
              aria-label="Primary"
              className="hidden lg:flex h-full min-w-0 items-center justify-center"
            >
              <ul className="flex flex-nowrap items-center justify-center gap-6 xl:gap-9 h-full m-0 p-0 list-none">
                {menuItems.map((item) => {
                  const hasChildren = item.children.length > 0
                  const isActive = hasChildren && activeMenu?.key === item.key
                  return (
                    <li
                      key={item.key}
                      className="relative flex h-full items-center shrink-0"
                      onMouseEnter={() => {
                        if (hasChildren) {
                          openMenu(item.key)
                        } else {
                          closeMenuImmediately()
                        }
                      }}
                    >
                      <a
                        href={item.href}
                        aria-haspopup={hasChildren ? 'true' : undefined}
                        aria-expanded={hasChildren ? isActive : undefined}
                        aria-controls={isActive ? `mega-menu-${item.key}` : undefined}
                        onFocus={() => {
                          if (hasChildren) {
                            openMenu(item.key)
                          } else {
                            closeMenuImmediately()
                          }
                        }}
                        onClick={closeMenuImmediately}
                        className={`relative inline-flex h-full items-center px-1 text-[14.5px] font-medium tracking-[0.01em] whitespace-nowrap no-underline transition-colors duration-150 after:pointer-events-none after:absolute after:inset-x-1 after:bottom-0 after:h-[1.5px] after:bg-[#111111] after:origin-center after:transition-transform after:duration-200 ${
                          isActive
                            ? 'text-[#111111] after:scale-x-100'
                            : 'text-[#222222] hover:text-[#111111] after:scale-x-0 hover:after:scale-x-100'
                        }`}
                      >
                        {item.name}
                      </a>
                    </li>
                  )
                })}
              </ul>
            </nav>

            {/* Right: Utility Icons (Mail desktop-only >= lg, Search, Account, Bag) */}
            <div className="flex items-center justify-end gap-1" data-testid="header-utility-icons">
              {/* 1. Desktop Mail / Quick Contact Hover Popover */}
              {headerChannels.length > 0 ? (
                <div
                  className="relative hidden lg:inline-flex items-center"
                  onMouseEnter={() => {
                    closeMenuImmediately()
                    setContactOpen(true)
                  }}
                  onMouseLeave={() => setContactOpen(false)}
                >
                  <button
                    type="button"
                    onClick={() => {
                      closeMenuImmediately()
                      setContactOpen((v) => !v)
                    }}
                    aria-label="Contact 365D4U"
                    aria-expanded={contactOpen}
                    title="Contact 365D4U"
                    data-testid="header-contact-button"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
                  >
                    <Mail aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.65} />
                  </button>

                  {contactOpen ? (
                    <div className="absolute right-0 top-full pt-[8px] z-50">
                      <div
                        data-testid="header-contact-popover"
                        className="flex items-center gap-[8px] rounded-[8px] border border-[#e5e7eb] bg-white p-[10px] shadow-[0_10px_20px_rgba(0,0,0,0.15)]"
                      >
                        {headerChannels.map((channel) => (
                          <a
                            key={channel.id}
                            href={channel.href}
                            target={channel.external ? '_blank' : undefined}
                            rel={channel.external ? 'noopener noreferrer' : undefined}
                            data-d4u-cta={`header_contact_${channel.id}`}
                            data-d4u-event="contact"
                            data-d4u-placement="header_footer"
                            data-d4u-channel={channel.id}
                            data-contact-channel-id={channel.id}
                            title={channel.label === 'Email Support' ? 'Mail' : channel.label}
                            aria-label={channel.label}
                            className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                          >
                            <ContactChannelIcon id={channel.id} size={22} />
                          </a>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <a
                  href="/contact"
                  onClick={closeMenuImmediately}
                  aria-label="Contact 365D4U"
                  title="Contact 365D4U"
                  data-testid="header-contact-button"
                  className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors"
                >
                  <Mail aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.65} />
                </a>
              )}

              {/* 2. Search Icon */}
              <button
                type="button"
                onClick={() => {
                  closeMenuImmediately()
                  setSearchOpen(true)
                }}
                aria-label="Search"
                title="Search"
                data-testid="header-search-button"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
              >
                <Search aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.65} />
              </button>

              {/* 3. Account Icon (/account) with subtle live authenticated indicator */}
              <a
                href="/account"
                onClick={closeMenuImmediately}
                aria-label={session.authenticated ? 'My account (Signed in)' : 'My account'}
                title={session.authenticated ? 'My account (Signed in)' : 'My account'}
                data-testid="header-account-link"
                data-authenticated={session.authenticated ? 'true' : 'false'}
                data-track-id="lp_header_account"
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors"
              >
                <User aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.65} />
                {session.authenticated ? (
                  <span
                    aria-hidden="true"
                    data-testid="header-account-signed-in-dot"
                    className="pointer-events-none absolute top-1.5 right-1.5 h-2 w-2 rounded-full border border-white bg-[#16A34A]"
                  />
                ) : null}
              </a>

              {/* 4. Shopping Bag Icon (Opens Shared CartDrawerIsland) with live cart badge */}
              <button
                type="button"
                onClick={() => {
                  closeMenuImmediately()
                  openCartDrawer()
                }}
                aria-label={
                  session.cartItemCount > 0
                    ? `Shopping cart (${session.cartItemCount} items)`
                    : 'Shopping cart'
                }
                aria-expanded={session.drawerOpen}
                aria-haspopup="dialog"
                title="Shopping cart"
                data-testid="header-cart-button"
                data-track-id="lp_header_cart"
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
              >
                <ShoppingBag aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.65} />
                {session.cartItemCount > 0 ? (
                  <span
                    data-testid="header-cart-badge"
                    className="pointer-events-none absolute top-0.5 right-0.5 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full border-[1.5px] border-white bg-[#0B0B0B] px-1 text-[9.5px] font-bold leading-none text-white tabular-nums"
                  >
                    {session.cartItemCount > 99 ? '99+' : session.cartItemCount}
                  </span>
                ) : null}
              </button>
            </div>
          </div>
        </div>

        {/* Desktop Full-Width Architectural Mega-Menu (>= 1024px, solid white surface) */}
        {activeMenu ? (
          <div
            id={`mega-menu-${activeMenu.key}`}
            role="region"
            aria-label={`${activeMenu.name} menu`}
            data-testid="desktop-mega-menu"
            data-menu-key={activeMenu.key}
            onMouseEnter={cancelCloseMenu}
            className="hidden lg:block absolute inset-x-0 top-full -mt-px z-50 border-t border-[#ece9e2] border-b border-b-[#e8e5de] bg-white shadow-[0_24px_48px_-14px_rgba(17,17,17,0.14)] d4u-megamenu-enter"
          >
            <div className={MEGA_MENU_SCROLL_CLASSES}>
              <div className="mx-auto max-w-[1340px] px-6 lg:px-8 py-6 xl:py-7">
                <div className="flex items-center justify-between gap-4 pb-3.5 mb-5 border-b border-[#ece9e2]">
                  <div className="flex items-baseline gap-3 min-w-0">
                    <span className="text-[14px] font-semibold tracking-[0.04em] uppercase text-[#111111] whitespace-nowrap">
                      {activeMenu.name}
                    </span>
                    {activeMenu.subtitle ? (
                      <span className="text-[13px] text-[#736e66] truncate">
                        {activeMenu.subtitle}
                      </span>
                    ) : null}
                  </div>
                  {!activeMenu.hideShopAll ? (
                    <a
                      href={activeMenu.href}
                      onClick={closeMenuImmediately}
                      className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#111111] hover:opacity-70 transition-opacity no-underline whitespace-nowrap shrink-0"
                    >
                      <span>Shop All {activeMenu.name}</span>
                      <span aria-hidden="true">→</span>
                    </a>
                  ) : null}
                </div>

                <div
                  data-testid="mega-menu-grid"
                  className={`grid ${activeMenuGridClass} gap-x-6 xl:gap-x-7 gap-y-6 xl:gap-y-7`}
                >
                  {activeMenu.children.map((ch) => (
                    <MegaMenuColumn key={ch.slug} group={ch} onSelect={closeMenuImmediately} />
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </header>

      {/* Mobile Navigation Drawer (< 1024px, solid white surface) */}
      {mobileMenuOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="365D4U navigation menu"
          data-testid="mobile-nav-drawer"
          className="fixed inset-0 z-50 lg:hidden"
        >
          <div
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 bg-[#0B0B0B]/45 d4u-overlay-animate"
          />
          <div className="fixed inset-y-0 left-0 flex w-[86vw] max-w-[360px] flex-col bg-white text-[#111111] shadow-[0_20px_50px_rgba(11,11,11,0.22)] d4u-sheet-left-animate">
            <div className="flex h-[56px] shrink-0 items-center justify-between border-b border-[#ece9e2] px-4">
              <a
                href="/"
                onClick={() => setMobileMenuOpen(false)}
                className="inline-flex items-center"
              >
                <img
                  src={logoSrc}
                  alt="365D4U"
                  width={512}
                  height={467}
                  className="block h-[30px] w-auto object-contain"
                />
              </a>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.05] cursor-pointer"
              >
                <X className="h-5 w-5" strokeWidth={1.75} />
              </button>
            </div>

            <nav aria-label="Mobile primary" className="flex-1 overflow-y-auto px-4 py-4">
              <ul className="m-0 flex flex-col gap-3 p-0 list-none">
                {menuItems.map((item) => (
                  <li key={item.key} className="border-b border-[#f0ede6] pb-3 last:border-b-0">
                    <a
                      href={item.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className="flex items-center justify-between py-1 text-[16px] font-semibold text-[#111111] no-underline"
                    >
                      <span>{item.name}</span>
                      <ArrowRight className="h-4 w-4 text-[#737373]" aria-hidden="true" />
                    </a>
                    {item.children.length > 0 ? (
                      <div className="mt-2 grid grid-cols-2 gap-1.5">
                        {item.children.map((child) => (
                          <a
                            key={child.slug}
                            href={child.href}
                            onClick={() => setMobileMenuOpen(false)}
                            className="rounded-lg bg-[#f7f6f3] px-3 py-2 text-[13px] font-medium text-[#333333] no-underline hover:bg-[#efece6]"
                          >
                            {child.name}
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>

              <div className="mt-5 border-t border-[#ece9e2] pt-4 flex flex-col gap-2">
                <a
                  href="/account"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-between rounded-xl border border-[#ece9e2] bg-white px-3.5 py-2.5 text-[14px] font-medium text-[#111111] no-underline"
                >
                  <span>{session.authenticated ? 'My Account (Signed In)' : 'Sign In / My Account'}</span>
                  <User className="h-4 w-4 text-[#555555]" aria-hidden="true" />
                </a>
                <a
                  href="/contact"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-between rounded-xl bg-[#0B0B0B] px-3.5 py-2.5 text-[14px] font-medium text-white no-underline"
                >
                  <span>Contact 365D4U</span>
                  <Mail className="h-4 w-4 text-white/80" aria-hidden="true" />
                </a>
              </div>
            </nav>
          </div>
        </div>
      ) : null}

      {/* Top Search Modal (solid white surface) */}
      {searchOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search 365D4U"
          data-testid="header-search-modal"
          className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-24 px-4"
        >
          <div
            aria-hidden="true"
            onClick={() => setSearchOpen(false)}
            className="fixed inset-0 bg-[#0B0B0B]/55 d4u-overlay-animate"
          />
          <div className="relative z-10 w-full max-w-[600px] rounded-2xl border border-[#ece9e2] bg-white p-5 sm:p-6 shadow-[0_24px_60px_rgba(11,11,11,0.24)] d4u-modal-top-animate">
            <div className="flex items-center justify-between gap-3 mb-4">
              <span className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                Search Fine Jewelry
              </span>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label="Close search"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#555555] hover:bg-black/[0.05] hover:text-[#111111] cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </div>
            <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Cuban chains, pendants, rings..."
                aria-label="Search catalog"
                className="flex-1 min-w-0 rounded-full border border-[#d4cdc2] bg-[#f7f6f3] px-4 py-2.5 text-[14px] text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-semibold text-white hover:bg-[#222222] transition-colors cursor-pointer shrink-0"
              >
                Search
              </button>
            </form>

            <div className="mt-4">
              <p className="m-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-[#737373]">
                Popular Searches
              </p>
              <div className="flex flex-wrap gap-2">
                {QUICK_SEARCH_TERMS.map((term) => (
                  <a
                    key={term}
                    href={`/search?q=${encodeURIComponent(term)}`}
                    onClick={() => setSearchOpen(false)}
                    className="rounded-full border border-[#ece9e2] bg-[#f7f6f3] px-3 py-1.5 text-[12.5px] font-medium text-[#333333] no-underline hover:border-[#0B0B0B] hover:bg-white hover:text-[#0B0B0B] transition-colors"
                  >
                    {term}
                  </a>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
