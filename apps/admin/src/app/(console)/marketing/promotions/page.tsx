'use client'

import * as React from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { registerMarketingUnauthorizedHandler } from '@/lib/phase4-marketing-api'
import { useStaffSession } from '@/lib/session-context'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PromotionsPanel } from '@/components/marketing/promotions-panel'
import { PriceListsPanel } from '@/components/marketing/price-lists-panel'

export default function MarketingPromotionsPage() {
  const { t } = useAdminI18n()
  const { permissions, loading, refreshSession } = useStaffSession()
  const [activeTab, setActiveTab] = React.useState<'promotions' | 'price-lists'>('promotions')

  React.useEffect(() => {
    registerMarketingUnauthorizedHandler(() => {
      void refreshSession()
    })
    return () => registerMarketingUnauthorizedHandler(null)
  }, [refreshSession])

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (!permissions.isSuperAdmin) {
    return (
      <Card className="mx-auto max-w-xl" data-testid="promotions-forbidden-card">
        <CardHeader>
          <div className="flex items-center gap-2 text-red-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle className="text-base">
              {t('仅超级管理员可访问促销与特价', 'Super Administrator Required')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前账号缺少 super_admin 权限，无法查看或管理优惠码与特价价目表。',
              'Your account lacks super_admin permission to access promotions and price lists.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('需要权限标识：super_admin', 'Required grant: super_admin')}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-4" data-testid="marketing-promotions-page">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold tracking-tight text-foreground">
          {t('促销与特价', 'Promotions & Price Lists')}
        </h1>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={v => setActiveTab(v as 'promotions' | 'price-lists')}
      >
        <TabsList>
          <TabsTrigger value="promotions" data-testid="tab-promotions">
            {t('优惠码', 'Promotions')}
          </TabsTrigger>
          <TabsTrigger value="price-lists" data-testid="tab-price-lists">
            {t('特价价目表', 'Price Lists')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="promotions" className="mt-4">
          <PromotionsPanel />
        </TabsContent>

        <TabsContent value="price-lists" className="mt-4">
          <PriceListsPanel />
        </TabsContent>
      </Tabs>
    </div>
  )
}
