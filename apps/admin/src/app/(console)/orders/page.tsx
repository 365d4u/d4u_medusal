'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { AlertTriangle, Download, RefreshCw, Search } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { CustomOrderRecord, OrderTotalBucket } from '@/lib/admin-types'
import { formatPhase4OrderError } from '@/lib/phase4-orders-api'
import {
  formatCurrencyBucketsSummary,
  formatMinorAmount,
  groupCentsByCurrency,
  translateFulfillmentStatus,
  type CurrencyCentsBucket,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  formatOrderSourceLabel,
  normalizeOrderCenterToUnified,
  PaymentPoolBar,
  resolveOrderPaymentBadge,
  resolveOrderRiskBadge,
  resolveUnifiedOrderBadge,
  StageMiniStepper,
  StatusDotPill,
  type UnifiedOrderRow,
} from '@/components/orders/order-visuals'
import { OrderDetailSheet } from '@/components/orders/order-detail-sheet'

type OrderTab = 'all' | 'custom' | 'standard' | 'due' | 'standard_ready' | 'custom_ready'

const PAGE_SIZE = 20

function AllOrdersContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()
  const { permissions, paymentCardsWorkbenchEnabled, setSidebarCounts } = useStaffSession()

  const [tab, setTab] = React.useState<OrderTab>('all')
  const [searchInput, setSearchInput] = React.useState(searchParams.get('q') || '')
  const [submittedQ, setSubmittedQ] = React.useState(searchParams.get('q') || '')
  const [paymentFilter, setPaymentFilter] = React.useState<string>('all')
  const [fulfillmentFilter, setFulfillmentFilter] = React.useState<string>('all')
  const [offset, setOffset] = React.useState(0)

  const [loading, setLoading] = React.useState(true)
  const [loadErrorObj, setLoadErrorObj] = React.useState<unknown>(null)
  const loadError = loadErrorObj ? formatPhase4OrderError(loadErrorObj, locale) : null
  const [rows, setRows] = React.useState<UnifiedOrderRow[]>([])
  const [totalCount, setTotalCount] = React.useState(0)
  const [totalsByCurrency, setTotalsByCurrency] = React.useState<OrderTotalBucket[]>([])
  const [unpricedCount, setUnpricedCount] = React.useState(0)
  const [totalsState, setTotalsState] = React.useState<'ready' | 'deferred' | 'loading' | 'error'>('ready')

  // KPI slices (independent failure isolation, grouped strictly by currency)
  const [kpiCounts, setKpiCounts] = React.useState<{
    activeCustom: number | null
    readyStandard: number | null
    openCards: number | null
    openCardsBuckets: CurrencyCentsBucket[] | null
    kpiError: string | null
  }>({
    activeCustom: null,
    readyStandard: null,
    openCards: null,
    openCardsBuckets: null,
    kpiError: null,
  })

  const [selectedOrder, setSelectedOrder] = React.useState<UnifiedOrderRow | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)

  const reqSeqRef = React.useRef(0)

  // Sync URL ?q=... or ?openId=...
  React.useEffect(() => {
    const q = searchParams.get('q')
    if (q !== null) {
      setSearchInput(q)
      setSubmittedQ(q)
      setOffset(0)
    }
    const openId = searchParams.get('openId')
    if (openId) {
      setSelectedOrder({
        id: openId,
        customOrderId: null,
        orderNo: q || openId,
        kind: 'standard',
        source: 'storefront',
        customerEmail: null,
        repLabel: null,
        productTitle: null,
        productSubtitle: null,
        currencyCode: 'usd',
        minorDigits: null,
        totalMinor: null,
        capturedMinor: null,
        refundedMinor: null,
        netMinor: null,
        dueMinor: null,
        orderStatus: 'active',
        paymentStatus: 'settled',
        refundStatus: 'none',
        fulfillmentStatus: 'unfulfilled',
        riskStatus: 'clear',
        stage: null,
        stageStarted: false,
        needsPayment: false,
        readyToShip: false,
        createdAt: '',
      })
      setSheetOpen(true)
    }
  }, [searchParams])

  const loadKpis = React.useCallback(async () => {
    const [customActiveRes, readyStdRes, openCardsRes] = await Promise.allSettled([
      paymentCardsWorkbenchEnabled && permissions.canAccessCustomOrders
        ? adminApi.listCustomOrders({ status: 'active', limit: 1 })
        : Promise.resolve(null),
      permissions.canAccessNativeOrders
        ? adminApi.listOrderCenterOrders({
            order_kind: 'standard',
            order_status: 'active',
            payment_status: 'settled',
            fulfillment_status: 'unfulfilled',
            limit: 1,
          })
        : Promise.resolve(null),
      paymentCardsWorkbenchEnabled && permissions.canAccessCustomOrders
        ? adminApi.listPaymentCards({ status: 'open', limit: 50 })
        : Promise.resolve(null),
    ])

    const errors: string[] = []
    let activeCustom: number | null = null
    if (customActiveRes.status === 'fulfilled' && customActiveRes.value) {
      activeCustom = customActiveRes.value.count
    } else if (customActiveRes.status === 'rejected') {
      errors.push(customActiveRes.reason?.message || 'Custom KPI failed')
    }

    let readyStandard: number | null = null
    if (readyStdRes.status === 'fulfilled' && readyStdRes.value) {
      readyStandard = readyStdRes.value.count
    } else if (readyStdRes.status === 'rejected') {
      errors.push(readyStdRes.reason?.message || 'Standard KPI failed')
    }

    let openCards: number | null = null
    let openCardsBuckets: CurrencyCentsBucket[] | null = null
    if (openCardsRes.status === 'fulfilled' && openCardsRes.value) {
      openCards = openCardsRes.value.count
      const cards = openCardsRes.value.payment_cards || []
      openCardsBuckets = cards.length === openCards ? groupCentsByCurrency(cards) : null
    } else if (openCardsRes.status === 'rejected') {
      errors.push(openCardsRes.reason?.message || 'Cards KPI failed')
    }

    setKpiCounts({
      activeCustom,
      readyStandard,
      openCards,
      openCardsBuckets,
      kpiError: errors.length > 0 ? errors[0] : null,
    })

    setSidebarCounts(prev => ({
      ...prev,
      ...(activeCustom !== null ? { customOrders: activeCustom } : {}),
      ...(openCards !== null ? { openCards } : {}),
    }))
  }, [
    paymentCardsWorkbenchEnabled,
    permissions.canAccessCustomOrders,
    permissions.canAccessNativeOrders,
    setSidebarCounts,
  ])

  const loadPage = React.useCallback(async (includeTotals = false) => {
    const seq = ++reqSeqRef.current
    if (includeTotals) {
      setTotalsState('loading')
    } else {
      setLoading(true)
      setTotalsState('ready')
      setTotalsByCurrency([])
      setUnpricedCount(0)
    }
    setLoadErrorObj(null)

    const orderKindParam =
      tab === 'custom' || tab === 'custom_ready'
        ? 'custom'
        : tab === 'standard' || tab === 'standard_ready'
          ? 'standard'
          : undefined
    const orderStatusParam = tab === 'standard_ready' ? 'active' : undefined
    // P1-08: Tab-intrinsic constraints MUST take precedence over generic dropdown filters!
    const paymentStatusParam =
      tab === 'standard_ready'
        ? 'settled'
        : tab === 'due'
          ? 'partial'
          : paymentFilter !== 'all'
            ? paymentFilter
            : undefined
    const fulfillmentStatusParam =
      tab === 'custom_ready'
        ? 'ready_to_ship'
        : tab === 'standard_ready'
          ? 'unfulfilled'
          : fulfillmentFilter !== 'all'
            ? fulfillmentFilter
            : undefined

    // The all-orders window has an exact count, but no cross-page money.
    // A requested full report refreshes both rows and totals in one snapshot.
    const windowOnly = !includeTotals && tab === 'all' && !submittedQ.trim() &&
      paymentFilter === 'all' && fulfillmentFilter === 'all'

    try {
      const [ocRes, customEnrichRes] = await Promise.all([
        adminApi.listOrderCenterOrders({
          view: windowOnly ? 'page' : undefined,
          order_kind: orderKindParam,
          order_status: orderStatusParam,
          payment_status: paymentStatusParam,
          fulfillment_status: fulfillmentStatusParam,
          q: submittedQ.trim() || undefined,
          limit: PAGE_SIZE,
          offset,
        }),
        paymentCardsWorkbenchEnabled && permissions.canAccessCustomOrders
          ? adminApi.listCustomOrders({ limit: 100 }).catch(() => null)
          : Promise.resolve(null),
      ])

      if (seq !== reqSeqRef.current) return

      const customMap = new Map<string, CustomOrderRecord>()
      for (const co of customEnrichRes?.orders || []) {
        customMap.set(co.id, co)
        customMap.set(co.order_no, co)
        if (co.medusa_order_id) customMap.set(co.medusa_order_id, co)
      }

      const normalized = (ocRes.orders || []).map(summary => {
        const match =
          summary.order_kind === 'custom'
            ? customMap.get(summary.order_id) || customMap.get(summary.order_no)
            : undefined
        return normalizeOrderCenterToUnified(summary, match)
      })

      setRows(normalized)
      setTotalCount(ocRes.count ?? normalized.length)
      setTotalsState(ocRes.totals_deferred ? 'deferred' : 'ready')
      setTotalsByCurrency(ocRes.totals || [])
      setUnpricedCount(ocRes.unpriced_count ?? 0)

      if (
        tab === 'all' &&
        !submittedQ.trim() &&
        paymentFilter === 'all' &&
        fulfillmentFilter === 'all'
      ) {
        setSidebarCounts(prev => ({ ...prev, allOrders: ocRes.count ?? normalized.length }))
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      if (includeTotals) {
        setTotalsState('error')
        return
      }
      setRows([])
      setTotalCount(0)
      setTotalsByCurrency([])
      setLoadErrorObj(err)
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }, [
    tab,
    paymentFilter,
    fulfillmentFilter,
    submittedQ,
    offset,
    paymentCardsWorkbenchEnabled,
    permissions.canAccessCustomOrders,
    setSidebarCounts,
  ])

  React.useEffect(() => {
    void loadKpis()
  }, [loadKpis])

  React.useEffect(() => {
    void loadPage()
  }, [loadPage])

  const openDetail = React.useCallback((row: UnifiedOrderRow) => {
    setSelectedOrder(row)
    setSheetOpen(true)
  }, [])

  const exportCsv = () => {
    const header = [
      'Order No',
      'Kind',
      'Currency',
      'Net Paid',
      'Total',
      'Refunded',
      'Order Status',
      'Payment Status',
      'Fulfillment Status',
    ]
    const lines = [
      header.join(','),
      ...rows.map(r =>
        [
          r.orderNo,
          r.kind,
          r.currencyCode.toUpperCase(),
          r.netMinor !== null && r.minorDigits !== null
            ? (r.netMinor / 10 ** r.minorDigits).toFixed(r.minorDigits)
            : 'UNPRICED',
          r.totalMinor !== null && r.minorDigits !== null
            ? (r.totalMinor / 10 ** r.minorDigits).toFixed(r.minorDigits)
            : 'UNPRICED',
          r.refundedMinor !== null && r.minorDigits !== null
            ? (r.refundedMinor / 10 ** r.minorDigits).toFixed(r.minorDigits)
            : 'UNPRICED',
          r.orderStatus,
          r.paymentStatus,
          r.fulfillmentStatus,
        ].join(',')
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `365d4u-orders-page-${Math.floor(offset / PAGE_SIZE) + 1}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const columns = React.useMemo<ColumnDef<UnifiedOrderRow>[]>(
    () => [
      {
        id: 'order',
        header: () => t('订单编号 / 来源', 'Order / Source'),
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-[175px]">
              <div className="font-semibold text-foreground tabular-nums">{item.orderNo}</div>
              <div className="text-xs text-muted-foreground truncate max-w-[220px]">
                {item.customerEmail
                  ? `${item.customerEmail}${item.repLabel ? ` · ${t('跟单', 'Rep')}: ${item.repLabel}` : ''}`
                  : formatOrderSourceLabel(item.source, t)}
              </div>
            </div>
          )
        },
      },
      {
        id: 'kind',
        header: () => t('类型', 'Type'),
        cell: ({ row }) =>
          row.original.kind === 'custom' ? (
            <Badge variant="default">{t('定制单', 'Custom')}</Badge>
          ) : row.original.kind === 'invoice' ? (
            <Badge variant="outline">{t('支付账单', 'Bill')}</Badge>
          ) : (
            <Badge variant="secondary">{t('现货单', 'Standard')}</Badge>
          ),
      },
      {
        id: 'product',
        header: () => t('商品与摘要', 'Item / Summary'),
        cell: ({ row }) => (
          <div className="min-w-[170px] max-w-[240px]">
            <div className="font-medium text-foreground truncate">
              {row.original.productTitle ||
                (row.original.kind === 'standard'
                  ? t('点击查看明细', 'View order items')
                  : row.original.orderNo)}
            </div>
            <div className="text-xs text-muted-foreground truncate">
              {row.original.productSubtitle || formatOrderSourceLabel(row.original.source, t)}
            </div>
          </div>
        ),
      },
      {
        id: 'fulfillment',
        header: () => t('履约进度', 'Fulfillment'),
        cell: ({ row }) =>
          row.original.kind === 'custom' ? (
            <StageMiniStepper
              stage={row.original.stage}
              stageStarted={row.original.stageStarted}
              orderStatus={row.original.orderStatus}
              fulfillmentStatus={row.original.fulfillmentStatus}
              locale={locale}
            />
          ) : (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              {t('标准履约', 'Standard')} ·{' '}
              {translateFulfillmentStatus(row.original.fulfillmentStatus, locale)}
            </span>
          ),
      },
      {
        id: 'payment_pool',
        header: () => t('净收款进度池 (净收/总价)', 'Net Payment Pool'),
        cell: ({ row }) => (
          <PaymentPoolBar
            netMinor={row.original.netMinor}
            totalMinor={row.original.totalMinor}
            refundedMinor={row.original.refundedMinor}
            currencyCode={row.original.currencyCode}
            minorDigits={row.original.minorDigits}
            unpricedLabel={t('待核对', 'Unpriced')}
            refundedLabelPrefix={t('已退', 'Refunded')}
          />
        ),
      },
      {
        id: 'payment_status',
        header: () => t('支付状态', 'Payment'),
        cell: ({ row }) => {
          const payBadge = resolveOrderPaymentBadge(row.original, t)
          return <StatusDotPill tone={payBadge.tone} label={payBadge.label} />
        },
      },
      {
        id: 'risk_status',
        header: () => t('风险状态', 'Risk'),
        cell: ({ row }) => {
          const riskBadge = resolveOrderRiskBadge(row.original, t)
          return riskBadge.isReview ? (
            <StatusDotPill tone="amber" label={riskBadge.label} />
          ) : (
            <span className="text-xs text-muted-foreground">{riskBadge.label}</span>
          )
        },
      },
      {
        id: 'action',
        header: () => <div className="text-right">{t('操作', 'Action')}</div>,
        cell: ({ row }) => {
          const badge = resolveUnifiedOrderBadge(row.original, t, {
            paymentCardsWorkbenchEnabled,
          })
          return (
            <div className="text-right">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid={`order-action-${row.original.orderNo}`}
                onClick={e => {
                  e.stopPropagation()
                  openDetail(row.original)
                }}
              >
                {badge.actionLabel}
              </Button>
            </div>
          )
        },
      },
    ],
    [locale, openDetail, paymentCardsWorkbenchEnabled, t]
  )

  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
  })

  const visibleStart = totalCount === 0 ? 0 : offset + 1
  const visibleEnd = Math.min(totalCount, offset + rows.length)
  const hasPrev = offset > 0
  const hasNext = offset + PAGE_SIZE < totalCount

  return (
    <div className="space-y-5">
      {/* Page Title Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t('全部订单', 'All Orders')}
        </h1>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={rows.length === 0}>
            <Download className="h-3.5 w-3.5" />
            <span>{t('导出本页 CSV', 'Export Page CSV')}</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void loadKpis()
              void loadPage()
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div
        className={
          paymentCardsWorkbenchEnabled
            ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4'
            : 'grid grid-cols-1 gap-4 sm:grid-cols-2'
        }
      >
        {paymentCardsWorkbenchEnabled && (
          <Card>
            <CardContent className="p-5 space-y-1.5">
              <div className="text-xs text-muted-foreground">
                {t('进行中定制单', 'Active Custom')}
              </div>
              <div className="text-3xl font-bold tracking-tight tabular-nums">
                {kpiCounts.activeCustom !== null ? kpiCounts.activeCustom : '—'}
              </div>
              {kpiCounts.activeCustom === null && (
                <div className="text-xs text-muted-foreground">
                  {t('统计暂不可用', 'Count unavailable')}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardContent className="p-5 space-y-1.5">
            <div className="text-xs text-muted-foreground">
              {t('已付待发货现货', 'Paid Unfulfilled')}
            </div>
            <div className="text-3xl font-bold tracking-tight tabular-nums">
              {kpiCounts.readyStandard !== null ? kpiCounts.readyStandard : '—'}
            </div>
          </CardContent>
        </Card>

        {paymentCardsWorkbenchEnabled && (
          <Card>
            <CardContent className="p-5 space-y-1.5">
              <div className="text-xs text-muted-foreground">
                {t('待付收款卡片', 'Open Payment Cards')}
              </div>
              <div className="text-3xl font-bold tracking-tight tabular-nums">
                {kpiCounts.openCards !== null ? kpiCounts.openCards : '—'}
              </div>
              <div className="text-xs text-muted-foreground tabular-nums" data-testid="orders-open-cards-pending">
                {kpiCounts.openCardsBuckets !== null ? (
                  kpiCounts.openCardsBuckets.length > 0 ? (
                    <>
                      {t('分币种待收', 'Pending')}{' '}
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                        {formatCurrencyBucketsSummary(kpiCounts.openCardsBuckets)}
                      </span>
                    </>
                  ) : (
                    t('当前无待付卡片', 'No open cards')
                  )
                ) : (
                  t('超过 50 张，详见卡片页', '>50 open cards')
                )}
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardContent className="p-5 space-y-1.5">
            <div className="text-xs text-muted-foreground">
              {t('当前筛选净收汇总', 'Filtered Net Totals')}
            </div>
            {totalsState !== 'ready' ? (
              <div className="space-y-1" aria-live="polite">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={totalsState === 'loading'}
                  onClick={() => void loadPage(true)}
                >
                  {totalsState === 'loading'
                    ? t('正在计算汇总…', 'Calculating totals…')
                    : totalsState === 'error'
                      ? t('汇总失败，重试', 'Retry totals')
                      : t('计算全部订单净收', 'Calculate net totals')}
                </Button>
                <div className="text-xs text-muted-foreground tabular-nums">
                  {t(`共 ${totalCount} 笔匹配`, `${totalCount} matched`)}
                </div>
              </div>
            ) : totalsByCurrency.length > 0 ? (
              <div className="space-y-1" data-testid="orders-currency-totals">
                {totalsByCurrency.map(bucket => (
                  <div
                    key={bucket.currency_code}
                    className="text-xl font-bold tracking-tight tabular-nums leading-tight"
                  >
                    {formatMinorAmount(
                      bucket.net_minor,
                      bucket.currency_code,
                      bucket.minor_digits
                    )}
                  </div>
                ))}
                <div className="text-xs text-muted-foreground tabular-nums">
                  {t(`共 ${totalCount} 笔匹配`, `${totalCount} matched`)}
                  {unpricedCount > 0
                    ? ` · ${t(`${unpricedCount} 笔金额待核对`, `${unpricedCount} unpriced`)}`
                    : ''}
                </div>
              </div>
            ) : (
              <>
                <div className="text-3xl font-bold tracking-tight tabular-nums">—</div>
                <div className="text-xs text-muted-foreground">
                  {loadError
                    ? t('列表加载失败', 'List load failed')
                    : t(`当前筛选 ${totalCount} 笔`, `${totalCount} matched`)}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {loadError && (
        <Alert variant="destructive" data-testid="orders-load-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载订单列表失败', 'Failed to Load Orders')}</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{loadError}</span>
            <Button variant="outline" size="sm" onClick={() => void loadPage()} className="bg-background">
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Filter Toolbar + Table Container */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-3.5 xl:flex-row xl:items-center xl:justify-between">
          <Tabs
            value={tab}
            onValueChange={v => {
              const nextTab = v as OrderTab
              setTab(nextTab)
              if (nextTab === 'standard_ready' || nextTab === 'custom_ready') {
                setFulfillmentFilter('all')
              }
              if (nextTab === 'standard_ready' || nextTab === 'due') {
                setPaymentFilter('all')
              }
              setOffset(0)
            }}
          >
            <TabsList className="flex-wrap h-auto">
              <TabsTrigger value="all" data-testid="tab-orders-all">
                {t('全部订单', 'All')}
              </TabsTrigger>
              {paymentCardsWorkbenchEnabled && (
                <TabsTrigger value="custom" data-testid="tab-orders-custom">
                  {t('定制单', 'Custom')}
                </TabsTrigger>
              )}
              <TabsTrigger value="standard" data-testid="tab-orders-standard">
                {t('现货单', 'Standard')}
              </TabsTrigger>
              <TabsTrigger value="due" data-testid="tab-orders-due">
                {t('部分收款 / 待补款', 'Partial / Due')}
              </TabsTrigger>
              <TabsTrigger value="standard_ready" data-testid="tab-orders-standard-ready">
                {t('现货待发货', 'Standard Ready')}
              </TabsTrigger>
              {paymentCardsWorkbenchEnabled && (
                <TabsTrigger value="custom_ready" data-testid="tab-orders-custom-ready">
                  {t('定制待发货', 'Custom Ready')}
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>

          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={e => {
                e.preventDefault()
                setOffset(0)
                setSubmittedQ(searchInput)
              }}
              className="flex items-center gap-1.5"
            >
              <div className="relative w-[210px]">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  value={searchInput}
                  onChange={e => setSearchInput(e.target.value)}
                  placeholder={t('精确输入单号 / 订单 ID...', 'Exact order no / ID...')}
                  className="pl-8 h-9 text-xs"
                  data-testid="orders-search-input"
                />
              </div>
              <Button type="submit" variant="outline" size="sm" className="h-9">
                {t('检索', 'Search')}
              </Button>
            </form>

            <Select
              value={paymentFilter}
              disabled={tab === 'standard_ready' || tab === 'due'}
              onValueChange={v => {
                setPaymentFilter(v)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[125px] h-9" data-testid="orders-payment-filter">
                <SelectValue placeholder={t('+ 支付状态', '+ Payment')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部支付状态', 'All Payment')}</SelectItem>
                <SelectItem value="settled">{t('已全额结清', 'Settled')}</SelectItem>
                <SelectItem value="partial">{t('部分收款', 'Partial')}</SelectItem>
                <SelectItem value="unpaid">{t('未支付', 'Unpaid')}</SelectItem>
                <SelectItem value="overpaid">{t('超额收款', 'Overpaid')}</SelectItem>
                <SelectItem value="review">{t('支付复核', 'Review')}</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={fulfillmentFilter}
              disabled={tab === 'standard_ready' || tab === 'custom_ready'}
              onValueChange={v => {
                setFulfillmentFilter(v)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[130px] h-9" data-testid="orders-fulfillment-filter">
                <SelectValue placeholder={t('+ 履约状态', '+ Fulfillment')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部履约状态', 'All Fulfillment')}</SelectItem>
                <SelectItem value="design">{t('设计阶段', 'Design')}</SelectItem>
                <SelectItem value="production">{t('生产中', 'Production')}</SelectItem>
                <SelectItem value="ready_to_ship">{t('待发货', 'Ready To Ship')}</SelectItem>
                <SelectItem value="unfulfilled">{t('未履约', 'Unfulfilled')}</SelectItem>
                <SelectItem value="shipped">{t('已发货', 'Shipped')}</SelectItem>
                <SelectItem value="delivered">{t('已送达', 'Delivered')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : loadError ? (
          <div className="p-10 text-center text-xs text-red-700 dark:text-red-400">{loadError}</div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center text-sm text-muted-foreground">
            {t('当前筛选条件下暂无匹配订单。', 'No orders match the current filters.')}
          </div>
        ) : (
          <Table data-testid="orders-table">
            <TableHeader>
              {table.getHeaderGroups().map(hg => (
                <TableRow key={hg.id}>
                  {hg.headers.map(h => (
                    <TableHead key={h.id}>
                      {h.isPlaceholder
                        ? null
                        : flexRender(h.column.columnDef.header, h.getContext())}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map(row => (
                <TableRow
                  key={row.id}
                  onClick={() => openDetail(row.original)}
                  data-testid={`order-row-${row.original.orderNo}`}
                  className="cursor-pointer"
                >
                  {row.getVisibleCells().map(cell => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {/* Real Server Pagination Footer */}
        <div className="flex flex-col gap-2 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between text-xs text-muted-foreground">
          <div className="tabular-nums" data-testid="orders-pagination-summary">
            {t(
              `显示第 ${visibleStart}–${visibleEnd} 条，共 ${totalCount} 条服务端记录（每页 ${PAGE_SIZE} 条）`,
              `Showing ${visibleStart}–${visibleEnd} of ${totalCount} server records (${PAGE_SIZE} / page)`
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              disabled={!hasPrev || loading}
              data-testid="orders-prev-page"
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOffset(offset + PAGE_SIZE)}
              disabled={!hasNext || loading}
              data-testid="orders-next-page"
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      </div>

      <OrderDetailSheet order={selectedOrder} open={sheetOpen} onOpenChange={setSheetOpen} />
    </div>
  )
}

export default function AllOrdersPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      }
    >
      <AllOrdersContent />
    </React.Suspense>
  )
}
