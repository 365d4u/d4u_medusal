'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { describeAccountError } from '@/lib/account-api'
import { formatDateTime } from '@/lib/format'
import {
  fetchOrderCenterOrderDetail,
  fetchOrderCenterOrders,
  formatFulfillmentStatusBadge,
  formatMinorMoney,
  formatOrderAmountField,
  formatOrderKindBadge,
  orderBalanceLabel,
  orderBalanceState,
  orderPaymentBadge,
  formatRefundStatusBadge,
  UNDER_REVIEW_AMOUNT_LABEL,
  type OrderPage,
  type OrderSummary,
} from '@/lib/order-center-api'
import { StoreApiError } from '@/lib/store-api'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

const RECENT_ORDERS_LIMIT = 5

const QUICK_LINKS = [
  {
    title: 'All Orders',
    description:
      'Review standard storefront orders, concierge invoices, and custom commissions with live payment and delivery status.',
    href: '/account/orders',
    cta: 'View all orders',
  },
  {
    title: 'Custom Jewelry Studio',
    description:
      'Review sketches & 3D CAD renders, confirm updated quotes, monitor studio milestones, and fund flexible payments.',
    href: '/account/custom-orders',
    cta: 'View custom orders',
  },
  {
    title: 'Address Book',
    description:
      'Manage your saved insured delivery and billing addresses across 249 countries and territories.',
    href: '/account/addresses',
    cta: 'Manage addresses',
  },
  {
    title: 'Profile & Security',
    description:
      'Update your contact details, configure a password, and review active signed-in devices.',
    href: '/account/profile',
    cta: 'Security settings',
  },
] as const

function OverviewContent({ ctx }: { ctx: AccountShellContext }) {
  const router = useRouter()
  const { customer, redirectToLogin } = ctx

  const [orderPage, setOrderPage] = useState<OrderPage | null>(null)
  const [ordersLoading, setOrdersLoading] = useState(true)
  const [ordersError, setOrdersError] = useState<string | null>(null)
  const [navigatingOrderId, setNavigatingOrderId] = useState<string | null>(null)
  const [navigationError, setNavigationError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const activeCustomerIdRef = useRef(customer.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
    }
  }, [])

  const loadOrderSummary = useCallback(async () => {
    const seq = ++reqSeqRef.current
    const requestCustomerId = activeCustomerIdRef.current
    setOrderPage(null)
    setOrdersLoading(true)
    setOrdersError(null)

    try {
      const res = await fetchOrderCenterOrders({
        limit: RECENT_ORDERS_LIMIT,
        offset: 0,
      })
      if (
        !mountedRef.current ||
        seq !== reqSeqRef.current ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      setOrderPage(res)
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== reqSeqRef.current ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setOrdersError(describeAccountError(err))
    } finally {
      if (
        mountedRef.current &&
        seq === reqSeqRef.current &&
        activeCustomerIdRef.current === requestCustomerId
      ) {
        setOrdersLoading(false)
      }
    }
  }, [redirectToLogin])

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    reqSeqRef.current += 1
    setOrderPage(null)
    setOrdersError(null)
    setNavigationError(null)
    setNavigatingOrderId(null)
    void loadOrderSummary()
  }, [customer.id, loadOrderSummary])

  const handleOpenCustomOrder = async (order: OrderSummary) => {
    if (navigatingOrderId) return
    const requestCustomerId = activeCustomerIdRef.current
    setNavigatingOrderId(order.order_id)
    setNavigationError(null)
    try {
      const { order: detail } = await fetchOrderCenterOrderDetail(order.order_id)
      if (
        !mountedRef.current ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      const customId = detail.custom?.custom_order_id
      if (customId) {
        router.push(`/account/custom-orders/${encodeURIComponent(customId)}`)
        return
      }
      router.push('/account/custom-orders')
    } catch (err) {
      if (
        !mountedRef.current ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setNavigationError(describeAccountError(err))
    } finally {
      if (mountedRef.current) {
        setNavigatingOrderId(null)
      }
    }
  }

  const greetingName = customer.first_name?.trim()
    ? `Welcome back, ${customer.first_name.trim()}`
    : 'Welcome to your 365D4U Account'
  const summary = customer.custom_orders_summary
  const unpricedCount = orderPage?.unpriced_count ?? 0
  const pendingLabel = ordersLoading ? 'Loading…' : 'Unavailable'
  const hasPayableOrder = orderPage?.orders.some(order => orderBalanceState(order) === 'payable')
  // Totals cover all pages, but action permissions only cover the returned rows.
  const complete = orderPage && orderPage.orders.length === orderPage.count
  const allSettled = complete && !unpricedCount && orderPage.orders.every(order =>
    order.payment_status === 'settled' && order.amounts?.due_minor === 0 &&
    ['settled', 'closed'].includes(orderBalanceState(order))
  )
  const allRefunded = complete && orderPage.orders.every(order => order.refund_status === 'full')
  const underReview = unpricedCount > 0 ||
    orderPage?.orders.some(order => orderBalanceState(order) === 'review')
  const hasPendingQuoteOrReview =
    summary.pending_review_count > 0 ||
    (orderPage?.orders ?? []).some((order) =>
      order.allowed_actions.includes('confirm_quote')
    )
  const hasPendingAction = hasPendingQuoteOrReview || hasPayableOrder

  return (
    <div className="space-y-8">
      <div className="border-b border-[#E5E2DC] pb-6 space-y-2">
        <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#9A783A]">
          Account Overview
        </p>
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
          {greetingName}
        </h1>
        <p className="text-sm text-[#595959]">
          Manage your orders, bespoke fine jewelry commissions, saved addresses, and account security in one private space.
        </p>
      </div>

      {/* 3 Authoritative KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card
          padding="md"
          className="space-y-2 border-[#E5E2DC] bg-white"
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Total Orders
          </p>
          <p
            data-testid="overview-total-orders"
            className={`font-semibold text-[#0B0B0B] tabular-nums ${orderPage ? 'text-3xl' : 'text-lg'}`}
          >
            {orderPage ? orderPage.count : pendingLabel}
          </p>
          <p className="text-xs text-[#595959]">
            {summary.active_count > 0
              ? `${summary.active_count} active custom commission${summary.active_count === 1 ? '' : 's'}`
              : 'Standard, invoice, and custom orders'}
          </p>
          {unpricedCount > 0 ? (
            <p className="text-[11px] font-medium text-[#92400E]">
              {unpricedCount} order{unpricedCount === 1 ? '' : 's'} under review
            </p>
          ) : null}
        </Card>

        <Card
          padding="md"
          className={`space-y-2 ${
            summary.pending_review_count > 0
              ? 'border-[#C9A96E] bg-[#F7F6F3]'
              : 'border-[#E5E2DC] bg-white'
          }`}
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Pending Approvals
          </p>
          <p
            className={`text-3xl font-semibold tabular-nums ${
              summary.pending_review_count > 0
                ? 'text-[#9A783A]'
                : 'text-[#0B0B0B]'
            }`}
          >
            {summary.pending_review_count}
          </p>
          <p className="text-xs text-[#595959]">
            Design sketches or 3D renders awaiting review
          </p>
        </Card>

        <Card
          padding="md"
          className="space-y-2 border-[#E5E2DC] bg-white"
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Payment Summary
          </p>
          <div data-testid="overview-payments" className="text-lg font-semibold text-[#0B0B0B]">
            {!orderPage ? pendingLabel : !orderPage.count ? 'No orders yet' : allRefunded ? (
              'Refunded'
            ) : allSettled ? (
              'All settled'
            ) : (
              <>
                {underReview ? (
                  <p data-testid="overview-balance-under-review" className="text-[#92400E]">
                    {UNDER_REVIEW_AMOUNT_LABEL}
                  </p>
                ) : null}
                {orderPage.totals.map(item => (
                  <p key={item.currency_code} className="break-words tabular-nums">
                    {formatMinorMoney(item.net_minor, item.currency_code, item.minor_digits)}{' '}
                    <span className="text-xs text-[#595959]">{item.currency_code.toUpperCase()} net paid</span>
                  </p>
                ))}
              </>
            )}
          </div>
          {orderPage && orderPage.count > 0 && !allSettled && !allRefunded ? (
            <p className="text-xs text-[#595959]">
              See each order for payment options.
            </p>
          ) : null}
        </Card>
      </div>

      {ordersError ? (
        <Alert
          variant="warning"
          action={<Button variant="secondary" size="sm" onClick={() => void loadOrderSummary()}>Retry</Button>}
        >
          We couldn’t load your order count or payment summary. {ordersError}
        </Alert>
      ) : null}

      {hasPendingAction ? (
        <div className="rounded-xl border border-[#C9A96E] bg-[#F7F6F3] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9A783A]">
              Order Updates
            </p>
            <p className="text-sm font-medium text-[#0B0B0B]">
              {summary.pending_review_count > 0
                ? 'Your design previews are ready for review.'
                : hasPendingQuoteOrReview
                  ? 'An updated quote is ready for your review.'
                  : 'Payment options are available for a recent order.'}
            </p>
          </div>
          <ButtonLink
            href="/account/orders"
            variant="primary"
            size="sm"
            className="shrink-0 bg-[#0B0B0B] hover:bg-[#262626]"
          >
            Review Orders →
          </ButtonLink>
        </div>
      ) : null}

      {/* Unified Recent Orders Section */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#595959]">
              Recent Orders
            </h2>
            <p className="text-xs text-[#737373] mt-0.5">
              Unified view across storefront purchases, invoices, and custom pieces
            </p>
          </div>
          <Link
            href="/account/orders"
            className="text-xs font-semibold text-[#0B0B0B] hover:underline underline-offset-4 shrink-0"
          >
            View all orders →
          </Link>
        </div>

        {navigationError ? (
          <Alert variant="danger">{navigationError}</Alert>
        ) : null}

        {ordersLoading && !orderPage ? (
          <Card
            padding="md"
            className="border-[#E5E2DC] bg-[#F7F6F3] text-center space-y-2"
          >
            <div className="mx-auto h-6 w-6 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
            <p className="text-xs text-[#595959]">Loading your recent orders…</p>
          </Card>
        ) : orderPage && orderPage.count === 0 ? (
          <Card
            padding="md"
            className="border-[#E5E2DC] bg-[#F7F6F3] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#0B0B0B]">
                No orders yet
              </p>
              <p className="text-xs text-[#595959]">
                Your storefront orders, concierge invoices, and custom jewelry commissions will appear here once placed.
              </p>
            </div>
            <ButtonLink href="/shop" variant="secondary" size="sm">
              Explore Jewelry
            </ButtonLink>
          </Card>
        ) : orderPage ? (
          <div className="rounded-xl border border-[#E5E2DC] bg-white divide-y divide-[#E5E2DC] overflow-hidden">
            {orderPage.orders.map((order) => {
              const kindBadge = formatOrderKindBadge(order.order_kind)
              const paymentBadge = orderPaymentBadge(order)
              const refundBadge = formatRefundStatusBadge(order.refund_status)
              const fulfillmentBadge = formatFulfillmentStatusBadge(
                order.fulfillment_status
              )
              const totalText = formatOrderAmountField(order, 'total_minor')
              const balance = orderBalanceLabel(order)
              const isUnpriced = order.amounts === null || order.minor_digits === null
              const isCustom = order.order_kind === 'custom'

              return (
                <div
                  key={order.order_id}
                  data-testid={`overview-order-row-${order.order_no}`}
                  className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#F7F6F3] transition-colors"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#0B0B0B] tabular-nums">
                        {order.order_no}
                      </span>
                      <Badge variant={kindBadge.variant}>
                        {kindBadge.label}
                      </Badge>
                      {order.allowed_actions.includes('confirm_quote') ? (
                        <Badge variant="warning">Quote Update Ready</Badge>
                      ) : null}
                      {order.allowed_actions.includes('review_artifact') ? (
                        <Badge variant="warning">Preview Ready</Badge>
                      ) : null}
                    </div>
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
                    <p className="text-xs text-[#737373] tabular-nums">
                      Placed {formatDateTime(order.created_at)}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 shrink-0">
                    <div className="sm:text-right space-y-0.5">
                      <p
                        className={`text-sm font-semibold tabular-nums ${
                          isUnpriced ? 'text-[#92400E]' : 'text-[#0B0B0B]'
                        }`}
                      >
                        {totalText}
                      </p>
                      <p className="text-xs text-[#595959] tabular-nums">
                        {orderBalanceState(order) === 'payable' ? `Balance due: ${balance}` : balance}
                      </p>
                    </div>

                    {isCustom ? (
                      <Button
                        variant="primary"
                        size="sm"
                        loading={navigatingOrderId === order.order_id}
                        disabled={Boolean(navigatingOrderId)}
                        onClick={() => void handleOpenCustomOrder(order)}
                      >
                        Studio Progress →
                      </Button>
                    ) : (
                      <ButtonLink
                        href={`/account/orders?q=${encodeURIComponent(order.order_no)}`}
                        variant="secondary"
                        size="sm"
                      >
                        View Details
                      </ButtonLink>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* Quick Access Cards */}
      <div className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#595959]">
          Quick Access
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {QUICK_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="group rounded-xl border border-[#E5E2DC] bg-white p-5 flex flex-col justify-between gap-4 hover:border-[#0B0B0B] transition-colors"
            >
              <div className="space-y-1.5">
                <h3 className="text-base font-semibold text-[#0B0B0B] group-hover:underline underline-offset-4">
                  {item.title}
                </h3>
                <p className="text-xs sm:text-sm text-[#595959] leading-relaxed">
                  {item.description}
                </p>
              </div>
              <span className="text-xs font-semibold text-[#0B0B0B] inline-flex items-center gap-1">
                {item.cta}{' '}
                <span
                  aria-hidden="true"
                  className="transition-transform group-hover:translate-x-0.5"
                >
                  →
                </span>
              </span>
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}

export function AccountOverviewClient() {
  return (
    <AccountShell activeTab="overview">
      {(ctx) => <OverviewContent ctx={ctx} />}
    </AccountShell>
  )
}
