'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CreditCard,
  FolderKanban,
  Plus,
  ReceiptText,
  RefreshCw,
  Scale,
  ShoppingBag,
} from 'lucide-react'
import type { PaymentBillListItem, PaymentBillSource, PaymentBillsListResponse } from '@d4u/contracts'
import { adminApi } from '@/lib/api-client'
import {
  formatCurrencyBucketsSummary,
  formatMoney,
  groupCentsByCurrency,
  translateFulfillmentStatus,
  type CurrencyCentsBucket,
} from '@/lib/format'
import {
  billStatusTone,
  encodeBillQueryParam,
  formatPaymentBillsError,
  formatBillNumber,
  formatShanghaiDateTime,
  formatTodayPaidDateTzLabel,
  getAuthorizedBillSources,
  getBillPaymentMethodLabel,
  resolveEffectiveVisibleSources,
  translateBillOrigin,
  translateBillSource,
  translateBillStatus,
  translateBillTimeBasis,
  truncateId,
} from '@/lib/payment-bills-helpers'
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

function PaymentBillsFocusedDashboard() {
  const router = useRouter()
  const { locale, t } = useAdminI18n()
  const { permissions, setSidebarCounts } = useStaffSession()

  const [billsSlice, setBillsSlice] = React.useState<KpiSlice<PaymentBillsListResponse>>({
    loading: true,
    error: null,
    data: null,
  })
  const [standardKpi, setStandardKpi] = React.useState<KpiSlice<{ pendingCount: number }>>({
    loading: true,
    error: null,
    data: null,
  })
  const [anomaliesKpi, setAnomaliesKpi] = React.useState<KpiSlice<{ count: number }>>({
    loading: true,
    error: null,
    data: null,
  })

  const reqSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)

  const loadAll = React.useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++reqSeqRef.current

    setBillsSlice(prev => ({ loading: true, error: null, data: prev.data }))
    setStandardKpi(prev => ({ loading: true, error: null, data: prev.data }))
    setAnomaliesKpi(prev => ({ loading: true, error: null, data: prev.data }))

    const [billsRes, stdPendingRes, allOrdersRes, anomaliesRes] = await Promise.allSettled([
      permissions.canAccessPaymentBills
        ? adminApi.listPaymentBills({ sort: 'paid_desc', limit: 10 }, controller.signal)
        : Promise.resolve(null),
      permissions.canAccessNativeOrders
        ? adminApi.listOrderCenterOrders(
            {
              order_kind: 'standard',
              order_status: 'active',
              payment_status: 'settled',
              fulfillment_status: 'unfulfilled',
              limit: 1,
            },
            controller.signal
          )
        : Promise.resolve(null),
      permissions.canAccessOrders
        ? adminApi.listOrderCenterOrders({ view: 'page', limit: 1 }, controller.signal)
        : Promise.resolve(null),
      permissions.canAccessFinance
        ? adminApi.listPaymentAnomalies({ limit: 50 }, controller.signal)
        : Promise.resolve(null),
    ])

    // P1-4: Drop stale or aborted responses so an earlier slow request NEVER overwrites fresher KPIs/counts
    if (controller.signal.aborted || seq !== reqSeqRef.current) return

    if (billsRes.status === 'fulfilled' && billsRes.value) {
      setBillsSlice({ loading: false, error: null, data: billsRes.value })
    } else if (billsRes.status === 'rejected') {
      setBillsSlice({
        loading: false,
        error: formatPaymentBillsError(billsRes.reason, locale, {
          zh: '支付账单加载失败，请稍后重试。',
          en: 'Payment bills unavailable.',
        }),
        data: null,
      })
    } else {
      setBillsSlice({ loading: false, error: null, data: null })
    }

    if (stdPendingRes.status === 'fulfilled' && stdPendingRes.value) {
      setStandardKpi({
        loading: false,
        error: null,
        data: { pendingCount: stdPendingRes.value.count },
      })
    } else if (stdPendingRes.status === 'rejected') {
      setStandardKpi({
        loading: false,
        error: formatPaymentBillsError(stdPendingRes.reason, locale, {
          zh: '待发货现货统计加载失败。',
          en: 'Standard orders unavailable.',
        }),
        data: null,
      })
    } else {
      setStandardKpi({ loading: false, error: null, data: null })
    }

    let anomalyCount: number | undefined
    if (anomaliesRes.status === 'fulfilled' && anomaliesRes.value) {
      anomalyCount = (anomaliesRes.value.anomalies || []).length
      setAnomaliesKpi({ loading: false, error: null, data: { count: anomalyCount } })
    } else if (anomaliesRes.status === 'rejected') {
      setAnomaliesKpi({
        loading: false,
        error: formatPaymentBillsError(anomaliesRes.reason, locale, {
          zh: '收款异常统计加载失败。',
          en: 'Anomalies unavailable.',
        }),
        data: null,
      })
    } else {
      setAnomaliesKpi({ loading: false, error: null, data: null })
    }

    const allOrdersCount =
      allOrdersRes.status === 'fulfilled' && allOrdersRes.value
        ? allOrdersRes.value.count
        : undefined

    setSidebarCounts(prev => ({
      ...prev,
      ...(allOrdersCount !== undefined ? { allOrders: allOrdersCount } : {}),
      ...(anomalyCount !== undefined ? { anomalies: anomalyCount } : {}),
    }))
  }, [
    permissions.canAccessPaymentBills,
    permissions.canAccessNativeOrders,
    permissions.canAccessOrders,
    permissions.canAccessFinance,
    setSidebarCounts,
    locale,
  ])

  React.useEffect(() => {
    void loadAll()
    return () => {
      abortRef.current?.abort()
      reqSeqRef.current += 1
    }
  }, [loadAll])

  const authorizedSources = React.useMemo(
    () =>
      getAuthorizedBillSources({
        isSuperAdmin: permissions.isSuperAdmin,
        canAccessManualInvoices: permissions.canAccessManualInvoices,
        canAccessNativeOrders: permissions.canAccessNativeOrders,
        canAccessCustomOrders: permissions.canAccessCustomOrders,
      }),
    [
      permissions.isSuperAdmin,
      permissions.canAccessManualInvoices,
      permissions.canAccessNativeOrders,
      permissions.canAccessCustomOrders,
    ]
  )
  const hasServerVisibleSources =
    billsSlice.data !== null && Array.isArray(billsSlice.data.visible_sources)
  const serverVisibleSourcesKey = hasServerVisibleSources
    ? billsSlice.data!.visible_sources.join(',')
    : ''
  const effectiveSources = React.useMemo(() => {
    const serverVisible = hasServerVisibleSources
      ? serverVisibleSourcesKey
        ? (serverVisibleSourcesKey.split(',') as PaymentBillSource[])
        : []
      : null
    return resolveEffectiveVisibleSources(authorizedSources, serverVisible)
  }, [authorizedSources, hasServerVisibleSources, serverVisibleSourcesKey])

  const summary = billsSlice.data?.summary ?? null
  // P2-3: Strictly filter "Recent Paid Bills" to bills with a real paid_at timestamp (while keeping full-scope summary KPIs)
  const recentPaidBills: PaymentBillListItem[] = React.useMemo(
    () => (billsSlice.data?.items || []).filter(bill => Boolean(bill.paid_at)),
    [billsSlice.data?.items]
  )
  const breakdownEntries = effectiveSources.map(src => ({
    source: src,
    label: translateBillSource(src, locale),
    stats: summary?.today_by_source?.[src] ?? { count: 0, gross_cents: 0 },
  }))

  return (
    <div className="space-y-6" data-testid="dashboard-payment-bills-focus">
      {/* Header & Primary CTAs */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('工作台', 'Operations Dashboard')}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          {permissions.canCreateManualInvoices && (
            <Button
              asChild
              size="sm"
              className="h-9 bg-primary text-primary-foreground hover:bg-primary/90 px-3.5"
              data-testid="dashboard-new-bill-btn"
            >
              <Link href="/payment-bills?action=new">
                <Plus className="h-4 w-4" />
                <span>{t('新建支付账单', 'New Payment Bill')}</span>
              </Link>
            </Button>
          )}
          {permissions.canAccessPaymentBills && (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="h-9"
              data-testid="dashboard-all-bills-btn"
            >
              <Link href="/payment-bills">
                <ReceiptText className="h-3.5 w-3.5" />
                <span>{t('查看全部账单', 'All Payment Bills')}</span>
              </Link>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            onClick={() => void loadAll()}
            data-testid="dashboard-refresh-btn"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
        </div>
      </div>

      {/* Real-Data Operational KPI Cards (P1-5: hide standard orders card when user lacks orders page access) */}
      <div
        className={
          permissions.canAccessNativeOrders
            ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4'
            : 'grid grid-cols-1 gap-4 sm:grid-cols-3'
        }
      >
        <Card className="border-[#E5E2DC] dark:border-border" data-testid="kpi-today-paid">
          <CardContent className="p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
                <Calendar className="h-3.5 w-3.5" />
                <span>{t('今日实付', "Today's Paid")}</span>
              </span>
              {summary?.shanghai_date && (
                <Badge
                  variant="muted"
                  className="text-[10px] font-normal tabular-nums"
                  data-testid="dashboard-shanghai-date"
                >
                  {formatTodayPaidDateTzLabel(summary.shanghai_date, locale)}
                </Badge>
              )}
            </div>
            {billsSlice.loading ? (
              <Skeleton className="h-9 w-28" />
            ) : billsSlice.error ? (
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{billsSlice.error}</div>
            ) : summary ? (
              <>
                <div className="flex items-baseline gap-2.5 tabular-nums">
                  <span className="text-2xl font-bold tracking-tight text-foreground" data-testid="dashboard-today-gross">
                    {formatMoney(summary.today_paid_gross_cents, 'usd', { compactWhole: true })}
                  </span>
                  <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400" data-testid="dashboard-today-count">
                    {t(`${summary.today_paid_count} 笔`, `${summary.today_paid_count} bills`)}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground tabular-nums space-y-0.5" data-testid="dashboard-today-breakdown">
                  {breakdownEntries.map(entry => (
                    <div key={entry.source} data-testid={`dashboard-today-breakdown-${entry.source}`}>
                      {entry.label}: {entry.stats.count} {t('笔', '')} ·{' '}
                      {formatMoney(entry.stats.gross_cents, 'usd', { compactWhole: true })}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="text-xs text-muted-foreground py-1">{t('无权限访问', 'No access')}</div>
            )}
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] dark:border-border" data-testid="kpi-bills-review">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('当前需复核账单', 'Bills Needing Review')}
            </div>
            {billsSlice.loading ? (
              <Skeleton className="h-9 w-16" />
            ) : billsSlice.error ? (
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{billsSlice.error}</div>
            ) : summary ? (
              <div
                className={
                  summary.filtered_review_count > 0
                    ? 'text-3xl font-bold tracking-tight tabular-nums text-amber-700 dark:text-amber-400'
                    : 'text-3xl font-bold tracking-tight tabular-nums text-foreground'
                }
              >
                {summary.filtered_review_count}
              </div>
            ) : (
              <div className="text-xs text-muted-foreground py-1">—</div>
            )}
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] dark:border-border" data-testid="kpi-bills-refunded">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('累计退款总额', 'Total Refunded')}
            </div>
            {billsSlice.loading ? (
              <Skeleton className="h-9 w-24" />
            ) : billsSlice.error ? (
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{billsSlice.error}</div>
            ) : summary ? (
              <div
                className={
                  summary.filtered_refunded_cents > 0
                    ? 'text-3xl font-bold tracking-tight tabular-nums text-red-600 dark:text-red-400'
                    : 'text-3xl font-bold tracking-tight tabular-nums text-foreground'
                }
              >
                {formatMoney(summary.filtered_refunded_cents, 'usd', { compactWhole: true })}
              </div>
            ) : (
              <div className="text-xs text-muted-foreground py-1">—</div>
            )}
          </CardContent>
        </Card>

        {permissions.canAccessNativeOrders && (
          <Card className="border-[#E5E2DC] dark:border-border" data-testid="kpi-standard-orders">
            <CardContent className="p-5 space-y-2">
              <div className="text-xs text-muted-foreground">
                {t('待发货现货单', 'Paid Unfulfilled')}
              </div>
              {standardKpi.loading ? (
                <Skeleton className="h-9 w-16" />
              ) : standardKpi.error ? (
                <div className="text-xs text-red-700 dark:text-red-400 py-1">{standardKpi.error}</div>
              ) : (
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {standardKpi.data?.pendingCount ?? '—'}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Main List: Recent Paid Bills */}
      <Card className="border-[#E5E2DC] dark:border-border">
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <CardTitle className="text-base">{t('最近实付账单', 'Recent Paid Bills')}</CardTitle>
          {permissions.canAccessPaymentBills && (
            <Button variant="outline" size="sm" asChild>
              <Link href="/payment-bills">{t('查看全部账单', 'View All')}</Link>
            </Button>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {billsSlice.loading ? (
            <div className="p-5 space-y-2.5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : billsSlice.error ? (
            <div className="p-6 text-center text-xs text-red-700 dark:text-red-400 space-y-2">
              <div>{billsSlice.error}</div>
              <Button variant="outline" size="sm" onClick={() => void loadAll()}>
                {t('重试', 'Retry')}
              </Button>
            </div>
          ) : recentPaidBills.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground">
              {t('暂无已实付账单记录', 'No paid bills found')}
            </div>
          ) : (
            <Table data-testid="dashboard-recent-bills-table">
              <TableHeader>
                <TableRow className="border-b border-[#E5E2DC] dark:border-border">
                  <TableHead>{t('单号 / 标题', 'Bill / Title')}</TableHead>
                  <TableHead>{t('实付时间 (UTC+8)', 'Paid At (UTC+8)')}</TableHead>
                  <TableHead className="text-right">{t('金额', 'Amount')}</TableHead>
                  <TableHead>{t('渠道 / 流水', 'Channel / Tx')}</TableHead>
                  <TableHead>{t('客户 / 邮箱', 'Customer / Email')}</TableHead>
                  <TableHead>{t('支付状态', 'Payment')}</TableHead>
                  <TableHead>{t('风险状态', 'Risk')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentPaidBills.map(bill => {
                  const txId = bill.transaction_id || bill.paypal_order_id
                  const email = bill.payer_email || bill.recipient_email
                  const href = `/payment-bills?bill=${encodeURIComponent(
                    encodeBillQueryParam(bill.source, bill.ref)
                  )}`
                  return (
                    <TableRow
                      key={bill.bill_key}
                      onClick={() => router.push(href)}
                      className="cursor-pointer border-b border-[#E5E2DC]/70 dark:border-border hover:bg-[#F7F6F3]/60 dark:hover:bg-muted/30"
                      data-testid={`dashboard-bill-row-${bill.bill_key}`}
                    >
                      <TableCell className="min-w-[180px] max-w-[250px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-foreground tabular-nums">
                            {formatBillNumber(bill.source, bill.display_number)}
                          </span>
                          {bill.source === 'self_serve_deposit' ? (
                            <Badge
                              variant="outline"
                              className="px-1.5 py-0 text-[10px] font-medium border-[#0B0B0B]/20 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                            >
                              {translateBillSource('self_serve_deposit', locale)}
                            </Badge>
                          ) : (
                            <Badge variant="muted" className="px-1.5 py-0 text-[10px] font-normal">
                              {translateBillOrigin(bill.origin, locale)}
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground truncate mt-0.5">
                          {bill.title || '—'}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <div className="text-xs font-medium text-foreground tabular-nums">
                          {formatShanghaiDateTime(bill.paid_at, locale)}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {translateBillTimeBasis(bill.time_basis, locale)}
                        </div>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap tabular-nums">
                        <div className="font-semibold text-foreground">
                          {formatMoney(bill.gross_cents, bill.currency_code)}
                        </div>
                        {bill.refunded_cents > 0 && (
                          <div className="text-[11px] text-red-600 dark:text-red-400">
                            {t('已退', 'Ref')} {formatMoney(bill.refunded_cents, bill.currency_code)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="min-w-[130px] max-w-[180px]">
                        <div className="text-xs text-foreground truncate">
                          {getBillPaymentMethodLabel(bill, locale)}
                        </div>
                        <div className="text-[11px] font-mono text-muted-foreground truncate">
                          {truncateId(txId, 7, 5)}
                        </div>
                      </TableCell>
                      <TableCell className="min-w-[140px] max-w-[200px]">
                        <div className="text-xs text-foreground truncate">{email || '—'}</div>
                        {bill.customer_name && (
                          <div className="text-[11px] text-muted-foreground truncate">
                            {bill.customer_name}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <StatusDotPill
                          tone={billStatusTone(bill.payment_status)}
                          label={translateBillStatus(bill.payment_status, locale)}
                        />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {bill.risk_status === 'review' ? (
                          <StatusDotPill tone="amber" label={t('需复核', 'Review')} />
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t('正常', 'Clear')}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {permissions.canAccessFinance && anomaliesKpi.error && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50/70 px-4 py-3 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
          data-testid="dashboard-anomalies-error-banner"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
            <span>
              {t(
                `收款对账异常暂无法加载（${anomaliesKpi.error}），请重试或前往对账页核查。`,
                `Unable to load payment anomalies (${anomaliesKpi.error}). Retry or check Reconciliation.`
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="bg-background" onClick={() => void loadAll()}>
              {t('重试', 'Retry')}
            </Button>
            <Button variant="outline" size="sm" asChild className="bg-background">
              <Link href="/finance/reconciliation">{t('前往对账页', 'Reconciliation')}</Link>
            </Button>
          </div>
        </div>
      )}

      {permissions.canAccessFinance &&
        !anomaliesKpi.error &&
        anomaliesKpi.data &&
        anomaliesKpi.data.count > 0 && (
          <div
            className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
            data-testid="dashboard-alerts-banner"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                {anomaliesKpi.data.count >= 50
                  ? t(
                      '当前至少有 50 笔收款对账异常待处理',
                      'At least 50 payment anomalies require review'
                    )
                  : t(
                      `当前有 ${anomaliesKpi.data.count} 笔收款对账异常待处理`,
                      `${anomaliesKpi.data.count} payment anomalies require review`
                    )}
              </span>
            </div>
            <Button variant="outline" size="sm" asChild className="bg-background">
              <Link href="/finance/reconciliation">{t('立即处理', 'Review Now')}</Link>
            </Button>
          </div>
        )}
    </div>
  )
}

function LegacyWorkbenchDashboard() {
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
    KpiSlice<{
      anomaliesCount: number | null
      anomaliesError: string | null
      deadLetterCount: number | null
      outboxError: string | null
    }>
  >({ loading: true, error: null, data: null })
  const [recentSlice, setRecentSlice] = React.useState<KpiSlice<UnifiedOrderRow[]>>({
    loading: true,
    error: null,
    data: null,
  })

  const [selectedOrder, setSelectedOrder] = React.useState<UnifiedOrderRow | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const legacyReqSeqRef = React.useRef(0)
  const legacyAbortRef = React.useRef<AbortController | null>(null)

  const loadAll = React.useCallback(async () => {
    legacyAbortRef.current?.abort()
    const controller = new AbortController()
    legacyAbortRef.current = controller
    const seq = ++legacyReqSeqRef.current

    setCustomKpi(prev => ({ loading: true, error: null, data: prev.data }))
    setStandardKpi(prev => ({ loading: true, error: null, data: prev.data }))
    setCardsKpi(prev => ({ loading: true, error: null, data: prev.data }))
    setAlertsKpi(prev => ({ loading: true, error: null, data: prev.data }))
    setRecentSlice(prev => ({ loading: true, error: null, data: prev.data }))

    const [customRes, stdPendingRes, recentOcRes, cardsRes, anomaliesRes, outboxRes] =
      await Promise.allSettled([
        permissions.canAccessCustomOrders
          ? adminApi.listCustomOrders({ status: 'active', limit: 20 }, controller.signal)
          : Promise.resolve(null),
        permissions.canAccessOrders
          ? adminApi.listOrderCenterOrders(
              {
                order_kind: 'standard',
                order_status: 'active',
                payment_status: 'settled',
                fulfillment_status: 'unfulfilled',
                limit: 1,
              },
              controller.signal
            )
          : Promise.resolve(null),
        permissions.canAccessOrders
          ? adminApi.listOrderCenterOrders({ view: 'page', limit: 8 }, controller.signal)
          : Promise.resolve(null),
        permissions.canAccessCustomOrders
          ? adminApi.listPaymentCards({ status: 'open', limit: 50 }, controller.signal)
          : Promise.resolve(null),
        permissions.canAccessFinance
          ? adminApi.listPaymentAnomalies({ limit: 50 }, controller.signal)
          : Promise.resolve(null),
        permissions.canAccessCustomOrders && permissions.canAccessFinance
          ? adminApi.listOutboxEvents({ status: 'dead_letter', limit: 1 }, controller.signal)
          : Promise.resolve(null),
      ])

    if (controller.signal.aborted || seq !== legacyReqSeqRef.current) return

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
            ? customMap.get(o.order_id) || customMap.get(o.order_no)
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
  }, [permissions.canAccessCustomOrders, permissions.canAccessFinance, permissions.canAccessOrders, setSidebarCounts])

  React.useEffect(() => {
    void loadAll()
    return () => {
      legacyAbortRef.current?.abort()
      legacyReqSeqRef.current += 1
    }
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

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card data-testid="kpi-custom-orders">
          <CardContent className="p-5 space-y-2">
            <div className="text-xs text-muted-foreground">
              {t('进行中定制单', 'Active Custom Orders')}
            </div>
            {customKpi.loading ? (
              <Skeleton className="h-9 w-20" />
            ) : customKpi.error ? (
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{customKpi.error}</div>
            ) : customKpi.data ? (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {customKpi.data.activeCount}
                </div>
                <div className="text-xs text-emerald-700 dark:text-emerald-400 tabular-nums">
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
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{standardKpi.error}</div>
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
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{cardsKpi.error}</div>
            ) : cardsKpi.data ? (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums text-foreground">
                  {cardsKpi.data.openCount}
                </div>
                <div
                  className="text-xs text-muted-foreground tabular-nums"
                  data-testid="dashboard-open-cards-pending"
                >
                  {cardsKpi.data.pendingBuckets !== null ? (
                    cardsKpi.data.pendingBuckets.length > 0 ? (
                      <>
                        {t('分币种待收', 'Pending')}{' '}
                        <span className="font-medium text-emerald-700 dark:text-emerald-400">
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
              <div className="text-xs text-red-700 dark:text-red-400 py-1">{alertsKpi.error}</div>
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
                      ? t(
                          `首页 ${alertsKpi.data.anomaliesCount} 笔对账异常`,
                          `${alertsKpi.data.anomaliesCount} anomalies`
                        )
                      : t('无财务权限', 'No finance role')}
                  {' · '}
                  {alertsKpi.data.outboxError
                    ? t('推送队列异常', 'Queue error')
                    : alertsKpi.data.deadLetterCount !== null
                      ? t(
                          `${alertsKpi.data.deadLetterCount} 条推送异常`,
                          `${alertsKpi.data.deadLetterCount} delivery errors`
                        )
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
            <div className="p-6 text-center text-xs text-red-700 dark:text-red-400 space-y-2">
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

export default function DashboardPage() {
  const { paymentCardsWorkbenchEnabled } = useStaffSession()
  if (paymentCardsWorkbenchEnabled) {
    return <LegacyWorkbenchDashboard />
  }
  return <PaymentBillsFocusedDashboard />
}
