'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { TrackingWorkbench } from '@/components/tracking/tracking-workbench'

export default function TrackingAnalyticsPage() {
  const { t } = useAdminI18n()
  const { session, permissions, loading, refreshSession } = useStaffSession()
  const unauthorizedInFlightRef = React.useRef(false)

  React.useEffect(() => {
    registerPhase3UnauthorizedHandler(() => {
      if (unauthorizedInFlightRef.current) return
      unauthorizedInFlightRef.current = true
      void refreshSession().finally(() => {
        unauthorizedInFlightRef.current = false
      })
    })
    return () => registerPhase3UnauthorizedHandler(null)
  }, [refreshSession])

  if (loading && !session) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
        <Skeleton className="h-72 w-full" />
      </div>
    )
  }

  if (!permissions.canAccessAnalytics) {
    return (
      <Card className="mx-auto max-w-xl" data-testid="tracking-forbidden-card">
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问流量与归因监控', 'Access Denied: Traffic & Attribution')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「流量与归因」页面权限，请联系超级管理员在「员工与权限」中开通。',
              'Your account does not have Traffic & Attribution page access. Ask a super administrator to grant access in Staff & Permissions.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：流量与归因 或 超级管理员', 'Required access: Traffic & Attribution or Super Administrator')}
        </CardContent>
      </Card>
    )
  }

  return <TrackingWorkbench />
}
