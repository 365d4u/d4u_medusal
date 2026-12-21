'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerContactChannelsUnauthorizedHandler } from '@/lib/contact-channels-api'
import { canReadContactChannels } from '@/lib/permissions'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { ContactChannelsPanel } from '@/components/settings/contact-channels-panel'

export default function ContactChannelsSettingsPage() {
  const { t } = useAdminI18n()
  const { session, loading, refreshSession } = useStaffSession()

  React.useEffect(() => {
    registerContactChannelsUnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerContactChannelsUnauthorizedHandler(null)
  }, [refreshSession])

  const hasReadAccess = canReadContactChannels(session)

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-36 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    )
  }

  if (!hasReadAccess) {
    return (
      <Card
        className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="contact-channels-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问联系渠道设置', 'Access Denied: Contact Channels')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配「联系渠道编辑」或「店铺设置」权限（仅邮件日志或财务权限无法访问联系渠道），请联系超级管理员开通。',
              'Requires Super Admin, Edit Contact Channels, or Store Settings access. Email Log or Finance-only accounts cannot access Contact Channels.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t(
            '需要权限：超级管理员、编辑联系渠道（可编辑）或 店铺设置（只读）',
            'Required access: Super Admin, Edit Contact Channels (read/write), or Store Settings (read-only)'
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-6" data-testid="contact-channels-page">
      <ContactChannelsPanel />
    </div>
  )
}
