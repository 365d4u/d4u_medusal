'use client'

import * as React from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  adminApi,
  AdminApiError,
  registerTransitionDeniedHandler,
  registerUnauthorizedHandler,
} from './api-client'
import type { FlowTransitionCapabilities, StaffSession } from './admin-types'
import { resolveNavPermissions, type NavPermissions } from './permissions'
import {
  areTransitionCapabilitiesEqual,
  normalizeTransitionCapabilities,
} from './transition-capabilities'
import { isPaymentCardsWorkbenchEnabled } from './feature-flags'
import { getPublicMedusaAdminUrl, getPublicStorefrontUrl } from './bff/config'
import { buildLoginRedirectTarget, isSafeEndSessionUrl } from './bff/cookies'

interface StaffSessionContextValue {
  session: StaffSession | null
  permissions: NavPermissions
  transitionCapabilities: FlowTransitionCapabilities
  syncTransitionCapabilities: (raw: unknown) => void
  loading: boolean
  pendingAccess: boolean
  error: string | null
  publicMedusaAdminUrl: string | null
  publicStorefrontUrl: string | null
  paymentCardsWorkbenchEnabled: boolean
  refreshSession: () => Promise<void>
  logout: () => Promise<void>
  sidebarCounts: {
    allOrders?: number
    customOrders?: number
    openCards?: number
    anomalies?: number
  }
  setSidebarCounts: React.Dispatch<
    React.SetStateAction<{
      allOrders?: number
      customOrders?: number
      openCards?: number
      anomalies?: number
    }>
  >
}

const StaffSessionContext = React.createContext<StaffSessionContextValue | null>(null)

export function StaffSessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const [session, setSession] = React.useState<StaffSession | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [pendingAccess, setPendingAccess] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [sidebarCounts, setSidebarCounts] = React.useState<{
    allOrders?: number
    customOrders?: number
    openCards?: number
    anomalies?: number
  }>({})

  const pathnameRef = React.useRef(pathname)
  pathnameRef.current = pathname
  const routerRef = React.useRef(router)
  routerRef.current = router
  const sessionRef = React.useRef<StaffSession | null>(session)
  sessionRef.current = session
  const errorRef = React.useRef<string | null>(error)
  errorRef.current = error
  const reauthInFlightRef = React.useRef(false)
  const loggingOutRef = React.useRef(false)
  const sessionAbortRef = React.useRef<AbortController | null>(null)
  const lastBackgroundSyncAtRef = React.useRef(0)

  const syncTransitionCapabilities = React.useCallback((raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const normalized = normalizeTransitionCapabilities(raw)
    setSession(prev => {
      if (!prev) return prev
      const current = normalizeTransitionCapabilities(prev.transition_capabilities)
      if (areTransitionCapabilitiesEqual(current, normalized)) return prev
      const updated = { ...prev, transition_capabilities: normalized }
      sessionRef.current = updated
      return updated
    })
  }, [])

  const refreshSession = React.useCallback(async () => {
    if (loggingOutRef.current) return
    sessionAbortRef.current?.abort()
    const controller = new AbortController()
    sessionAbortRef.current = controller

    // Avoid flashing the full-page shell skeleton when revalidating an already-active session in the background.
    const hasActiveSession = sessionRef.current !== null && errorRef.current === null
    if (!hasActiveSession) {
      setLoading(true)
    }
    errorRef.current = null
    setError(null)
    try {
      const data = await adminApi.getSession(controller.signal)
      if (loggingOutRef.current || controller.signal.aborted) return
      if (!data.authenticated || data.pending_access || !data.grant?.enabled) {
        sessionRef.current = null
        setPendingAccess(true)
        setSession(null)
        return
      }
      const normalizedSession: StaffSession = {
        ...data,
        transition_capabilities: normalizeTransitionCapabilities(data.transition_capabilities),
      }
      sessionRef.current = normalizedSession
      setSession(normalizedSession)
      setPendingAccess(false)
    } catch (err) {
      if (loggingOutRef.current || controller.signal.aborted) return
      if (err instanceof AdminApiError) {
        if (err.status === 401) {
          sessionRef.current = null
          setSession(null)
          setSidebarCounts({})
          const rawPath =
            typeof window !== 'undefined' && window.location.pathname
              ? window.location.pathname
              : pathnameRef.current || '/'
          const rawSearch = typeof window !== 'undefined' ? window.location.search : ''
          routerRef.current.replace(buildLoginRedirectTarget(rawPath, rawSearch))
          return
        }
        if (err.status === 403 || err.code === 'ADMIN_ACCESS_PENDING') {
          sessionRef.current = null
          setPendingAccess(true)
          setSession(null)
          return
        }
        errorRef.current = err.message
        setError(err.message)
      } else {
        const message = err instanceof Error ? err.message : 'Failed to load staff session.'
        errorRef.current = message
        setError(message)
      }
    } finally {
      if (!loggingOutRef.current && sessionAbortRef.current === controller) {
        setLoading(false)
      }
    }
  }, [])

  // Global business 401 handler: clear stale data, verify session once, redirect to /login.
  // Ignored while logout is in progress so late business 401s never trigger a second /api/auth/session or /login?returnTo=... navigation.
  React.useEffect(() => {
    registerUnauthorizedHandler(() => {
      if (loggingOutRef.current || reauthInFlightRef.current) return
      reauthInFlightRef.current = true
      sessionRef.current = null
      setSession(null)
      setSidebarCounts({})
      void refreshSession().finally(() => {
        reauthInFlightRef.current = false
      })
    })
    return () => registerUnauthorizedHandler(null)
  }, [refreshSession])

  // Re-sync transition capabilities when a 403 transition guard fires (preserves session, throttled to prevent loops).
  React.useEffect(() => {
    registerTransitionDeniedHandler(() => {
      if (loggingOutRef.current || !sessionRef.current) return
      const now = Date.now()
      if (now - lastBackgroundSyncAtRef.current < 3000) return
      lastBackgroundSyncAtRef.current = now
      void refreshSession()
    })
    return () => registerTransitionDeniedHandler(null)
  }, [refreshSession])

  // Re-sync transition capabilities gently when window regains focus (throttled to avoid refresh loops).
  React.useEffect(() => {
    if (typeof window === 'undefined') return
    const handleFocus = () => {
      if (loggingOutRef.current || !sessionRef.current) return
      const now = Date.now()
      if (now - lastBackgroundSyncAtRef.current < 30_000) return
      lastBackgroundSyncAtRef.current = now
      void refreshSession()
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [refreshSession])

  React.useEffect(() => {
    void refreshSession()
    return () => {
      sessionAbortRef.current?.abort()
    }
  }, [refreshSession])

  const logout = React.useCallback(async () => {
    if (loggingOutRef.current) return
    loggingOutRef.current = true
    sessionAbortRef.current?.abort()
    sessionAbortRef.current = null
    sessionRef.current = null
    errorRef.current = null
    setLoading(true)
    setSession(null)
    setPendingAccess(false)
    setError(null)
    setSidebarCounts({})
    let endSessionUrl: string | null = null
    try {
      const res = await adminApi.logout()
      if (res?.end_session_url && isSafeEndSessionUrl(res.end_session_url)) {
        endSessionUrl = res.end_session_url
      }
    } catch {
      // Always clear local UI state
    }
    if (endSessionUrl) {
      window.location.assign(endSessionUrl)
      return
    }
    routerRef.current.replace('/login')
  }, [])

  const permissions = React.useMemo(
    () => resolveNavPermissions(session?.grant),
    [session?.grant]
  )

  const transitionCapabilities = React.useMemo(
    () => normalizeTransitionCapabilities(session?.transition_capabilities),
    [session?.transition_capabilities]
  )

  const publicMedusaAdminUrl =
    session?.public_config?.medusa_admin_url || getPublicMedusaAdminUrl()
  const publicStorefrontUrl =
    session?.public_config?.storefront_url || getPublicStorefrontUrl()
  const paymentCardsWorkbenchEnabled = isPaymentCardsWorkbenchEnabled(
    session?.public_config?.enable_payment_cards_workbench
  )

  const contextValue = React.useMemo<StaffSessionContextValue>(
    () => ({
      session,
      permissions,
      transitionCapabilities,
      syncTransitionCapabilities,
      loading,
      pendingAccess,
      error,
      publicMedusaAdminUrl,
      publicStorefrontUrl,
      paymentCardsWorkbenchEnabled,
      refreshSession,
      logout,
      sidebarCounts,
      setSidebarCounts,
    }),
    [
      session,
      permissions,
      transitionCapabilities,
      syncTransitionCapabilities,
      loading,
      pendingAccess,
      error,
      publicMedusaAdminUrl,
      publicStorefrontUrl,
      paymentCardsWorkbenchEnabled,
      refreshSession,
      logout,
      sidebarCounts,
    ]
  )

  return (
    <StaffSessionContext.Provider value={contextValue}>
      {children}
    </StaffSessionContext.Provider>
  )
}

export function useStaffSession() {
  const ctx = React.useContext(StaffSessionContext)
  if (!ctx) throw new Error('useStaffSession must be used inside StaffSessionProvider')
  return ctx
}
