'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { resolveLegacyStoreRedirectTarget } from '@/lib/settings-navigation'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * Legacy compatibility redirect layer for `/settings/store` and all `?tab=*` bookmarks:
 * - `?tab=website` -> `/settings/storefront`
 * - `?tab=payments` -> `/settings/payments`
 * - `?tab=connections` -> `/settings/payment-gateways`
 * - `?tab=moderation` -> `/reviews`
 * - `?tab=email` | `email-templates` -> `/settings/comms`
 * - `?tab=email-log` -> `/settings/comms?tab=logs`
 * - No param -> `/settings/storefront` | `/settings/payments` | `/settings/comms` by permission
 */
function StoreSettingsRedirectInner() {
  const { t } = useAdminI18n()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { permissions, loading } = useStaffSession()

  const tabParam = searchParams.get('tab')
  const redirectTarget = React.useMemo(
    () => (loading ? null : resolveLegacyStoreRedirectTarget(tabParam, permissions)),
    [loading, tabParam, permissions]
  )

  React.useEffect(() => {
    if (!loading && redirectTarget) {
      router.replace(redirectTarget)
    }
  }, [loading, redirectTarget, router])

  if (loading || redirectTarget) {
    return (
      <div className="space-y-4" data-testid="store-settings-loading">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  return (
    <Card
      className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
      data-testid="store-settings-forbidden-card"
    >
      <CardHeader>
        <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
          <ShieldAlert className="h-5 w-5" />
          <CardTitle className="text-base">
            {t('无权访问店铺设置', 'Access Denied: Store Settings')}
          </CardTitle>
        </div>
        <CardDescription>
          {t(
            '当前账号未分配「店铺设置」或相关子域页面权限，请联系超级管理员开通。',
            'Requires Store Settings or related settings domain access.'
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">
        {t('需要权限：店铺设置', 'Required access: Store Settings')}
      </CardContent>
    </Card>
  )
}

export default function StoreSettingsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4" data-testid="store-settings-loading">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      }
    >
      <StoreSettingsRedirectInner />
    </React.Suspense>
  )
}
