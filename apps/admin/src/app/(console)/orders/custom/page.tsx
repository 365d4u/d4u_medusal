'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { Kanban, List, RefreshCw, Search } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { CustomOrderRecord, FulfillmentStageNo } from '@/lib/admin-types'
import { formatMoney, STAGE_WATERMARK_DEFS } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
  PaymentPoolBar,
  StageMiniStepper,
  StatusDotPill,
} from '@/components/orders/order-visuals'
import { CustomFulfillmentSheet } from '@/components/orders/custom-fulfillment-sheet'

function CustomKanbanContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()

  const [viewMode, setViewMode] = React.useState<'kanban' | 'table'>('kanban')
  const [statusFilter, setStatusFilter] = React.useState<'active_all' | 'all' | 'draft' | 'shipped'>(
    'active_all'
  )
  const [search, setSearch] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [orders, setOrders] = React.useState<CustomOrderRecord[]>([])
  const [activeOrderId, setActiveOrderId] = React.useState<string | null>(
    searchParams.get('orderId')
  )
  const [sheetOpen, setSheetOpen] = React.useState(Boolean(searchParams.get('orderId')))

  const loadOrders = React.useCallback(async () => {
    setLoading(true)
    try {
      const res = await adminApi.listCustomOrders({ limit: 100 })
      setOrders(res.orders || [])
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void loadOrders()
  }, [loadOrders])

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    return orders.filter(o => {
      if (statusFilter === 'active_all' && o.status !== 'active' && o.status !== 'draft') {
        return false
      }
      if (statusFilter === 'draft' && o.status !== 'draft') return false
      if (statusFilter === 'shipped' && o.status !== 'shipped' && o.status !== 'completed') {
        return false
      }
      if (q) {
        const hay = `${o.order_no} ${o.title} ${o.customer_email} ${o.sku}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [orders, statusFilter, search])

  const columnsByStage = React.useMemo(() => {
    const map: Record<FulfillmentStageNo, CustomOrderRecord[]> = { 1: [], 2: [], 3: [], 4: [] }
    for (const o of filtered) {
      const st: FulfillmentStageNo =
        o.current_stage === 1 || o.current_stage === 2 || o.current_stage === 3 || o.current_stage === 4
          ? o.current_stage
          : 1
      map[st].push(o)
    }
    return map
  }, [filtered])

  const openOrder = (id: string) => {
    setActiveOrderId(id)
    setSheetOpen(true)
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('定制履约看板', 'Custom Order Fulfillment Kanban')}
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t(
              '四阶段强水位线管控：01 平面概念 → 02 3D 设计 → 03 工厂生产 → 04 正式发货。点击卡片打开完整履约抽屉。',
              'Four-stage watermark workflow: 2D Concept → 3D CAD → Production → Shipping.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-[#fafafa] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('kanban')}
              data-testid="toggle-view-kanban"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'kanban'
                  ? 'bg-[#18181b] text-white'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Kanban className="h-3.5 w-3.5" />
              <span>{t('四阶段看板', 'Kanban')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              data-testid="toggle-view-table"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'table'
                  ? 'bg-[#18181b] text-white'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>{t('表格列表', 'Table')}</span>
            </button>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadOrders()}>
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={statusFilter}
          onValueChange={v => setStatusFilter(v as typeof statusFilter)}
        >
          <TabsList>
            <TabsTrigger value="active_all">{t('履约中 + 草稿', 'Active & Drafts')}</TabsTrigger>
            <TabsTrigger value="all">{t('全部定制单', 'All')}</TabsTrigger>
            <TabsTrigger value="draft">{t('仅草稿', 'Drafts')}</TabsTrigger>
            <TabsTrigger value="shipped">{t('已发货 / 完成', 'Shipped / Done')}</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative w-full sm:w-[260px]">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('搜索定制单号、商品、客户邮箱...', 'Search custom order, title, email...')}
            className="pl-8 h-9 text-xs"
          />
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {[1, 2, 3, 4].map(i => (
            <Skeleton key={i} className="h-[420px] rounded-xl" />
          ))}
        </div>
      ) : viewMode === 'kanban' ? (
        <div
          className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4"
          data-testid="custom-kanban-board"
        >
          {STAGE_WATERMARK_DEFS.map(def => {
            const stageOrders = columnsByStage[def.stage]
            return (
              <div
                key={def.stage}
                data-testid={`kanban-col-stage-${def.stage}`}
                className="flex flex-col rounded-xl border border-border bg-[#fafafa] min-h-[460px]"
              >
                <div className="border-b border-border bg-white rounded-t-xl px-4 py-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {locale === 'en' ? def.labelEn : def.labelZh}
                    </span>
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-zinc-700">
                      {stageOrders.length}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {locale === 'en' ? def.hintEn : def.hintZh}
                  </div>
                </div>

                <div className="flex-1 p-3 space-y-2.5">
                  {stageOrders.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-zinc-200 bg-white/60 p-6 text-center text-xs text-muted-foreground">
                      {t('该阶段暂无定制单', 'No orders in this stage')}
                    </div>
                  ) : (
                    stageOrders.map(order => {
                      const totalCents =
                        (order.product_total_cents || 0) + (order.shipping_fee_cents || 0)
                      const thresholdCents = Math.round((totalCents * def.ratioPercent) / 100)
                      const shortfallCents = Math.max(0, thresholdCents - (order.paid_total_cents || 0))
                      return (
                        <button
                          key={order.id}
                          type="button"
                          onClick={() => openOrder(order.id)}
                          data-testid={`kanban-card-${order.order_no}`}
                          className="w-full rounded-xl border border-border bg-white p-3.5 text-left transition-colors hover:border-zinc-400 space-y-2.5 cursor-pointer"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold tabular-nums text-foreground">
                                {order.order_no}
                              </div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                {order.customer_email}
                              </div>
                            </div>
                            <Badge variant={order.status === 'draft' ? 'secondary' : 'outline'}>
                              {order.status === 'draft'
                                ? t('草稿', 'Draft')
                                : order.status === 'shipped'
                                  ? t('已发货', 'Shipped')
                                  : `S0${order.current_stage}`}
                            </Badge>
                          </div>

                          <div>
                            <div className="text-xs font-medium text-foreground line-clamp-1">
                              {order.title}
                            </div>
                            <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {[
                                order.spec_json?.metal_type,
                                order.spec_json?.main_stone,
                                order.spec_json?.ring_size_or_dimension,
                              ]
                                .filter(Boolean)
                                .join(' · ') || order.sku}
                            </div>
                          </div>

                          <PaymentPoolBar
                            paidCents={order.paid_total_cents || 0}
                            totalCents={totalCents}
                            currencyCode={order.currency_code}
                          />

                          <div className="flex items-center justify-between pt-0.5 text-[11px]">
                            {shortfallCents > 0 ? (
                              <StatusDotPill
                                tone="amber"
                                label={`${t('差', 'Due')} ${formatMoney(shortfallCents, order.currency_code, { compactWhole: true })}`}
                              />
                            ) : (
                              <StatusDotPill tone="emerald" label={t('水位已达标', 'Threshold Met')} />
                            )}
                            <span className="text-muted-foreground font-medium">
                              {t('处置 →', 'Open →')}
                            </span>
                          </div>
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-white overflow-hidden" data-testid="custom-table-view">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('定制单号 / 客户', 'Order / Customer')}</TableHead>
                <TableHead>{t('商品与规格', 'Product & Specs')}</TableHead>
                <TableHead>{t('四阶段进度', '4-Stage Progress')}</TableHead>
                <TableHead>{t('收款进度池', 'Payment Pool')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(order => {
                const totalCents =
                  (order.product_total_cents || 0) + (order.shipping_fee_cents || 0)
                return (
                  <TableRow
                    key={order.id}
                    onClick={() => openOrder(order.id)}
                    className="cursor-pointer"
                  >
                    <TableCell>
                      <div className="font-semibold tabular-nums">{order.order_no}</div>
                      <div className="text-xs text-muted-foreground">{order.customer_email}</div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{order.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {order.spec_json?.metal_type || order.sku}
                      </div>
                    </TableCell>
                    <TableCell>
                      <StageMiniStepper
                        stage={order.current_stage}
                        stageStarted={order.stage_started}
                        status={order.status}
                        locale={locale}
                      />
                    </TableCell>
                    <TableCell>
                      <PaymentPoolBar
                        paidCents={order.paid_total_cents || 0}
                        totalCents={totalCents}
                        currencyCode={order.currency_code}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm">
                        {t('打开履约抽屉', 'Manage')}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <CustomFulfillmentSheet
        orderId={activeOrderId}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        onMutated={() => void loadOrders()}
      />
    </div>
  )
}

export default function CustomOrdersKanbanPage() {
  return (
    <React.Suspense
      fallback={
        <div className="grid grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => (
            <Skeleton key={i} className="h-[360px] rounded-xl" />
          ))}
        </div>
      }
    >
      <CustomKanbanContent />
    </React.Suspense>
  )
}
