'use client'

import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react'
import Link, { useLinkStatus } from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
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
import { useOptionalCart } from '@/components/cart/CartProvider'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import { BrandLogo } from '@/components/layout/BrandLogo'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { Drawer } from '@/components/ui/Drawer'
import { getResolvedChannelDefinition } from '@/lib/contact-channels'
import { shouldSimplifyMobileHeader } from '@/lib/mobile-tabbar'
import {
  navigateRespectingPrivacyBoundary,
  trackSearch,
  willTriggerHardPrivacyNavigation,
} from '@/lib/tracking'
import {
  ANNOUNCEMENT_ROTATE_INTERVAL_MS,
  DESKTOP_NAV_MIN_WIDTH,
  HEADER_HEIGHT_CSS_VAR,
  MEGA_MENU_SCROLL_CLASSES,
  getMegaMenuGridClass,
  getMegaMenuSubtitle,
  isCompactMegaMenu,
  isHighIntentPublicPrefetchHref,
  resolveDirectPrimaryNavHref,
  resolveHeaderAnnouncements,
} from '@/lib/site-header-layout'
import {
  sanitizeNavMenuItems,
  type NavMenuItem,
  type NavSubItem,
  type TopAnnouncement,
} from '@/lib/storefront-api'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const QUICK_SEARCH_TERMS = [
  'Cuban Chain',
  'Custom Pendant',
  'Tennis Chain',
  'Photo Pendant',
  'Clover Bracelet',
  'Moissanite Ring',
] as const

export interface SiteHeaderProps {
  announcement?: TopAnnouncement
  announcements?: TopAnnouncement[]
  navItems?: NavMenuItem[]
  previewMode?: boolean
}

const HEADER_NAV_PROGRESS_SAFETY_MS = 8000

function WhatsAppHeaderIcon({ size }: { size: number }) {
  return (
    <svg
      fill="none"
      height={size}
      viewBox="0 0 24 24"
      width={size}
      aria-hidden="true"
    >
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

function isUnmodifiedPrimaryClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !e.defaultPrevented &&
    e.button === 0 &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey
  )
}

function isDifferentInternalDestination(href: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    const target = new URL(href, window.location.origin)
    if (target.origin !== window.location.origin) return false
    return (
      target.pathname !== window.location.pathname ||
      target.search !== window.location.search
    )
  } catch {
    return false
  }
}

/**
 * Reports Next.js `<Link>` pending status immediately to the parent sticky header
 * and draws a solid active indicator on the clicked primary nav item.
 */
function HeaderLinkPendingBridge({
  linkKey,
  onPendingChange,
  showUnderline = false,
}: {
  linkKey: string
  onPendingChange: (linkKey: string, pending: boolean) => void
  showUnderline?: boolean
}) {
  const { pending } = useLinkStatus()

  useEffect(() => {
    onPendingChange(linkKey, pending)
    return () => {
      onPendingChange(linkKey, false)
    }
  }, [linkKey, pending, onPendingChange])

  if (!pending || !showUnderline) return null

  return (
    <span
      aria-hidden="true"
      data-nav-link-pending={linkKey}
      className="pointer-events-none absolute inset-x-1 bottom-0 h-[2px] bg-[#111111] animate-pulse motion-reduce:animate-none"
    />
  )
}

/**
 * Zero-DOM watcher inside `<Suspense fallback={null}>` that clears mobile-drawer /
 * mega-menu pending progress as soon as either `pathname` or `searchParams` settles.
 */
function HeaderRouteSettleWatcher({ onSettled }: { onSettled: () => void }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const searchKey = searchParams?.toString() ?? ''

  useEffect(() => {
    onSettled()
  }, [pathname, searchKey, onSettled])

  return null
}

function MegaMenuColumn({
  group,
  onNavigate,
}: {
  group: NavSubItem
  onNavigate: (href: string, e: MouseEvent<HTMLAnchorElement>) => void
}) {
  return (
    <div data-testid="mega-menu-column" className="min-w-0 flex flex-col">
      <Link
        href={group.href}
        prefetch={false}
        onClick={(e) => onNavigate(group.href, e)}
        className="block text-[12px] font-semibold uppercase tracking-[0.08em] text-[#111111] pb-2 mb-2.5 border-b border-[#ece9e2] hover:text-[#666057] transition-colors no-underline"
      >
        {group.name}
      </Link>
      {group.children.length > 0 ? (
        <ul className="flex flex-col gap-1.5 m-0 p-0 list-none">
          {group.children.map((gc) => (
            <li key={gc.slug}>
              <Link
                href={gc.href}
                prefetch={false}
                onClick={(e) => onNavigate(gc.href, e)}
                className="block py-0.5 text-[13.5px] leading-snug text-[#4b4843] hover:text-[#111111] hover:translate-x-[2px] transition-[color,transform] duration-150 no-underline"
              >
                {gc.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Link
          href={group.href}
          prefetch={false}
          onClick={(e) => onNavigate(group.href, e)}
          className="inline-flex items-center gap-1 py-0.5 text-[13.5px] leading-snug text-[#6e6a63] hover:text-[#111111] hover:translate-x-[2px] transition-[color,transform] duration-150 no-underline"
        >
          <span>Explore {group.name}</span>
          <span aria-hidden="true" className="text-[12px]">
            →
          </span>
        </Link>
      )}
    </div>
  )
}

/**
 * 1:1 faithful replica of the original 365D4U storefront header (`header.html` +
 * `navigation.css` + `navigation.js`) built with Next.js 15 & Tailwind v4,
 * upgraded with a responsive architectural desktop Mega-Menu (`>= 1024px` / `lg`)
 * and compact tablet/mobile drawer handoff (`< 1024px`).
 * Strictly isolated from customer auth/session cookies on public and `/pay/*` routes.
 */
export function SiteHeader({
  announcement,
  announcements,
  navItems,
  previewMode = false,
}: SiteHeaderProps) {
  const router = useRouter()
  const pathname = usePathname()
  const cart = useOptionalCart()
  const simplifyMobileHeader = shouldSimplifyMobileHeader(
    pathname,
    undefined,
    previewMode
  )
  const itemCount = previewMode ? 0 : (cart?.itemCount ?? 0)
  const openDrawer = previewMode ? () => {} : (cart?.openDrawer ?? (() => {}))
  const contactChannels = useContactChannels()
  const headerChannels = contactChannels.surfaces.header
    .map((id) => getResolvedChannelDefinition(contactChannels, id))
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  const previewBlockedTitle = previewMode ? '仅支持订单只读预览' : undefined
  const blockPreviewInteraction = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (!previewMode) return
      e.preventDefault()
      e.stopPropagation()
    },
    [previewMode]
  )

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [contactOpen, setContactOpen] = useState(false)
  const [activeMenuKey, setActiveMenuKey] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [adIndex, setAdIndex] = useState(0)
  const [hasAdTransitioned, setHasAdTransitioned] = useState(false)
  const [isAdHovered, setIsAdHovered] = useState(false)
  const [isAdFocused, setIsAdFocused] = useState(false)
  const [drawerNavPending, setDrawerNavPending] = useState(false)
  const [linkPendingKeys, setLinkPendingKeys] = useState<Record<string, boolean>>({})

  const headerRef = useRef<HTMLElement | null>(null)
  const closeMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const navPendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const adsList = resolveHeaderAnnouncements(announcements, announcement)
  const hasMultipleAds = adsList.length > 1
  const isAdPaused = isAdHovered || isAdFocused

  const menuItems = sanitizeNavMenuItems(navItems).map((item) => ({
    ...item,
    href: resolveDirectPrimaryNavHref(item.href),
  }))

  const clearPendingNavigation = useCallback(() => {
    if (navPendingTimerRef.current !== null) {
      clearTimeout(navPendingTimerRef.current)
      navPendingTimerRef.current = null
    }
    setDrawerNavPending(false)
  }, [])

  const triggerDetachedNavProgress = useCallback(
    (href: string, e: MouseEvent<HTMLAnchorElement>) => {
      if (!isUnmodifiedPrimaryClick(e) || !isDifferentInternalDestination(href)) {
        return
      }
      if (navPendingTimerRef.current !== null) {
        clearTimeout(navPendingTimerRef.current)
      }
      setDrawerNavPending(true)
      navPendingTimerRef.current = setTimeout(() => {
        navPendingTimerRef.current = null
        setDrawerNavPending(false)
      }, HEADER_NAV_PROGRESS_SAFETY_MS)
    },
    []
  )

  const handleLinkPendingChange = useCallback((linkKey: string, pending: boolean) => {
    setLinkPendingKeys((prev) => {
      if (Boolean(prev[linkKey]) === pending) return prev
      const next = { ...prev }
      if (pending) {
        next[linkKey] = true
      } else {
        delete next[linkKey]
      }
      return next
    })
  }, [])

  const isHeaderNavPending =
    drawerNavPending || Object.keys(linkPendingKeys).length > 0

  useEffect(() => {
    return () => {
      if (navPendingTimerRef.current !== null) {
        clearTimeout(navPendingTimerRef.current)
        navPendingTimerRef.current = null
      }
    }
  }, [])

  const activeMenu =
    activeMenuKey !== null
      ? menuItems.find(
          (item) => item.key === activeMenuKey && item.children.length > 0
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

  const handleMegaMenuNavigate = useCallback(
    (href: string, e: MouseEvent<HTMLAnchorElement>) => {
      triggerDetachedNavProgress(href, e)
      closeMenuImmediately()
    },
    [triggerDetachedNavProgress, closeMenuImmediately]
  )

  const handleMobileDrawerNavigate = useCallback(
    (href: string, e: MouseEvent<HTMLAnchorElement>) => {
      triggerDetachedNavProgress(href, e)
      setMobileMenuOpen(false)
    },
    [triggerDetachedNavProgress]
  )

  const openMenu = useCallback(
    (key: string) => {
      cancelCloseMenu()
      setContactOpen(false)
      setActiveMenuKey(key)
    },
    [cancelCloseMenu]
  )

  const scheduleCloseMenu = useCallback(() => {
    cancelCloseMenu()
    closeMenuTimerRef.current = setTimeout(() => {
      closeMenuTimerRef.current = null
      setActiveMenuKey(null)
    }, 140)
  }, [cancelCloseMenu])

  useEffect(() => {
    return () => {
      cancelCloseMenu()
    }
  }, [cancelCloseMenu])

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
    if (activeMenuKey === null && !contactOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        closeMenuImmediately()
        setContactOpen(false)
      }
    }

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (headerRef.current && target && !headerRef.current.contains(target)) {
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
  }, [activeMenuKey, contactOpen, closeMenuImmediately])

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

  const safeAdIndex =
    adsList.length > 0
      ? ((adIndex % adsList.length) + adsList.length) % adsList.length
      : 0
  const activeAd = adsList[safeAdIndex] ?? null
  const activeAdHref = activeAd?.href ?? null

  const syncHeaderHeight = useCallback(() => {
    const el = headerRef.current
    if (!el || typeof document === 'undefined') return
    const nextHeight = Math.ceil(el.getBoundingClientRect().height)
    if (nextHeight > 0) {
      document.documentElement.style.setProperty(
        HEADER_HEIGHT_CSS_VAR,
        `${nextHeight}px`
      )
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

  useIsomorphicLayoutEffect(() => {
    syncHeaderHeight()
  }, [syncHeaderHeight, adsList.length, safeAdIndex])
  const shouldAnimateAdSwap = hasAdTransitioned && hasMultipleAds
  const activeAdKey = shouldAnimateAdSwap
    ? `${safeAdIndex}-${activeAd?.text ?? ''}`
    : 'announcement-initial'
  const activeMenuGridClass = activeMenu
    ? getMegaMenuGridClass(activeMenu.children.length)
    : ''
  const activeMenuIsCompact = activeMenu
    ? isCompactMegaMenu(activeMenu.children.length)
    : false
  const activeMenuSubtitle = activeMenu
    ? getMegaMenuSubtitle(activeMenu.key)
    : null

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = searchQuery.trim()
    setSearchOpen(false)
    if (trimmed) {
      const targetHref = `/search?q=${encodeURIComponent(trimmed)}`
      // P0-A2 + P1-R13: When crossing a hard privacy boundary (Clarity active + sensitive query),
      // stop Clarity & hard-navigate BEFORE any pushState, and skip emitting `search` in the old
      // document so the fresh results document emits exactly ONE sanitized `search` event.
      if (
        typeof willTriggerHardPrivacyNavigation === 'function' &&
        typeof navigateRespectingPrivacyBoundary === 'function' &&
        willTriggerHardPrivacyNavigation(targetHref)
      ) {
        navigateRespectingPrivacyBoundary(targetHref, (href) => router.push(href))
        return
      }
      trackSearch({
        query: trimmed,
        pageType: 'header_search',
        fromFormSubmit: true,
        targetPath: '/search',
      })
      router.push(targetHref)
    } else {
      router.push('/shop')
    }
  }

  return (
    <>
      <Suspense fallback={null}>
        <HeaderRouteSettleWatcher onSettled={clearPendingNavigation} />
      </Suspense>
      <header
        ref={headerRef}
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
        {/* Top Announcement Bar (Sticky with main nav whenever announcements exist; hidden when empty) */}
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
                  <ChevronLeft
                    aria-hidden="true"
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                  />
                </button>
              ) : null}

              <div
                className="flex min-w-0 flex-1 items-center justify-center text-center"
                aria-live={hasMultipleAds ? (isAdPaused ? 'polite' : 'off') : undefined}
                aria-atomic={hasMultipleAds ? 'true' : undefined}
              >
                {activeAdHref ? (
                  <Link
                    key={activeAdKey}
                    href={activeAdHref}
                    prefetch={false}
                    title={previewBlockedTitle}
                    onClick={previewMode ? blockPreviewInteraction : closeMenuImmediately}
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
                  </Link>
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
                  <ChevronRight
                    aria-hidden="true"
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                  />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Main Navigation Row (.header-inner > .navDiv) */}
        <div data-testid="header-main-nav" className="w-full bg-white">
          <div className="mx-auto max-w-[1340px] px-4 sm:px-5 lg:px-6 h-[56px] lg:h-[68px] grid grid-cols-[1fr_auto_1fr] lg:grid-cols-[176px_1fr_176px] items-center gap-2 lg:gap-4">
            {/* Compact/Mobile Left: Hamburger Menu Button (shown below 1024px / lg) */}
            <div className="flex items-center justify-start lg:hidden">
              <button
                type="button"
                onClick={previewMode ? blockPreviewInteraction : () => setMobileMenuOpen(true)}
                aria-label="Menu"
                aria-expanded={previewMode ? false : mobileMenuOpen}
                title={previewBlockedTitle}
                className="inline-flex h-9 w-9 -ml-2 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
              >
                <span className="relative block w-[18px] h-[12px]">
                  <span className="absolute left-0 right-0 top-0 h-[1.65px] rounded-full bg-[#111111]" />
                  <span className="absolute left-0 right-0 top-[5.25px] h-[1.65px] rounded-full bg-[#111111]" />
                  <span className="absolute left-0 right-0 bottom-0 h-[1.65px] rounded-full bg-[#111111]" />
                </span>
              </button>
            </div>

            {/* Logo (Centered below 1024px, Left 176px column on Desktop for exact symmetry) */}
            <div className="flex items-center justify-center lg:justify-start">
              <Link
                href="/"
                prefetch={previewMode ? false : undefined}
                aria-label="365D4U Home"
                title={previewBlockedTitle}
                onClick={previewMode ? blockPreviewInteraction : closeMenuImmediately}
                className="inline-flex items-center justify-center focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-[#111111]"
              >
                <BrandLogo
                  tone="dark"
                  className="h-[34px] lg:h-[38px] xl:h-[40px]"
                />
              </Link>
            </div>

            {/* Desktop Center: Single-row 3-item Primary Navigation (Custom · Ready To Ship · Woman) */}
            <nav
              aria-label="Primary"
              className="hidden lg:flex h-full min-w-0 items-center justify-center"
            >
              <ul className="flex flex-nowrap items-center justify-center gap-6 xl:gap-9 h-full m-0 p-0 list-none">
                {menuItems.map((item) => {
                  const hasChildren = item.children.length > 0
                  const isActive = hasChildren && activeMenu?.key === item.key
                  const allowPrefetch = isHighIntentPublicPrefetchHref(item.href)
                  return (
                    <li
                      key={item.key}
                      className="relative flex h-full items-center shrink-0"
                      onMouseEnter={() => {
                        if (previewMode) return
                        if (hasChildren) {
                          openMenu(item.key)
                        } else {
                          closeMenuImmediately()
                        }
                      }}
                    >
                      <Link
                        href={item.href}
                        prefetch={!previewMode && allowPrefetch ? undefined : false}
                        aria-haspopup={!previewMode && hasChildren ? 'true' : undefined}
                        aria-expanded={!previewMode && hasChildren ? isActive : undefined}
                        aria-controls={!previewMode && isActive ? `mega-menu-${item.key}` : undefined}
                        title={previewBlockedTitle}
                        onFocus={() => {
                          if (previewMode) return
                          if (hasChildren) {
                            openMenu(item.key)
                          } else {
                            closeMenuImmediately()
                          }
                        }}
                        onClick={previewMode ? blockPreviewInteraction : closeMenuImmediately}
                        className={`relative inline-flex h-full items-center px-1 text-[14.5px] font-medium tracking-[0.01em] whitespace-nowrap no-underline transition-colors duration-150 after:pointer-events-none after:absolute after:inset-x-1 after:bottom-0 after:h-[1.5px] after:bg-[#111111] after:origin-center after:transition-transform after:duration-200 ${
                          isActive
                            ? 'text-[#111111] after:scale-x-100'
                            : 'text-[#222222] hover:text-[#111111] after:scale-x-0 hover:after:scale-x-100'
                        }`}
                      >
                        {item.name}
                        <HeaderLinkPendingBridge
                          linkKey={`primary:${item.key}`}
                          onPendingChange={handleLinkPendingChange}
                          showUnderline
                        />
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </nav>

            {/* Right: Utility Icon Group (Mail desktop-only >= lg, Search, Account, Bag) */}
            <div className="flex items-center justify-end gap-1">
              {/* Desktop Mail / Quick Contact Hover Popover */}
              {headerChannels.length > 0 ? (
                <div
                  className="relative hidden lg:inline-flex items-center"
                  onMouseEnter={() => {
                    if (previewMode) return
                    closeMenuImmediately()
                    setContactOpen(true)
                  }}
                  onMouseLeave={() => {
                    if (previewMode) return
                    setContactOpen(false)
                  }}
                >
                  <button
                    type="button"
                    onClick={
                      previewMode
                        ? blockPreviewInteraction
                        : () => {
                            closeMenuImmediately()
                            setContactOpen((v) => !v)
                          }
                    }
                    aria-label="Contact 365D4U"
                    aria-expanded={previewMode ? false : contactOpen}
                    title={previewBlockedTitle ?? 'Contact 365D4U'}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
                  >
                    <Mail
                      aria-hidden="true"
                      className="h-[19px] w-[19px]"
                      strokeWidth={1.65}
                    />
                  </button>

                  {contactOpen ? (
                    <div className="absolute right-0 top-full pt-[8px] z-50">
                      <div
                        data-testid="header-contact-popover"
                        className="flex items-center gap-[8px] rounded-[8px] border border-[#e5e7eb] bg-white p-[10px] shadow-[0_10px_20px_rgba(0,0,0,0.15)]"
                      >
                        {headerChannels.map((channel) => {
                          if (channel.id === 'email') {
                            return (
                              <TrackedContactLink
                                key="email"
                                href={channel.href}
                                channel="email"
                                placement="header_contact"
                                pageType="header_contact"
                                data-contact-channel-id="email"
                                title={channel.label === 'Email Support' ? 'Mail' : channel.label}
                                aria-label="Email support"
                                className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                              >
                                <svg fill="none" height="22" viewBox="0 0 24 24" width="22" aria-hidden="true">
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
                              </TrackedContactLink>
                            )
                          }
                          if (channel.id === 'sms') {
                            return (
                              <TrackedContactLink
                                key="sms"
                                href={channel.href}
                                channel="sms"
                                placement="header_contact"
                                pageType="header_contact"
                                data-contact-channel-id="sms"
                                title={channel.label}
                                aria-label="Send SMS"
                                className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                              >
                                <svg fill="none" height="22" viewBox="0 0 24 24" width="22" aria-hidden="true">
                                  <path
                                    d="M21 11.5C21.0034 12.8199 20.6951 14.1219 20.1 15.3C19.3944 16.7118 18.3098 17.8992 16.9674 18.7293C15.6251 19.5594 14.0782 19.9994 12.5 20C11.1801 20.0035 9.87812 19.6951 8.7 19.1L3 21L4.9 15.3C4.30493 14.1219 3.99656 12.8199 4 11.5C4.00061 9.92179 4.44061 8.37488 5.27072 7.03258C6.10083 5.69028 7.28825 4.6056 8.7 3.90003C9.87812 3.30496 11.1801 2.99659 12.5 3.00003H13C15.0843 3.11502 17.053 3.99479 18.5291 5.47089C20.0052 6.94699 20.885 8.91568 21 11V11.5Z"
                                    stroke="currentColor"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    strokeWidth="2"
                                  />
                                </svg>
                              </TrackedContactLink>
                            )
                          }
                          if (channel.id === 'whatsapp') {
                            return (
                              <TrackedContactLink
                                key="whatsapp"
                                href={channel.href}
                                channel="whatsapp"
                                placement="header_contact"
                                pageType="header_contact"
                                target={channel.external ? '_blank' : undefined}
                                rel={channel.external ? 'noopener noreferrer' : undefined}
                                data-contact-channel-id="whatsapp"
                                title={channel.label}
                                aria-label="Chat on WhatsApp"
                                className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                              >
                                <WhatsAppHeaderIcon size={22} />
                              </TrackedContactLink>
                            )
                          }
                          if (channel.id === 'phone') {
                            return (
                              <TrackedContactLink
                                key="phone"
                                href={channel.href}
                                channel="phone"
                                placement="header_contact"
                                pageType="header_contact"
                                data-contact-channel-id="phone"
                                title={channel.label}
                                aria-label="Call support"
                                className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                              >
                                <svg fill="none" height="22" viewBox="-3 -3 30 30" width="22" aria-hidden="true">
                                  <path
                                    d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"
                                    fill="currentColor"
                                  />
                                </svg>
                              </TrackedContactLink>
                            )
                          }
                          return null
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <Link
                  href="/contact"
                  prefetch={false}
                  onClick={previewMode ? blockPreviewInteraction : closeMenuImmediately}
                  aria-label="Contact 365D4U"
                  title={previewBlockedTitle ?? 'Contact 365D4U'}
                  className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors"
                >
                  <Mail
                    aria-hidden="true"
                    className="h-[19px] w-[19px]"
                    strokeWidth={1.65}
                  />
                </Link>
              )}

              {/* Search Icon */}
              <button
                type="button"
                onClick={
                  previewMode
                    ? blockPreviewInteraction
                    : () => {
                        closeMenuImmediately()
                        setSearchOpen(true)
                      }
                }
                aria-label="Search"
                title={previewBlockedTitle ?? 'Search'}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer"
              >
                <Search
                  aria-hidden="true"
                  className="h-[19px] w-[19px]"
                  strokeWidth={1.65}
                />
              </button>

              {/* Account Icon (/account) — hidden on mobile (<768px) when 5-tab bar is active */}
              <Link
                href="/account"
                prefetch={previewMode ? false : undefined}
                onClick={previewMode ? blockPreviewInteraction : closeMenuImmediately}
                aria-label="My account"
                title={previewBlockedTitle ?? 'My account'}
                data-testid="header-account-link"
                className={`${
                  simplifyMobileHeader ? 'hidden md:inline-flex' : 'inline-flex'
                } h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors`}
              >
                <User
                  aria-hidden="true"
                  className="h-[19px] w-[19px]"
                  strokeWidth={1.65}
                />
              </Link>

              {/* Shopping Bag Icon (Opens Global Live CartDrawer) — hidden on mobile (<768px) when 5-tab bar is active */}
              <button
                type="button"
                onClick={
                  previewMode
                    ? blockPreviewInteraction
                    : () => {
                        closeMenuImmediately()
                        openDrawer()
                      }
                }
                data-testid="header-cart-button"
                aria-label={
                  itemCount > 0
                    ? `Shopping cart (${itemCount} item${itemCount === 1 ? '' : 's'})`
                    : 'Shopping cart'
                }
                title={previewBlockedTitle ?? 'Shopping cart'}
                className={`relative ${
                  simplifyMobileHeader ? 'hidden md:inline-flex' : 'inline-flex'
                } h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-black/[0.04] transition-colors cursor-pointer`}
              >
                <ShoppingBag
                  aria-hidden="true"
                  className="h-[19px] w-[19px]"
                  strokeWidth={1.65}
                />
                {itemCount > 0 ? (
                  <span
                    data-testid="header-cart-badge"
                    className="absolute top-0.5 right-0.5 inline-flex min-w-[16px] h-[16px] items-center justify-center rounded-full bg-[#111111] px-1 text-[10px] font-semibold leading-none text-white tabular-nums"
                  >
                    {itemCount > 99 ? '99+' : itemCount}
                  </span>
                ) : null}
              </button>
            </div>
          </div>
        </div>

        {/* Desktop Full-Width Architectural Mega-Menu (>= 1024px / lg) */}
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
                {activeMenuIsCompact ? (
                  <div className="grid grid-cols-1 lg:grid-cols-[minmax(240px,300px)_1fr] gap-8 xl:gap-12 items-start max-w-[980px]">
                    <div className="lg:pr-8 lg:border-r lg:border-[#ece9e2] flex flex-col gap-2.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8c857b]">
                        Collection
                      </p>
                      <h2 className="text-[20px] font-medium tracking-[-0.01em] text-[#111111]">
                        {activeMenu.name}
                      </h2>
                      {activeMenuSubtitle ? (
                        <p className="text-[13.5px] leading-relaxed text-[#5c5852]">
                          {activeMenuSubtitle}
                        </p>
                      ) : null}
                      {!activeMenu.hideShopAll ? (
                        <Link
                          href={activeMenu.href}
                          prefetch={
                            isHighIntentPublicPrefetchHref(activeMenu.href)
                              ? undefined
                              : false
                          }
                          onClick={(e) => handleMegaMenuNavigate(activeMenu.href, e)}
                          className="mt-1 inline-flex w-fit items-center gap-1.5 text-[13px] font-medium text-[#111111] border-b border-[#111111] pb-0.5 hover:opacity-70 transition-opacity no-underline"
                        >
                          <span>Shop All {activeMenu.name}</span>
                          <span aria-hidden="true">→</span>
                        </Link>
                      ) : null}
                    </div>

                    <div
                      data-testid="mega-menu-grid"
                      className={`grid ${activeMenuGridClass} gap-x-8 gap-y-6`}
                    >
                      {activeMenu.children.map((ch) => (
                        <MegaMenuColumn
                          key={ch.slug}
                          group={ch}
                          onNavigate={handleMegaMenuNavigate}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center justify-between gap-4 pb-3.5 mb-5 border-b border-[#ece9e2]">
                      <div className="flex items-baseline gap-3 min-w-0">
                        <span className="text-[14px] font-semibold tracking-[0.04em] uppercase text-[#111111] whitespace-nowrap">
                          {activeMenu.name}
                        </span>
                        {activeMenuSubtitle ? (
                          <span className="text-[13px] text-[#736e66] truncate">
                            {activeMenuSubtitle}
                          </span>
                        ) : null}
                      </div>
                      {!activeMenu.hideShopAll ? (
                        <Link
                          href={activeMenu.href}
                          prefetch={
                            isHighIntentPublicPrefetchHref(activeMenu.href)
                              ? undefined
                              : false
                          }
                          onClick={(e) => handleMegaMenuNavigate(activeMenu.href, e)}
                          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#111111] hover:opacity-70 transition-opacity no-underline whitespace-nowrap shrink-0"
                        >
                          <span>Shop All {activeMenu.name}</span>
                          <span aria-hidden="true">→</span>
                        </Link>
                      ) : null}
                    </div>

                    <div
                      data-testid="mega-menu-grid"
                      className={`grid ${activeMenuGridClass} gap-x-6 xl:gap-x-7 gap-y-6 xl:gap-y-7`}
                    >
                      {activeMenu.children.map((ch) => (
                        <MegaMenuColumn
                          key={ch.slug}
                          group={ch}
                          onNavigate={handleMegaMenuNavigate}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* Persistent solid hairline navigation progress bar (remains visible after mobile drawer or mega-menu closes) */}
        {isHeaderNavPending ? (
          <div
            role="progressbar"
            aria-label="Loading page"
            aria-busy="true"
            data-testid="header-nav-progress"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-50 h-[2px] bg-[#ece9e2] overflow-hidden"
          >
            <div className="h-full w-2/3 bg-[#111111] animate-pulse motion-reduce:animate-none" />
          </div>
        ) : null}
      </header>

      {/* Mobile Navigation Drawer (.catMobileDrawer replica) */}
      <Drawer
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        side="left"
        title="365D4U"
        hideHeader
      >
        <div className="flex flex-1 flex-col overflow-y-auto pt-[20px] pb-[48px]">
          <div className="flex items-center justify-between px-[25px] pb-[10px]">
            <BrandLogo
              tone="dark"
              alt="Custom 365D"
              priority={false}
              className="h-[32px]"
            />
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#111] hover:bg-[#f5f5f5] cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          {/* Mobile Contact Bar (ordered by surfaces.header; hidden cleanly when empty) */}
          {headerChannels.length > 0 ? (
            <div
              data-testid="mobile-header-contact-bar"
              className="flex items-center gap-[8px] px-[20px] py-[8px]"
            >
              {headerChannels.map((channel) => {
                if (channel.id === 'email') {
                  return (
                    <TrackedContactLink
                      key="email"
                      href={channel.href}
                      channel="email"
                      placement="mobile_header_contact"
                      data-contact-channel-id="email"
                      title={channel.label === 'Email Support' ? 'Mail' : channel.label}
                      aria-label="Mail"
                      className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
                    >
                      <svg fill="none" height="18" viewBox="0 0 24 24" width="18" aria-hidden="true">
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
                    </TrackedContactLink>
                  )
                }
                if (channel.id === 'sms') {
                  return (
                    <TrackedContactLink
                      key="sms"
                      href={channel.href}
                      channel="sms"
                      placement="mobile_header_contact"
                      data-contact-channel-id="sms"
                      title={channel.label}
                      aria-label="SMS"
                      className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
                    >
                      <svg fill="none" height="18" viewBox="0 0 24 24" width="18" aria-hidden="true">
                        <path
                          d="M21 11.5C21.0034 12.8199 20.6951 14.1219 20.1 15.3C19.3944 16.7118 18.3098 17.8992 16.9674 18.7293C15.6251 19.5594 14.0782 19.9994 12.5 20C11.1801 20.0035 9.87812 19.6951 8.7 19.1L3 21L4.9 15.3C4.30493 14.1219 3.99656 12.8199 4 11.5C4.00061 9.92179 4.44061 8.37488 5.27072 7.03258C6.10083 5.69028 7.28825 4.6056 8.7 3.90003C9.87812 3.30496 11.1801 2.99659 12.5 3.00003H13C15.0843 3.11502 17.053 3.99479 18.5291 5.47089C20.0052 6.94699 20.885 8.91568 21 11V11.5Z"
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                        />
                      </svg>
                    </TrackedContactLink>
                  )
                }
                if (channel.id === 'whatsapp') {
                  return (
                    <TrackedContactLink
                      key="whatsapp"
                      href={channel.href}
                      channel="whatsapp"
                      placement="mobile_header_contact"
                      target={channel.external ? '_blank' : undefined}
                      rel={channel.external ? 'noopener noreferrer' : undefined}
                      data-contact-channel-id="whatsapp"
                      title={channel.label}
                      aria-label="WhatsApp"
                      className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
                    >
                      <WhatsAppHeaderIcon size={18} />
                    </TrackedContactLink>
                  )
                }
                if (channel.id === 'phone') {
                  return (
                    <TrackedContactLink
                      key="phone"
                      href={channel.href}
                      channel="phone"
                      placement="mobile_header_contact"
                      data-contact-channel-id="phone"
                      title={channel.label}
                      aria-label="Call us"
                      className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
                    >
                      <svg fill="none" height="18" viewBox="-3 -3 30 30" width="18" aria-hidden="true">
                        <path
                          d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"
                          fill="currentColor"
                        />
                      </svg>
                    </TrackedContactLink>
                  )
                }
                return null
              })}
            </div>
          ) : null}

          {/* Mobile Category Tree */}
          <nav aria-label="Mobile navigation" className="mt-1">
            <ul className="flex flex-col gap-[6px] m-0 p-0 list-none">
              {menuItems.map((item) => {
                const allowPrefetch = isHighIntentPublicPrefetchHref(item.href)
                return (
                  <li key={item.key}>
                    <Link
                      href={item.href}
                      prefetch={allowPrefetch ? undefined : false}
                      onClick={(e) => handleMobileDrawerNavigate(item.href, e)}
                      className="block px-[25px] py-[10px] text-[14px] font-bold text-[#111] rounded-[8px] hover:bg-[#f5f5f5]"
                    >
                      {item.name}
                    </Link>
                    {!item.hideShopAll ? (
                      <Link
                        href={item.href}
                        prefetch={allowPrefetch ? undefined : false}
                        onClick={(e) => handleMobileDrawerNavigate(item.href, e)}
                        className="block px-[25px] py-[8px] text-[14px] font-normal text-[#4d4d4d] rounded-[8px] hover:bg-[#f5f5f5]"
                      >
                        Shop All
                      </Link>
                    ) : null}
                    {item.children.map((ch) => (
                      <Link
                        key={ch.slug}
                        href={ch.href}
                        prefetch={false}
                        onClick={(e) => handleMobileDrawerNavigate(ch.href, e)}
                        className="block px-[25px] py-[8px] text-[14px] font-normal text-[#4d4d4d] rounded-[8px] hover:bg-[#f5f5f5]"
                      >
                        {ch.name}
                      </Link>
                    ))}
                  </li>
                )
              })}
            </ul>
          </nav>

          <div className="mt-6 mx-[25px] pt-4 border-t border-[#eeeeee] flex flex-col gap-2 text-[13px]">
            <Link
              href="/account"
              onClick={(e) => handleMobileDrawerNavigate('/account', e)}
              className="py-1.5 font-medium text-[#111] hover:underline"
            >
              My Account
            </Link>
            <Link
              href="/account/products"
              prefetch={false}
              onClick={(e) =>
                handleMobileDrawerNavigate('/account/products', e)
              }
              className="py-1.5 font-medium text-[#4d4d4d] hover:text-[#111]"
            >
              Products
            </Link>
          </div>
        </div>
      </Drawer>

      {/* Top Search Modal */}
      <Drawer
        open={searchOpen}
        onOpenChange={setSearchOpen}
        side="top"
        title="Search 365D4U Catalog"
        hideHeader
      >
        <div className="mx-auto w-full max-w-4xl px-4 sm:px-6 py-6 sm:py-8">
          <div className="flex items-center justify-between gap-4 mb-4">
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#666]">
              Search 365D4U Jewelry
            </p>
            <button
              type="button"
              onClick={() => setSearchOpen(false)}
              aria-label="Close search"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#111] hover:bg-[#f5f5f5] cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2.5">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#737373]"
                strokeWidth={1.75}
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                maxLength={120}
                placeholder="Search Cuban chains, custom pendants, rings..."
                autoFocus
                className="w-full rounded-full border border-[#d4d4d4] bg-[#f8f8f8] pl-11 pr-4 py-3 text-sm text-[#111] placeholder:text-[#8c8c8c] focus:border-[#111] focus:bg-white focus:outline-none transition-colors"
              />
            </div>
            <button
              type="submit"
              className="rounded-full bg-[#111] px-6 py-3 text-sm font-medium text-white hover:bg-[#333] transition-colors cursor-pointer shrink-0"
            >
              Search
            </button>
          </form>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-[#8c8c8c] mr-1">
              Popular:
            </span>
            {QUICK_SEARCH_TERMS.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => {
                  setSearchOpen(false)
                  const targetHref = `/search?q=${encodeURIComponent(term)}`
                  if (
                    typeof willTriggerHardPrivacyNavigation === 'function' &&
                    typeof navigateRespectingPrivacyBoundary === 'function' &&
                    willTriggerHardPrivacyNavigation(targetHref)
                  ) {
                    navigateRespectingPrivacyBoundary(targetHref, (href) => router.push(href))
                    return
                  }
                  trackSearch({
                    query: term,
                    pageType: 'header_quick_search',
                    fromFormSubmit: true,
                    targetPath: '/search',
                  })
                  router.push(targetHref)
                }}
                className="rounded-full border border-[#e5e5e5] bg-white px-3 py-1 text-xs font-medium text-[#333] hover:border-[#111] hover:text-[#111] transition-colors cursor-pointer"
              >
                {term}
              </button>
            ))}
          </div>
        </div>
      </Drawer>
    </>
  )
}
