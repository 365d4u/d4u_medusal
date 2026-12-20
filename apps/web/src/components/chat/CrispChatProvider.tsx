'use client'

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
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
  isCrispExcludedRoute,
  isInLocalCrispSessionNotification,
  parseCrispRuntimeConfig,
  setCrispRuntimeConfig,
  shouldProbeCustomerSessionForCrisp,
  subscribeCrispUiState,
  syncCrispCustomerIdentity,
  type CrispRuntimeConfig,
  type CrispUiSnapshot,
} from '@/lib/crisp'
import { subscribeSessionChanges } from '@/lib/store-api'

export interface CrispRuntimeContextValue {
  isEnabled: boolean
  websiteId: string | null
}

const DEFAULT_CRISP_CONTEXT: CrispRuntimeContextValue = Object.freeze({
  isEnabled: false,
  websiteId: null,
})

const CrispRuntimeContext = createContext<CrispRuntimeContextValue>(
  DEFAULT_CRISP_CONTEXT
)

export function useCrispUiState(): CrispUiSnapshot {
  return useSyncExternalStore(
    subscribeCrispUiState,
    () => getCrispUiSnapshot(),
    getCrispServerUiSnapshot
  )
}

export function useIsCrispEnabled(): boolean {
  const pathname = usePathname()
  const ctx = useContext(CrispRuntimeContext)
  if (!ctx.isEnabled) return false
  return !isCrispExcludedRoute(pathname)
}

/**
 * Global Crisp Live Chat controller (Scheme A — native floating bubble suppressed).
 *
 * - Default OFF during SSR and initial client hydration (even if `NEXT_PUBLIC_CRISP_WEBSITE_ID`
 *   was present at build time). Never injects `client.crisp.chat/l.js` or renders `Live Chat`
 *   entries until `GET /shop/api/runtime-config` (`cache: "no-store"`) strictly returns
 *   `{ crisp_enabled: true, crisp_website_id: "<valid-uuid>" }`.
 * - Strictly skips `/shop/api/runtime-config`, `l.js`, and `/account/api/auth/session` probes
 *   on all bearer-token payment routes (`/pay`, `/pay/*`, `/payit/*`) and checkout gateway
 *   callback/return routes (`/checkout/callback`, `/checkout/return`).
 * - Always installs the bidirectional full-document payment privacy boundary guard via click,
 *   `history.pushState`/`replaceState`, and `popstate` so payment URLs and Crisp-bearing
 *   documents never share browser history.
 */
export function CrispChatProvider({ children }: { children?: ReactNode }) {
  const pathname = usePathname()
  const pathnameRef = useRef(pathname)
  pathnameRef.current = pathname

  const [runtimeConfig, setRuntimeConfig] = useState<CrispRuntimeConfig>({
    enabled: false,
    websiteId: null,
  })
  const runtimeConfigFetchedRef = useRef(false)
  const sessionProbeSeqRef = useRef(0)
  const activeProbeControllerRef = useRef<AbortController | null>(null)
  const initialSessionSyncedRef = useRef(false)
  const [sessionSignalSeq, setSessionSignalSeq] = useState(0)

  const activeWebsiteId = runtimeConfig.enabled ? runtimeConfig.websiteId : null

  // Effect 0: Bidirectional full-document payment navigation isolation guard
  // Installed unconditionally so leaving /pay* or /payit* ALWAYS crosses a clean
  // document boundary even though payment routes never fetch /shop/api/runtime-config.
  useEffect(() => {
    return installCrispPaymentNavigationGuard()
  }, [])

  // Effect 1: Single-shot uncached runtime-config fetch on non-excluded routes only
  useEffect(() => {
    const effectivePath =
      typeof window !== 'undefined' && window.location.pathname
        ? window.location.pathname
        : pathname

    if (isCrispExcludedRoute(effectivePath) || isCrispExcludedRoute(pathname)) {
      return
    }
    if (runtimeConfigFetchedRef.current) {
      return
    }

    let cancelled = false
    let settled = false
    runtimeConfigFetchedRef.current = true
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null

    void fetch('/shop/api/runtime-config', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    })
      .then(async (res) => {
        if (!res.ok) return { enabled: false, websiteId: null }
        const json: unknown = await res.json().catch(() => null)
        return parseCrispRuntimeConfig(json)
      })
      .catch(() => ({ enabled: false, websiteId: null }))
      .then((parsed) => {
        settled = true
        if (cancelled) return
        const latestPath =
          typeof window !== 'undefined' && window.location.pathname
            ? window.location.pathname
            : pathnameRef.current
        if (
          isCrispExcludedRoute(latestPath) ||
          isCrispExcludedRoute(pathnameRef.current)
        ) {
          setCrispRuntimeConfig({ enabled: false, websiteId: null })
          setRuntimeConfig({ enabled: false, websiteId: null })
          return
        }
        const normalized = setCrispRuntimeConfig(parsed)
        setRuntimeConfig(normalized)
      })

    return () => {
      cancelled = true
      controller?.abort()
      if (!settled) {
        runtimeConfigFetchedRef.current = false
      }
    }
  }, [pathname])

  // Effect 2: Route-scoped Crisp script bootstrap / excluded payment boundary enforcement
  useEffect(() => {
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

    if (!activeWebsiteId) return

    injectCrispScript(activeWebsiteId)
  }, [activeWebsiteId, pathname])

  // Effect 3: Local + cross-tab session change listener whenever Crisp is runtime-enabled
  useEffect(() => {
    if (!activeWebsiteId) return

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
  }, [activeWebsiteId])

  // Effect 4: Route-guarded session ownership probe & identity sync
  useEffect(() => {
    if (!activeWebsiteId) return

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
  }, [activeWebsiteId, pathname, sessionSignalSeq])

  const contextValue = useMemo<CrispRuntimeContextValue>(() => {
    const enabledForPath =
      Boolean(activeWebsiteId) && !isCrispExcludedRoute(pathname)
    return {
      isEnabled: enabledForPath,
      websiteId: enabledForPath ? activeWebsiteId : null,
    }
  }, [activeWebsiteId, pathname])

  return (
    <CrispRuntimeContext.Provider value={contextValue}>
      {children}
    </CrispRuntimeContext.Provider>
  )
}
