'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronRight, Heart, LogOut, MapPin, ShieldCheck } from 'lucide-react'
import {
  describeAccountError,
  fetchUnifiedOrdersPage,
  isOrderMasterDisabledError,
  type StoreUnifiedOrderListResponse,
} from '@/lib/account-api'
import { formatDateTime } from '@/lib/format'
import {
  aggregateUnifiedOrderCurrencies,
  formatBespokePaymentSummaryLine,
  formatBigIntMinorMoney,
  formatStandardOrderPriceSummary,
  formatUnifiedOrderStatusBadge,
  UNIFIED_STAGE_LABELS,
} from '@/lib/store-unified-orders-ui'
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
import { isLiveChatFeatureEnabled } from '@/lib/live-chat'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

const RECENT_ORDERS_LIMIT = 5

function getQuickLinks(showMessages: boolean) {
  return [
    { title: 'Product Orders', href: '/account/orders' },
    ...(showMessages
      ? [
          isLiveChatFeatureEnabled()
            ? { title: 'Messages', href: '/account/messages' }
            : { title: 'Chat History', href: '/account/chat-history' },
        ]
      : []),
    { title: 'Address Book', href: '/account/addresses' },
    { title: 'Profile & Security', href: '/account/profile' },
  ] as const
}

const MOBILE_PERSONAL_MENU_ITEMS = [
  {
    key: 'wishlist',
    title: 'Saved Items',
    description: 'Your wishlist & saved pieces',
    href: '/account/wishlist',
    Icon: Heart,
  },
  {
    key: 'addresses',
    title: 'Address Book',
    description: 'Shipping & billing addresses',
    href: '/account/addresses',
    Icon: MapPin,
  },
  {
    key: 'profile',
    title: 'Profile & Security',
    description: 'Account details, password & sessions',
    href: '/account/profile',
    Icon: ShieldCheck,
  },
] as const

function getMemberDisplayName(customer: AccountShellContext['customer']): string {
  const full = [customer.first_name, customer.last_name]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
  if (full) return full
  const prefix = customer.email.split('@')[0]
  return prefix || '365D4U Client'
}

function getMemberInitials(customer: AccountShellContext['customer']): string {
  const first = customer.first_name?.trim()?.[0]
  const last = customer.last_name?.trim()?.[0]
  if (first && last) return `${first}${last}`.toUpperCase()
  if (first) return first.toUpperCase()
  return (customer.email[0] || 'C').toUpperCase()
}

function OverviewContent({ ctx }: { ctx: AccountShellContext }) {
  const router = useRouter()
  const { customer, redirectToLogin, signOutThisDevice } = ctx

  const [unifiedPage, setUnifiedPage] = useState<StoreUnifiedOrderListResponse | null>(null)
  const [orderPage, setOrderPage] = useState<OrderPage | null>(null)
  const [ordersLoading, setOrdersLoading] = useState(true)
  const [ordersError, setOrdersError] = useState<string | null>(null)
  const [navigatingOrderId, setNavigatingOrderId] = useState<string | null>(null)
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean | null>(null)

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const activeCustomerIdRef = useRef(customer.id)

  useEffect(() => {
    mountedRef.current = true
    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 768px)')
        : null
    const syncViewport = () => {
      setIsDesktopViewport(mql ? mql.matches : true)
    }
    syncViewport()
    mql?.addEventListener('change', syncViewport)
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
      mql?.removeEventListener('change', syncViewport)
    }
  }, [])

  const loadOrderSummary = useCallback(async () => {
    const seq = ++reqSeqRef.current
    const requestCustomerId = activeCustomerIdRef.current
    setUnifiedPage(null)
    setOrderPage(null)
    setOrdersLoading(true)
    setOrdersError(null)

    try {
      const unified = await fetchUnifiedOrdersPage({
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
      setUnifiedPage(unified)
      setOrdersLoading(false)
      return
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== reqSeqRef.current ||
        activeCustomerIdRef.current !== requestCustomerId
      ) {
        return
      }
      if (!isOrderMasterDisabledError(err)) {
        if (err instanceof StoreApiError && err.status === 401) {
          redirectToLogin('expired')
          return
        }
        setOrdersError(describeAccountError(err))
        setOrdersLoading(false)
        return
      }
    }

    // Only falls back when backend explicitly returns 404 ORDER_MASTER_DISABLED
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
    setUnifiedPage(null)
    setOrderPage(null)
    setOrdersError(null)
    setNavigationError(null)
    setNavigatingOrderId(null)
    if (isDesktopViewport !== true) {
      setOrdersLoading(false)
      return
    }
    void loadOrderSummary()
  }, [customer.id, isDesktopViewport, loadOrderSummary])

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
      if (detail) {
        router.push('/account/orders')
        return
      }
      router.push('/account/orders')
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

  const unifiedCurrencies = unifiedPage
    ? aggregateUnifiedOrderCurrencies(unifiedPage.orders)
    : []
  const unifiedAllSettled =
    Boolean(unifiedPage) &&
    unifiedPage!.count > 0 &&
    unifiedPage!.orders.length === unifiedPage!.count &&
    unifiedPage!.orders.every(
      (o) => o.grand_total_cents !== null && o.balance_cents === '0'
    )
  const hasLoadedSummary = Boolean(unifiedPage || orderPage)
  const totalOrdersCount = unifiedPage ? unifiedPage.count : orderPage?.count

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

  const memberDisplayName = getMemberDisplayName(customer)
  const memberInitials = getMemberInitials(customer)

  return (
    <>
      {/* Mobile (< 768px) Native App Minimal Personal Center — strictly personal settings only
          (Products owned by Tab 4, Chat History owned by Tab 3; zero redundant KPI cards or horizontal tabs) */}
      <div
        data-testid="mobile-me-personal-center"
        className="md:hidden min-w-0 bg-white px-4 pt-5 pb-[calc(116px+env(safe-area-inset-bottom,0px))] space-y-5"
      >
        {/* Concise Member Identity Card */}
        <div
          data-testid="mobile-me-identity-card"
          className="rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] p-4"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-[14px] font-semibold text-white ring-[1.5px] ring-[#C5A059]">
              {memberInitials}
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="m-0 text-[17px] font-bold leading-snug tracking-[-0.015em] text-[#0B0B0B] truncate">
                {memberDisplayName}
              </h1>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#59554E] truncate">
                {customer.email || '—'}
              </p>
            </div>
          </div>
          <div className="mt-3.5 flex items-center justify-between border-t border-[#E5E2DC] pt-2.5 text-[11px]">
            <span className="font-medium text-[#6E6A63]">365D4U Member</span>
            <span className="inline-flex items-center gap-1.5 font-semibold tracking-[0.04em] uppercase text-[#9A783A]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[#C5A059]"
              />
              Atelier
            </span>
          </div>
        </div>

        {/* Vertical Personal Settings Menu Card */}
        <section aria-label="Account settings" className="space-y-2.5">
          <p className="m-0 px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#78746C]">
            Account &amp; Settings
          </p>
          <div
            data-testid="mobile-me-settings-menu"
            className="overflow-hidden rounded-2xl border border-[#E5E2DC] bg-white divide-y divide-[#EFECE6]"
          >
            {MOBILE_PERSONAL_MENU_ITEMS.map(({ key, title, description, href, Icon }) => (
              <Link
                key={key}
                href={href}
                data-testid={`mobile-me-link-${key}`}
                className="group flex items-center gap-3.5 bg-white px-4 py-3.5 no-underline transition-colors hover:bg-[#F7F6F3] active:bg-[#F4F2EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0B0B0B]"
              >
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#EFECE6] bg-[#F7F6F3] text-[#0B0B0B]">
                  <Icon className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-semibold leading-tight text-[#0B0B0B]">
                    {title}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] leading-snug text-[#6E6A63]">
                    {description}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="h-[17px] w-[17px] shrink-0 text-[#8C8881] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#0B0B0B]"
                  strokeWidth={1.9}
                />
              </Link>
            ))}
          </div>
        </section>

        {/* Standalone Solid Rounded Sign Out Button */}
        <button
          type="button"
          onClick={() => void signOutThisDevice?.()}
          data-testid="mobile-me-signout-button"
          className="flex w-full items-center justify-center gap-2 rounded-2xl border border-[#E5E2DC] bg-white px-4 py-3.5 text-[14px] font-semibold text-[#0B0B0B] transition-colors hover:bg-[#F7F6F3] active:bg-[#EFECE6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
        >
          <LogOut className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
          <span>Sign out</span>
        </button>
      </div>

      {/* Desktop (>= 768px) Classic Account Overview — 100% Unchanged */}
      <div className="hidden md:block space-y-8">
      <div className="border-b border-[#E5E2DC] pb-6 space-y-2">
        <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#9A783A]">
          Account Overview
        </p>
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
          {greetingName}
        </h1>
      </div>

      {/* 3 Authoritative KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Card
          padding="md"
          className="space-y-2 border-[#E5E2DC] bg-white"
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Total Orders
          </p>
          <p
            data-testid="overview-total-orders"
            className={`font-semibold text-[#0B0B0B] tabular-nums ${hasLoadedSummary ? 'text-3xl' : 'text-lg'}`}
          >
            {hasLoadedSummary ? totalOrdersCount : pendingLabel}
          </p>
          {summary.active_count > 0 && (
            <p className="text-xs text-[#595959]">{summary.active_count} active custom</p>
          )}
          {!unifiedPage && unpricedCount > 0 ? (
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
        </Card>

        <Card
          padding="md"
          className="col-span-2 sm:col-span-1 space-y-2 border-[#E5E2DC] bg-white"
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Payment Summary
          </p>
          <div data-testid="overview-payments" className="text-lg font-semibold text-[#0B0B0B]">
            {unifiedPage ? (
              unifiedPage.count === 0 ? (
                'No orders yet'
              ) : unifiedAllSettled ? (
                'All settled'
              ) : (
                <>
                  {unifiedCurrencies.map((item) => (
                    <p key={item.currencyCode} className="break-words tabular-nums">
                      {formatBigIntMinorMoney(
                        item.netPaidCents,
                        item.currencyCode,
                        item.minorDigits
                      )}{' '}
                      <span className="text-xs text-[#595959]">
                        {item.currencyCode} net paid
                      </span>
                    </p>
                  ))}
                </>
              )
            ) : !orderPage ? pendingLabel : !orderPage.count ? 'No orders yet' : allRefunded ? (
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
        <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#595959]">
          Recent Orders
        </h2>

        {navigationError ? (
          <Alert variant="danger">{navigationError}</Alert>
        ) : null}

        {ordersLoading && !hasLoadedSummary ? (
          <Card
            padding="md"
            className="border-[#E5E2DC] bg-[#F7F6F3] text-center space-y-2"
          >
            <div className="mx-auto h-6 w-6 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
            <p className="text-xs text-[#595959]">Loading your recent orders…</p>
          </Card>
        ) : unifiedPage && unifiedPage.count === 0 ? (
          <Card
            padding="md"
            className="border-[#E5E2DC] bg-[#F7F6F3] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#0B0B0B]">
                No orders yet
              </p>
            </div>
            <ButtonLink href="/shop" variant="secondary" size="sm">
              Explore Jewelry
            </ButtonLink>
          </Card>
        ) : unifiedPage ? (
          <div
            data-testid="overview-unified-orders-list"
            className="rounded-xl border border-[#E5E2DC] bg-white divide-y divide-[#E5E2DC] overflow-hidden"
          >
            {unifiedPage.orders.map((order) => {
              const statusBadge = formatUnifiedOrderStatusBadge(order.status)
              const isBespoke = order.fulfillment_mode === 'bespoke'
              const stageLabel =
                isBespoke && order.current_stage
                  ? UNIFIED_STAGE_LABELS[order.current_stage]
                  : null

              return (
                <div
                  key={order.id}
                  data-testid={`overview-order-row-${order.order_no}`}
                  className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#F7F6F3] transition-colors"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#0B0B0B] tabular-nums">
                        {order.order_no}
                      </span>
                      <Badge variant={isBespoke ? 'dark' : 'neutral'}>
                        {isBespoke ? 'Custom' : 'Ready-to-Ship'}
                      </Badge>
                      <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
                      {stageLabel ? (
                        <span className="text-xs font-medium text-[#595959]">
                          {stageLabel}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm font-medium text-[#0B0B0B] truncate">
                      {order.title}
                    </p>
                    <p className="text-xs text-[#737373] tabular-nums">
                      Placed {formatDateTime(order.created_at)}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 shrink-0">
                    <div className="sm:text-right space-y-0.5">
                      {isBespoke ? (
                        <p className="text-xs font-medium text-[#595959] tabular-nums">
                          {formatBespokePaymentSummaryLine(order)}
                        </p>
                      ) : (
                        <p className="text-sm font-semibold text-[#0B0B0B] tabular-nums">
                          {formatStandardOrderPriceSummary(order)}
                        </p>
                      )}
                    </div>

                    <ButtonLink
                      href={`/account/orders/${encodeURIComponent(order.id)}`}
                      variant="secondary"
                      size="sm"
                    >
                      View Details →
                    </ButtonLink>
                  </div>
                </div>
              )
            })}
          </div>
        ) : orderPage && orderPage.count === 0 ? (
          <Card
            padding="md"
            className="border-[#E5E2DC] bg-[#F7F6F3] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#0B0B0B]">
                No orders yet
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
          {getQuickLinks(customer.live_chat_eligible !== false).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="group rounded-xl border border-[#E5E2DC] bg-white px-5 py-4 flex items-center justify-between gap-3 hover:border-[#0B0B0B] transition-colors"
            >
              <span className="text-sm font-semibold text-[#0B0B0B]">{item.title}</span>
              <span aria-hidden="true" className="transition-transform group-hover:translate-x-0.5">→</span>
            </Link>
          ))}
        </div>
      </div>
      </div>
    </>
  )
}

export function AccountOverviewClient() {
  return (
    <AccountShell activeTab="overview" hideMobileChrome>
      {(ctx) => <OverviewContent ctx={ctx} />}
    </AccountShell>
  )
}
