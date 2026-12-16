'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { adminApi, AdminApiError } from './api-client'
import type { StaffSession } from './admin-types'
import { resolveNavPermissions, type NavPermissions } from './permissions'

interface StaffSessionContextValue {
  session: StaffSession | null
  permissions: NavPermissions
  loading: boolean
  pendingAccess: boolean
  error: string | null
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

  const refreshSession = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await adminApi.getSession()
      setSession(data)
      setPendingAccess(Boolean(data.pending_access))
    } catch (err) {
      if (err instanceof AdminApiError) {
        if (err.status === 401) {
          setSession(null)
          router.replace('/login')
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
  }, [router])

  React.useEffect(() => {
    void refreshSession()
  }, [refreshSession])

  const logout = React.useCallback(async () => {
    try {
      await adminApi.logout()
    } catch {
      // Ignore network issues during logout
    }
    setSession(null)
    router.replace('/login')
  }, [router])

  const permissions = React.useMemo(
    () => resolveNavPermissions(session?.grant),
    [session?.grant]
  )

  return (
    <StaffSessionContext.Provider
      value={{
        session,
        permissions,
        loading,
        pendingAccess,
        error,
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
