'use client'

import * as React from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { adminApi, AdminApiError, registerUnauthorizedHandler } from './api-client'
import { stripBasePath } from './base-path'
import type { StaffSession } from './admin-types'
import { resolveNavPermissions, type NavPermissions } from './permissions'
import { isPaymentCardsWorkbenchEnabled } from './feature-flags'
import { getPublicMedusaAdminUrl, getPublicStorefrontUrl } from './bff/config'
import { isSafeEndSessionUrl } from './bff/cookies'

interface StaffSessionContextValue {
  session: StaffSession | null
  permissions: NavPermissions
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
      sessionRef.current = data
      setSession(data)
      setPendingAccess(false)
    } catch (err) {
      if (loggingOutRef.current || controller.signal.aborted) return
      if (err instanceof AdminApiError) {
        if (err.status === 401) {
          sessionRef.current = null
          setSession(null)
          setSidebarCounts({})
          const normalizedPathname = stripBasePath(pathnameRef.current || '/')
          const target =
            normalizedPathname && normalizedPathname !== '/' && normalizedPathname !== '/login'
              ? `/login?returnTo=${encodeURIComponent(normalizedPathname)}`
              : '/login'
          routerRef.current.replace(target)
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
