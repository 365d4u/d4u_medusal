'use client'

import * as React from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { adminApi, AdminApiError, registerUnauthorizedHandler } from './api-client'
import type { StaffSession } from './admin-types'
import { resolveNavPermissions, type NavPermissions } from './permissions'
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

  const reauthInFlightRef = React.useRef(false)

  const refreshSession = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await adminApi.getSession()
      if (!data.authenticated || data.pending_access || !data.grant?.enabled) {
        setPendingAccess(true)
        setSession(null)
        return
      }
      setSession(data)
      setPendingAccess(false)
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) {
          setSession(null)
          setSidebarCounts({})
          const target =
            pathname && pathname !== '/' && pathname !== '/login'
              ? `/login?returnTo=${encodeURIComponent(pathname)}`
              : '/login'
          router.replace(target)
          return
        }
        if (err.status === 403 || err.code === 'ADMIN_ACCESS_PENDING') {
          setPendingAccess(true)
          setSession(null)
          return
        }
        setError(err.message)
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load staff session.')
      }
    } finally {
      setLoading(false)
    }
  }, [pathname, router])

  // Global business 401 handler: clear stale data, verify session once, redirect to /login
  React.useEffect(() => {
    registerUnauthorizedHandler(() => {
      if (reauthInFlightRef.current) return
      reauthInFlightRef.current = true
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
  }, [refreshSession])

  const logout = React.useCallback(async () => {
    setLoading(true)
    setSession(null)
    setPendingAccess(false)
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
    router.replace('/login')
  }, [router])

  const permissions = React.useMemo(
    () => resolveNavPermissions(session?.grant),
    [session?.grant]
  )

  const publicMedusaAdminUrl =
    session?.public_config?.medusa_admin_url || getPublicMedusaAdminUrl()
  const publicStorefrontUrl =
    session?.public_config?.storefront_url || getPublicStorefrontUrl()

  return (
    <StaffSessionContext.Provider
      value={{
        session,
        permissions,
        loading,
        pendingAccess,
        error,
        publicMedusaAdminUrl,
        publicStorefrontUrl,
        refreshSession,
        logout,
        sidebarCounts,
        setSidebarCounts,
      }}
    >
      {children}
    </StaffSessionContext.Provider>
  )
}

export function useStaffSession() {
  const ctx = React.useContext(StaffSessionContext)
  if (!ctx) throw new Error('useStaffSession must be used inside StaffSessionProvider')
  return ctx
}
