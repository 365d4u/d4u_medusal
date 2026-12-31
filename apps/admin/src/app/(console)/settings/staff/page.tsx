'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerStaffAccessUnauthorizedHandler } from '@/lib/staff-access-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { StaffAccessPanel } from '@/components/settings/staff-access-panel'

export default function StaffSettingsPage() {
  const { t } = useAdminI18n()
  const { permissions, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    registerStaffAccessUnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerStaffAccessUnauthorizedHandler(null)
  }, [refreshSession])

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <Skeleton className="h-[460px] w-full rounded-xl" />
          <Skeleton className="h-[460px] w-full rounded-xl" />
        </div>
      </div>
    )
  }

  if (!permissions.isSuperAdmin) {
    return (
      <Card
        className="mx-auto max-w-xl border-border bg-card"
        data-testid="staff-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('仅超级管理员可访问员工与权限管理', 'Super Administrator Required')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '您当前不是超级管理员，无法查看或修改角色授权与员工权限配置。',
              'Only super administrators can view or modify roles and staff access permissions.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：超级管理员', 'Required role: Super Administrator')}
        </CardContent>
      </Card>
    )
  }

  return <StaffAccessPanel isSuperAdmin={permissions.isSuperAdmin === true} />
}
