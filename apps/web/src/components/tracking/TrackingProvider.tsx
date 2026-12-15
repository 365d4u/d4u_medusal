'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import {
  captureAttribution,
  syncAttributionToBackend,
  trackPageView,
} from '@/lib/tracking'

/**
 * Global first-party attribution & page_view observer.
 * Mirrors CartProvider's `usePathname()` + `window.location.search` pattern
 * (no RootLayout `<Suspense>` boundary, zero DOM nodes, zero hydration diff).
 */
export function TrackingProvider() {
  const pathname = usePathname() || '/'
  const lastPageViewPathRef = useRef<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return

    const captureCurrentLocation = () => {
      const currentPath = window.location.pathname || pathname || '/'
      const rawSearch = window.location.search || ''
      const captured = captureAttribution({
        pathname: currentPath,
        search: rawSearch,
        referrer: document.referrer,
        origin: window.location.origin,
      })

      // Sync session attribution on demand when landing with campaign/referrer signals
      // (never on private /pay routes and never spamming backend on bare direct navigations).
      if (!captured.isPrivateRoute && captured.hasCampaignSignal) {
        void syncAttributionToBackend?.({ snapshot: captured.snapshot })
      }

      // Fire page_view once per distinct pathname.
      if (lastPageViewPathRef.current !== currentPath) {
        lastPageViewPathRef.current = currentPath
        trackPageView?.({ pathname: currentPath })
      }
    }

    captureCurrentLocation()

    window.addEventListener('popstate', captureCurrentLocation)
    return () => {
      window.removeEventListener('popstate', captureCurrentLocation)
    }
  }, [pathname])

  return null
}
