'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { StoreSettingsPanel } from '@/components/settings/store-settings-panel'

const LEGACY_EMAIL_TABS = new Set(['email', 'email-templates', 'email-log'])

function resolveLegacyEmailRedirectTarget(tabParam: string | null): string | null {
  const normalized = (tabParam || '').trim().toLowerCase()
  if (!LEGACY_EMAIL_TABS.has(normalized)) return null
  return normalized === 'email-log' ? '/settings/comms?tab=logs' : '/settings/comms'
}

function StoreSettingsPageInner() {
  const { t } = useAdminI18n()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { session, permissions, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    registerPhase3UnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerPhase3UnauthorizedHandler(null)
  }, [refreshSession])

  const grantPages = React.useMemo(
    () => new Set(session?.grant?.pages || []),
    [session?.grant?.pages]
  )
  const canStoreSettings =
    permissions.canAccessFinance || permissions.canWriteWebsite || grantPages.has('store-settings')
  const canComms = permissions.canAccessComms

  const legacyTabRedirect = resolveLegacyEmailRedirectTarget(searchParams.get('tab'))
  const redirectTarget =
    legacyTabRedirect ?? (!loading && !canStoreSettings && canComms ? '/settings/comms' : null)

  React.useEffect(() => {
    if (!loading && redirectTarget) {
      router.replace(redirectTarget)
    }
  }, [loading, redirectTarget, router])

  if (loading || redirectTarget) {
    return (
      <div className="space-y-4" data-testid="store-settings-loading">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72 w-full" />
      </div>
    )
  }

  if (!canStoreSettings) {
    return (
      <Card className="mx-auto max-w-xl" data-testid="store-settings-forbidden-card">
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问店铺设置', 'Access Denied: Store Settings')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「店铺设置」页面权限，请联系超级管理员开通。',
              'Requires Store Settings page access.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：店铺设置', 'Required access: Store Settings')}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-6" data-testid="store-settings-page">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('店铺设置', 'Store Settings')}
        </h1>
      </div>

      <StoreSettingsPanel />
    </div>
  )
}

export default function StoreSettingsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <StoreSettingsPageInner />
    </React.Suspense>
  )
}
