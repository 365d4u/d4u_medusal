'use client'

import { Suspense, useEffect, useRef } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import {
  canonicalizeRulePublicPath,
  enforcePrivacyNavigationBoundary,
  getRuntimeTrackingConfig,
  installPrivacyNavigationBoundaryGuard,
  mountTrackingRulesEngine,
  processDocumentNavigation,
  recordBehaviorNavigation,
  sanitizeStoreTrackingPublicConfig,
  setRuntimeTrackingConfig,
  startDomModuleViewObserver,
  subscribeRuntimeTrackingConfig,
  trackingRuleContext,
  type StoreTrackingPublicConfig,
  type TrackingRulesEngineHandle,
} from '@/lib/tracking'

function rulesConfigSignature(config: StoreTrackingPublicConfig | null | undefined): string {
  if (!config) return '0:[]'
  const ver = typeof config.rules_version === 'number' ? config.rules_version : 0
  const rules = Array.isArray(config.rules) ? config.rules : []
  try {
    return `${ver}:${JSON.stringify(rules)}`
  } catch {
    return `${ver}:[]`
  }
}

function isPublicRuleTrackingPath(pathname: string, search: string): boolean {
  if (typeof trackingRuleContext !== 'function') return false
  try {
    trackingRuleContext(`${pathname || '/'}${search || ''}`)
    return true
  } catch {
    return false
  }
}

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
  const lastRuleCanonicalPathRef = useRef<string | null>(null)
  const lastRuleRouteAtRef = useRef<number>(0)
  const pageFiredIdsRef = useRef<Set<string>>(new Set())
  const hasRefreshedConfigRef = useRef<boolean>(false)
  const activeEngineRef = useRef<TrackingRulesEngineHandle | null>(null)
  const activeRulesSigRef = useRef<string>('')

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

      recordBehaviorNavigation?.({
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

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const currentPath = window.location.pathname || pathname || '/'
      return startDomModuleViewObserver?.(currentPath)
    } catch {
      return undefined
    }
  }, [pathname])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof mountTrackingRulesEngine !== 'function') return
    try {
      const currentPath = window.location.pathname || pathname || '/'
      const rawSearch = searchKey ? `?${searchKey}` : window.location.search || ''

      // Never refresh tracking config or attach any rule listeners on restricted/sensitive routes.
      if (!isPublicRuleTrackingPath(currentPath, rawSearch)) {
        activeEngineRef.current?.destroy()
        activeEngineRef.current = null
        activeRulesSigRef.current = ''
        lastRuleCanonicalPathRef.current = null
        return
      }

      const canonical =
        typeof canonicalizeRulePublicPath === 'function'
          ? canonicalizeRulePublicPath(currentPath)
          : currentPath
      const nowMs = Date.now()
      const prevCanonical = lastRuleCanonicalPathRef.current
      let isRedirect = false
      if (prevCanonical && prevCanonical !== canonical) {
        pageFiredIdsRef.current = new Set()
        const userActivation = (
          navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }
        ).userActivation
        if (
          userActivation &&
          userActivation.hasBeenActive === false &&
          nowMs - lastRuleRouteAtRef.current < 500
        ) {
          isRedirect = true
        }
      }
      lastRuleCanonicalPathRef.current = canonical
      lastRuleRouteAtRef.current = nowMs

      const mountForConfig = (
        cfg: StoreTrackingPublicConfig | null | undefined,
        routeRedirect: boolean
      ) => {
        const sig = `${canonical}|${rawSearch}|${rulesConfigSignature(cfg)}`
        if (activeRulesSigRef.current === sig && activeEngineRef.current) return
        activeEngineRef.current?.destroy()
        activeRulesSigRef.current = sig
        activeEngineRef.current = mountTrackingRulesEngine({
          rules: cfg?.rules ?? [],
          url: `${window.location.origin}${currentPath}${rawSearch}`,
          origin: window.location.origin,
          isRedirect: routeRedirect,
          pageFiredIds: pageFiredIdsRef.current,
        })
      }

      mountForConfig(getRuntimeTrackingConfig?.(), isRedirect)

      const unsubscribe = subscribeRuntimeTrackingConfig?.((nextCfg) => {
        mountForConfig(nextCfg, false)
      })

      if (!hasRefreshedConfigRef.current && typeof fetch === 'function') {
        hasRefreshedConfigRef.current = true
        void fetch('/api/store/tracking/config', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        })
          .then(async (res) => {
            if (!res.ok) return null
            return (await res.json()) as StoreTrackingPublicConfig
          })
          .then((fresh) => {
            if (!fresh) return
            const sanitized = sanitizeStoreTrackingPublicConfig?.(fresh) ?? fresh
            const current = getRuntimeTrackingConfig?.()
            if (
              rulesConfigSignature(sanitized) !== rulesConfigSignature(current) ||
              sanitized.version !== current?.version
            ) {
              setRuntimeTrackingConfig?.(sanitized)
            }
          })
          .catch(() => {
            // Never block storefront UX when tracking config refresh fails.
          })
      }

      return () => {
        unsubscribe?.()
        activeEngineRef.current?.destroy()
        activeEngineRef.current = null
        activeRulesSigRef.current = ''
      }
    } catch {
      return undefined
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
