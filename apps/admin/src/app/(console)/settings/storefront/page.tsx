'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { StorefrontSettingsPanel } from '@/components/settings/storefront-settings-panel'

export default function StorefrontSettingsPage() {
  const { t } = useAdminI18n()
  const { permissions, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    registerPhase3UnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerPhase3UnauthorizedHandler(null)
  }, [refreshSession])

  if (loading) {
    return (
      <div className="space-y-4" data-testid="storefront-settings-loading">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  if (!permissions.canAccessSettingsStorefront) {
    return (
      <Card
        className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="storefront-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问首页与公告装修', 'Access Denied: Storefront & Banners')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「店铺设置」或「编辑官网配置」权限，请联系超级管理员开通。',
              'Requires Store Settings or Edit Storefront permissions.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：店铺设置（只读）或 编辑店铺与网站设置', 'Required access: Store Settings (read) or Edit Storefront')}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-5" data-testid="storefront-settings-page">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('首页与公告装修', 'Storefront & Banners')}
        </h1>
        <p className="text-xs text-muted-foreground">
          {t(
            '管理官网首页轮播 Banner、顶栏公告条、左下角直播入口与高级官网分区。',
            'Manage homepage hero banners, top announcement bar, livestream entrance, and advanced storefront sections.'
          )}
        </p>
      </div>

      <React.Suspense
        fallback={
          <div className="space-y-4">
            <Skeleton className="h-10 w-80" />
            <Skeleton className="h-72 w-full rounded-xl" />
          </div>
        }
      >
        <StorefrontSettingsPanel />
      </React.Suspense>
    </div>
  )
}
