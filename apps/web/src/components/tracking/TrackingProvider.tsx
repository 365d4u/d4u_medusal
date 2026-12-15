'use client'

import { Suspense, useEffect, useRef } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { processDocumentNavigation } from '@/lib/tracking'

function SearchParamsRouteObserver() {
  const pathname = usePathname() || '/'
  const searchParams = useSearchParams()
  const searchKey = searchParams?.toString() ?? ''
  const pendingPopStateRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onPopState = () => {
      pendingPopStateRef.current = true
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const isHistoryTraversal = pendingPopStateRef.current
    pendingPopStateRef.current = false

    try {
      const currentPath = window.location.pathname || pathname || '/'
      const rawSearch = searchKey ? `?${searchKey}` : window.location.search || ''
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
export function TrackingProvider() {
  return (
    <Suspense fallback={null}>
      <SearchParamsRouteObserver />
    </Suspense>
  )
}
