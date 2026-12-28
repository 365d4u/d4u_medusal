'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerCommsUnauthorizedHandler } from '@/lib/comms-api'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { canReadComms } from '@/lib/permissions'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { CommsCenterWorkbench } from '@/components/settings/comms/comms-center-workbench'

export default function CommsCenterPage() {
  const { t } = useAdminI18n()
  const { session, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    const onUnauthorized = () => {
      void refreshSession()
    }
    registerCommsUnauthorizedHandler(onUnauthorized)
    registerPhase3UnauthorizedHandler(onUnauthorized)
    return () => {
      registerCommsUnauthorizedHandler(null)
      registerPhase3UnauthorizedHandler(null)
    }
  }, [refreshSession])

  const hasReadAccess = canReadComms(session)

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    )
  }

  if (!hasReadAccess) {
    return (
      <Card
        className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="comms-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问短信与邮件中心', 'Access Denied: SMS & Email Center')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「邮件日志」或「管理邮件模板与发信设置」权限，请联系超级管理员开通。',
              'Requires Email Log (read-only) or Manage Email Templates (read/write) access.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t(
            '需要权限：邮件日志（只读）或 管理邮件模板与发信设置（可编辑与发测）',
            'Required access: Email Log (read-only) or Manage Email Templates (edit & test send)'
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <div data-testid="comms-center-page">
      <React.Suspense
        fallback={
          <div className="space-y-4">
            <Skeleton className="h-10 w-64" />
            <Skeleton className="h-96 w-full rounded-xl" />
          </div>
        }
      >
        <CommsCenterWorkbench />
      </React.Suspense>
    </div>
  )
}
