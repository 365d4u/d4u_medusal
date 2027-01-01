'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerPhase3UnauthorizedHandler } from '@/lib/phase3-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { PaymentGatewaysPanel } from '@/components/settings/payment-gateways-panel'

export default function PaymentGatewaysSettingsPage() {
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
      <div className="space-y-4" data-testid="payment-gateways-loading">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  if (!permissions.canAccessSettingsPayments) {
    return (
      <Card
        className="mx-auto max-w-xl border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="payment-gateways-forbidden-card"
      >
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('无权访问支付网关凭据', 'Access Denied: Payment Gateways')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号未分配财务或店铺设置查看权限，请联系超级管理员开通。',
              'Requires Finance, Superadmin, or Store Settings access.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限：财务 / 超级管理员（可编辑）或 店铺设置（只读）', 'Required access: Finance / Superadmin (edit) or Store Settings (read)')}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-5" data-testid="payment-gateways-settings-page">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('支付网关凭据', 'Payment Gateways')}
        </h1>
        <p className="text-xs text-muted-foreground">
          {t(
            '管理 PayPal、Oceanpayment 与 Apple Pay 商户通道环境、凭据密钥与回调地址参考。',
            'Manage PayPal, Oceanpayment, and Apple Pay gateway environments, credentials, and callback URLs.'
          )}
        </p>
      </div>

      <PaymentGatewaysPanel />
    </div>
  )
}
