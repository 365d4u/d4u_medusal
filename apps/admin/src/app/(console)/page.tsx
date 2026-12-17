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
import {
  formatCurrencyBucketsSummary,
  groupCentsByCurrency,
  translateFulfillmentStatus,
  type CurrencyCentsBucket,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
  formatOrderSourceLabel,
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
    KpiSlice<{ activeCount: number; sampledStage2: number }>
  >({ loading: true, error: null, data: null })
  const [standardKpi, setStandardKpi] = React.useState<
    KpiSlice<{ pendingCount: number; totalCount: number }>
  >({ loading: true, error: null, data: null })
  const [cardsKpi, setCardsKpi] = React.useState<
    KpiSlice<{ openCount: number; pendingBuckets: CurrencyCentsBucket[] | null }>
  >({ loading: true, error: null, data: null })
  const [alertsKpi, setAlertsKpi] = React.useState<
    KpiSlice<{ anomaliesCount: number | null; anomaliesError: string | null; deadLetterCount: number | null; outboxError: string | null }>
  >({ loading: true, error: null, data: null })
  const [recentSlice, setRecentSlice] = React.useState<KpiSlice<UnifiedOrderRow[]>>({
    loading: true,
    error: null,
    data: null,
  })

  const [selectedOrder, setSelectedOrder] = React.useState<UnifiedOrderRow | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)

  const loadAll = React.useCallback(async () => {
    setCustomKpi({ loading: true, error: null, data: null })
    setStandardKpi({ loading: true, error: null, data: null })
    setCardsKpi({ loading: true, error: null, data: null })
    setAlertsKpi({ loading: true, error: null, data: null })
    setRecentSlice({ loading: true, error: null, data: null })

    const [customRes, stdPendingRes, recentOcRes, cardsRes, anomaliesRes, outboxRes] =
      await Promise.allSettled([
        permissions.canAccessCustomOrders
          ? adminApi.listCustomOrders({ status: 'active', limit: 20 })
          : Promise.resolve(null),
        permissions.canAccessOrders
          ? adminApi.listOrderCenterOrders({
              order_kind: 'standard',
              order_status: 'active',
              payment_status: 'settled',
              fulfillment_status: 'unfulfilled',
              limit: 1,
            })
          : Promise.resolve(null),
        permissions.canAccessOrders
          ? adminApi.listOrderCenterOrders({ limit: 8 })
          : Promise.resolve(null),
        permissions.canAccessCustomOrders
          ? adminApi.listPaymentCards({ status: 'open', limit: 50 })
          : Promise.resolve(null),
        permissions.canAccessFinance
          ? adminApi.listPaymentAnomalies({ limit: 50 })
          : Promise.resolve(null),
        permissions.canAccessCustomOrders && permissions.canAccessFinance
          ? adminApi.listOutboxEvents({ status: 'dead_letter', limit: 1 })
          : Promise.resolve(null),
      ])

    let activeCustomCount: number | undefined
    let openCardCount: number | undefined
    let allOrdersCount: number | undefined
    let anomalyTotal: number | undefined

    const customMap = new Map<string, ReturnType<typeof normalizeCustomToUnified>['customRecord']>()
    if (customRes.status === 'fulfilled' && customRes.value) {
      activeCustomCount = customRes.value.count
      const list = customRes.value.orders || []
      for (const co of list) {
        customMap.set(co.id, co)
        customMap.set(co.order_no, co)
        if (co.medusa_order_id) customMap.set(co.medusa_order_id, co)
      }
      setCustomKpi({
        loading: false,
        error: null,
        data: {
          activeCount: customRes.value.count,
          sampledStage2: list.filter(o => o.stage_started && o.current_stage === 2).length,
        },
      })
    } else if (customRes.status === 'rejected') {
      setCustomKpi({
        loading: false,
        error: customRes.reason?.message || 'Custom orders unavailable',
        data: null,
      })
    } else {
      setCustomKpi({ loading: false, error: null, data: null })
    }

    if (stdPendingRes.status === 'fulfilled' && stdPendingRes.value) {
      setStandardKpi({
        loading: false,
        error: null,
        data: {
          pendingCount: stdPendingRes.value.count,
          totalCount: stdPendingRes.value.count,
        },
      })
    } else if (stdPendingRes.status === 'rejected') {
      setStandardKpi({
        loading: false,
        error: stdPendingRes.reason?.message || 'Standard orders unavailable',
        data: null,
      })
    } else {
      setStandardKpi({ loading: false, error: null, data: null })
    }

    if (recentOcRes.status === 'fulfilled' && recentOcRes.value) {
      allOrdersCount = recentOcRes.value.count
      const rows = (recentOcRes.value.orders || []).map(o =>
        normalizeOrderCenterToUnified(
          o,
          o.order_kind === 'custom'
            ? (customMap.get(o.order_id) || customMap.get(o.order_no))
            : undefined
        )
      )
      setRecentSlice({ loading: false, error: null, data: rows })
    } else if (recentOcRes.status === 'rejected') {
      setRecentSlice({
        loading: false,
        error: recentOcRes.reason?.message || 'Recent orders unavailable',
        data: null,
      })
    } else {
      setRecentSlice({ loading: false, error: null, data: [] })
    }

    if (cardsRes.status === 'fulfilled' && cardsRes.value) {
      const cards = cardsRes.value.payment_cards || []
      openCardCount = cardsRes.value.count
      setCardsKpi({
        loading: false,
        error: null,
        data: {
          openCount: openCardCount,
          pendingBuckets: cards.length === openCardCount ? groupCentsByCurrency(cards) : null,
        },
      })
    } else if (cardsRes.status === 'rejected') {
      setCardsKpi({
        loading: false,
        error: cardsRes.reason?.message || 'Payment cards unavailable',
        data: null,
      })
    } else {
      setCardsKpi({ loading: false, error: null, data: null })
    }

    const anomOk = anomaliesRes.status === 'fulfilled' && anomaliesRes.value !== null
    const outboxOk = outboxRes.status === 'fulfilled' && outboxRes.value !== null
    const anomaliesError =
      anomaliesRes.status === 'rejected'
        ? anomaliesRes.reason?.message || 'Anomalies unavailable'
        : null
    const outboxError =
      outboxRes.status === 'rejected'
        ? outboxRes.reason?.message || 'Event delivery unavailable'
        : null

    if (anomaliesError && outboxError) {
      setAlertsKpi({ loading: false, error: anomaliesError, data: null })
    } else {
      const anomCount = anomOk ? (anomaliesRes.value!.anomalies || []).length : null
      const deadCount = outboxOk ? outboxRes.value!.count : null
      if (anomCount !== null || deadCount !== null) {
        anomalyTotal = (anomCount ?? 0) + (deadCount ?? 0)
      }
      setAlertsKpi({
        loading: false,
        error: null,
        data: {
          anomaliesCount: anomCount,
          anomaliesError,
          deadLetterCount: deadCount,
          outboxError,
        },
      })
    }

    setSidebarCounts(prev => ({
      ...prev,
      ...(allOrdersCount !== undefined ? { allOrders: allOrdersCount } : {}),
      ...(activeCustomCount !== undefined ? { customOrders: activeCustomCount } : {}),
      ...(openCardCount !== undefined ? { openCards: openCardCount } : {}),
      ...(anomalyTotal !== undefined ? { anomalies: anomalyTotal } : {}),
    }))
  }, [permissions.canAccessCustomOrders, permissions.canAccessFinance, setSidebarCounts])

  React.useEffect(() => {
    void loadAll()
  }, [loadAll])

  const openOrder = (row: UnifiedOrderRow) => {
    setSelectedOrder(row)
    setSheetOpen(true)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('工作台', 'Operations Dashboard')}
        </h1>
        <Button variant="outline" size="sm" onClick={() => void loadAll()}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{t('刷新数据', 'Refresh')}</span>
        </Button>
      </div>

      {/* 4 KPI Cards (strictly honest on failure — never fakes 0!) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card data-testid="kpi-custom-orders">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('进行中定制单', 'Active Custom Orders')}
            </div>
            {customKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : customKpi.error ? (
              <div className="text-xs text-red-700 py-1">{customKpi.error}</div>
            ) : customKpi.data ? (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {customKpi.data.activeCount}
                </div>
                <div className="text-xs text-emerald-700 tabular-nums">
                  {t(
                    `最近 20 单中 ${customKpi.data.sampledStage2} 单处于 3D 阶段`,
                    `${customKpi.data.sampledStage2} of latest 20 in 3D stage`
                  )}
                </div>
              </>
            ) : (
              <div className="text-xs text-muted-foreground py-1">{t('无权限访问', 'No access')}</div>
            )}
          </CardContent>
        </Card>

        <Card data-testid="kpi-standard-orders">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('已付待发货现货', 'Paid Unfulfilled')}
            </div>
            {standardKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : standardKpi.error ? (
              <div className="text-xs text-red-700 py-1">{standardKpi.error}</div>
            ) : (
              <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                {standardKpi.data?.pendingCount ?? '—'}
              </div>
            )}
          </CardContent>
        </Card>

        <Card data-testid="kpi-payment-cards">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('活跃待付收款卡片', 'Open Payment Cards')}
            </div>
            {cardsKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : cardsKpi.error ? (
              <div className="text-xs text-red-700 py-1">{cardsKpi.error}</div>
            ) : cardsKpi.data ? (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {cardsKpi.data.openCount}
                </div>
                <div className="text-xs text-muted-foreground tabular-nums" data-testid="dashboard-open-cards-pending">
                  {cardsKpi.data.pendingBuckets !== null ? (
                    cardsKpi.data.pendingBuckets.length > 0 ? (
                      <>
                        {t('分币种待收', 'Pending')}{' '}
                        <span className="font-medium text-emerald-700">
                          {formatCurrencyBucketsSummary(cardsKpi.data.pendingBuckets)}
                        </span>
                      </>
                    ) : (
                      t('当前无待付卡片', 'No open cards')
                    )
                  ) : (
                    t('超过 50 张，请前往卡片页核对', '>50 open cards — see Cards page')
                  )}
                </div>
              </>
            ) : (
              <div className="text-xs text-muted-foreground py-1">{t('无权限访问', 'No access')}</div>
            )}
          </CardContent>
        </Card>

        <Card data-testid="kpi-alerts">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('支付异常 / 推送异常', 'Anomalies & Delivery Errors')}
            </div>
            {alertsKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : alertsKpi.error ? (
              <div className="text-xs text-red-700 py-1">{alertsKpi.error}</div>
            ) : alertsKpi.data ? (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {alertsKpi.data.anomaliesError || alertsKpi.data.outboxError
                    ? '!'
                    : (alertsKpi.data.anomaliesCount ?? 0) + (alertsKpi.data.deadLetterCount ?? 0)}
                </div>
                <div className="text-xs text-muted-foreground tabular-nums">
                  {alertsKpi.data.anomaliesError
                    ? t('对账异常接口失败', 'Anomalies API error')
                    : alertsKpi.data.anomaliesCount !== null
                      ? t(`首页 ${alertsKpi.data.anomaliesCount} 笔对账异常`, `${alertsKpi.data.anomaliesCount} anomalies`)
                      : t('无财务权限', 'No finance role')}
                  {' · '}
                  {alertsKpi.data.outboxError
                    ? t('推送队列异常', 'Queue error')
                    : alertsKpi.data.deadLetterCount !== null
                      ? t(`${alertsKpi.data.deadLetterCount} 条推送异常`, `${alertsKpi.data.deadLetterCount} delivery errors`)
                      : '—'}
                </div>
              </>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Link
          href="/orders/payment-cards"
          className="group rounded-xl border border-border bg-card p-4 transition-colors hover:border-zinc-400 dark:hover:border-zinc-600"
        >
          <div className="flex items-center justify-between">
            <CreditCard className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('新建定制草稿与发卡', 'New Draft & Payment Card')}
          </div>
        </Link>

        <Link
          href="/orders/custom"
          className="group rounded-xl border border-border bg-card p-4 transition-colors hover:border-zinc-400 dark:hover:border-zinc-600"
        >
          <div className="flex items-center justify-between">
            <FolderKanban className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('定制四阶段履约看板', '4-Stage Custom Kanban')}
          </div>
        </Link>

        <Link
          href="/orders"
          className="group rounded-xl border border-border bg-card p-4 transition-colors hover:border-zinc-400 dark:hover:border-zinc-600"
        >
          <div className="flex items-center justify-between">
            <ShoppingBag className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('查看全部订单', 'All Unified Orders')}
          </div>
        </Link>

        <Link
          href="/finance/reconciliation"
          className="group rounded-xl border border-border bg-card p-4 transition-colors hover:border-zinc-400 dark:hover:border-zinc-600"
        >
          <div className="flex items-center justify-between">
            <Scale className="h-4 w-4 text-foreground" />
            <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="mt-3 text-sm font-semibold text-foreground">
            {t('处理对账异常与退款', 'Reconciliation & Refunds')}
          </div>
        </Link>
      </div>

      {/* Recent 8 Orders */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <CardTitle className="text-base">{t('最近 8 条订单速览', 'Recent 8 Orders')}</CardTitle>
          <Button variant="outline" size="sm" asChild>
            <Link href="/orders">{t('查看全部订单', 'View All')}</Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {recentSlice.loading ? (
            <div className="p-5 space-y-2.5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : recentSlice.error ? (
            <div className="p-6 text-center text-xs text-red-700 space-y-2">
              <div>{recentSlice.error}</div>
              <Button variant="outline" size="sm" onClick={() => void loadAll()}>
                {t('重试', 'Retry')}
              </Button>
            </div>
          ) : !recentSlice.data?.length ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              {t('暂无订单数据', 'No orders found')}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('订单编号 / 来源', 'Order / Source')}</TableHead>
                  <TableHead>{t('类型', 'Type')}</TableHead>
                  <TableHead>{t('商品与摘要', 'Summary')}</TableHead>
                  <TableHead>{t('履约进度', 'Fulfillment')}</TableHead>
                  <TableHead>{t('净收款进度池', 'Net Payment Pool')}</TableHead>
                  <TableHead>{t('当前状态', 'Status')}</TableHead>
                  <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentSlice.data.map(row => {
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
                          {row.customerEmail || formatOrderSourceLabel(row.source, t)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={row.kind === 'custom' ? 'default' : 'secondary'}>
                          {row.kind === 'custom' ? t('定制单', 'Custom') : t('现货单', 'Standard')}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-foreground max-w-[220px] truncate">
                          {row.productTitle || formatOrderSourceLabel(row.source, t)}
                        </div>
                        <div className="text-xs text-muted-foreground truncate max-w-[220px]">
                          {row.productSubtitle || row.orderNo}
                        </div>
                      </TableCell>
                      <TableCell>
                        {row.kind === 'custom' ? (
                          <StageMiniStepper
                            stage={row.stage}
                            stageStarted={row.stageStarted}
                            orderStatus={row.orderStatus}
                            fulfillmentStatus={row.fulfillmentStatus}
                            locale={locale}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t('标准履约', 'Standard')} ·{' '}
                            {translateFulfillmentStatus(row.fulfillmentStatus, locale)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <PaymentPoolBar
                          netMinor={row.netMinor}
                          totalMinor={row.totalMinor}
                          refundedMinor={row.refundedMinor}
                          currencyCode={row.currencyCode}
                          minorDigits={row.minorDigits}
                          unpricedLabel={t('待核对', 'Unpriced')}
                          refundedLabelPrefix={t('已退', 'Refunded')}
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
        (alertsKpi.data.anomaliesError ||
          alertsKpi.data.outboxError ||
          (alertsKpi.data.anomaliesCount ?? 0) > 0 ||
          (alertsKpi.data.deadLetterCount ?? 0) > 0) &&
        permissions.canAccessFinance && (
          <div
            className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
            data-testid="dashboard-alerts-banner"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                {alertsKpi.data.anomaliesError
                  ? t('对账异常接口加载失败（数量未知）', 'Anomalies API failed (count unknown)')
                  : t(
                      `首页有 ${alertsKpi.data.anomaliesCount ?? 0} 笔对账异常`,
                      `${alertsKpi.data.anomaliesCount ?? 0} payment anomalies on first page`
                    )}
                {' · '}
                {alertsKpi.data.outboxError
                  ? t('推送异常接口加载失败（数量未知）', 'Event delivery API failed (count unknown)')
                  : alertsKpi.data.deadLetterCount !== null
                    ? t(
                        `${alertsKpi.data.deadLetterCount} 条推送异常事件`,
                        `${alertsKpi.data.deadLetterCount} delivery error events`
                      )
                    : t('推送队列未授权', 'Event queue not permitted')}
              </span>
            </div>
            <Button variant="outline" size="sm" asChild className="bg-background">
              <Link href="/finance/reconciliation">{t('立即处理', 'Review Now')}</Link>
            </Button>
          </div>
        )}

      <OrderDetailSheet order={selectedOrder} open={sheetOpen} onOpenChange={setSheetOpen} />
    </div>
  )
}
