'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { StaffAccessPanel } from '@/components/settings/staff-access-panel'

export default function StaffSettingsPage() {
  const { t } = useAdminI18n()
  const { permissions, loading } = useStaffSession()

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <Skeleton className="h-72 w-full" />
      </div>
    )
  }

  if (!permissions.isSuperAdmin) {
    return (
      <Card className="mx-auto max-w-xl" data-testid="staff-forbidden-card">
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('仅超级管理员可访问员工与权限管理', 'Super Administrator Required')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '您当前不是超级管理员（super_admin），无法查看或修改 365D IAM 员工授权与角色矩阵。',
              'Only super administrators can view or modify 365D IAM staff bindings and permission grants.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限标识：super_admin', 'Required grant: super_admin')}
        </CardContent>
      </Card>
    )
  }

  return <StaffAccessPanel />
}
