'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Play, X } from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  DAILY_SHIPMENTS_API_PATH,
  DAILY_SHIPMENTS_CACHE_TTL_MS,
  DAILY_SHIPMENTS_LISTING_AUTO_COLLAPSE_MS,
  DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS,
  DAILY_SHIPMENTS_TOAST_ENTRANCE_DELAY_MS,
  DAILY_SHIPMENTS_TOAST_ROTATE_INTERVAL_MS,
  formatShipmentMonth,
  recentShipments,
  shipmentLabel,
  getSafeBrowserStorage,
  isDailyShipmentsToastListingPath,
  readDailyShipmentsCollapsed,
  writeDailyShipmentsCollapsed,
  type ToastShipment,
} from '@/lib/daily-shipments-shared'

interface ClientShipments {
  items: ToastShipment[]
  expiresAt: number
}

let cachedClientShipments: ClientShipments | null = null
let inFlightClientRequest: Promise<ClientShipments> | null = null

async function loadClientDailyShipments(): Promise<ClientShipments> {
  if (cachedClientShipments && cachedClientShipments.expiresAt > Date.now()) {
    return cachedClientShipments
  }
  if (inFlightClientRequest) {
    return inFlightClientRequest
  }

  inFlightClientRequest = (async () => {
    let items: ToastShipment[] = []
    try {
      const response = await fetch(DAILY_SHIPMENTS_API_PATH, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'application/json',
        },
      })
      if (response.ok) {
        const data = (await response.json()) as { items?: unknown }
        if (Array.isArray(data?.items)) items = data.items
      }
    } catch {
      // Retry transient errors on the same short schedule as an empty result.
    }
    const ttl = items.length
      ? DAILY_SHIPMENTS_CACHE_TTL_MS
      : DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS
    cachedClientShipments = { items, expiresAt: Date.now() + ttl }
    return cachedClientShipments
  })().finally(() => {
    inFlightClientRequest = null
  })

  return inFlightClientRequest
}

const DAILY_SHIPMENTS_DESKTOP_MEDIA_QUERY = '(min-width: 768px)'

export function DailyShipmentsToast() {
  const pathname = usePathname()
  const isListingPath = isDailyShipmentsToastListingPath(pathname)
  const [isDesktopViewport, setIsDesktopViewport] = useState(false)
  const [items, setItems] = useState<ToastShipment[]>([])
  const [visible, setVisible] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [isFooterVisible, setIsFooterVisible] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [isHovered, setIsHovered] = useState(false)
  const [isFocused, setIsFocused] = useState(false)
  const paused = isHovered || isFocused

  const containerRef = useRef<HTMLDivElement | null>(null)
  const pillRef = useRef<HTMLButtonElement | null>(null)

  // Completely hide the daily shipment floating toast on narrow/mobile viewports (< 768px).
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return
    }
    const mql = window.matchMedia(DAILY_SHIPMENTS_DESKTOP_MEDIA_QUERY)
    const syncViewport = () => {
      setIsDesktopViewport(mql.matches)
    }
    syncViewport()
    mql.addEventListener('change', syncViewport)
    return () => {
      mql.removeEventListener('change', syncViewport)
    }
  }, [])

  // Sync persisted user-collapse preference whenever route changes so temporary
  // listing auto-collapse does not keep the toast collapsed on `/`.
  useEffect(() => {
    const storage = getSafeBrowserStorage()
    setCollapsed(readDailyShipmentsCollapsed(storage))
  }, [pathname])

  // One request and refresh schedule across client-side page changes (desktop >= 768px only).
  useEffect(() => {
    if (!isDesktopViewport) {
      setVisible(false)
      return
    }
    let cancelled = false

    let refreshTimer: number
    const refresh = async () => {
      const loaded = await loadClientDailyShipments()
      if (cancelled) return
      setItems(recentShipments(loaded.items, Date.now()))
      refreshTimer = window.setTimeout(
        refresh,
        Math.max(0, loaded.expiresAt - Date.now())
      )
    }
    void refresh()

    const entranceTimer = window.setTimeout(() => {
      if (!cancelled) {
        setVisible(true)
      }
    }, DAILY_SHIPMENTS_TOAST_ENTRANCE_DELAY_MS)

    return () => {
      cancelled = true
      window.clearTimeout(entranceTimer)
      window.clearTimeout(refreshTimer)
    }
  }, [isDesktopViewport])

  // Automatically fade out and disable pointer events whenever `<footer>` enters viewport
  // on scrollable pages (where the footer starts below the initial fold) so brand ownership
  // and legal links are never obscured, without hiding the toast on abnormally short pages.
  useEffect(() => {
    if (
      !isDesktopViewport ||
      typeof document === 'undefined' ||
      typeof IntersectionObserver === 'undefined'
    ) {
      setIsFooterVisible(false)
      return
    }

    const footer =
      document.querySelector('footer[role="contentinfo"]') ??
      document.querySelector('footer')
    if (!footer) {
      setIsFooterVisible(false)
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const intersecting = entries.some((entry) => {
          if (!entry.isIntersecting || entry.intersectionRatio < 0.15) return false
          const footerDocTop = entry.boundingClientRect.top + window.scrollY
          return footerDocTop >= window.innerHeight
        })
        setIsFooterVisible(intersecting)
      },
      { threshold: [0, 0.15] }
    )
    observer.observe(footer)
    return () => {
      observer.disconnect()
    }
  }, [isDesktopViewport, pathname, visible])

  // Synchronize hover and focus when the same toast survives a route change.
  const cardVisible = isDesktopViewport && visible && !collapsed && items.length > 0
  const activelyShown = cardVisible && !isFooterVisible

  useEffect(() => {
    const syncInteraction = () => {
      const card =
        activelyShown && !document.hidden ? containerRef.current : null
      setIsHovered(Boolean(card?.matches(':hover')))
      setIsFocused(Boolean(card?.contains(document.activeElement)))
    }
    syncInteraction()
    if (!activelyShown) return
    document.addEventListener('visibilitychange', syncInteraction)
    return () => document.removeEventListener('visibilitychange', syncInteraction)
  }, [activelyShown, pathname])

  // Catalog listing pages auto-collapse after 6s so first-row product
  // prices remain unobstructed; hovering or focusing pauses the countdown.
  useEffect(() => {
    if (!activelyShown || !isListingPath || paused) {
      return
    }

    const autoCollapseTimer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setCollapsed(true)
    }, DAILY_SHIPMENTS_LISTING_AUTO_COLLAPSE_MS)

    return () => {
      window.clearTimeout(autoCollapseTimer)
    }
  }, [activelyShown, isListingPath, paused])

  // Gentle auto-rotation; pauses on hover/focus, while collapsed, or when tab is hidden
  useEffect(() => {
    if (!cardVisible || paused || items.length <= 1) {
      return
    }

    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setCurrentIndex((prev) => (prev + 1) % items.length)
    }, DAILY_SHIPMENTS_TOAST_ROTATE_INTERVAL_MS)

    return () => {
      window.clearInterval(interval)
    }
  }, [cardVisible, paused, items.length])

  // Allow keyboard Escape to collapse the toast cleanly without interfering with open dialogs
  useEffect(() => {
    if (!activelyShown) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const focusInsideToast = Boolean(
        containerRef.current?.contains(document.activeElement)
      )
      if (!focusInsideToast && document.querySelector('dialog[open], [role="dialog"]')) {
        return
      }
      event.preventDefault()
      setCollapsed(true)
      writeDailyShipmentsCollapsed(getSafeBrowserStorage(), true)
      if (focusInsideToast) {
        requestAnimationFrame(() => {
          pillRef.current?.focus({ preventScroll: true })
        })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activelyShown])

  if (!isDesktopViewport || !visible || items.length === 0) {
    return null
  }

  const current = items[currentIndex % items.length] ?? items[0]
  if (!current) return null

  const month = formatShipmentMonth(current.timestampMs)
  const metaParts: string[] = []
  if (current.customerMasked) metaParts.push(current.customerMasked)
  if (month) metaParts.push(month)
  const metaText =
    metaParts.length > 0 ? `${metaParts.join(' · ')} →` : 'View studio footage →'

  const targetHref = `/timeline#${encodeURIComponent(current.anchorId)}`

  const handleMinimize = () => {
    setCollapsed(true)
    writeDailyShipmentsCollapsed(getSafeBrowserStorage(), true)
  }

  const handleExpand = () => {
    setCollapsed(false)
    writeDailyShipmentsCollapsed(getSafeBrowserStorage(), false)
  }

  return (
    <aside
      aria-label="Recent completed custom orders"
      aria-hidden={isFooterVisible ? 'true' : undefined}
      data-testid="daily-shipments-toast-root"
      data-footer-hidden={isFooterVisible ? 'true' : 'false'}
      data-listing-mode={isListingPath ? 'true' : 'false'}
      data-position-anchor="bottom-left"
      className={`hidden md:block absolute left-[var(--official-video-offset,0px)] bottom-[var(--official-video-bottom-offset,0px)] transition-[left,bottom,opacity,transform] duration-200 ease-out motion-reduce:transition-none ${
        isFooterVisible
          ? 'pointer-events-none opacity-0 translate-y-2'
          : 'pointer-events-auto opacity-100 translate-y-0'
      }`}
    >
      {collapsed ? (
        <button
          ref={pillRef}
          type="button"
          onClick={handleExpand}
          tabIndex={isFooterVisible ? -1 : undefined}
          data-testid="daily-shipments-toast-pill"
          aria-label="Show recent completed orders"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#E5E2DC] bg-white px-3 text-[11.5px] font-semibold text-[#111111] shadow-[0_4px_14px_rgba(17,17,17,0.08)] transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-[#111111] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] cursor-pointer"
        >
          <span
            aria-hidden="true"
            className="inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-[#16A34A]"
          />
          <span>{isListingPath ? 'Live' : 'Recent Orders'}</span>
        </button>
      ) : (
        <div
          ref={containerRef}
          data-testid="daily-shipments-toast-card"
          data-order-id={current.id}
          data-anchor-id={current.anchorId}
          data-paused={paused ? 'true' : 'false'}
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
          onFocusCapture={() => setIsFocused(true)}
          onBlurCapture={(event) => {
            const nextFocused = event.relatedTarget as Node | null
            if (
              !containerRef.current ||
              !nextFocused ||
              !containerRef.current.contains(nextFocused)
            ) {
              setIsFocused(false)
            }
          }}
          className="flex w-[228px] lg:w-[264px] max-w-[calc(100vw-48px)] items-start gap-2 rounded-[12px] border border-[#E5E2DC] bg-white p-2 shadow-[0_6px_20px_rgba(17,17,17,0.08)] transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-[#111111]"
        >
          <Link
            href={targetHref}
            onNavigate={event => {
              if (pathname !== '/timeline') return
              // Use native fragment navigation so the timeline receives a hashchange.
              event.preventDefault()
              window.location.hash = encodeURIComponent(current.anchorId)
            }}
            prefetch={false}
            tabIndex={isFooterVisible ? -1 : undefined}
            data-testid="daily-shipments-toast-link"
            className="flex min-w-0 flex-1 items-center gap-2 text-left no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] rounded-[8px]"
          >
            <div className="relative flex max-[384px]:hidden h-[44px] w-[44px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-[#E5E2DC] bg-[#111111]">
              {current.coverImageUrl ? (
                <SafeMediaImage
                  src={current.coverImageUrl}
                  alt={`Order #${current.id}`}
                  width={44}
                  height={44}
                  sizes="44px"
                  thumbnail="icon"
                  loading="lazy"
                  className="h-full w-full object-cover block"
                />
              ) : current.hasVideo ? (
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-white/25 bg-[#18181B] text-white">
                  <Play
                    className="h-3 w-3 fill-white translate-x-[1px]"
                    strokeWidth={1.75}
                  />
                </span>
              ) : (
                <svg
                  aria-hidden="true"
                  width="22"
                  height="22"
                  viewBox="0 0 84 84"
                  fill="none"
                >
                  <polygon
                    points="42,10 66,30 42,74 18,30"
                    stroke="#FFFFFF"
                    strokeWidth="3.5"
                  />
                </svg>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-[5px] text-[9.5px] font-bold uppercase tracking-[0.08em] text-[#166534]">
                <span
                  aria-hidden="true"
                  className="inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-[#16A34A]"
                />
                <span className="truncate">
                  {shipmentLabel(current, Date.now())}
                </span>
              </div>

              <div
                data-testid="daily-shipments-toast-order-id"
                className="mt-0.5 truncate text-[12px] font-bold leading-snug text-[#0B0B0B] tabular-nums"
              >
                Order #{current.id}
              </div>

              <div
                data-testid="daily-shipments-toast-meta"
                className="truncate text-[11px] leading-snug text-[#666666]"
              >
                {metaText}
              </div>
            </div>
          </Link>

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              handleMinimize()
            }}
            tabIndex={isFooterVisible ? -1 : undefined}
            title="Minimize recent orders"
            aria-label="Minimize recent orders"
            data-testid="daily-shipments-toast-close"
            className="inline-flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#404040] transition-colors hover:border-[#111111] hover:bg-[#111111] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2.25} />
          </button>
        </div>
      )}
    </aside>
  )
}
