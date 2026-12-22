'use client'

import { useEffect, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { House, MessageCircle, Package, User } from 'lucide-react'
import {
  MOBILE_TABBAR_ITEMS,
  getActiveMobileTabId,
  normalizeMobileTabPathname,
  resolveMobileBottomTabBarVisibility,
  type MobileTabId,
} from '@/lib/mobile-tabbar'

function TabIcon({
  id,
  active,
}: {
  id: MobileTabId
  active: boolean
}) {
  const strokeWidth = active ? 2.15 : 1.65
  const className = 'h-[19px] w-[19px] shrink-0'

  switch (id) {
    case 'home':
      return <House aria-hidden="true" className={className} strokeWidth={strokeWidth} />
    case 'orders':
      return <Package aria-hidden="true" className={className} strokeWidth={strokeWidth} />
    case 'messages':
      return (
        <MessageCircle
          aria-hidden="true"
          className={className}
          strokeWidth={strokeWidth}
        />
      )
    case 'me':
      return <User aria-hidden="true" className={className} strokeWidth={strokeWidth} />
  }
}

function isUnmodifiedPrimaryClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

/**
 * Mobile-only (< 768px) Floating Solid Pill Dock (Option B).
 * Strictly opaque solid monochrome + warm-stone surfaces with zero glassmorphism,
 * auto-hidden on PDP, checkout/payment, auth, and admin preview routes.
 */
export function MobileBottomTabBar() {
  const pathname = usePathname()
  const [mounted, setMounted] = useState(false)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)

  useEffect(() => {
    setMounted(true)
    const syncBrowserPath = () => {
      if (typeof window !== 'undefined') {
        setBrowserPathname(window.location.pathname)
      }
    }
    syncBrowserPath()
    window.addEventListener('popstate', syncBrowserPath)
    return () => {
      window.removeEventListener('popstate', syncBrowserPath)
    }
  }, [pathname])

  if (!mounted) return null

  const normalizedRouterPathname = normalizeMobileTabPathname(pathname)
  const effectivePathname =
    normalizedRouterPathname && normalizedRouterPathname !== '/_not-found'
      ? normalizedRouterPathname
      : browserPathname

  const visible = resolveMobileBottomTabBarVisibility(pathname, browserPathname)
  if (!visible) return null

  const activeTab = getActiveMobileTabId(effectivePathname)

  const handleTabClick = (
    tabId: MobileTabId,
    event: MouseEvent<HTMLAnchorElement>
  ) => {
    if (
      tabId === 'home' &&
      activeTab === 'home' &&
      isUnmodifiedPrimaryClick(event) &&
      typeof window !== 'undefined'
    ) {
      event.preventDefault()
      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      window.scrollTo({
        top: 0,
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      })
    }
  }

  return (
    <nav
      aria-label="Mobile navigation"
      data-testid="mobile-bottom-tabbar"
      className="md:hidden fixed inset-x-0 bottom-0 z-40 pointer-events-none px-3.5 pb-[max(10px,env(safe-area-inset-bottom,0px))]"
    >
      <div
        data-testid="mobile-bottom-tabbar-pill"
        className="pointer-events-auto mx-auto grid w-full max-w-[460px] grid-cols-4 gap-0.5 rounded-full border border-[#E5E2DC] bg-white p-1 shadow-[0_10px_28px_rgba(11,11,11,0.10)]"
      >
        {MOBILE_TABBAR_ITEMS.map((item) => {
          const isActive = activeTab === item.id
          return (
            <Link
              key={item.id}
              href={item.href}
              prefetch={item.prefetch}
              aria-current={isActive ? 'page' : undefined}
              data-testid={`mobile-tab-${item.id}`}
              data-active={isActive ? 'true' : 'false'}
              onClick={(event) => handleTabClick(item.id, event)}
              className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-full px-1 py-1.5 no-underline select-none transition-[background-color,color,transform] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] focus-visible:ring-offset-1 ${
                isActive
                  ? 'bg-[#F4F2EE] text-[#0B0B0B] font-semibold'
                  : 'bg-transparent text-[#7D7971] font-medium hover:text-[#0B0B0B]'
              }`}
            >
              <TabIcon id={item.id} active={isActive} />
              <span className="text-[10.5px] leading-none tracking-[0.01em] whitespace-nowrap">
                {item.label}
              </span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
