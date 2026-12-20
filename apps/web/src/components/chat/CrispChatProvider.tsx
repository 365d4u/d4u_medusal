'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { usePathname } from 'next/navigation'
import { fetchAccountSession } from '@/lib/account-api'
import {
  getCrispServerUiSnapshot,
  getCrispUiSnapshot,
  hideCrispForExcludedRoute,
  injectCrispScript,
  isCrispEnabledForPath,
  isCrispExcludedRoute,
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
 * - Enabled on public storefront routes, `/checkout`, `/account/*`, and `/pay/[token]`.
 * - Explicitly skipped & hidden on payment return/callback routes (`/pay/callback`,
 *   `/pay/return`, `/payit/*`, `/checkout/callback`, `/checkout/return`).
 * - Syncs signed-in customer `user:email` and `user:nickname` (never on `/pay*`
 *   anonymous payment links) and isolates shared-device sessions on logout or
 *   account switch via `session:reset` + `chat:hide`.
 */
export function CrispChatProvider() {
  const pathname = usePathname()
  const websiteId = resolveCrispWebsiteId()
  const sessionProbeSeqRef = useRef(0)
  const initialSessionSyncedRef = useRef(false)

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

  useEffect(() => {
    if (!websiteId) return

    const effectivePath =
      typeof window !== 'undefined' && window.location.pathname
        ? window.location.pathname
        : pathname

    const canProbeHere =
      shouldProbeCustomerSessionForCrisp(effectivePath) &&
      shouldProbeCustomerSessionForCrisp(pathname)

    if (!canProbeHere) {
      return
    }

    let cancelled = false
    let activeController: AbortController | null = null

    const probeAndSync = () => {
      activeController?.abort()
      const controller =
        typeof AbortController !== 'undefined' ? new AbortController() : null
      activeController = controller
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
          // Never surface background session probe errors to customer UI.
        })
    }

    if (!initialSessionSyncedRef.current) {
      probeAndSync()
    }

    const unsubscribe = subscribeSessionChanges(() => {
      probeAndSync()
    })

    return () => {
      cancelled = true
      activeController?.abort()
      unsubscribe()
    }
  }, [websiteId, pathname])

  return null
}
