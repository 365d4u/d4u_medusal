'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { describeAccountError } from '@/lib/account-api'
import { formatDateTime } from '@/lib/format'
import {
  fetchOrderCenterOrderDetail,
  fetchOrderCenterOrders,
  formatFulfillmentStatusBadge,
  formatMinorMoney,
  formatOrderAmountField,
  formatOrderKindBadge,
  formatOrderStatusBadge,
  orderBalanceLabel,
  orderBalanceState,
  orderPaymentBadge,
  formatRefundStatusBadge,
  UNDER_REVIEW_AMOUNT_LABEL,
  type OrderDetail,
  type OrderKind,
  type OrderPage,
  type OrderSummary,
} from '@/lib/order-center-api'
import { StoreApiError } from '@/lib/store-api'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { useOrderReadContext } from './OrderReadContext'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const PAGE_SIZE = 20

type OrderKindFilter = 'all' | OrderKind

const KIND_TABS: ReadonlyArray<{ key: OrderKindFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'standard', label: 'Standard' },
  { key: 'custom', label: 'Custom' },
  { key: 'invoice', label: 'Invoices' },
]

const PAYMENT_STATUS_OPTIONS: ReadonlyArray<{
  value: '' | OrderSummary['payment_status']
  label: string
}> = [
  { value: '', label: 'All Payment Statuses' },
  { value: 'settled', label: 'Paid in Full' },
  { value: 'partial', label: 'Partially Paid' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'overpaid', label: 'Credit Adjustment' },
  { value: 'review', label: 'Payment Under Review' },
]

const FULFILLMENT_STATUS_OPTIONS: ReadonlyArray<{
  value: '' | OrderSummary['fulfillment_status']
  label: string
}> = [
  { value: '', label: 'All Fulfillment Statuses' },
  { value: 'unfulfilled', label: 'Preparing' },
  { value: 'design', label: 'In Design' },
  { value: 'production', label: 'In Production' },
  { value: 'ready_to_ship', label: 'Ready to Ship' },
  { value: 'shipped', label: 'Shipped' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'manual', label: 'Concierge Managed' },
  { value: 'review', label: 'Under Review' },
]

const CUSTOM_STAGE_LABELS: Record<number, string> = {
  0: 'Onboarding',
  1: 'Stage 1 · Concept Sketch',
  2: 'Stage 2 · 3D CAD Design',
  3: 'Stage 3 · In Production',
  4: 'Stage 4 · Ready for Delivery',
}

type OrdersQuery = {
  offset: number
  orderKind: OrderKindFilter
  q: string
  paymentStatus: '' | OrderSummary['payment_status']
  fulfillmentStatus: '' | OrderSummary['fulfillment_status']
}

const defaultQuery: OrdersQuery = {
  offset: 0, orderKind: 'all', q: '', paymentStatus: '', fulfillmentStatus: '',
}

type OrdersResult = {
  query: OrdersQuery
  pageData: OrderPage | null
  error: string | null
}

type DetailPanel = {
  id: string
  navigating?: boolean
  detail?: OrderDetail
  error?: string
}

export function UnifiedOrdersContent({ ctx, fixedKind }: {
  ctx: AccountShellContext
  fixedKind?: 'standard' | 'invoice'
}) {
  const heading = fixedKind === 'invoice' ? 'Invoices' : 'Cart Orders'
  const router = useRouter()
  const searchParams = useSearchParams()
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const authorizedOrderKinds = readCtx.authorizedOrderKinds
  const canOpenCustomDetail =
    !isPreview ||
    !authorizedOrderKinds ||
    authorizedOrderKinds.includes('custom')
  const visibleKindTabs =
    isPreview && authorizedOrderKinds && authorizedOrderKinds.length > 0
      ? KIND_TABS.filter(
          (tab) => tab.key === 'all' || authorizedOrderKinds.includes(tab.key)
        )
      : KIND_TABS
  const customDetailHref = (customOrderId: string) =>
    readCtx.buildOrderHref
      ? readCtx.buildOrderHref({ kind: 'custom-detail', customOrderId })
      : '/account/products'
  const customListHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'custom-list' })
    : '/account/products'
  const initialQuery = fixedKind ? '' : searchParams?.get('q')?.trim() || ''

  const { customer, redirectToLogin } = ctx
  const [searchInput, setSearchInput] = useState(initialQuery)
  const [{ query, pageData, error }, setResult] = useState<OrdersResult>({
    query: { ...defaultQuery, q: initialQuery }, pageData: null, error: null,
  })
  const { offset, orderKind: kindFilter, q: submittedQuery,
    paymentStatus: paymentFilter, fulfillmentStatus: fulfillmentFilter } = query
  const loading = !pageData && !error
  const [panel, setPanel] = useState<DetailPanel | null>(null)
  const navigatingOrderId = panel?.navigating ? panel.id : null

  const seqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const activeCustomerIdRef = useRef(customer.id)

  // Every filter, pagination or refresh intent replaces the whole result and panel.
  const loadOrders = useCallback(async (params: OrdersQuery) => {
    const seq = ++seqRef.current
    const isCurrent = () => seqRef.current === seq && activeCustomerIdRef.current === customer.id
    detailSeqRef.current += 1
    setPanel(null)
    setResult({ query: params, pageData: null, error: null })
    let current = params
    try {
      const fetchPage = (offset: number) => fetchOrderCenterOrders({
        order_kind: fixedKind ?? (params.orderKind !== 'all' ? params.orderKind : undefined),
        q: params.q,
        payment_status: params.paymentStatus || undefined,
        fulfillment_status: params.fulfillmentStatus || undefined,
        limit: PAGE_SIZE,
        offset,
      }, previewFetchImpl)
      let page = await fetchPage(current.offset)
      if (!isCurrent()) return
      if (page.count > 0 && !page.orders.length && page.offset >= page.count && page.limit > 0) {
        // The last page shrank. Recover once, retaining the exact filters.
        current = { ...params, offset: Math.floor((page.count - 1) / page.limit) * page.limit }
        page = await fetchPage(current.offset)
        if (!isCurrent()) return
      }
      if (page.count > 0 && !page.orders.length) {
        setResult({ query: current, pageData: null, error: 'Your orders have changed. Please try again.' })
        return
      }
      setResult({ query: current, pageData: page, error: null })
    } catch (err) {
      if (!isCurrent()) return
      if (err instanceof StoreApiError && (err.status === 401 || (isPreview && err.status === 403))) {
        if (isPreview) {
          setPanel(null)
          setResult({ query: current, pageData: null, error: null })
          readCtx.onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
          return
        }
        redirectToLogin('expired')
        return
      }
      setResult({ query: current, pageData: null, error: describeAccountError(err) })
    }
  }, [customer.id, fixedKind, isPreview, previewFetchImpl, readCtx, redirectToLogin])

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    setSearchInput(initialQuery)
    void loadOrders({ ...defaultQuery, q: initialQuery })
    return () => {
      seqRef.current += 1
      detailSeqRef.current += 1
    }
  }, [customer.id, initialQuery, loadOrders])

  // There is only one open drawer or pending navigation. Discard it even on collapse.
  const fetchDetailSnapshot = async (id: string, navigating = false) => {
    const seq = ++detailSeqRef.current
    const listSeq = seqRef.current
    const isCurrent = () => detailSeqRef.current === seq && seqRef.current === listSeq &&
      activeCustomerIdRef.current === customer.id
    setPanel({ id, navigating })
    try {
      const { order } = await fetchOrderCenterOrderDetail(id, previewFetchImpl)
      if (!isCurrent()) return
      if (order.order_id !== id) {
        setPanel({ id, error: 'Order details are temporarily unavailable. Please try again.' })
        return
      }
      setPanel({ id, detail: order })
      if (navigating && order.custom?.custom_order_id && canOpenCustomDetail) {
        if (isPreview && readCtx.navigateToCustomOrder) {
          readCtx.navigateToCustomOrder(order.custom.custom_order_id)
        } else {
          router.push(customDetailHref(order.custom.custom_order_id))
        }
      }
    } catch (err) {
      if (!isCurrent()) return
      if (err instanceof StoreApiError && (err.status === 401 || (isPreview && err.status === 403))) {
        if (isPreview) {
          setPanel(null)
          readCtx.onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
          return
        }
        redirectToLogin('expired')
        return
      }
      setPanel({ id, error: describeAccountError(err) })
    }
  }

  const handleToggleExpand = (id: string) => {
    if (panel?.id === id && !panel.navigating) {
      detailSeqRef.current += 1
      setPanel(null)
      return
    }
    void fetchDetailSnapshot(id)
  }

  const applyFilters = (changes: Partial<OrdersQuery>) =>
    void loadOrders({ ...query, offset: 0, ...changes })

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    applyFilters({ q: searchInput.trim() })
  }

  const handleResetFilters = () => {
    setSearchInput('')
    void loadOrders(defaultQuery)
  }

  const handleRefresh = () => void loadOrders(query)

  const orders = pageData?.orders ?? []
  const totalCount = pageData?.count ?? 0
  const unpricedCount = pageData?.unpriced_count ?? 0
  const totals = pageData?.totals ?? []
  const hasPrevious = offset > 0
  const hasNext = offset + orders.length < totalCount
  const showingFrom = totalCount === 0 ? 0 : offset + 1
  const showingTo = offset + orders.length
  const hasActiveFilters =
    kindFilter !== 'all' ||
    Boolean(submittedQuery) ||
    Boolean(paymentFilter) ||
    Boolean(fulfillmentFilter)

  return (
    <div className="space-y-6">
      {fixedKind ? (
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{heading}</h2>
          <Button variant="secondary" size="sm" loading={loading} onClick={handleRefresh}>Refresh</Button>
        </div>
      ) : (
        <>
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E5E2DC] pb-6">
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#9A783A]">
            365D4U Order Center
          </p>
          <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
            All Orders
          </h1>
          <p className="text-sm text-[#595959]">
            Track standard storefront orders, concierge invoices, and custom jewelry commissions with one primary order number per order.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          onClick={handleRefresh}
          className="shrink-0"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      {/* Authoritative Summary Strip */}
      {pageData ? (
        <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                Matching Orders
              </p>
              <p
                data-testid="orders-total-count"
                className="text-lg font-semibold text-[#0B0B0B] tabular-nums"
              >
                {totalCount}
              </p>
            </div>
            {totals.map((entry) => (
              <div
                key={entry.currency_code}
                className="flex flex-wrap items-center gap-x-5 gap-y-1 border-l border-[#E5E2DC] pl-5"
              >
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                    Total ({entry.currency_code.toUpperCase()})
                  </p>
                  <p className="text-sm font-semibold text-[#0B0B0B] tabular-nums">
                    {formatMinorMoney(
                      entry.total_minor,
                      entry.currency_code,
                      entry.minor_digits
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                    Net Paid
                  </p>
                  <p className="text-sm font-semibold text-[#15803D] tabular-nums">
                    {formatMinorMoney(
                      entry.net_minor,
                      entry.currency_code,
                      entry.minor_digits
                    )}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {unpricedCount > 0 ? (
            <Badge variant="warning" className="self-start lg:self-center">
              {unpricedCount} order{unpricedCount === 1 ? '' : 's'} under review
            </Badge>
          ) : null}
        </div>
      ) : null}

      {/* Kind Tabs + Search + Status Filters */}
      <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Filter orders by type"
            className="flex flex-wrap items-center gap-2"
          >
            {visibleKindTabs.map((tab) => {
              const active = kindFilter === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`order-kind-tab-${tab.key}`}
                  onClick={() => applyFilters({ orderKind: tab.key })}
                  className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0B0B0B] text-white border border-[#0B0B0B]'
                      : 'border border-[#E5E2DC] bg-white text-[#595959] hover:border-[#0B0B0B] hover:text-[#0B0B0B]'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          <form
            onSubmit={handleSearchSubmit}
            className="flex items-center gap-2 w-full md:w-auto"
          >
            <input
              type="search"
              aria-label="Search by primary order number"
              data-testid="order-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Order # (e.g. #1042, INV-2001, CO-...)"
              maxLength={128}
              className="w-full md:w-72 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-1.5 text-xs text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:bg-white focus:outline-none"
            />
            <Button type="submit" variant="primary" size="sm">
              Search
            </Button>
          </form>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E5E2DC]">
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by payment status"
              value={paymentFilter}
              onChange={(e) => applyFilters({
                paymentStatus: e.target.value as OrdersQuery['paymentStatus'],
              })}
              className="rounded-lg border border-[#E5E2DC] bg-white px-3 py-1.5 text-xs text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
            >
              {PAYMENT_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by fulfillment status"
              value={fulfillmentFilter}
              onChange={(e) => applyFilters({
                fulfillmentStatus: e.target.value as OrdersQuery['fulfillmentStatus'],
              })}
              className="rounded-lg border border-[#E5E2DC] bg-white px-3 py-1.5 text-xs text-[#111111] focus:border-[#0B0B0B] focus:outline-none"
            >
              {FULFILLMENT_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-xs font-medium text-[#595959] underline underline-offset-4 hover:text-[#0B0B0B] cursor-pointer"
            >
              Reset filters
            </button>
          ) : null}
        </div>
      </div>

        </>
      )}

      {error ? (
        <Alert
          variant="danger"
          action={<Button variant="secondary" size="sm" onClick={handleRefresh}>Retry</Button>}
        >
          We couldn’t load orders for this selection. {error}
        </Alert>
      ) : !pageData ? (
        <Card
          padding="lg"
          className="border-[#E5E2DC] bg-white text-center space-y-3"
        >
          <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
          <p className="text-xs text-[#595959]">Loading your orders…</p>
        </Card>
      ) : fixedKind && pageData.count === 0 ? (
        <Card padding="md" className="text-center text-sm text-[#595959]">No {heading.toLowerCase()} yet.</Card>
      ) : pageData.count === 0 ? (
        <Card
          padding="lg"
          className="border-[#E5E2DC] bg-white text-center space-y-4"
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9A783A]">
            {hasActiveFilters ? 'No Matching Orders' : 'No Orders Yet'}
          </p>
          <h2 className="font-serif-luxury text-2xl font-semibold text-[#0B0B0B]">
            {hasActiveFilters
              ? 'No orders match your current filters'
              : 'Your order history is empty'}
          </h2>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {hasActiveFilters
              ? 'Check your order number (exact match such as #1042, INV-2001, or CO-2026-0001) or reset filters to view all orders.'
              : 'Ready-to-wear purchases, concierge invoices, and custom jewelry commissions will appear here automatically.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {hasActiveFilters ? (
              <Button variant="primary" size="sm" onClick={handleResetFilters}>
                Show All Orders
              </Button>
            ) : isPreview ? (
              canOpenCustomDetail ? (
                <ButtonLink
                  href={customListHref}
                  prefetch={false}
                  variant="primary"
                  size="sm"
                >
                  View Custom Orders
                </ButtonLink>
              ) : null
            ) : (
              <>
                <ButtonLink
                  href="/account/products"
                  variant="primary"
                  size="sm"
                >
                  View Custom Orders
                </ButtonLink>
                <ButtonLink href="/shop" variant="secondary" size="sm">
                  Explore Storefront
                </ButtonLink>
              </>
            )}
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const kindBadge = formatOrderKindBadge(order.order_kind)
            const orderStatusBadge = formatOrderStatusBadge(order.order_status)
            const paymentBadge = orderPaymentBadge(order)
            const refundBadge = formatRefundStatusBadge(order.refund_status)
            const fulfillmentBadge = formatFulfillmentStatusBadge(
              order.fulfillment_status
            )
            const isUnpriced =
              order.amounts === null || order.minor_digits === null
            const totalText = formatOrderAmountField(order, 'total_minor')
            const netPaidText = formatOrderAmountField(order, 'net_minor')
            const isExpanded = panel?.id === order.order_id && !panel.navigating
            const detail = isExpanded ? panel.detail : undefined
            const detailError = isExpanded ? panel.error : undefined
            const isDetailLoading = !detail && !detailError
            const isCustom = order.order_kind === 'custom'
            const customStageLabel =
              isCustom && order.custom_stage !== null
                ? CUSTOM_STAGE_LABELS[order.custom_stage] ?? null
                : null

            return (
              <div
                key={order.order_id}
                data-testid={`order-card-${order.order_no}`}
                className="rounded-xl border border-[#E5E2DC] bg-white overflow-hidden transition-colors hover:border-[#0B0B0B]"
              >
                <div className="p-5 space-y-4">
                  {/* Top Row: Primary Order Number + Kind + Statuses */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          data-testid="order-primary-no"
                          className="text-base font-semibold text-[#0B0B0B] tabular-nums"
                        >
                          {order.order_no}
                        </span>
                        {!fixedKind && <Badge variant={kindBadge.variant}>{kindBadge.label}</Badge>}
                        {order.order_status !== 'active' ? (
                          <Badge variant={orderStatusBadge.variant}>
                            {orderStatusBadge.label}
                          </Badge>
                        ) : null}
                        {customStageLabel ? (
                          <span className="text-xs font-medium text-[#595959]">
                            {customStageLabel}
                          </span>
                        ) : null}
                        {order.allowed_actions.includes('confirm_quote') ? (
                          <Badge variant="warning">Quote Update Ready</Badge>
                        ) : null}
                        {order.allowed_actions.includes('review_artifact') ? (
                          <Badge variant="warning">Design Preview Ready</Badge>
                        ) : null}
                      </div>

                      {/* Independent Payment / Refund / Fulfillment Badges */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={paymentBadge.variant}>
                          Payment: {paymentBadge.label}
                        </Badge>
                        {(!fixedKind || order.refund_status !== 'none') && (
                          <Badge variant={refundBadge.variant}>Refund: {refundBadge.label}</Badge>
                        )}
                        <Badge variant={fulfillmentBadge.variant}>
                          Fulfillment: {fulfillmentBadge.label}
                        </Badge>
                      </div>
                    </div>

                    <div className="text-xs text-[#737373] sm:text-right shrink-0 space-y-0.5">
                      <p className="tabular-nums">
                        Placed {formatDateTime(order.created_at)}
                      </p>
                      <p className="uppercase tracking-[0.08em] text-[11px]">
                        {order.currency_code.toUpperCase()}
                      </p>
                    </div>
                  </div>

                  {/* Amounts Strip */}
                  <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 sm:p-4">
                    {isUnpriced ? (
                      <div
                        data-testid="order-amounts-under-review"
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                            Order Total &amp; Balance
                          </p>
                          <p className="mt-0.5 text-sm font-semibold text-[#92400E]">
                            {UNDER_REVIEW_AMOUNT_LABEL}
                          </p>
                        </div>
                        <p className="text-xs text-[#595959]">
                          Final amounts are being verified by our concierge team.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-3 sm:gap-6 [overflow-wrap:anywhere]">
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                            Total
                          </p>
                          <p
                            data-testid="order-amount-total"
                            className="mt-0.5 text-sm sm:text-base font-semibold text-[#0B0B0B] tabular-nums"
                          >
                            {totalText}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                            Net Paid
                          </p>
                          <p
                            data-testid="order-amount-net"
                            className="mt-0.5 text-sm sm:text-base font-semibold text-[#15803D] tabular-nums"
                          >
                            {netPaidText}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                            {orderBalanceState(order) === 'payable' ? 'Balance Due' : 'Balance'}
                          </p>
                          <p
                            data-testid="order-amount-due"
                            className="mt-0.5 text-sm sm:text-base font-semibold text-[#0B0B0B] tabular-nums"
                          >
                            {orderBalanceLabel(order)}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Action Row */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleToggleExpand(order.order_id)}
                      aria-expanded={isExpanded}
                      className="text-xs font-semibold text-[#0B0B0B] underline underline-offset-4 hover:opacity-75 cursor-pointer"
                    >
                      {isExpanded ? 'Hide Details' : 'View Details'}
                    </button>

                    {isCustom && canOpenCustomDetail ? (
                      detail?.custom?.custom_order_id ? (
                        <ButtonLink
                          href={customDetailHref(detail.custom.custom_order_id)}
                          prefetch={isPreview ? false : undefined}
                          variant="primary"
                          size="sm"
                        >
                          Open 4-Stage Studio Progress →
                        </ButtonLink>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          loading={navigatingOrderId === order.order_id}
                          disabled={Boolean(navigatingOrderId)}
                          onClick={() => void fetchDetailSnapshot(order.order_id, true)}
                        >
                          Studio Progress →
                        </Button>
                      )
                    ) : null}
                  </div>
                </div>

                {/* Expandable Authoritative Detail Drawer */}
                {isExpanded ? (
                  <div
                    data-testid={`order-detail-panel-${order.order_no}`}
                    className="border-t border-[#E5E2DC] bg-[#F7F6F3] p-5 space-y-4"
                  >
                    {isDetailLoading && !detail ? (
                      <div className="flex items-center gap-2.5 text-xs text-[#595959]">
                        <span className="h-4 w-4 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
                        <span>Loading order summary…</span>
                      </div>
                    ) : detailError ? (
                      <Alert
                        variant="danger"
                        action={
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void fetchDetailSnapshot(order.order_id)}
                          >
                            Retry
                          </Button>
                        }
                      >
                        {detailError}
                      </Alert>
                    ) : detail ? (
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                          <div className="rounded-lg border border-[#E5E2DC] bg-white p-3 space-y-0.5">
                            <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                              Captured Payments
                            </p>
                            <p className="font-semibold text-[#0B0B0B] tabular-nums">
                              {formatOrderAmountField(detail, 'captured_minor')}
                            </p>
                          </div>
                          <div className="rounded-lg border border-[#E5E2DC] bg-white p-3 space-y-0.5">
                            <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                              Refunded Amount
                            </p>
                            <p className="font-semibold text-[#0B0B0B] tabular-nums">
                              {formatOrderAmountField(detail, 'refunded_minor')}
                            </p>
                          </div>
                          <div className="rounded-lg border border-[#E5E2DC] bg-white p-3 space-y-0.5">
                            <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                              Order Status
                            </p>
                            <p className="font-semibold text-[#0B0B0B]">
                              {formatOrderStatusBadge(detail.order_status).label}
                            </p>
                          </div>
                          <div className="rounded-lg border border-[#E5E2DC] bg-white p-3 space-y-0.5">
                            <p className="text-[10px] uppercase tracking-[0.1em] text-[#737373]">
                              Last Updated
                            </p>
                            <p className="font-semibold text-[#0B0B0B] tabular-nums">
                              {formatDateTime(detail.updated_at)}
                            </p>
                          </div>
                        </div>

                        {detail.amounts && detail.amounts.overpaid_minor > 0 ? (
                          <Alert variant="warning">
                            A credit adjustment of{' '}
                            <strong className="tabular-nums">
                              {formatOrderAmountField(detail, 'overpaid_minor')}
                            </strong>{' '}
                            is recorded on this order. Our team will coordinate your refund or adjustment.
                          </Alert>
                        ) : null}

                        {detail.custom ? (
                          <div className="rounded-xl border border-[#E5E2DC] bg-white p-4 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div>
                                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                                  Custom Commission Summary
                                </p>
                                <p className="text-xs text-[#595959] mt-0.5">
                                  Piece:{' '}
                                  <strong className="text-[#0B0B0B] tabular-nums">
                                    {formatMinorMoney(
                                      detail.custom.product_minor,
                                      detail.currency_code,
                                      detail.minor_digits
                                    )}
                                  </strong>{' '}
                                  · Insured Delivery:{' '}
                                  <strong className="text-[#0B0B0B] tabular-nums">
                                    {detail.custom.shipping_minor === 0
                                      ? 'Complimentary'
                                      : formatMinorMoney(
                                          detail.custom.shipping_minor,
                                          detail.currency_code,
                                          detail.minor_digits
                                        )}
                                  </strong>
                                </p>
                              </div>
                              {canOpenCustomDetail ? (
                                <ButtonLink
                                  href={customDetailHref(detail.custom.custom_order_id)}
                                  prefetch={isPreview ? false : undefined}
                                  variant="primary"
                                  size="sm"
                                >
                                  Open 4-Stage Studio Progress →
                                </ButtonLink>
                              ) : null}
                            </div>

                            {detail.custom.pending_quote ? (
                              <div className="rounded-lg border border-[#C9A96E] bg-[#F7F6F3] px-3.5 py-2.5 text-xs text-[#0B0B0B] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <span>
                                  Updated quote (Revision #{detail.custom.pending_quote.revision}) proposed:{' '}
                                  <strong className="tabular-nums">
                                    {formatMinorMoney(
                                      detail.custom.pending_quote.product_minor +
                                        detail.custom.pending_quote.shipping_minor,
                                      detail.currency_code,
                                      detail.minor_digits
                                    )}
                                  </strong>
                                </span>
                                {canOpenCustomDetail ? (
                                  <ButtonLink
                                    href={customDetailHref(detail.custom.custom_order_id)}
                                    prefetch={isPreview ? false : undefined}
                                    variant="secondary"
                                    size="sm"
                                  >
                                    {isPreview ? 'View Quote Details →' : 'Review Quote →'}
                                  </ButtonLink>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : detail.order_kind === 'invoice' ? (
                          <p className="text-xs text-[#595959]">
                            This order was issued via concierge invoice. For delivery details or adjustments, contact{' '}
                            <span className="font-medium text-[#0B0B0B]">
                              {SITE_CONTACT_CONFIG.email.displayValue}
                            </span>
                            .
                          </p>
                        ) : detail.order_kind === 'custom' ? (
                          <p className="text-xs text-[#595959]">
                            Detailed studio milestones for this commission are currently under review.
                          </p>
                        ) : (
                          <p className="text-xs text-[#595959]">
                            Fulfillment status:{' '}
                            <strong className="text-[#0B0B0B]">
                              {
                                formatFulfillmentStatusBadge(
                                  detail.fulfillment_status
                                ).label
                              }
                            </strong>
                            . Questions? Contact{' '}
                            <span className="font-medium text-[#0B0B0B]">
                              {SITE_CONTACT_CONFIG.email.displayValue}
                            </span>
                            .
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}

          {totalCount > PAGE_SIZE ? (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-[#E5E2DC]">
              <p className="text-xs text-[#595959] tabular-nums">
                Showing {showingFrom}–{showingTo} of {totalCount} orders
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasPrevious || loading}
                  onClick={() => applyFilters({ offset: Math.max(0, offset - PAGE_SIZE) })}
                >
                  ← Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasNext || loading}
                  onClick={() => applyFilters({ offset: offset + PAGE_SIZE })}
                >
                  Next →
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

export function AccountStandardOrdersClient() {
  return (
    <AccountShell activeTab="orders" hideMobileChrome>
      {(ctx) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <UnifiedOrdersContent ctx={ctx} />
        </div>
      )}
    </AccountShell>
  )
}

export const AccountUnifiedOrdersClient = AccountStandardOrdersClient
