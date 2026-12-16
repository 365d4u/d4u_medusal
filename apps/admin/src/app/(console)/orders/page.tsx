'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { Download, RefreshCw, Search } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import { formatMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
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
  normalizeCustomToUnified,
  normalizeOrderCenterToUnified,
  PaymentPoolBar,
  resolveUnifiedOrderBadge,
  StageMiniStepper,
  StatusDotPill,
  type UnifiedOrderRow,
} from '@/components/orders/order-visuals'
import { OrderDetailSheet } from '@/components/orders/order-detail-sheet'

type OrderTab = 'all' | 'custom' | 'standard' | 'due' | 'ready_to_ship'

function AllOrdersContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()
  const { setSidebarCounts } = useStaffSession()

  const [loading, setLoading] = React.useState(true)
  const [rows, setRows] = React.useState<UnifiedOrderRow[]>([])
  const [openCardsSummary, setOpenCardsSummary] = React.useState({ count: 0, pendingCents: 0 })
  const [tab, setTab] = React.useState<OrderTab>('all')
  const [search, setSearch] = React.useState(searchParams.get('q') || '')
  const [stageFilter, setStageFilter] = React.useState<string>('all')
  const [paymentFilter, setPaymentFilter] = React.useState<string>('all')

  const [selectedOrder, setSelectedOrder] = React.useState<UnifiedOrderRow | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)

  React.useEffect(() => {
    const q = searchParams.get('q')
    if (q !== null) setSearch(q)
  }, [searchParams])

  const loadData = React.useCallback(async () => {
    setLoading(true)
    const [customRes, standardRes, cardsRes] = await Promise.allSettled([
      adminApi.listCustomOrders({ limit: 100 }),
      adminApi.listOrderCenterOrders({ order_kind: 'standard', limit: 100 }),
      adminApi.listPaymentCards({ status: 'open', limit: 100 }),
    ])

    const merged: UnifiedOrderRow[] = []
    let activeCustomCount = 0

    if (customRes.status === 'fulfilled') {
      const customOrders = customRes.value.orders || []
      activeCustomCount = customOrders.filter(o => o.status === 'active' || o.status === 'draft').length
      merged.push(...customOrders.map(normalizeCustomToUnified))
    }

    if (standardRes.status === 'fulfilled') {
      const stdOrders = standardRes.value.orders || []
      merged.push(...stdOrders.map(normalizeOrderCenterToUnified))
    }

    merged.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))
    setRows(merged)

    let openCardsCount = 0
    if (cardsRes.status === 'fulfilled') {
      const cards = cardsRes.value.payment_cards || []
      openCardsCount = cardsRes.value.count ?? cards.length
      setOpenCardsSummary({
        count: openCardsCount,
        pendingCents: cards.reduce((sum, c) => sum + (c.total_amount_cents || 0), 0),
      })
    }

    setSidebarCounts(prev => ({
      ...prev,
      allOrders: merged.length,
      customOrders: activeCustomCount,
      openCards: openCardsCount,
    }))
    setLoading(false)
  }, [setSidebarCounts])

  React.useEffect(() => {
    void loadData()
  }, [loadData])

  const counts = React.useMemo(() => {
    const custom = rows.filter(r => r.kind === 'custom')
    const standard = rows.filter(r => r.kind === 'standard')
    const due = rows.filter(r => r.needsPayment)
    const ready = rows.filter(r => r.readyToShip)
    const totalPaidCents = rows.reduce((s, r) => s + r.paidCents, 0)
    const stage2Pending = custom.filter(r => r.stage === 2 && r.status === 'active').length
    const readyStandard = standard.filter(r => r.readyToShip || r.paidCents >= r.totalCents).length
    return {
      all: rows.length,
      custom: custom.length,
      standard: standard.length,
      due: due.length,
      ready: ready.length,
      activeCustom: custom.filter(r => r.status === 'active' || r.status === 'draft').length,
      stage2Pending,
      readyStandard,
      totalPaidCents,
    }
  }, [rows])

  const filteredRows = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter(r => {
      if (tab === 'custom' && r.kind !== 'custom') return false
      if (tab === 'standard' && r.kind !== 'standard') return false
      if (tab === 'due' && !r.needsPayment) return false
      if (tab === 'ready_to_ship' && !r.readyToShip) return false
      if (stageFilter !== 'all') {
        if (r.kind !== 'custom' || String(r.stage) !== stageFilter) return false
      }
      if (paymentFilter === 'paid' && !(r.totalCents > 0 && r.paidCents >= r.totalCents)) {
        return false
      }
      if (paymentFilter === 'partial' && !(r.paidCents > 0 && r.paidCents < r.totalCents)) {
        return false
      }
      if (paymentFilter === 'unpaid' && r.paidCents > 0) return false
      if (q) {
        const hay = `${r.orderNo} ${r.customerEmail} ${r.productTitle} ${r.repLabel}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rows, tab, stageFilter, paymentFilter, search])

  const openDetail = React.useCallback((row: UnifiedOrderRow) => {
    setSelectedOrder(row)
    setSheetOpen(true)
  }, [])

  const exportCsv = () => {
    const header = ['Order No', 'Kind', 'Customer Email', 'Product', 'Paid (USD)', 'Total (USD)', 'Status']
    const lines = [
      header.join(','),
      ...filteredRows.map(r =>
        [
          r.orderNo,
          r.kind,
          r.customerEmail,
          `"${r.productTitle.replace(/"/g, '""')}"`,
          (r.paidCents / 100).toFixed(2),
          (r.totalCents / 100).toFixed(2),
          r.status,
        ].join(',')
      ),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `365d4u-orders-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const columns = React.useMemo<ColumnDef<UnifiedOrderRow>[]>(
    () => [
      {
        id: 'order',
        header: () => t('订单编号 / 客户', 'Order / Customer'),
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-[170px]">
              <div className="font-semibold text-foreground tabular-nums">{item.orderNo}</div>
              <div className="text-xs text-muted-foreground truncate max-w-[210px]">
                {item.customerEmail} · {item.kind === 'custom' ? `${t('跟单', 'Rep')}: ${item.repLabel}` : item.repLabel}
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
          ) : (
            <Badge variant="secondary">{t('现货单', 'Standard')}</Badge>
          ),
      },
      {
        id: 'product',
        header: () => t('商品与参考款', 'Product & Reference'),
        cell: ({ row }) => (
          <div className="min-w-[180px] max-w-[240px]">
            <div className="font-medium text-foreground truncate">{row.original.productTitle}</div>
            <div className="text-xs text-muted-foreground truncate">
              {row.original.productSubtitle}
            </div>
          </div>
        ),
      },
      {
        id: 'fulfillment',
        header: () => t('四阶段履约进度', '4-Stage Fulfillment'),
        cell: ({ row }) =>
          row.original.kind === 'custom' ? (
            <StageMiniStepper
              stage={row.original.stage}
              stageStarted={row.original.stageStarted}
              status={row.original.status}
              locale={locale}
            />
          ) : (
            <span className="text-xs text-muted-foreground whitespace-nowrap">
              {t('标准现货 · 一次全款', 'Standard · Full Payment')}
            </span>
          ),
      },
      {
        id: 'payment_pool',
        header: () => t('收款进度池 (实付/总价)', 'Payment Pool (Paid/Total)'),
        cell: ({ row }) => (
          <PaymentPoolBar
            paidCents={row.original.paidCents}
            totalCents={row.original.totalCents}
            currencyCode={row.original.currencyCode}
          />
        ),
      },
      {
        id: 'status',
        header: () => t('当前状态', 'Status'),
        cell: ({ row }) => {
          const badge = resolveUnifiedOrderBadge(row.original, t)
          return <StatusDotPill tone={badge.tone} label={badge.label} />
        },
      },
      {
        id: 'action',
        header: () => <div className="text-right">{t('操作', 'Action')}</div>,
        cell: ({ row }) => {
          const badge = resolveUnifiedOrderBadge(row.original, t)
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
    [locale, openDetail, t]
  )

  const table = useReactTable({
    data: filteredRows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 10 } },
  })

  const pageIndex = table.getState().pagination.pageIndex
  const pageSize = table.getState().pagination.pageSize
  const visibleStart = filteredRows.length === 0 ? 0 : pageIndex * pageSize + 1
  const visibleEnd = Math.min(filteredRows.length, (pageIndex + 1) * pageSize)

  return (
    <div className="space-y-5">
      {/* Page Title Row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('全部订单', 'All Orders')}
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t(
              '统一管理现货标品单与非标定制单；点击单号进入对应履约详情，彻底告别多入口切换。',
              'Manage ready-to-ship and bespoke custom orders in one unified workspace.'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" />
            <span>{t('导出 CSV', 'Export CSV')}</span>
          </Button>
          <Button variant="outline" size="sm" onClick={() => void loadData()}>
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
        </div>
      </div>

      {/* 4 KPI Summary Cards (1:1 with A1) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardContent className="p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('进行中定制单', 'Active Custom')}</span>
              <span>{t('四阶段履约', '4-Stage')}</span>
            </div>
            <div className="text-3xl font-bold tracking-tight tabular-nums">
              {counts.activeCustom}
            </div>
            <div className="text-xs text-emerald-700 tabular-nums">
              {t(`${counts.stage2Pending} 单 待传 3D / 确认`, `${counts.stage2Pending} awaiting 3D / approval`)}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('待发货现货单', 'Ready To Ship')}</span>
              <span>Ready To Ship</span>
            </div>
            <div className="text-3xl font-bold tracking-tight tabular-nums">
              {counts.readyStandard}
            </div>
            <div className="text-xs text-muted-foreground">
              {t('全部已全款结清', 'Fully paid standard orders')}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('待付收款卡片', 'Open Payment Cards')}</span>
              <span className="font-mono">/pay/&lt;token&gt;</span>
            </div>
            <div className="text-3xl font-bold tracking-tight tabular-nums">
              {openCardsSummary.count}
            </div>
            <div className="text-xs text-muted-foreground tabular-nums">
              {t('合计待收', 'Pending')}{' '}
              <span className="text-emerald-700 font-medium">
                {formatMoney(openCardsSummary.pendingCents)}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('实收进度池累计', 'Total Captured Pool')}</span>
              <span>USD</span>
            </div>
            <div className="text-3xl font-bold tracking-tight tabular-nums">
              {formatMoney(counts.totalPaidCents)}
            </div>
            <div className="text-xs text-emerald-700 tabular-nums">
              {t(`共 ${counts.all} 笔实时订单 · 0 异常`, `${counts.all} live orders · 0 errors`)}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter Toolbar + Table Container */}
      <div className="rounded-xl border border-border bg-white overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-3.5 xl:flex-row xl:items-center xl:justify-between">
          <Tabs value={tab} onValueChange={v => setTab(v as OrderTab)}>
            <TabsList className="flex-wrap h-auto">
              <TabsTrigger value="all" data-testid="tab-orders-all">
                {t(`全部 (${counts.all})`, `All (${counts.all})`)}
              </TabsTrigger>
              <TabsTrigger value="custom" data-testid="tab-orders-custom">
                {t(`定制单 (${counts.custom})`, `Custom (${counts.custom})`)}
              </TabsTrigger>
              <TabsTrigger value="standard" data-testid="tab-orders-standard">
                {t(`现货单 (${counts.standard})`, `Standard (${counts.standard})`)}
              </TabsTrigger>
              <TabsTrigger value="due" data-testid="tab-orders-due">
                {t(`待补款 / 尾款 (${counts.due})`, `Balance Due (${counts.due})`)}
              </TabsTrigger>
              <TabsTrigger value="ready_to_ship" data-testid="tab-orders-ready">
                {t(`待发货 (${counts.ready})`, `Ready (${counts.ready})`)}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-[220px]">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={t('按单号 / 客户 / 跟单员筛选...', 'Filter by order, email...')}
                className="pl-8 h-9 text-xs"
                data-testid="orders-search-input"
              />
            </div>

            <Select value={stageFilter} onValueChange={setStageFilter}>
              <SelectTrigger className="w-[125px] h-9">
                <SelectValue placeholder={t('+ 履约阶段', '+ Stage')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部履约阶段', 'All Stages')}</SelectItem>
                <SelectItem value="1">{t('01 平面概念', '01 2D Concept')}</SelectItem>
                <SelectItem value="2">{t('02 3D 设计', '02 3D CAD')}</SelectItem>
                <SelectItem value="3">{t('03 工厂生产', '03 Production')}</SelectItem>
                <SelectItem value="4">{t('04 正式发货', '04 Shipping')}</SelectItem>
              </SelectContent>
            </Select>

            <Select value={paymentFilter} onValueChange={setPaymentFilter}>
              <SelectTrigger className="w-[125px] h-9">
                <SelectValue placeholder={t('+ 支付状态', '+ Payment')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部支付状态', 'All Payment')}</SelectItem>
                <SelectItem value="paid">{t('已全额结清', 'Fully Paid')}</SelectItem>
                <SelectItem value="partial">{t('部分收款', 'Partial Paid')}</SelectItem>
                <SelectItem value="unpaid">{t('待付首付', 'Unpaid')}</SelectItem>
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
        ) : filteredRows.length === 0 ? (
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
                      {h.isPlaceholder ? null : flexRender(h.column.columnDef.header, h.getContext())}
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

        {/* Pagination Footer */}
        <div className="flex flex-col gap-2 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between text-xs text-muted-foreground">
          <div className="tabular-nums">
            {t(
              `显示第 ${visibleStart}–${visibleEnd} 条，共 ${filteredRows.length} 条记录（Medusa Headless /admin/* 实时数据）`,
              `Showing ${visibleStart}–${visibleEnd} of ${filteredRows.length} orders (Medusa Headless /admin/* live)`
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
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
