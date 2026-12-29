'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { canReadMediaSyncLogs } from '@/lib/permissions'
import { registerMediaSyncLogsUnauthorizedHandler } from '@/lib/media-sync-logs-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { MediaSyncLogsPanel } from '@/components/settings/media-sync-logs-panel'

export default function MediaSyncLogsSettingsPage() {
  const { session, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    registerMediaSyncLogsUnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerMediaSyncLogsUnauthorizedHandler(null)
  }, [refreshSession])

  const hasReadAccess = canReadMediaSyncLogs(session)

  if (loading) {
    return (
      <div className="space-y-4" data-testid="media-sync-page-loading">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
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
        data-testid="media-sync-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">无权访问素材同步日志</CardTitle>
          </div>
          <CardDescription>
            当前账号未分配「店铺设置」访问权限，请联系超级管理员开通后查看企业网盘素材同步日志。
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          需要权限：超级管理员、店铺设置查看或编辑店铺与网站设置
        </CardContent>
      </Card>
    )
  }

  return (
    <div data-testid="media-sync-logs-page">
      <MediaSyncLogsPanel />
    </div>
  )
}
