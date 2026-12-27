'use client'

import { Suspense, useEffect, useRef } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import {
  enforcePrivacyNavigationBoundary,
  installPrivacyNavigationBoundaryGuard,
  processDocumentNavigation,
  setRuntimeTrackingConfig,
  type StoreTrackingPublicConfig,
} from '@/lib/tracking'

function normalizeRouteKey(pathname: string, search: string): string {
  const cleanPath = pathname || '/'
  const cleanSearch = new URLSearchParams(
    search.startsWith('?') ? search.slice(1) : search
  ).toString()
  return `${cleanPath}?${cleanSearch}`
}

function SearchParamsRouteObserver() {
  const pathname = usePathname() || '/'
  const searchParams = useSearchParams()
  const searchKey = searchParams?.toString() ?? ''
  const pendingPopStateTargetRef = useRef<string | null>(null)
  const lastCommittedRouteKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const uninstallGuard = installPrivacyNavigationBoundaryGuard?.()
    const onPopState = () => {
      try {
        const nextPath = window.location.pathname || '/'
        const nextSearch = window.location.search || ''
        if (enforcePrivacyNavigationBoundary?.(nextPath, nextSearch)) {
          return
        }
        const targetKey = normalizeRouteKey(nextPath, nextSearch)
        // P2-4: Ignore hash-only popstate changes where pathname and search did not change,
        // so a subsequent normal campaign navigation is never misclassified as history traversal.
        if (targetKey === lastCommittedRouteKeyRef.current) {
          pendingPopStateTargetRef.current = null
          return
        }
        pendingPopStateTargetRef.current = targetKey
      } catch {
        pendingPopStateTargetRef.current = null
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
      uninstallGuard?.()
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const currentPath = window.location.pathname || pathname || '/'
      const rawSearch = searchKey ? `?${searchKey}` : window.location.search || ''
      if (enforcePrivacyNavigationBoundary?.(currentPath, rawSearch)) {
        return
      }
      const committedKey = normalizeRouteKey(currentPath, rawSearch)
      const isHistoryTraversal = pendingPopStateTargetRef.current === committedKey
      pendingPopStateTargetRef.current = null
      lastCommittedRouteKeyRef.current = committedKey

      processDocumentNavigation?.({
        pathname: currentPath,
        search: rawSearch,
        referrer: typeof document !== 'undefined' ? document.referrer : '',
        origin: window.location.origin,
        isHistoryTraversal,
      })
    } catch {
      // Never allow telemetry errors to bubble to page ErrorBoundary (P1-06).
    }
  }, [pathname, searchKey])

  return null
}

/**
 * Global first-party attribution & page_view observer.
 * - Subscribes to committed `usePathname()` + `useSearchParams()` inside an isolated
 *   `<Suspense fallback={null}>` leaf so same-path query updates (programmatic or link)
 *   are reliably observed without monkey-patching `window.history` or polling (P1-1).
 * - Preserves `popstate` history-traversal flag so Back/Forward never overwrites `last_touch`.
 * - Strictly isolates all cookie/browser errors inside `try/catch` (P1-06).
 */
export interface TrackingProviderProps {
  trackingConfig?: StoreTrackingPublicConfig | null
}

export function TrackingProvider({ trackingConfig }: TrackingProviderProps = {}) {
  const appliedRef = useRef<StoreTrackingPublicConfig | null | undefined>(undefined)
  if (trackingConfig !== undefined && appliedRef.current !== trackingConfig) {
    setRuntimeTrackingConfig(trackingConfig)
    appliedRef.current = trackingConfig
  }

  useEffect(() => {
    if (trackingConfig !== undefined) {
      setRuntimeTrackingConfig(trackingConfig)
    }
  }, [trackingConfig])

  return (
    <Suspense fallback={null}>
      <SearchParamsRouteObserver />
    </Suspense>
  )
}
