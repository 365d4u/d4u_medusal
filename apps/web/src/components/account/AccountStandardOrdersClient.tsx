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
  formatPaymentStatusBadge,
  formatRefundStatusBadge,
  UNDER_REVIEW_AMOUNT_LABEL,
  type OrderDetail,
  type OrderKind,
  type OrderPage,
  type OrderSummary,
} from '@/lib/order-center-api'
import { StoreApiError } from '@/lib/store-api'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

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
  { value: 'unpaid', label: 'Payment Due' },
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

function UnifiedOrdersContent({ ctx }: { ctx: AccountShellContext }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const initialQuery = searchParams?.get('q')?.trim() || ''

  const { customer, redirectToLogin } = ctx
  const [pageData, setPageData] = useState<OrderPage | null>(null)
  const [offset, setOffset] = useState(0)
  const [kindFilter, setKindFilter] = useState<OrderKindFilter>('all')
  const [paymentFilter, setPaymentFilter] = useState<
    '' | OrderSummary['payment_status']
  >('')
  const [fulfillmentFilter, setFulfillmentFilter] = useState<
    '' | OrderSummary['fulfillment_status']
  >('')
  const [searchInput, setSearchInput] = useState(initialQuery)
  const [submittedQuery, setSubmittedQuery] = useState(initialQuery)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null)
  const [detailsByOrderId, setDetailsByOrderId] = useState<
    Record<string, OrderDetail>
  >({})
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null)
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({})
  const [navigatingOrderId, setNavigatingOrderId] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const seqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const activeCustomerIdRef = useRef(customer.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
      detailSeqRef.current += 1
    }
  }, [])

  const loadOrders = useCallback(
    async (nextParams: {
      offset: number
      orderKind: OrderKindFilter
      q: string
      paymentStatus: '' | OrderSummary['payment_status']
      fulfillmentStatus: '' | OrderSummary['fulfillment_status']
    }) => {
      const seq = ++seqRef.current
      const requestCustomerId = activeCustomerIdRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await fetchOrderCenterOrders({
          ...(nextParams.orderKind !== 'all'
            ? { order_kind: nextParams.orderKind }
            : {}),
          ...(nextParams.q.trim() ? { q: nextParams.q.trim() } : {}),
          ...(nextParams.paymentStatus
            ? { payment_status: nextParams.paymentStatus }
            : {}),
          ...(nextParams.fulfillmentStatus
            ? { fulfillment_status: nextParams.fulfillmentStatus }
            : {}),
          limit: PAGE_SIZE,
          offset: nextParams.offset,
        })
        if (
          !mountedRef.current ||
          seq !== seqRef.current ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }
        setPageData(res)
        setOffset(res.offset)
      } catch (err) {
        if (
          !mountedRef.current ||
          seq !== seqRef.current ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }
        if (err instanceof StoreApiError && err.status === 401) {
          redirectToLogin('expired')
          return
        }
        setError(describeAccountError(err))
      } finally {
        if (
          mountedRef.current &&
          seq === seqRef.current &&
          activeCustomerIdRef.current === requestCustomerId
        ) {
          setLoading(false)
        }
      }
    },
    [redirectToLogin]
  )

  // Reset all state on customer switch to preserve zero cross-account residue.
  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    seqRef.current += 1
    detailSeqRef.current += 1
    setPageData(null)
    setOffset(0)
    setError(null)
    setExpandedOrderId(null)
    setDetailsByOrderId({})
    setDetailLoadingId(null)
    setDetailErrors({})
    setNavigatingOrderId(null)
  }, [customer.id])

  useEffect(() => {
    void loadOrders({
      offset,
      orderKind: kindFilter,
      q: submittedQuery,
      paymentStatus: paymentFilter,
      fulfillmentStatus: fulfillmentFilter,
    })
  }, [
    customer.id,
    offset,
    kindFilter,
    submittedQuery,
    paymentFilter,
    fulfillmentFilter,
    loadOrders,
  ])

  const fetchDetailSnapshot = useCallback(
    async (orderId: string): Promise<OrderDetail | null> => {
      const existing = detailsByOrderId[orderId]
      if (existing) return existing

      const seq = ++detailSeqRef.current
      const requestCustomerId = activeCustomerIdRef.current
      setDetailLoadingId(orderId)
      setDetailErrors((prev) => {
        if (!prev[orderId]) return prev
        const next = { ...prev }
        delete next[orderId]
        return next
      })

      try {
        const { order } = await fetchOrderCenterOrderDetail(orderId)
        if (
          !mountedRef.current ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return null
        }
        setDetailsByOrderId((prev) => ({ ...prev, [orderId]: order }))
        return order
      } catch (err) {
        if (
          !mountedRef.current ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return null
        }
        if (err instanceof StoreApiError && err.status === 401) {
          redirectToLogin('expired')
          return null
        }
        setDetailErrors((prev) => ({
          ...prev,
          [orderId]: describeAccountError(err),
        }))
        return null
      } finally {
        if (
          mountedRef.current &&
          detailSeqRef.current === seq &&
          activeCustomerIdRef.current === requestCustomerId
        ) {
          setDetailLoadingId((prev) => (prev === orderId ? null : prev))
        }
      }
    },
    [detailsByOrderId, redirectToLogin]
  )

  const handleToggleExpand = async (orderId: string) => {
    if (expandedOrderId === orderId) {
      setExpandedOrderId(null)
      return
    }
    setExpandedOrderId(orderId)
    await fetchDetailSnapshot(orderId)
  }

  const handleOpenCustomStudio = async (order: OrderSummary) => {
    if (navigatingOrderId) return
    const cachedCustomId = detailsByOrderId[order.order_id]?.custom?.custom_order_id
    if (cachedCustomId) {
      router.push(`/account/custom-orders/${encodeURIComponent(cachedCustomId)}`)
      return
    }
    setNavigatingOrderId(order.order_id)
    try {
      const detail = await fetchDetailSnapshot(order.order_id)
      if (!mountedRef.current) return
      const customId = detail?.custom?.custom_order_id
      if (customId) {
        router.push(`/account/custom-orders/${encodeURIComponent(customId)}`)
        return
      }
      setExpandedOrderId(order.order_id)
    } finally {
      if (mountedRef.current) {
        setNavigatingOrderId(null)
      }
    }
  }

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setSubmittedQuery(searchInput.trim())
  }

  const handleResetFilters = () => {
    setKindFilter('all')
    setPaymentFilter('')
    setFulfillmentFilter('')
    setSearchInput('')
    setSubmittedQuery('')
    setOffset(0)
  }

  const handleRefresh = () => {
    setDetailsByOrderId({})
    setDetailErrors({})
    void loadOrders({
      offset,
      orderKind: kindFilter,
      q: submittedQuery,
      paymentStatus: paymentFilter,
      fulfillmentStatus: fulfillmentFilter,
    })
  }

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
      {/* Header */}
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
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                    Balance Due
                  </p>
                  <p className="text-sm font-semibold text-[#0B0B0B] tabular-nums">
                    {formatMinorMoney(
                      entry.due_minor,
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
            {KIND_TABS.map((tab) => {
              const active = kindFilter === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`order-kind-tab-${tab.key}`}
                  onClick={() => {
                    setKindFilter(tab.key)
                    setOffset(0)
                  }}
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
              onChange={(e) => {
                setPaymentFilter(
                  e.target.value as '' | OrderSummary['payment_status']
                )
                setOffset(0)
              }}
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
              onChange={(e) => {
                setFulfillmentFilter(
                  e.target.value as '' | OrderSummary['fulfillment_status']
                )
                setOffset(0)
              }}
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

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loading && !pageData ? (
        <Card
          padding="lg"
          className="border-[#E5E2DC] bg-white text-center space-y-3"
        >
          <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
          <p className="text-xs text-[#595959]">Loading your orders…</p>
        </Card>
      ) : orders.length === 0 ? (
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
            ) : (
              <>
                <ButtonLink
                  href="/account/custom-orders"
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
            const paymentBadge = formatPaymentStatusBadge(order.payment_status)
            const refundBadge = formatRefundStatusBadge(order.refund_status)
            const fulfillmentBadge = formatFulfillmentStatusBadge(
              order.fulfillment_status
            )
            const isUnpriced =
              order.amounts === null || order.minor_digits === null
            const totalText = formatOrderAmountField(order, 'total_minor')
            const netPaidText = formatOrderAmountField(order, 'net_minor')
            const dueText = formatOrderAmountField(order, 'due_minor')
            const isExpanded = expandedOrderId === order.order_id
            const detail = detailsByOrderId[order.order_id]
            const isDetailLoading = detailLoadingId === order.order_id
            const detailError = detailErrors[order.order_id]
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
                        <Badge variant={kindBadge.variant}>
                          {kindBadge.label}
                        </Badge>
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
                        <Badge variant={refundBadge.variant}>
                          Refund: {refundBadge.label}
                        </Badge>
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
                      <div className="grid grid-cols-3 gap-3 sm:gap-6">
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
                            Balance Due
                          </p>
                          <p
                            data-testid="order-amount-due"
                            className="mt-0.5 text-sm sm:text-base font-semibold text-[#0B0B0B] tabular-nums"
                          >
                            {dueText}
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

                    {isCustom ? (
                      detail?.custom?.custom_order_id ? (
                        <ButtonLink
                          href={`/account/custom-orders/${encodeURIComponent(detail.custom.custom_order_id)}`}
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
                          onClick={() => void handleOpenCustomStudio(order)}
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
                              <ButtonLink
                                href={`/account/custom-orders/${encodeURIComponent(detail.custom.custom_order_id)}`}
                                variant="primary"
                                size="sm"
                              >
                                Open 4-Stage Studio Progress →
                              </ButtonLink>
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
                                <ButtonLink
                                  href={`/account/custom-orders/${encodeURIComponent(detail.custom.custom_order_id)}`}
                                  variant="secondary"
                                  size="sm"
                                >
                                  Review Quote →
                                </ButtonLink>
                              </div>
                            ) : null}
                          </div>
                        ) : detail.order_kind === 'invoice' ? (
                          <p className="text-xs text-[#595959]">
                            This order was issued via concierge invoice. For delivery details or adjustments, contact{' '}
                            <span className="font-medium text-[#0B0B0B]">
                              support@custom365d.com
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
                              support@custom365d.com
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
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  ← Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasNext || loading}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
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
    <AccountShell activeTab="orders">
      {(ctx) => <UnifiedOrdersContent ctx={ctx} />}
    </AccountShell>
  )
}

export const AccountUnifiedOrdersClient = AccountStandardOrdersClient
