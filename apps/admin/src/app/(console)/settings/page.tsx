'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { resolveSettingsLandingPath } from '@/lib/settings-navigation'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

export default function SettingsIndexPage() {
  const { t } = useAdminI18n()
  const router = useRouter()
  const { permissions, loading } = useStaffSession()

  const landingPath = React.useMemo(
    () => (loading ? null : resolveSettingsLandingPath(permissions)),
    [loading, permissions]
  )

  React.useEffect(() => {
    if (!loading && landingPath) {
      router.replace(landingPath)
    }
  }, [loading, landingPath, router])

  if (loading || landingPath) {
    return (
      <div className="space-y-4" data-testid="settings-landing-loading">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  return (
    <Card
      className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
      data-testid="settings-forbidden-card"
    >
      <CardHeader>
        <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
          <ShieldAlert className="h-5 w-5" />
          <CardTitle className="text-base">
            {t('无权访问系统设置', 'Access Denied: System Settings')}
          </CardTitle>
        </div>
        <CardDescription>
          {t(
            '当前账号尚未分配任何系统设置子域的访问权限，请联系超级管理员为您开通对应模块权限。',
            'Your account does not have permission to access any System Settings section. Please contact a super administrator.'
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">
        {t(
          '可用设置权限：首页与公告装修、联系渠道、短信与邮件中心、支付配置、数据与素材同步或员工与权限',
          'Supported grants: Storefront, Contact Channels, SMS & Email Center, Payments, Data & Media Sync, or Staff & Roles'
        )}
      </CardContent>
    </Card>
  )
}
