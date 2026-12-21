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
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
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
  isCrispActiveInDocument,
  isCrispExcludedRoute,
  isInLocalCrispSessionNotification,
  revokeCrispRuntime,
  setCrispRuntimeConfig,
  shouldProbeCustomerSessionForCrisp,
  subscribeCrispUiState,
  syncCrispCustomerIdentity,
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
  const browserPath =
    typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : pathname
  return !isCrispExcludedRoute(pathname) && !isCrispExcludedRoute(browserPath)
}

/**
 * Global Crisp Live Chat controller (Scheme A — native floating bubble suppressed).
 *
 * - Consumes the unified `ContactChannelsProvider` state directly (ZERO duplicate
 *   network requests to `/shop/api/runtime-config`).
 * - Default OFF during SSR and initial client hydration. Never injects
 *   `client.crisp.chat/l.js` or renders `Live Chat` entries until the unified hub
 *   returns `{ crisp_enabled: true, crisp_website_id: "<valid-uuid>" }` on an
 *   eligible route.
 * - Strictly excludes `/pay*`, `/payit*`, `/checkout*`, `/account/checkout-resume*`,
 *   and `/tracking*` with bidirectional full-document navigation enforcement even
 *   while Crisp is OFF.
 * - On active-tab ON -> OFF revocation, website ID change, or 45s local ON expiry:
 *   synchronously denies further chat actions, aborts pending probes, clears UI/unread
 *   state, tears down Crisp, and triggers a single guarded full-document reload when
 *   the Crisp SDK was already requested in the document.
 */
export function CrispChatProvider({ children }: { children?: ReactNode }) {
  const pathname = usePathname()
  const channels = useContactChannels()

  const activeWebsiteId =
    channels.crispEnabled && channels.crispWebsiteId && !isCrispExcludedRoute(pathname)
      ? channels.crispWebsiteId
      : null

  const lastActiveWebsiteIdRef = useRef<string | null>(null)
  const sessionProbeSeqRef = useRef(0)
  const activeProbeControllerRef = useRef<AbortController | null>(null)
  const initialSessionSyncedRef = useRef(false)
  const [sessionSignalSeq, setSessionSignalSeq] = useState(0)

  // Effect 0: Bidirectional full-document isolation guard installed unconditionally
  // so crossing into or out of /pay*, /payit*, /checkout*, /account/checkout-resume*,
  // or /tracking* ALWAYS crosses a clean document boundary even when Crisp is OFF.
  useEffect(() => {
    return installCrispPaymentNavigationGuard()
  }, [])

  // Effect 1: Apply runtime Crisp state, inject SDK when ON, and enforce same-tab
  // revocation (teardown + single guarded reload if SDK was already requested) when
  // transitioning ON -> OFF or changing website ID.
  useEffect(() => {
    const effectivePath =
      typeof window !== 'undefined' && window.location.pathname
        ? window.location.pathname
        : pathname

    const cancelActiveProbe = () => {
      sessionProbeSeqRef.current += 1
      activeProbeControllerRef.current?.abort()
      activeProbeControllerRef.current = null
    }

    if (isCrispExcludedRoute(effectivePath) || isCrispExcludedRoute(pathname)) {
      cancelActiveProbe()
      lastActiveWebsiteIdRef.current = null
      initialSessionSyncedRef.current = false
      if (enforceCrispPaymentDocumentBoundary(effectivePath || pathname)) {
        return
      }
      hideCrispForExcludedRoute()
      return
    }

    const prevWebsiteId = lastActiveWebsiteIdRef.current

    if (!activeWebsiteId) {
      cancelActiveProbe()
      const hadActiveSdk = prevWebsiteId !== null || isCrispActiveInDocument()
      lastActiveWebsiteIdRef.current = null
      initialSessionSyncedRef.current = false
      if (hadActiveSdk) {
        revokeCrispRuntime({ reloadIfSdkLoaded: true })
      } else {
        setCrispRuntimeConfig({ enabled: false, websiteId: null })
      }
      return
    }

    if (prevWebsiteId !== null && prevWebsiteId !== activeWebsiteId) {
      cancelActiveProbe()
      lastActiveWebsiteIdRef.current = null
      initialSessionSyncedRef.current = false
      revokeCrispRuntime({ reloadIfSdkLoaded: true })
      return
    }

    lastActiveWebsiteIdRef.current = activeWebsiteId
    setCrispRuntimeConfig({ enabled: true, websiteId: activeWebsiteId })
    injectCrispScript(activeWebsiteId)
  }, [activeWebsiteId, pathname])

  // Effect 2: Local + cross-tab session change listener whenever Crisp is runtime-enabled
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
        initialSessionSyncedRef.current = true
        return
      }
      handleCrispExternalSessionInvalidation()
      initialSessionSyncedRef.current = false
      setSessionSignalSeq((seq) => seq + 1)
    })
  }, [activeWebsiteId])

  // Effect 3: Route-guarded session ownership probe & identity sync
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
