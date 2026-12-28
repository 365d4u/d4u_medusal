'use client'

import * as React from 'react'
import Link from 'next/link'
import { ArrowRight, Lock, Mail, Settings, ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { StoreSettingsPanel } from '@/components/settings/store-settings-panel'
import { EmailTemplatesPanel } from '@/components/settings/email-templates-panel'
import { EmailLogPanel } from '@/components/settings/email-log-panel'

export default function StoreSettingsAndEmailLogPage() {
  const { t } = useAdminI18n()
  const { session, permissions, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    registerPhase3UnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerPhase3UnauthorizedHandler(null)
  }, [refreshSession])

  const grantPages = React.useMemo(() => new Set(session?.grant?.pages || []), [session?.grant?.pages])
  const canStoreSettings = permissions.canAccessFinance || permissions.canWriteWebsite || grantPages.has('store-settings')
  const canEmailLog = permissions.canManageEmail || grantPages.has('email-log')

  const defaultTab = canStoreSettings ? 'store' : 'email'
  const [activeTab, setActiveTab] = React.useState<'store' | 'email'>(defaultTab)

  React.useEffect(() => {
    if (activeTab === 'store' && !canStoreSettings && canEmailLog) {
      setActiveTab('email')
    } else if (activeTab === 'email' && !canEmailLog && canStoreSettings) {
      setActiveTab('store')
    }
  }, [activeTab, canStoreSettings, canEmailLog])

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-72 w-full" />
      </div>
    )
  }

  if (!canStoreSettings && !canEmailLog) {
    return (
      <Card className="mx-auto max-w-xl" data-testid="store-settings-forbidden-card">
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问店铺设置与邮件日志', 'Access Denied: Store Settings & Email Log')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「店铺设置」或「邮件日志」页面权限，请联系超级管理员开通。',
              'Requires either Store Settings or Email Log page access.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：店铺设置 或 邮件日志', 'Required access: Store Settings or Email Log')}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-6" data-testid="store-settings-page">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('店铺设置与邮件日志', 'Store Settings & Email Log')}
        </h1>
        {!canStoreSettings && (
          <Badge variant="muted">
            <Lock className="h-3 w-3" />
            {t('仅邮件权限', 'Email Only')}
          </Badge>
        )}
        {!canEmailLog && (
          <Badge variant="muted">
            <Lock className="h-3 w-3" />
            {t('仅店铺配置权限', 'Store Settings Only')}
          </Badge>
        )}
      </div>

      {/* 2 Top-Level Gated Tabs */}
      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as 'store' | 'email')}>
        <TabsList data-testid="store-page-tabs">
          <TabsTrigger
            value="store"
            disabled={!canStoreSettings}
            data-testid="store-tab-config"
          >
            <Settings className="mr-1.5 h-3.5 w-3.5" />
            {t('店铺与官网配置', 'Store & Website Config')}
            {!canStoreSettings && <Lock className="ml-1.5 h-3 w-3" />}
          </TabsTrigger>
          <TabsTrigger
            value="email"
            disabled={!canEmailLog}
            data-testid="store-tab-email"
          >
            <Mail className="mr-1.5 h-3.5 w-3.5" />
            {permissions.canManageEmail ? t('邮件模板与日志', 'Templates & Log') : t('邮件发送日志', 'Email Delivery Log')}
            {!canEmailLog && <Lock className="ml-1.5 h-3 w-3" />}
          </TabsTrigger>
        </TabsList>

        {canStoreSettings && (
          <TabsContent value="store" data-testid="store-tabpanel-config">
            <StoreSettingsPanel />
          </TabsContent>
        )}

        {canEmailLog && (
          <TabsContent value="email" data-testid="store-tabpanel-email">
            <Card
              className="mb-5 border-[#E5E2DC] bg-[#FAF9F6] dark:border-zinc-800 dark:bg-zinc-900"
              data-testid="store-email-comms-banner"
            >
              <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold text-foreground">
                    {t('已上线独立「短信与邮件中心」', 'New SMS & Email Center Available')}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      '支持邮件与短信模板实时预览、测试发信、内部通知收件人管理、短信通道配置与退订名单。',
                      'Manage email & SMS templates with live preview, test sends, internal recipients, SMS channel settings, and opt-outs.'
                    )}
                  </p>
                </div>
                <Button
                  asChild
                  size="sm"
                  className="shrink-0 bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
                  data-testid="store-email-goto-comms-btn"
                >
                  <Link href="/settings/comms">
                    {t('前往短信与邮件中心', 'Open SMS & Email Center')}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
            <EmailTemplatesPanel canEdit={permissions.canManageEmail} />
            <EmailLogPanel />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}
