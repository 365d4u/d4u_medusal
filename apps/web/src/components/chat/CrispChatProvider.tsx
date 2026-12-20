'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { usePathname } from 'next/navigation'
import { fetchAccountSession } from '@/lib/account-api'
import {
  getCrispServerUiSnapshot,
  getCrispUiSnapshot,
  handleCrispExternalSessionInvalidation,
  handleCrispSessionProbeFailure,
  hideCrispForExcludedRoute,
  injectCrispScript,
  isCrispEnabledForPath,
  isCrispExcludedRoute,
  isInLocalCrispSessionNotification,
  resolveCrispWebsiteId,
  shouldProbeCustomerSessionForCrisp,
  subscribeCrispUiState,
  syncCrispCustomerIdentity,
  type CrispUiSnapshot,
} from '@/lib/crisp'
import { subscribeSessionChanges } from '@/lib/store-api'

export function useCrispUiState(): CrispUiSnapshot {
  return useSyncExternalStore(
    subscribeCrispUiState,
    () => getCrispUiSnapshot(),
    getCrispServerUiSnapshot
  )
}

export function useIsCrispEnabled(): boolean {
  const pathname = usePathname()
  return isCrispEnabledForPath(pathname)
}

/**
 * Global Crisp Live Chat controller (Scheme A — native floating bubble suppressed).
 *
 * - Completely dormant when `NEXT_PUBLIC_CRISP_WEBSITE_ID` is empty or invalid
 *   (0 external requests to `client.crisp.chat`, 0 `/account/api/auth/session` probes).
 * - Enabled on public storefront routes, `/shop`, `/product/*`, `/cart`, `/checkout`,
 *   `/account/*`, `/contact`, and policy pages.
 * - Explicitly excluded & hidden on all bearer-token payment routes (`/pay`, `/pay/*`,
 *   `/payit`, `/payit/*`) and checkout gateway callback/return routes (`/checkout/callback`,
 *   `/checkout/return`) so bearer URLs are never observed by third-party SDK scripts.
 * - Always subscribes to cross-tab `subscribeSessionChanges` regardless of route so
 *   logging out or switching accounts in another tab immediately isolates any prior
 *   Crisp session and forces re-verification upon returning to an allowed route,
 *   while still keeping network session probes strictly disabled on payment routes.
 */
export function CrispChatProvider() {
  const pathname = usePathname()
  const websiteId = resolveCrispWebsiteId()
  const sessionProbeSeqRef = useRef(0)
  const initialSessionSyncedRef = useRef(false)
  const [sessionSignalSeq, setSessionSignalSeq] = useState(0)

  // Effect 1: Route-scoped Crisp script bootstrap / exclusion hiding
  useEffect(() => {
    if (!websiteId) return

    const effectivePath =
      typeof window !== 'undefined' && window.location.pathname
        ? window.location.pathname
        : pathname

    if (isCrispExcludedRoute(effectivePath) || isCrispExcludedRoute(pathname)) {
      hideCrispForExcludedRoute()
      return
    }

    injectCrispScript(websiteId)
  }, [websiteId, pathname])

  // Effect 2: ALWAYS-ON cross-tab / external session invalidation listener across EVERY route
  useEffect(() => {
    if (!websiteId) return

    return subscribeSessionChanges(() => {
      if (isInLocalCrispSessionNotification()) {
        // Authoritative same-tab auth mutation already synced Crisp synchronously.
        initialSessionSyncedRef.current = true
        return
      }
      // Cross-tab logout/account-switch or external session change: immediately isolate
      // any authenticated session in this tab without making network calls on /pay*,
      // and force re-verification on the current or next allowed route.
      handleCrispExternalSessionInvalidation()
      initialSessionSyncedRef.current = false
      setSessionSignalSeq((seq) => seq + 1)
    })
  }, [websiteId])

  // Effect 3: Route-guarded session ownership probe & identity sync
  useEffect(() => {
    if (!websiteId) return

    const effectivePath =
      typeof window !== 'undefined' && window.location.pathname
        ? window.location.pathname
        : pathname

    const canProbeHere =
      shouldProbeCustomerSessionForCrisp(effectivePath) &&
      shouldProbeCustomerSessionForCrisp(pathname)

    if (!canProbeHere || initialSessionSyncedRef.current) {
      return
    }

    let cancelled = false
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null
    const seq = ++sessionProbeSeqRef.current

    void fetchAccountSession(
      undefined,
      controller ? { signal: controller.signal } : undefined
    )
      .then((session) => {
        if (cancelled || seq !== sessionProbeSeqRef.current) return
        initialSessionSyncedRef.current = true
        if (session.authenticated && session.customer) {
          syncCrispCustomerIdentity(session.customer)
        } else {
          syncCrispCustomerIdentity(null)
        }
      })
      .catch(() => {
        if (cancelled || seq !== sessionProbeSeqRef.current) return
        // Fail closed when a prior authenticated customer marker exists; preserve
        // anonymous chat for genuinely fresh never-signed-in guests.
        initialSessionSyncedRef.current = true
        handleCrispSessionProbeFailure()
      })

    return () => {
      cancelled = true
      controller?.abort()
    }
  }, [websiteId, pathname, sessionSignalSeq])

  return null
}
