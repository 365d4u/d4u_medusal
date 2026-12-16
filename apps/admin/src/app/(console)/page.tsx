'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowRight,
  CreditCard,
  FolderKanban,
  RefreshCw,
  Scale,
  ShoppingBag,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import { formatMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  normalizeCustomToUnified,
  normalizeOrderCenterToUnified,
  PaymentPoolBar,
  resolveUnifiedOrderBadge,
  StageMiniStepper,
  StatusDotPill,
  type UnifiedOrderRow,
} from '@/components/orders/order-visuals'
import { OrderDetailSheet } from '@/components/orders/order-detail-sheet'

interface KpiSlice<T> {
  loading: boolean
  error: string | null
  data: T | null
}

export default function DashboardPage() {
  const { locale, t } = useAdminI18n()
  const { permissions, setSidebarCounts } = useStaffSession()

  const [customKpi, setCustomKpi] = React.useState<
    KpiSlice<{ activeCount: number; stage2Count: number; orders: UnifiedOrderRow[] }>
  >({ loading: true, error: null, data: null })
  const [standardKpi, setStandardKpi] = React.useState<
    KpiSlice<{ pendingCount: number; totalCount: number; orders: UnifiedOrderRow[] }>
  >({ loading: true, error: null, data: null })
  const [cardsKpi, setCardsKpi] = React.useState<
    KpiSlice<{ openCount: number; pendingCents: number }>
  >({ loading: true, error: null, data: null })
  const [alertsKpi, setAlertsKpi] = React.useState<
    KpiSlice<{ anomaliesCount: number; deadLetterCount: number }>
  >({ loading: true, error: null, data: null })

  const [selectedOrder, setSelectedOrder] = React.useState<UnifiedOrderRow | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)

  const loadAll = React.useCallback(async () => {
    setCustomKpi(prev => ({ ...prev, loading: true, error: null }))
    setStandardKpi(prev => ({ ...prev, loading: true, error: null }))
    setCardsKpi(prev => ({ ...prev, loading: true, error: null }))
    setAlertsKpi(prev => ({ ...prev, loading: true, error: null }))

    const [customRes, orderCenterRes, cardsRes, anomaliesRes, outboxRes] = await Promise.allSettled([
      adminApi.listCustomOrders({ limit: 50 }),
      adminApi.listOrderCenterOrders({ order_kind: 'standard', limit: 30 }),
      adminApi.listPaymentCards({ status: 'open', limit: 50 }),
      permissions.canAccessFinance
        ? adminApi.listPaymentAnomalies({ limit: 50 })
        : Promise.resolve({ anomalies: [], limit: 50, offset: 0 }),
      adminApi.listOutboxEvents({ status: 'dead_letter', limit: 50 }),
    ])

    let activeCustomCount = 0
    let standardCount = 0
    let openCardCount = 0
    let anomalyTotal = 0

    if (customRes.status === 'fulfilled') {
      const list = customRes.value.orders || []
      const activeList = list.filter(o => o.status === 'active' || o.status === 'draft')
      activeCustomCount = activeList.length
      const stage2Count = activeList.filter(o => o.current_stage === 2).length
      setCustomKpi({
        loading: false,
        error: null,
        data: {
          activeCount: activeCustomCount,
          stage2Count,
          orders: list.map(normalizeCustomToUnified),
        },
      })
    } else {
      setCustomKpi({
        loading: false,
        error: t('定制单统计暂不可用', 'Custom orders unavailable'),
        data: null,
      })
    }

    if (orderCenterRes.status === 'fulfilled') {
      const list = (orderCenterRes.value.orders || []).map(normalizeOrderCenterToUnified)
      standardCount = orderCenterRes.value.count || list.length
      const pendingCount = list.filter(o => o.readyToShip || o.status === 'unfulfilled').length
      setStandardKpi({
        loading: false,
        error: null,
        data: { pendingCount, totalCount: standardCount, orders: list },
      })
    } else {
      setStandardKpi({
        loading: false,
        error: t('现货单统计暂不可用', 'Standard orders unavailable'),
        data: null,
      })
    }

    if (cardsRes.status === 'fulfilled') {
      const cards = cardsRes.value.payment_cards || []
      openCardCount = cardsRes.value.count ?? cards.length
      const pendingCents = cards.reduce((sum, c) => sum + (c.total_amount_cents || 0), 0)
      setCardsKpi({ loading: false, error: null, data: { openCount: openCardCount, pendingCents } })
    } else {
      setCardsKpi({
        loading: false,
        error: t('收款卡片数据暂不可用', 'Payment cards unavailable'),
        data: null,
      })
    }

    const anomOk = anomaliesRes.status === 'fulfilled'
    const outboxOk = outboxRes.status === 'fulfilled'
    if (anomOk || outboxOk) {
      const anomCount = anomOk ? (anomaliesRes.value.anomalies || []).length : 0
      const deadCount = outboxOk ? outboxRes.value.count ?? (outboxRes.value.events || []).length : 0
      anomalyTotal = anomCount + deadCount
      setAlertsKpi({
        loading: false,
        error: null,
        data: { anomaliesCount: anomCount, deadLetterCount: deadCount },
      })
    } else {
      setAlertsKpi({
        loading: false,
        error: t('异常监控暂不可用', 'Monitoring unavailable'),
        data: null,
      })
    }

    setSidebarCounts(prev => ({
      ...prev,
      allOrders:
        (customRes.status === 'fulfilled' ? customRes.value.count : 0) +
        (orderCenterRes.status === 'fulfilled' ? orderCenterRes.value.count : 0),
      customOrders: activeCustomCount,
      openCards: openCardCount,
      anomalies: anomalyTotal,
    }))
  }, [permissions.canAccessFinance, setSidebarCounts, t])

  React.useEffect(() => {
    void loadAll()
  }, [loadAll])

  const recentOrders = React.useMemo(() => {
    const merged = [...(customKpi.data?.orders || []), ...(standardKpi.data?.orders || [])]
    merged.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))
    return merged.slice(0, 8)
  }, [customKpi.data, standardKpi.data])

  const openOrder = (row: UnifiedOrderRow) => {
    setSelectedOrder(row)
    setSheetOpen(true)
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('工作台', 'Operations Dashboard')}
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t(
              '实时聚合定制单履约、现货待发货、活跃收款卡片与异常告警，点击任意单号进入抽屉详情。',
              'Live overview of custom fulfillment, standard orders, active payment cards, and alerts.'
            )}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{t('刷新数据', 'Refresh')}</span>
        </Button>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card data-testid="kpi-custom-orders">
          <CardContent className="p-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('进行中定制单', 'Active Custom Orders')}</span>
              <span>{t('四阶段履约', '4-Stage')}</span>
            </div>
            {customKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : customKpi.error ? (
              <div className="text-xs text-amber-700 py-2">{customKpi.error}</div>
            ) : (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {customKpi.data?.activeCount ?? 0}
                </div>
                <div className="text-xs text-emerald-700 tabular-nums">
                  {t(
                    `${customKpi.data?.stage2Count ?? 0} 单在 3D 设计 / 待确认阶段`,
                    `${customKpi.data?.stage2Count ?? 0} in 3D / approval stage`
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card data-testid="kpi-standard-orders">
          <CardContent className="p-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('现货待处理单', 'Pending Ready-to-Ship')}</span>
              <span>Ready To Ship</span>
            </div>
            {standardKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : standardKpi.error ? (
              <div className="text-xs text-amber-700 py-2">{standardKpi.error}</div>
            ) : (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {standardKpi.data?.pendingCount ?? 0}
                </div>
                <div className="text-xs text-muted-foreground tabular-nums">
                  {t(
                    `共 ${standardKpi.data?.totalCount ?? 0} 笔现货订单`,
                    `${standardKpi.data?.totalCount ?? 0} total standard orders`
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card data-testid="kpi-payment-cards">
          <CardContent className="p-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('活跃待付收款卡片', 'Open Payment Cards')}</span>
              <span className="font-mono">/pay/&lt;token&gt;</span>
            </div>
            {cardsKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : cardsKpi.error ? (
              <div className="text-xs text-amber-700 py-2">{cardsKpi.error}</div>
            ) : (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {cardsKpi.data?.openCount ?? 0}
                </div>
                <div className="text-xs text-muted-foreground tabular-nums">
                  {t('合计待收', 'Pending')}{' '}
                  <span className="font-medium text-emerald-700">
                    {formatMoney(cardsKpi.data?.pendingCents ?? 0)}
                  </span>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card data-testid="kpi-alerts">
          <CardContent className="p-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('支付异常 / Outbox 关注', 'Anomalies & Outbox')}</span>
              <span>{t('实时风控', 'Monitor')}</span>
            </div>
            {alertsKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : alertsKpi.error ? (
              <div className="text-xs text-amber-700 py-2">{alertsKpi.error}</div>
            ) : (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {(alertsKpi.data?.anomaliesCount ?? 0) + (alertsKpi.data?.deadLetterCount ?? 0)}
                </div>
                <div className="text-xs text-muted-foreground tabular-nums">
                  {t(
                    `${alertsKpi.data?.anomaliesCount ?? 0} 笔对账异常 · ${alertsKpi.data?.deadLetterCount ?? 0} 条死信`,
                    `${alertsKpi.data?.anomaliesCount ?? 0} anomalies · ${alertsKpi.data?.deadLetterCount ?? 0} dead-letter`
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Link
          href="/orders/payment-cards"
          className="group rounded-xl border border-border bg-white p-4 transition-colors hover:border-zinc-400"
        >
          <div className="flex items-center justify-between">
            <CreditCard className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('新建定制草稿与发卡', 'New Draft & Payment Card')}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {t('同页建轻量草稿、合并多项生成 /pay 卡片', 'Bundle drafts & balances into one card')}
          </div>
        </Link>

        <Link
          href="/orders/custom"
          className="group rounded-xl border border-border bg-white p-4 transition-colors hover:border-zinc-400"
        >
          <div className="flex items-center justify-between">
            <FolderKanban className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('定制四阶段履约看板', '4-Stage Custom Kanban')}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {t('平面概念 → 3D → 工厂生产 → 正式发货', '2D Concept → 3D → Production → Ship')}
          </div>
        </Link>

        <Link
          href="/orders"
          className="group rounded-xl border border-border bg-white p-4 transition-colors hover:border-zinc-400"
        >
          <div className="flex items-center justify-between">
            <ShoppingBag className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('查看全部订单', 'All Unified Orders')}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {t('统一管理现货标品单与非标定制单', 'Manage custom & ready-to-ship orders')}
          </div>
        </Link>

        <Link
          href="/finance/reconciliation"
          className="group rounded-xl border border-border bg-white p-4 transition-colors hover:border-zinc-400"
        >
          <div className="flex items-center justify-between">
            <Scale className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('处理对账异常与退款', 'Reconciliation & Refunds')}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {t('异常捕获排查、定制单退款、Outbox 重试', 'Anomalies, refunds & outbox replay')}
          </div>
        </Link>
      </div>

      {/* Recent 8 Orders */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <div>
            <CardTitle className="text-base">{t('最近 8 条订单速览', 'Recent 8 Orders')}</CardTitle>
            <CardDescription className="text-xs">
              {t('点击任意行在右侧滑出订单履约详情抽屉', 'Click any order row to inspect details')}
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" asChild>
            <Link href="/orders">{t('查看全部订单', 'View All')}</Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {customKpi.loading && standardKpi.loading ? (
            <div className="p-5 space-y-2.5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : recentOrders.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              {t('暂无订单数据', 'No orders found')}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('订单编号 / 客户', 'Order / Customer')}</TableHead>
                  <TableHead>{t('类型', 'Type')}</TableHead>
                  <TableHead>{t('商品与参考款', 'Product / Reference')}</TableHead>
                  <TableHead>{t('履约进度', 'Fulfillment')}</TableHead>
                  <TableHead>{t('收款进度池', 'Payment Pool')}</TableHead>
                  <TableHead>{t('当前状态', 'Status')}</TableHead>
                  <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentOrders.map(row => {
                  const badge = resolveUnifiedOrderBadge(row, t)
                  return (
                    <TableRow
                      key={`${row.kind}-${row.id}`}
                      onClick={() => openOrder(row)}
                      className="cursor-pointer"
                    >
                      <TableCell>
                        <div className="font-semibold text-foreground tabular-nums">
                          {row.orderNo}
                        </div>
                        <div className="text-xs text-muted-foreground truncate max-w-[200px]">
                          {row.customerEmail}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={row.kind === 'custom' ? 'default' : 'secondary'}>
                          {row.kind === 'custom' ? t('定制单', 'Custom') : t('现货单', 'Standard')}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-foreground max-w-[220px] truncate">
                          {row.productTitle}
                        </div>
                        <div className="text-xs text-muted-foreground truncate max-w-[220px]">
                          {row.productSubtitle}
                        </div>
                      </TableCell>
                      <TableCell>
                        {row.kind === 'custom' ? (
                          <StageMiniStepper
                            stage={row.stage}
                            stageStarted={row.stageStarted}
                            status={row.status}
                            locale={locale}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t('标准现货 · 一次全款', 'Standard · Full Payment')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <PaymentPoolBar
                          paidCents={row.paidCents}
                          totalCents={row.totalCents}
                          currencyCode={row.currencyCode}
                        />
                      </TableCell>
                      <TableCell>
                        <StatusDotPill tone={badge.tone} label={badge.label} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={e => {
                            e.stopPropagation()
                            openOrder(row)
                          }}
                        >
                          {badge.actionLabel}
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {alertsKpi.data &&
        alertsKpi.data.anomaliesCount + alertsKpi.data.deadLetterCount > 0 &&
        permissions.canAccessFinance && (
          <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                {t(
                  `当前有 ${alertsKpi.data.anomaliesCount} 笔异常支付和 ${alertsKpi.data.deadLetterCount} 条死信 Outbox 事件需要财务核对。`,
                  `${alertsKpi.data.anomaliesCount} payment anomalies and ${alertsKpi.data.deadLetterCount} dead-letter outbox events require review.`
                )}
              </span>
            </div>
            <Button variant="outline" size="sm" asChild className="bg-white">
              <Link href="/finance/reconciliation">{t('立即处理', 'Review Now')}</Link>
            </Button>
          </div>
        )}

      <OrderDetailSheet order={selectedOrder} open={sheetOpen} onOpenChange={setSheetOpen} />
    </div>
  )
}
