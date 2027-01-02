import { useEffect, useRef, useState } from 'react'
import { Play, X } from 'lucide-react'
import { canQuerySameOriginStorefrontApi } from './contact-channels'

interface ToastShipment {
  id: string
  anchorId: string
  timestampMs: number
  status: 'completed' | 'processing'
  customerMasked: string | null
  coverImageUrl: string | null
  hasVideo: boolean
}

const DAILY_SHIPMENTS_API_PATH = '/shop/api/daily-shipments'
const COLLAPSED_UNTIL_KEY = 'd4u_daily_shipments_collapsed_until'
const COLLAPSE_TTL_MS = 3 * 60 * 60 * 1000
const ENTRANCE_DELAY_MS = 2500
const ROTATE_INTERVAL_MS = 9000
const DAY_MS = 24 * 60 * 60 * 1000

function recentShipments(items: readonly ToastShipment[], now: number): ToastShipment[] {
  return items.filter(
    (item) =>
      item.timestampMs > 0 &&
      item.timestampMs <= now &&
      now - item.timestampMs < 30 * DAY_MS,
  )
}

function shipmentLabel(item: ToastShipment, now: number): string {
  if (item.status !== 'completed') return 'IN STUDIO QC'
  return now >= item.timestampMs && now - item.timestampMs < DAY_MS
    ? 'JUST COMPLETED'
    : 'RECENTLY COMPLETED'
}

function formatShipmentMonth(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  try {
    return new Intl.DateTimeFormat('en-US', { month: 'long' }).format(timestampMs)
  } catch {
    return ''
  }
}

export default function DailyShipmentsToastIsland() {
  const [isDesktop, setIsDesktop] = useState(false)
  const [items, setItems] = useState<ToastShipment[]>([])
  const [visible, setVisible] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [isFooterVisible, setIsFooterVisible] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(min-width: 768px)')
    const sync = () => setIsDesktop(mql.matches)
    sync()
    mql.addEventListener('change', sync)
    return () => mql.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COLLAPSED_UNTIL_KEY)
      if (raw && Number(raw) > Date.now()) {
        setCollapsed(true)
      }
    } catch {
      // Ignore restricted storage
    }
  }, [])

  useEffect(() => {
    if (!isDesktop || !canQuerySameOriginStorefrontApi()) {
      setVisible(false)
      return
    }
    let cancelled = false
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId = window.setTimeout(() => controller?.abort(), 4000)

    void fetch(DAILY_SHIPMENTS_API_PATH, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    })
      .then(async (res) => {
        if (!res.ok) return []
        const data = (await res.json().catch(() => null)) as { items?: ToastShipment[] } | null
        return Array.isArray(data?.items) ? data.items : []
      })
      .then((loaded) => {
        if (!cancelled) {
          setItems(recentShipments(loaded, Date.now()))
        }
      })
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(timeoutId)
      })

    const entranceTimer = window.setTimeout(() => {
      if (!cancelled) setVisible(true)
    }, ENTRANCE_DELAY_MS)

    return () => {
      cancelled = true
      controller?.abort()
      window.clearTimeout(timeoutId)
      window.clearTimeout(entranceTimer)
    }
  }, [isDesktop])

  useEffect(() => {
    if (!isDesktop || typeof document === 'undefined' || typeof IntersectionObserver === 'undefined') {
      return
    }
    const footer = document.querySelector('footer[role="contentinfo"]') ?? document.querySelector('footer')
    if (!footer) return
    const observer = new IntersectionObserver(
      (entries) => {
        const intersecting = entries.some((entry) => {
          if (!entry.isIntersecting || entry.intersectionRatio < 0.15) return false
          return entry.boundingClientRect.top + window.scrollY >= window.innerHeight
        })
        setIsFooterVisible(intersecting)
      },
      { threshold: [0, 0.15] },
    )
    observer.observe(footer)
    return () => observer.disconnect()
  }, [isDesktop, visible])

  useEffect(() => {
    if (!isDesktop || !visible || collapsed || paused || items.length <= 1) return
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        setCurrentIndex((prev) => (prev + 1) % items.length)
      }
    }, ROTATE_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [isDesktop, visible, collapsed, paused, items.length])

  if (!isDesktop || !visible || items.length === 0) return null

  const current = items[currentIndex % items.length] ?? items[0]
  if (!current) return null

  const month = formatShipmentMonth(current.timestampMs)
  const metaParts: string[] = []
  if (current.customerMasked) metaParts.push(current.customerMasked)
  if (month) metaParts.push(month)
  const metaText = metaParts.length > 0 ? `${metaParts.join(' · ')} →` : 'View studio footage →'
  const targetHref = `/timeline#${encodeURIComponent(current.anchorId)}`

  const setCollapsedPreference = (next: boolean) => {
    setCollapsed(next)
    try {
      if (next) window.localStorage.setItem(COLLAPSED_UNTIL_KEY, String(Date.now() + COLLAPSE_TTL_MS))
      else window.localStorage.removeItem(COLLAPSED_UNTIL_KEY)
    } catch {
      // Ignore storage errors
    }
  }

  return (
    <aside
      aria-label="Recent completed custom orders"
      aria-hidden={isFooterVisible ? 'true' : undefined}
      data-testid="daily-shipments-toast-root"
      className={`hidden md:block fixed left-6 bottom-6 z-[36] transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none ${
        isFooterVisible
          ? 'pointer-events-none opacity-0 translate-y-2'
          : 'pointer-events-auto opacity-100 translate-y-0'
      }`}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsedPreference(false)}
          aria-label="Show recent completed orders"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#E5E2DC] bg-white px-3 text-[11.5px] font-semibold text-[#111111] shadow-[0_4px_14px_rgba(17,17,17,0.08)] transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-[#111111] cursor-pointer"
        >
          <span aria-hidden="true" className="inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-[#16A34A]" />
          <span>Recent Orders</span>
        </button>
      ) : (
        <div
          ref={containerRef}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          className="flex w-[228px] lg:w-[264px] max-w-[calc(100vw-48px)] items-start gap-2 rounded-[12px] border border-[#E5E2DC] bg-white p-2 shadow-[0_6px_20px_rgba(17,17,17,0.08)] transition-[transform,border-color] duration-150 hover:-translate-y-0.5 hover:border-[#111111]"
        >
          <a
            href={targetHref}
            className="flex min-w-0 flex-1 items-center gap-2 text-left no-underline rounded-[8px]"
          >
            <div className="relative flex h-[44px] w-[44px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-[#E5E2DC] bg-[#111111]">
              {current.coverImageUrl ? (
                <img
                  src={current.coverImageUrl}
                  alt={`Order #${current.id}`}
                  width={44}
                  height={44}
                  loading="lazy"
                  className="h-full w-full object-cover block"
                />
              ) : current.hasVideo ? (
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-white/25 bg-[#18181B] text-white">
                  <Play className="h-3 w-3 fill-white translate-x-[1px]" strokeWidth={1.75} />
                </span>
              ) : (
                <span className="text-[10px] font-bold text-white">365</span>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-[5px] text-[9.5px] font-bold uppercase tracking-[0.08em] text-[#166534]">
                <span aria-hidden="true" className="inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-[#16A34A]" />
                <span className="truncate">{shipmentLabel(current, Date.now())}</span>
              </div>
              <div className="mt-0.5 truncate text-[12px] font-bold leading-snug text-[#0B0B0B] tabular-nums">
                Order #{current.id}
              </div>
              <div className="truncate text-[11px] leading-snug text-[#666666]">{metaText}</div>
            </div>
          </a>

          <button
            type="button"
            onClick={() => setCollapsedPreference(true)}
            title="Minimize recent orders"
            aria-label="Minimize recent orders"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#404040] transition-colors hover:border-[#111111] hover:bg-[#111111] hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2.25} />
          </button>
        </div>
      )}
    </aside>
  )
}
