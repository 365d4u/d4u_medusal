'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { usePathname } from 'next/navigation'
import { fetchAccountSession, getAccountAuthEpoch } from '@/lib/account-api'
import {
  enforceCrispPaymentDocumentBoundary,
  getCrispServerUiSnapshot,
  getCrispUiSnapshot,
  handleCrispExternalSessionInvalidation,
  handleCrispSessionProbeFailure,
  hideCrispForExcludedRoute,
  injectCrispScript,
  installCrispPaymentNavigationGuard,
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
 * - Enforces a full-document payment privacy boundary for all bearer-token payment
 *   routes (`/pay`, `/pay/*`, `/payit/*`) and checkout gateway callback/return routes
 *   (`/checkout/callback`, `/checkout/return`) via click, `history.pushState`/`replaceState`,
 *   and `popstate` guards so an in-flight or active `l.js` NEVER runs in a token document.
 * - Always subscribes to `subscribeSessionChanges` across every route, synchronously
 *   invalidating and aborting any in-flight session GET probe on local or cross-tab
 *   auth changes (checked against both monotonic `accountAuthEpoch` and `sessionProbeSeqRef`)
 *   while keeping network session probes strictly disabled on payment routes.
 */
export function CrispChatProvider() {
  const pathname = usePathname()
  const websiteId = resolveCrispWebsiteId()
  const sessionProbeSeqRef = useRef(0)
  const activeProbeControllerRef = useRef<AbortController | null>(null)
  const initialSessionSyncedRef = useRef(false)
  const [sessionSignalSeq, setSessionSignalSeq] = useState(0)

  // Effect 0: Full-document payment navigation isolation guard (click, history API, popstate)
  useEffect(() => {
    if (!websiteId) return
    return installCrispPaymentNavigationGuard()
  }, [websiteId])

  // Effect 1: Route-scoped Crisp script bootstrap / excluded payment boundary enforcement
  useEffect(() => {
    if (!websiteId) return

    const effectivePath =
      typeof window !== 'undefined' && window.location.pathname
        ? window.location.pathname
        : pathname

    if (isCrispExcludedRoute(effectivePath) || isCrispExcludedRoute(pathname)) {
      if (enforceCrispPaymentDocumentBoundary(effectivePath || pathname)) {
        return
      }
      hideCrispForExcludedRoute()
      return
    }

    injectCrispScript(websiteId)
  }, [websiteId, pathname])

  // Effect 2: ALWAYS-ON local + cross-tab session change listener across EVERY route
  useEffect(() => {
    if (!websiteId) return

    return subscribeSessionChanges(() => {
      // Unconditionally invalidate and abort ANY in-flight session GET probe on every
      // auth change (local logout/login/switch OR cross-tab) so a delayed pre-logout
      // GET can never re-bind a previous customer or restore fingerprints.
      sessionProbeSeqRef.current += 1
      activeProbeControllerRef.current?.abort()
      activeProbeControllerRef.current = null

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
    activeProbeControllerRef.current = controller
    const startEpoch = getAccountAuthEpoch()
    const seq = ++sessionProbeSeqRef.current

    const isStale = () =>
      cancelled ||
      seq !== sessionProbeSeqRef.current ||
      getAccountAuthEpoch() !== startEpoch

    void fetchAccountSession(
      undefined,
      controller ? { signal: controller.signal } : undefined
    )
      .then((session) => {
        if (isStale()) return
        if (activeProbeControllerRef.current === controller) {
          activeProbeControllerRef.current = null
        }
        initialSessionSyncedRef.current = true
        if (session.authenticated && session.customer) {
          syncCrispCustomerIdentity(session.customer)
        } else {
          syncCrispCustomerIdentity(null)
        }
      })
      .catch(() => {
        if (isStale()) return
        if (activeProbeControllerRef.current === controller) {
          activeProbeControllerRef.current = null
        }
        // Fail closed when a prior authenticated customer marker exists; preserve
        // anonymous chat for genuinely fresh never-signed-in guests.
        initialSessionSyncedRef.current = true
        handleCrispSessionProbeFailure()
      })

    return () => {
      cancelled = true
      if (activeProbeControllerRef.current === controller) {
        activeProbeControllerRef.current = null
      }
      controller?.abort()
    }
  }, [websiteId, pathname, sessionSignalSeq])

  return null
}
