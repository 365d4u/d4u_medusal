'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { AlertTriangle, Kanban, List, RefreshCw, Search } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  CustomOrderDbStatus,
  CustomOrderDetailResponse,
  CustomOrderRecord,
  FulfillmentStageNo,
} from '@/lib/admin-types'
import {
  computeNetPaidCents,
  formatMoney,
  STAGE_DISPLAY_META,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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

const PAGE_SIZE = 20

function CustomKanbanContent() {
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()

  const [viewMode, setViewMode] = React.useState<'kanban' | 'table'>('kanban')
  const [statusFilter, setStatusFilter] = React.useState<'active' | 'all' | 'draft' | 'shipped'>(
    'active'
  )
  const [search, setSearch] = React.useState('')
  const [offset, setOffset] = React.useState(0)
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [orders, setOrders] = React.useState<CustomOrderRecord[]>([])
  const [totalCount, setTotalCount] = React.useState(0)

  // Authoritative server progress per visible order (P1-02: zero client percentage formulas!)
  const [progressByOrder, setProgressByOrder] = React.useState<
    Record<string, CustomOrderDetailResponse['progress'] | 'error'>
  >({})

  const [activeOrderId, setActiveOrderId] = React.useState<string | null>(
    searchParams.get('orderId')
  )
  const [sheetOpen, setSheetOpen] = React.useState(Boolean(searchParams.get('orderId')))
  const prevParamOrderIdRef = React.useRef<string | null>(searchParams.get('orderId'))

  // P1-08: React to URL ?orderId=... additions, switches, AND removals (e.g. browser Back)
  React.useEffect(() => {
    const paramOrderId = searchParams.get('orderId')
    if (paramOrderId) {
      setActiveOrderId(paramOrderId)
      setSheetOpen(true)
    } else if (prevParamOrderIdRef.current !== null) {
      setSheetOpen(false)
      setActiveOrderId(null)
    }
    prevParamOrderIdRef.current = paramOrderId
  }, [searchParams])

  const listSeqRef = React.useRef(0)

  const loadOrders = React.useCallback(async () => {
    const seq = ++listSeqRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const apiStatus: CustomOrderDbStatus | undefined =
        statusFilter === 'all' ? undefined : statusFilter
      const res = await adminApi.listCustomOrders({
        status: apiStatus,
        limit: PAGE_SIZE,
        offset,
      })
      if (seq !== listSeqRef.current) return
      const fetched = res.orders || []
      setOrders(fetched)
      setTotalCount(res.count ?? fetched.length)
      setProgressByOrder({})

      // Hydrate authoritative progress for visible cards concurrently
      const settled = await Promise.allSettled(
        fetched.map(o => adminApi.getCustomOrderDetail(o.id))
      )
      if (seq !== listSeqRef.current) return
      const nextMap: Record<string, CustomOrderDetailResponse['progress'] | 'error'> = {}
      settled.forEach((entry, idx) => {
        const ord = fetched[idx]
        if (entry.status === 'fulfilled') {
          nextMap[ord.id] = entry.value.progress
        } else {
          nextMap[ord.id] = 'error'
        }
      })
      setProgressByOrder(nextMap)
    } catch (err) {
      if (seq !== listSeqRef.current) return
      setOrders([])
      setTotalCount(0)
      setLoadError(err instanceof Error ? err.message : 'Failed to load custom orders')
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [statusFilter, offset])

  React.useEffect(() => {
    void loadOrders()
  }, [loadOrders])

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return orders
    return orders.filter(o => {
      const hay = `${o.order_no} ${o.title} ${o.customer_email} ${o.sku}`.toLowerCase()
      return hay.includes(q)
    })
  }, [orders, search])

  // P1-02: Never shove unstarted drafts into Stage 1! Separate unstarted/draft orders cleanly.
  const { unstartedOrders, columnsByStage } = React.useMemo(() => {
    const unstarted: CustomOrderRecord[] = []
    const map: Record<FulfillmentStageNo, CustomOrderRecord[]> = { 1: [], 2: [], 3: [], 4: [] }
    for (const o of filtered) {
      if (o.status === 'draft' || !o.stage_started) {
        unstarted.push(o)
        continue
      }
      const prog = progressByOrder[o.id]
      const authStage =
        prog && prog !== 'error' && prog.current_unlocked_stage >= 1
          ? prog.current_unlocked_stage
          : o.current_stage
      const st: FulfillmentStageNo =
        authStage === 1 || authStage === 2 || authStage === 3 || authStage === 4 ? authStage : 1
      map[st].push(o)
    }
    return { unstartedOrders: unstarted, columnsByStage: map }
  }, [filtered, progressByOrder])

  const openOrder = (id: string) => {
    setActiveOrderId(id)
    setSheetOpen(true)
  }

  const renderCardGatePill = (order: CustomOrderRecord, stageNo: FulfillmentStageNo) => {
    const prog = progressByOrder[order.id]
    if (!prog) {
      return <StatusDotPill tone="zinc" label={t('水位加载中...', 'Checking...')} />
    }
    if (prog === 'error') {
      return <StatusDotPill tone="zinc" label={t('水位待核对', 'Check Detail')} />
    }
    const currentStageGate = prog.stages.find(s => s.stage_no === stageNo)
    const nextGate = prog.next_stage_no
      ? prog.stages.find(s => s.stage_no === prog.next_stage_no)
      : null

    if (currentStageGate?.is_underfunded_after_repricing) {
      return (
        <StatusDotPill
          tone="amber"
          label={`${t('改价后缺', 'Repriced -')} ${formatMoney(currentStageGate.shortfall_cents, order.currency_code, { compactWhole: true })}`}
        />
      )
    }
    if (nextGate) {
      if (nextGate.shortfall_cents > 0) {
        return (
          <StatusDotPill
            tone="amber"
            label={`${t(`下阶段差`, `Next due`)} ${formatMoney(nextGate.shortfall_cents, order.currency_code, { compactWhole: true })}`}
          />
        )
      }
      if (!nextGate.previous_stage_artifact_approved) {
        return <StatusDotPill tone="amber" label={t('待交付物确认', 'Approval Needed')} />
      }
      return <StatusDotPill tone="emerald" label={t('可推进下阶段', 'Ready for Next')} />
    }
    if (prog.is_fully_paid) {
      return <StatusDotPill tone="emerald" label={t('尾款已结清', 'Fully Paid')} />
    }
    return (
      <StatusDotPill
        tone="amber"
        label={`${t('余款', 'Due')} ${formatMoney(prog.remaining_balance_cents, order.currency_code, { compactWhole: true })}`}
      />
    )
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
              '严格消费后端权威政策水位线（口径 B / 订单覆盖）与净收款，未启动草稿单独分区展示。',
              'Powered by server-authoritative stage thresholds and net payment pools; unstarted drafts are separated.'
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
          onValueChange={v => {
            setStatusFilter(v as typeof statusFilter)
            setOffset(0)
          }}
        >
          <TabsList>
            <TabsTrigger value="active">{t('履约进行中', 'Active')}</TabsTrigger>
            <TabsTrigger value="all">{t('全部状态', 'All')}</TabsTrigger>
            <TabsTrigger value="draft">{t('未启动草稿', 'Drafts')}</TabsTrigger>
            <TabsTrigger value="shipped">{t('已发货', 'Shipped')}</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative w-full sm:w-[260px]">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('本页筛选单号、商品、客户邮箱...', 'Filter page by order, email...')}
            className="pl-8 h-9 text-xs"
          />
        </div>
      </div>

      {loadError && (
        <Alert variant="destructive" data-testid="kanban-load-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载定制单失败', 'Failed to Load Custom Orders')}</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{loadError}</span>
            <Button variant="outline" size="sm" className="bg-white" onClick={() => void loadOrders()}>
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Unstarted / Draft Orders Strip (Never mixed into Stage 1!) */}
      {!loading && viewMode === 'kanban' && unstartedOrders.length > 0 && (
        <div
          className="rounded-xl border border-border bg-[#fafafa] p-4 space-y-2.5"
          data-testid="kanban-unstarted-drafts"
        >
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-foreground">
              {t(
                `未启动履约 / 草稿单（${unstartedOrders.length}）— 首付达标激活后进入阶段 01`,
                `Unstarted / Draft Orders (${unstartedOrders.length}) — Enters Stage 01 after activation`
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {unstartedOrders.map(order => {
              const totalCents = (order.product_total_cents || 0) + (order.shipping_fee_cents || 0)
              const netCents = computeNetPaidCents(order.paid_total_cents, order.refunded_total_cents)
              return (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => openOrder(order.id)}
                  data-testid={`kanban-draft-${order.order_no}`}
                  className="rounded-lg border border-border bg-white p-3 text-left hover:border-zinc-400 space-y-1.5 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold tabular-nums">{order.order_no}</span>
                    <Badge variant="secondary">{t('未启动', 'Unstarted')}</Badge>
                  </div>
                  <div className="text-xs font-medium truncate">{order.title}</div>
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    {formatMoney(netCents, order.currency_code)} /{' '}
                    {formatMoney(totalCents, order.currency_code)}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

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
          {STAGE_DISPLAY_META.map(def => {
            const stageOrders = columnsByStage[def.stage]
            return (
              <div
                key={def.stage}
                data-testid={`kanban-col-stage-${def.stage}`}
                className="flex flex-col rounded-xl border border-border bg-[#fafafa] min-h-[440px]"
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
                      const prog = progressByOrder[order.id]
                      const totalCents =
                        prog && prog !== 'error'
                          ? prog.grand_total_cents
                          : (order.product_total_cents || 0) + (order.shipping_fee_cents || 0)
                      const netCents =
                        prog && prog !== 'error'
                          ? prog.total_paid_cents
                          : computeNetPaidCents(order.paid_total_cents, order.refunded_total_cents)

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
                            <Badge variant="outline">
                              {order.status === 'shipped'
                                ? t('已发货', 'Shipped')
                                : `S0${def.stage}`}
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
                            netMinor={netCents}
                            totalMinor={totalCents}
                            refundedMinor={order.refunded_total_cents}
                            currencyCode={order.currency_code}
                            minorDigits={2}
                            unpricedLabel={t('待核对', 'Unpriced')}
                            refundedLabelPrefix={t('已退', 'Refunded')}
                          />

                          <div className="flex items-center justify-between pt-0.5 text-[11px]">
                            {renderCardGatePill(order, def.stage)}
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
        <div
          className="rounded-xl border border-border bg-white overflow-hidden"
          data-testid="custom-table-view"
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('定制单号 / 客户', 'Order / Customer')}</TableHead>
                <TableHead>{t('商品与规格', 'Product & Specs')}</TableHead>
                <TableHead>{t('四阶段进度', '4-Stage Progress')}</TableHead>
                <TableHead>{t('净收款进度池', 'Net Payment Pool')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(order => {
                const totalCents =
                  (order.product_total_cents || 0) + (order.shipping_fee_cents || 0)
                const netCents = computeNetPaidCents(
                  order.paid_total_cents,
                  order.refunded_total_cents
                )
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
                        orderStatus={order.status}
                        locale={locale}
                      />
                    </TableCell>
                    <TableCell>
                      <PaymentPoolBar
                        netMinor={netCents}
                        totalMinor={totalCents}
                        refundedMinor={order.refunded_total_cents}
                        currencyCode={order.currency_code}
                        minorDigits={2}
                        unpricedLabel={t('待核对', 'Unpriced')}
                        refundedLabelPrefix={t('已退', 'Refunded')}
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

      {/* Server Pagination */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span className="tabular-nums">
          {t(
            `共 ${totalCount} 笔定制单（本页 ${orders.length} 笔，偏移 ${offset}）`,
            `${totalCount} custom orders (${orders.length} on page, offset ${offset})`
          )}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            {t('上一页', 'Prev')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={offset + PAGE_SIZE >= totalCount || loading}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            {t('下一页', 'Next')}
          </Button>
        </div>
      </div>

      <CustomFulfillmentSheet
        key={activeOrderId || 'none'}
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
