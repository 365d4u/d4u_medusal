'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Play, X } from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  DAILY_SHIPMENTS_API_PATH,
  DAILY_SHIPMENTS_CACHE_TTL_MS,
  DAILY_SHIPMENTS_NEGATIVE_CACHE_TTL_MS,
  DAILY_SHIPMENTS_TOAST_ENTRANCE_DELAY_MS,
  DAILY_SHIPMENTS_TOAST_ROTATE_INTERVAL_MS,
  formatShipmentRelativeTime,
  getSafeBrowserStorage,
  isDailyShipmentsToastLiftedPath,
  isDailyShipmentsToastSilentPath,
  readDailyShipmentsCollapsed,
  writeDailyShipmentsCollapsed,
  type DailyShipmentItem,
} from '@/lib/daily-shipments-shared'

interface ClientShipments {
  items: DailyShipmentItem[]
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
    let items: DailyShipmentItem[] = []
    try {
      const response = await fetch(DAILY_SHIPMENTS_API_PATH, {
        method: 'GET',
        credentials: 'omit',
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

/**
 * Global storefront floating recent-shipments toast.
 * - Strictly silent (no DOM render & zero network calls) on `/pay*`, `/payit*`,
 *   `/checkout*`, `/cart*`, `/account*`, and `/timeline*`.
 * - Solid 365D4U surface (zero glassmorphism), bottom-left placement, hover/focus pause,
 *   built-in minimize to compact pill with 3-hour localStorage memory, and precise
 *   `/timeline#<anchorId>` deep-linking.
 */
export function DailyShipmentsToast() {
  const pathname = usePathname()
  const isSilent = isDailyShipmentsToastSilentPath(pathname)
  const isLifted = isDailyShipmentsToastLiftedPath(pathname)

  const [items, setItems] = useState<DailyShipmentItem[]>([])
  const [visible, setVisible] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [isHovered, setIsHovered] = useState(false)
  const [isFocused, setIsFocused] = useState(false)
  const paused = isHovered || isFocused
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  const containerRef = useRef<HTMLDivElement | null>(null)

  // Fetch data and schedule gentle entrance ONLY on allowed public storefront routes
  useEffect(() => {
    if (isSilent) {
      setVisible(false)
      setItems([])
      return
    }

    let cancelled = false

    const storage = getSafeBrowserStorage()
    if (storage) setCollapsed(readDailyShipmentsCollapsed(storage))

    let refreshTimer: number
    const refresh = async () => {
      const loaded = await loadClientDailyShipments()
      if (cancelled) return
      setItems(loaded.items)
      setNowMs(Date.now())
      refreshTimer = window.setTimeout(refresh, Math.max(0, loaded.expiresAt - Date.now()))
    }
    void refresh()

    const entranceTimer = window.setTimeout(() => {
      if (!cancelled) {
        setVisible(true)
        setNowMs(Date.now())
      }
    }, DAILY_SHIPMENTS_TOAST_ENTRANCE_DELAY_MS)

    return () => {
      cancelled = true
      window.clearTimeout(entranceTimer)
      window.clearTimeout(refreshTimer)
    }
  }, [isSilent])

  // Removing the card during navigation doesn't dispatch mouseleave or blur.
  const cardVisible = !isSilent && visible && !collapsed && items.length > 0
  useEffect(() => {
    const syncInteraction = () => {
      const card = cardVisible && !document.hidden ? containerRef.current : null
      setIsHovered(Boolean(card?.matches(':hover')))
      setIsFocused(Boolean(card?.contains(document.activeElement)))
    }
    syncInteraction()
    if (!cardVisible) return
    document.addEventListener('visibilitychange', syncInteraction)
    return () => document.removeEventListener('visibilitychange', syncInteraction)
  }, [cardVisible])

  // Gentle auto-rotation; pauses on hover/focus, while collapsed, or when tab is hidden
  useEffect(() => {
    if (!cardVisible || paused || items.length <= 1) {
      return
    }

    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setCurrentIndex((prev) => (prev + 1) % items.length)
      setNowMs(Date.now())
    }, DAILY_SHIPMENTS_TOAST_ROTATE_INTERVAL_MS)

    return () => {
      window.clearInterval(interval)
    }
  }, [cardVisible, paused, items.length])

  if (isSilent || !visible || items.length === 0) {
    return null
  }

  const current = items[currentIndex % items.length] ?? items[0]
  if (!current) return null

  const relativeTime = formatShipmentRelativeTime(current.timestampMs, {
    nowMs,
  })
  const metaParts: string[] = []
  if (current.customerMasked) metaParts.push(current.customerMasked)
  if (relativeTime) metaParts.push(relativeTime)
  const metaText =
    metaParts.length > 0 ? `${metaParts.join(' · ')} →` : 'View studio footage →'

  const targetHref = `/timeline#${encodeURIComponent(current.anchorId)}`
  const positionClass = isLifted
    ? 'bottom-[calc(88px+env(safe-area-inset-bottom,0px))] lg:bottom-[88px]'
    : 'bottom-[max(0.75rem,env(safe-area-inset-bottom))] sm:bottom-4'

  const handleMinimize = () => {
    setCollapsed(true)
    writeDailyShipmentsCollapsed(getSafeBrowserStorage(), true)
  }

  const handleExpand = () => {
    setCollapsed(false)
    setNowMs(Date.now())
    writeDailyShipmentsCollapsed(getSafeBrowserStorage(), false)
  }

  return (
    <aside
      aria-label="Recent completed custom orders"
      data-testid="daily-shipments-toast-root"
      data-lifted={isLifted ? 'true' : 'false'}
      className={`fixed left-3 sm:left-4 z-[35] ${positionClass}`}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={handleExpand}
          data-testid="daily-shipments-toast-pill"
          aria-label="Show recent completed orders"
          className="inline-flex items-center gap-1.5 rounded-full border border-[#111111] bg-[#111111] px-3 py-[7px] text-[11.5px] font-semibold text-white shadow-[0_6px_18px_rgba(17,17,17,0.16)] transition-transform duration-150 hover:-translate-y-0.5 cursor-pointer"
        >
          <span
            aria-hidden="true"
            className="inline-block h-[6px] w-[6px] rounded-full bg-[#16A34A]"
          />
          <span>Recent Orders</span>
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
          className="flex w-[264px] sm:w-[312px] max-w-[calc(100vw-24px)] items-center gap-2.5 rounded-[12px] border border-[#111111] bg-white p-[9px] sm:p-[10px] shadow-[0_6px_20px_rgba(0,0,0,0.08)] transition-transform duration-150 hover:-translate-y-0.5"
        >
          <Link
            href={targetHref}
            prefetch={false}
            data-testid="daily-shipments-toast-link"
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] rounded-[8px]"
          >
            <div className="relative flex h-[46px] w-[46px] sm:h-[52px] sm:w-[52px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-[#E5E2DC] bg-[#111111]">
              {current.coverImageUrl ? (
                <SafeMediaImage
                  src={current.coverImageUrl}
                  alt={`Order #${current.id}`}
                  loading="lazy"
                  className="h-full w-full object-cover block"
                />
              ) : current.hasVideo ? (
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/25 bg-[#18181B] text-white">
                  <Play
                    className="h-3.5 w-3.5 fill-white translate-x-[1px]"
                    strokeWidth={1.75}
                  />
                </span>
              ) : (
                <svg
                  aria-hidden="true"
                  width="24"
                  height="24"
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
                  {current.status === 'completed'
                    ? 'JUST COMPLETED'
                    : 'IN STUDIO QC'}
                </span>
              </div>

              <div
                data-testid="daily-shipments-toast-order-id"
                className="mt-0.5 truncate text-[12px] sm:text-[12.5px] font-bold leading-snug text-[#0B0B0B] tabular-nums"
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
            onClick={handleMinimize}
            title="Minimize for 3 hours"
            aria-label="Minimize recent orders"
            data-testid="daily-shipments-toast-close"
            className="inline-flex h-[22px] w-[22px] shrink-0 self-start items-center justify-center rounded-full bg-[#F3F2EE] text-[#444444] transition-colors hover:bg-[#111111] hover:text-white cursor-pointer"
          >
            <X className="h-3 w-3" strokeWidth={2.25} />
          </button>
        </div>
      )}
    </aside>
  )
}
