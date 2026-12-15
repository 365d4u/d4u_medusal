'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { processDocumentNavigation } from '@/lib/tracking'

interface NavigationApiLike {
  addEventListener(type: 'navigatesuccess', listener: () => void): void
  removeEventListener(type: 'navigatesuccess', listener: () => void): void
}

function runCurrentLocation(fallbackPathname: string, isHistoryTraversal: boolean): void {
  try {
    processDocumentNavigation?.({
      pathname: window.location.pathname || fallbackPathname || '/',
      search: window.location.search || '',
      referrer: typeof document !== 'undefined' ? document.referrer : '',
      origin: window.location.origin,
      isHistoryTraversal,
    })
  } catch {
    // Never allow telemetry errors to bubble to page ErrorBoundary (P1-06).
  }
}

/**
 * Global first-party attribution & page_view observer.
 * - Consumes `document.referrer` once per document lifecycle (P1-01).
 * - Observes `pathname` changes, same-path query-param SPA navigations (via the native
 *   Navigation API when available + anchor-click fallback), and `popstate` without
 *   monkey-patching `window.history` or introducing a RootLayout `<Suspense>` boundary.
 * - Strictly isolates all cookie/browser errors inside `try/catch` (P1-06).
 */
export function TrackingProvider() {
  const pathname = usePathname() || '/'

  useEffect(() => {
    if (typeof window === 'undefined') return
    runCurrentLocation(pathname, false)
  }, [pathname])

  useEffect(() => {
    if (typeof window === 'undefined') return

    let lastObservedSearch = window.location.search || ''
    const checkSearchChange = () => {
      try {
        const currentSearch = window.location.search || ''
        if (currentSearch !== lastObservedSearch) {
          lastObservedSearch = currentSearch
          runCurrentLocation(window.location.pathname || '/', false)
        }
      } catch {
        // Isolated.
      }
    }

    const onPopState = () => {
      lastObservedSearch = window.location.search || ''
      runCurrentLocation(window.location.pathname || '/', true)
    }

    const onNavigateSuccess = () => {
      checkSearchChange()
    }

    const navApi = (window as Window & { navigation?: NavigationApiLike }).navigation
    const hasNativeNavApi = Boolean(
      navApi &&
        typeof navApi.addEventListener === 'function' &&
        typeof navApi.removeEventListener === 'function'
    )

    window.addEventListener('popstate', onPopState)
    if (hasNativeNavApi) {
      navApi!.addEventListener('navigatesuccess', onNavigateSuccess)
    }

    // Fallback for browsers without Navigation API: observe same-path query link clicks.
    const timers: ReturnType<typeof setTimeout>[] = []
    const onDocumentClick = (event: MouseEvent) => {
      if (hasNativeNavApi) return
      const target = event.target
      if (typeof Element === 'undefined' || !(target instanceof Element)) return
      if (!target.closest('a[href]')) return
      const timer = setTimeout(checkSearchChange, 50)
      timers.push(timer)
    }
    if (!hasNativeNavApi) {
      document.addEventListener('click', onDocumentClick, { capture: true, passive: true })
    }

    return () => {
      window.removeEventListener('popstate', onPopState)
      if (hasNativeNavApi) {
        navApi!.removeEventListener('navigatesuccess', onNavigateSuccess)
      } else {
        document.removeEventListener('click', onDocumentClick, { capture: true })
      }
      for (const timer of timers) clearTimeout(timer)
    }
  }, [])

  return null
}
