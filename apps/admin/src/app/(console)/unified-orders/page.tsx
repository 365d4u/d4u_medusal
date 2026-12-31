'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  AlertTriangle,
  Eye,
  Image as ImageIcon,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react'
import {
  buildUnifiedOrdersClearCustomerUrl,
  computeOrderPaymentProgress,
  formatBespokeProgressHeadline,
  formatBigIntUsd,
  formatUnifiedOrderError,
  parseUnifiedOrdersCustomerFilter,
  parseUnifiedOrdersMode,
  shouldShowPaymentProgressBar,
  translateFulfillmentMode,
  translateStudioStage,
  translateUnifiedOrderStatus,
  unifiedOrderStatuses,
  unifiedOrdersApi,
  type UnifiedFulfillmentMode,
  type UnifiedOrder,
  type UnifiedOrderSummary,
} from '@/lib/unified-orders-api'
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
import { UnifiedOrderCreateDialog } from '@/components/orders/unified-order-create-dialog'
import { UnifiedOrderDetailSheet } from '@/components/orders/unified-order-detail-sheet'

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

type ModeFilter = 'all' | UnifiedFulfillmentMode
type StatusFilter = 'all' | string

function statusBadgeVariant(
  status: string
): 'success' | 'info' | 'warning' | 'destructive' | 'muted' {
  switch (status) {
    case 'delivered':
    case 'completed':
      return 'success'
    case 'active':
    case 'shipping':
    case 'shipped':
      return 'info'
    case 'ready':
      return 'warning'
    case 'cancelled':
      return 'destructive'
    default:
      return 'muted'
  }
}

function UnifiedOrdersPageContent() {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled
  const router = useRouter()
  const searchParams = useSearchParams()

  const initialQ = (searchParams.get('q') || '').trim()
  const initialOpenId = (searchParams.get('openId') || '').trim()
  const initialCustomerFilter = parseUnifiedOrdersCustomerFilter(searchParams)

  const [searchInput, setSearchInput] = React.useState(initialQ)
  const [submittedQ, setSubmittedQ] = React.useState(initialQ)
  const [customerProfileId, setCustomerProfileId] = React.useState<string | null>(
    initialCustomerFilter.customerProfileId
  )
  const [customerCode, setCustomerCode] = React.useState<string | null>(
    initialCustomerFilter.customerCode
  )
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
  const [modeFilter, setModeFilter] = React.useState<ModeFilter>(() => parseUnifiedOrdersMode(searchParams))
  const [offset, setOffset] = React.useState(0)

  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [orders, setOrders] = React.useState<UnifiedOrderSummary[]>([])
  const [totalCount, setTotalCount] = React.useState(0)

  const [createOpen, setCreateOpen] = React.useState(false)
  const [selectedOrderId, setSelectedOrderId] = React.useState<string | null>(
    initialOpenId || null
  )
  const [sheetOpen, setSheetOpen] = React.useState(Boolean(initialOpenId))

  const listSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const debounceTimerRef = React.useRef<number | null>(null)
  const isComposingRef = React.useRef(false)

  const cancelPendingDebounce = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  const scheduleDebouncedSearch = React.useCallback(
    (nextValue: string) => {
      cancelPendingDebounce()
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null
        setOffset(0)
        setSubmittedQ(nextValue)
      }, SEARCH_DEBOUNCE_MS)
    },
    [cancelPendingDebounce]
  )

  React.useEffect(() => {
    return () => cancelPendingDebounce()
  }, [cancelPendingDebounce])

  React.useEffect(() => {
    const qParam = (searchParams.get('q') || '').trim()
    const openIdParam = (searchParams.get('openId') || '').trim()
    const nextCustomer = parseUnifiedOrdersCustomerFilter(searchParams)
    setModeFilter(parseUnifiedOrdersMode(searchParams))
    setOffset(0)
    if (qParam && qParam !== submittedQ) {
      setSearchInput(qParam)
      setSubmittedQ(qParam)
      setOffset(0)
    }
    if (nextCustomer.customerProfileId !== customerProfileId) {
      setCustomerProfileId(nextCustomer.customerProfileId)
      setCustomerCode(nextCustomer.customerCode)
      setOffset(0)
    } else if (nextCustomer.customerCode !== customerCode) {
      setCustomerCode(nextCustomer.customerCode)
    }
    if (openIdParam) {
      setSelectedOrderId(openIdParam)
      setSheetOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  React.useEffect(() => {
    if (!customOrderMutationsEnabled && createOpen) {
      setCreateOpen(false)
    }
  }, [customOrderMutationsEnabled, createOpen])

  const loadOrders = React.useCallback(async () => {
    if (!permissions.canAccessUnifiedOrders) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++listSeqRef.current

    setLoading(true)
    setLoadError(null)
    try {
      const res = await unifiedOrdersApi.list(
        {
          q: submittedQ.trim() || undefined,
          customer_profile_id: customerProfileId || undefined,
          status: statusFilter === 'all' ? undefined : statusFilter,
          fulfillment_mode: modeFilter === 'all' ? undefined : modeFilter,
          limit: PAGE_SIZE,
          offset,
        },
        controller.signal
      )
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      const rows = res.orders || []
      setOrders(rows)
      setTotalCount(res.count ?? rows.length)
    } catch (err) {
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      setOrders([])
      setTotalCount(0)
      setLoadError(formatUnifiedOrderError(err, locale))
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [
    permissions.canAccessUnifiedOrders,
    submittedQ,
    customerProfileId,
    statusFilter,
    modeFilter,
    offset,
    locale,
  ])

  React.useEffect(() => {
    void loadOrders()
    return () => {
      abortRef.current?.abort()
    }
  }, [loadOrders])

  const handleOrderChanged = React.useCallback((updated: UnifiedOrder) => {
    setOrders(prev =>
      prev.map(item =>
        item.id === updated.id
          ? {
              ...item,
              order_no: updated.order_no,
              legacy_order_no: updated.legacy_order_no,
              customer_no: updated.customer_no,
              title: updated.title,
              status: updated.status,
              product_total_cents: updated.product_total_cents,
              shipping_fee_cents: updated.shipping_fee_cents,
              adjustment_cents: updated.adjustment_cents,
              grand_total_cents: updated.grand_total_cents,
              total_paid_cents: updated.total_paid_cents,
              paid_ratio_bps: updated.paid_ratio_bps,
              payment_status: updated.payment_status,
              product_id: updated.product_id,
              variant_id: updated.variant_id,
              product_title: updated.product_title,
              product_handle: updated.product_handle,
              product_thumbnail: updated.product_thumbnail,
              is_generic_custom_product: updated.is_generic_custom_product,
              line_items: updated.line_items,
              current_stage: updated.current_stage,
              version: updated.version,
              updated_at: updated.updated_at,
            }
          : item
      )
    )
  }, [])

  const handleOrderCreated = React.useCallback(
    (created: UnifiedOrder) => {
      setSelectedOrderId(created.id)
      setSheetOpen(true)
      void loadOrders()
    },
    [loadOrders]
  )

  if (!permissions.canAccessUnifiedOrders) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="unified-orders-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问订单', 'Orders Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前账号未分配订单权限，请联系超级管理员开通。',
              'Your account requires Orders permission to access this page.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const handleSearchInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = e.target.value
    setSearchInput(nextValue)
    if (!isComposingRef.current) {
      scheduleDebouncedSearch(nextValue)
    }
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    cancelPendingDebounce()
    if (submittedQ === searchInput && offset === 0) {
      void loadOrders()
      return
    }
    setOffset(0)
    setSubmittedQ(searchInput)
  }

  const handleClearCustomerFilter = () => {
    setCustomerProfileId(null)
    setCustomerCode(null)
    setOffset(0)
    router.replace(buildUnifiedOrdersClearCustomerUrl(searchParams))
  }

  const handleClearFilters = () => {
    cancelPendingDebounce()
    setSearchInput('')
    setSubmittedQ('')
    setCustomerProfileId(null)
    setCustomerCode(null)
    setStatusFilter('all')
    setModeFilter('all')
    setOffset(0)
    if (customerProfileId || searchParams.get('customer_profile_id') || searchParams.get('q')) {
      router.replace('/unified-orders')
    }
  }

  const hasActiveFilters =
    Boolean(submittedQ.trim()) ||
    Boolean(customerProfileId) ||
    statusFilter !== 'all' ||
    modeFilter !== 'all'

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  const modeTabs: Array<{ value: ModeFilter; label: string }> = [
    { value: 'all', label: t('全部', 'All') },
    { value: 'bespoke', label: t('定制', 'Bespoke') },
    { value: 'standard', label: t('标品', 'Standard') },
  ]

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t('产品订单', 'Product Orders')}
          </h1>
          {!loadError ? (
            <Badge variant="muted" className="tabular-nums">
              {totalCount}
            </Badge>
          ) : null}
        </div>

        {customOrderMutationsEnabled ? (
          <Button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="h-9 bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 px-4 dark:bg-primary dark:text-primary-foreground"
            data-testid="new-unified-order-btn"
          >
            <Plus className="h-4 w-4" />
            {t('新建订单', 'New Order')}
          </Button>
        ) : null}
      </div>

      {/* Search & Filters */}
      <Card className="border-[#E5E2DC] bg-card dark:border-border">
        <CardContent className="p-4 space-y-3">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[260px] flex-1 max-w-lg">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={handleSearchInputChange}
                onCompositionStart={() => {
                  isComposingRef.current = true
                  cancelPendingDebounce()
                }}
                onCompositionEnd={e => {
                  isComposingRef.current = false
                  const val = e.currentTarget.value
                  setSearchInput(val)
                  scheduleDebouncedSearch(val)
                }}
                placeholder={t(
                  '搜索订单号 / 客户号 / 邮箱',
                  'Search order no / customer no / email'
                )}
                maxLength={256}
                className="pl-8 pr-8"
                data-testid="unified-orders-search-input"
              />
              {searchInput ? (
                <button
                  type="button"
                  aria-label={t('清空搜索', 'Clear search')}
                  onClick={() => {
                    cancelPendingDebounce()
                    setSearchInput('')
                    setSubmittedQ('')
                    setOffset(0)
                  }}
                  data-testid="unified-orders-search-clear"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <div
              className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-0.5 dark:border-border dark:bg-muted/50"
              role="group"
              aria-label={t('履约模式筛选', 'Fulfillment mode filter')}
            >
              {modeTabs.map(tab => {
                const active = modeFilter === tab.value
                return (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => {
                      setModeFilter(tab.value)
                      setOffset(0)
                    }}
                    data-testid={`unified-orders-mode-${tab.value}`}
                    className={
                      active
                        ? 'rounded-md bg-[#0B0B0B] px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer dark:bg-primary dark:text-primary-foreground'
                        : 'rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer'
                    }
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <Select
              value={statusFilter}
              onValueChange={val => {
                setStatusFilter(val)
                setOffset(0)
              }}
            >
              <SelectTrigger className="h-9 w-[135px] text-xs" data-testid="unified-orders-status-select">
                <SelectValue placeholder={t('状态', 'Status')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
                {unifiedOrderStatuses.map(st => (
                  <SelectItem key={st} value={st}>
                    {translateUnifiedOrderStatus(st, locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button type="submit" size="sm" variant="secondary" data-testid="unified-orders-search-btn">
              {t('检索', 'Search')}
            </Button>

            {hasActiveFilters ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={handleClearFilters}
                data-testid="unified-orders-reset-btn"
              >
                {t('重置', 'Reset')}
              </Button>
            ) : null}

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void loadOrders()}
              data-testid="unified-orders-refresh-btn"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('刷新', 'Refresh')}
            </Button>
          </form>

          {customerProfileId ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span
                data-testid="unified-orders-customer-filter-pill"
                className="inline-flex items-center gap-1.5 rounded-full border border-[#0B0B0B]/20 bg-[#F7F6F3] py-1 pl-3 pr-2 text-xs font-medium text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
              >
                <span className="text-muted-foreground">{t('客户', 'Customer')}</span>
                <span className="font-mono font-semibold tabular-nums">
                  {customerCode || customerProfileId}
                </span>
                <button
                  type="button"
                  onClick={handleClearCustomerFilter}
                  aria-label={t('清除客户筛选', 'Clear customer filter')}
                  data-testid="unified-orders-customer-filter-clear"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-primary hover:text-primary-foreground cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Error Alert */}
      {loadError ? (
        <Alert variant="destructive" data-testid="unified-orders-load-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载订单失败', 'Failed to Load Orders')}</AlertTitle>
          <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadOrders()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Table */}
      <Card className="overflow-hidden border-[#E5E2DC] dark:border-border">
        {loading && orders.length === 0 ? (
          <div className="space-y-3 p-6">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : !loadError && orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-12 text-center text-sm text-muted-foreground">
            <Layers className="h-6 w-6 text-muted-foreground/60" />
            <span>{t('暂无订单', 'No orders')}</span>
          </div>
        ) : !loadError ? (
          <Table>
            <TableHeader>
              <TableRow className="bg-[#F7F6F3]/80 dark:bg-muted/30">
                <TableHead>{t('订单编号', 'Order No')}</TableHead>
                <TableHead>{t('产品', 'Product')}</TableHead>
                <TableHead>{t('客户编号', 'Customer')}</TableHead>
                <TableHead>{t('类型', 'Type')}</TableHead>
                <TableHead className="min-w-[210px]">{t('金额 / 支付', 'Pricing & Payment')}</TableHead>
                <TableHead>{t('状态', 'Status')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map(order => {
                const progress = computeOrderPaymentProgress(order, locale)
                const showProgressBar = shouldShowPaymentProgressBar(order.fulfillment_mode)
                const showLegacyNo =
                  order.legacy_order_no &&
                  order.legacy_order_no.trim().toUpperCase() !== order.order_no.trim().toUpperCase()
                const showStageSubLabel =
                  order.fulfillment_mode === 'bespoke' ||
                  order.current_stage === 'shipping' ||
                  order.current_stage === 'delivered'

                return (
                  <TableRow
                    key={order.id}
                    className="cursor-pointer"
                    data-testid={`unified-order-row-${order.order_no}`}
                    onClick={() => {
                      setSelectedOrderId(order.id)
                      setSheetOpen(true)
                    }}
                  >
                    <TableCell className="whitespace-nowrap">
                      <div className="flex flex-col items-start gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
                            {order.order_no}
                          </span>
                          {order.is_test ? (
                            <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                              {t('测试', 'Test')}
                            </Badge>
                          ) : null}
                        </div>
                        {showLegacyNo ? (
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                            {t('原号 ', 'Legacy ')}
                            {order.legacy_order_no}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>

                    <TableCell className="max-w-[300px]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {order.preview_url || order.product_thumbnail ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={(order.preview_url || order.product_thumbnail)!}
                            alt={order.title}
                            className="h-10 w-10 shrink-0 rounded-md border border-[#E5E2DC] object-cover bg-[#F7F6F3] dark:border-border"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted">
                            <ImageIcon className="h-4 w-4" />
                          </div>
                        )}
                        <div className="min-w-0 space-y-0.5">
                          <div className="truncate font-medium text-foreground text-xs">
                            {order.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {order.is_generic_custom_product ? (
                              <Badge
                                variant="muted"
                                className="px-1.5 py-0 text-[10px] font-normal"
                                data-testid={`order-generic-product-badge-${order.order_no}`}
                              >
                                {t('通用定制商品（未上架）', 'Generic Custom (Unlisted)')}
                              </Badge>
                            ) : order.product_title && order.product_title !== order.title ? (
                              <span className="truncate text-[11px] text-muted-foreground max-w-[180px]">
                                {order.product_title}
                              </span>
                            ) : null}
                            {order.line_items && order.line_items.length > 1 ? (
                              <Badge
                                variant="outline"
                                className="px-1.5 py-0 text-[10px] font-normal tabular-nums"
                                data-testid={`order-line-items-count-${order.order_no}`}
                              >
                                {t(`共 ${order.line_items.length} 件`, `${order.line_items.length} items`)}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      {order.customer_no ? (
                        permissions.canAccessCustomers ? (
                          <Link
                            href={`/customer-profiles?cus=${encodeURIComponent(order.customer_no)}`}
                            onClick={e => e.stopPropagation()}
                            data-testid={`order-cus-jump-${order.customer_no}`}
                            className="font-mono text-xs font-medium tabular-nums text-foreground hover:underline underline-offset-2"
                          >
                            {order.customer_no}
                          </Link>
                        ) : (
                          <span className="font-mono text-xs font-medium tabular-nums text-foreground">
                            {order.customer_no}
                          </span>
                        )
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      <Badge
                        variant={order.fulfillment_mode === 'bespoke' ? 'secondary' : 'outline'}
                      >
                        {translateFulfillmentMode(order.fulfillment_mode, locale)}
                      </Badge>
                    </TableCell>

                    <TableCell>
                      {showProgressBar ? (
                        <div className="space-y-1.5 min-w-[190px]" data-testid={`order-bespoke-progress-${order.order_no}`}>
                          <div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
                            <span className="font-semibold text-foreground">
                              {formatBigIntUsd(order.total_paid_cents, {
                                currencyCode: order.currency_code,
                                minorDigits: order.minor_digits,
                              })}
                              <span className="mx-1 font-normal text-muted-foreground">/</span>
                              <span className="font-normal text-muted-foreground">
                                {formatBigIntUsd(order.product_total_cents, {
                                  currencyCode: order.currency_code,
                                  minorDigits: order.minor_digits,
                                  unpricedLabel: t('未定价', 'Unpriced'),
                                })}
                              </span>
                            </span>
                            <span
                              className={
                                progress.isFullSettlementMet
                                  ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                  : 'font-semibold text-foreground'
                              }
                            >
                              {progress.grandTotalCents !== null &&
                              progress.totalPaidCents === progress.grandTotalCents
                                ? t('已结清', 'Settled')
                                : formatBespokeProgressHeadline(progress, {
                                    currencyCode: order.currency_code,
                                    minorDigits: order.minor_digits,
                                    locale,
                                  })}
                            </span>
                          </div>

                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E5E2DC] dark:bg-muted">
                            <div
                              className={
                                progress.isFullSettlementMet
                                  ? 'h-full rounded-full bg-emerald-700'
                                  : 'h-full rounded-full bg-[#0B0B0B] dark:bg-primary'
                              }
                              style={{ width: `${progress.barWidthPercent}%` }}
                            />
                          </div>

                          {progress.isProductPaidButShippingDue ? (
                            <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300 tabular-nums">
                              {t(
                                `待补运费 ${formatBigIntUsd(progress.shippingShortfallCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`,
                                `Shipping due ${formatBigIntUsd(progress.shippingShortfallCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`
                              )}
                            </div>
                          ) : progress.shippingFeeCents > 0n ? (
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                              {t('另含运费 ', '+ Shipping ')}
                              {formatBigIntUsd(progress.shippingFeeCents, {
                                currencyCode: order.currency_code,
                                minorDigits: order.minor_digits,
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <div className="space-y-0.5 text-xs tabular-nums" data-testid={`order-standard-payment-${order.order_no}`}>
                          <div className="font-semibold text-foreground">
                            {formatBigIntUsd(order.total_paid_cents, {
                              currencyCode: order.currency_code,
                              minorDigits: order.minor_digits,
                            })}
                            <span className="mx-1 font-normal text-muted-foreground">/</span>
                            <span className="font-normal text-muted-foreground">
                              {formatBigIntUsd(order.grand_total_cents ?? order.product_total_cents, {
                                currencyCode: order.currency_code,
                                minorDigits: order.minor_digits,
                                unpricedLabel: t('未定价', 'Unpriced'),
                              })}
                            </span>
                          </div>
                          {progress.grandTotalCents === null ? (
                            <div className="text-[11px] text-muted-foreground">
                              {t('未定价', 'Unpriced')}
                            </div>
                          ) : progress.isFullSettlementMet ? (
                            <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                              {t('已结清', 'Paid')}
                            </div>
                          ) : (
                            <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                              {t(
                                `待支付 ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`,
                                `Due ${formatBigIntUsd(progress.remainingGrandCents, { currencyCode: order.currency_code, minorDigits: order.minor_digits })}`
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={statusBadgeVariant(order.status)}>
                          {translateUnifiedOrderStatus(order.status, locale)}
                        </Badge>
                        {showStageSubLabel ? (
                          <span className="text-[11px] text-muted-foreground">
                            {translateStudioStage(order.current_stage, locale)}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>

                    <TableCell className="text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={e => {
                          e.stopPropagation()
                          setSelectedOrderId(order.id)
                          setSheetOpen(true)
                        }}
                        data-testid={`open-unified-order-${order.order_no}`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {t('查看', 'View')}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        ) : null}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-[#F7F6F3]/70 px-4 py-3 text-xs text-muted-foreground dark:bg-muted/40">
          <span className="tabular-nums">
            {t(
              `共 ${totalCount} 笔订单 · 第 ${currentPage} / ${totalPages} 页`,
              `${totalCount} orders · Page ${currentPage} of ${totalPages}`
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              data-testid="unified-orders-prev-page"
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset + PAGE_SIZE >= totalCount || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              data-testid="unified-orders-next-page"
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      </Card>

      {/* Create CD Order Dialog */}
      {customOrderMutationsEnabled ? (
        <UnifiedOrderCreateDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={handleOrderCreated}
        />
      ) : null}

      {/* Right-side Detail Sheet (keyed by selectedOrderId to prevent cross-order state leaks) */}
      <UnifiedOrderDetailSheet
        key={selectedOrderId || 'none'}
        orderId={selectedOrderId}
        open={sheetOpen}
        onOpenChange={nextOpen => {
          setSheetOpen(nextOpen)
          if (!nextOpen) {
            setSelectedOrderId(null)
          }
        }}
        onOrderChanged={handleOrderChanged}
      />
    </div>
  )
}

export default function UnifiedOrdersPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      }
    >
      <UnifiedOrdersPageContent />
    </React.Suspense>
  )
}
