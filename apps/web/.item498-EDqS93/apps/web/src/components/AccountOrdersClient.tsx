'use client'

import { formatStorefrontCarrier } from '@/lib/storefront-carrier'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { UnifiedOrdersContent } from './account/AccountStandardOrdersClient'
import { PaymentRequests } from './account/PaymentRequests'
import { Gem, Link2, ShoppingBag } from 'lucide-react'
import {
  describeAccountError,
  fetchBffCustomOrders,
} from '@/lib/account-api'
import { StoreApiError, type PublicCustomOrder } from '@/lib/store-api'
import {
  AccountShell,
  type AccountShellContext,
} from '@/components/account/AccountShell'
import { useOrderReadContext } from '@/components/account/OrderReadContext'
import { Alert } from '@/components/ui/Alert'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'

const STAGE_SHORT_NAMES = ['Sketch', '3D CAD', 'Production', 'Delivery'] as const
const PAGE_SIZE = 20

type OrderFilter = 'all' | 'active' | 'draft' | 'shipped'

function statusBadge(order: PublicCustomOrder): {
  label: string
  variant: BadgeVariant
} {
  if (order.status === 'completed') {
    return { label: 'Delivered & Completed', variant: 'success' }
  }
  if (order.status === 'shipped') {
    return { label: 'Shipped · In Transit', variant: 'dark' }
  }
  if (order.status === 'cancelled') {
    return { label: 'Cancelled', variant: 'neutral' }
  }
  if (order.status === 'draft') {
    return { label: 'Awaiting Initial Deposit', variant: 'warning' }
  }
  if (!order.stage_started) {
    return { label: 'Deposit Received · Onboarding', variant: 'dark' }
  }
  const labels = [
    'Stage 1 · Concept Sketch',
    'Stage 2 · 3D CAD Design',
    'Stage 3 · In Production',
    'Stage 4 · Ready for Insured Delivery',
  ]
  return {
    label: labels[order.current_stage - 1] ?? 'In Studio',
    variant: 'success',
  }
}

export function CustomOrdersContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const [orders, setOrders] = useState<PublicCustomOrder[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [offset, setOffset] = useState(0)
  const [previewPendingApprovalsCount, setPreviewPendingApprovalsCount] = useState(0)
  const [filter, setFilter] = useState<OrderFilter>('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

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

  const loadOrders = useCallback(
    async (nextOffset: number) => {
      const seq = ++reqSeqRef.current
      const requestCustomerId = activeCustomerIdRef.current
      setLoading(true)
      setError(null)

      try {
        const res = await fetchBffCustomOrders(
          {
            limit: PAGE_SIZE,
            offset: nextOffset,
          },
          previewFetchImpl
        )
        if (
          !mountedRef.current ||
          reqSeqRef.current !== seq ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }
        setOrders(res.orders)
        setTotalCount(res.count)
        setOffset(res.offset)
        if (isPreview) {
          const rawPending = (res as { pending_approvals_count?: unknown })
            .pending_approvals_count
          setPreviewPendingApprovalsCount(
            typeof rawPending === 'number' && Number.isFinite(rawPending) && rawPending > 0
              ? Math.floor(rawPending)
              : 0
          )
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          reqSeqRef.current !== seq ||
          activeCustomerIdRef.current !== requestCustomerId
        ) {
          return
        }
        if (
          err instanceof StoreApiError &&
          (err.status === 401 || (isPreview && err.status === 403))
        ) {
          if (isPreview) {
            setOrders([])
            setTotalCount(0)
            readCtx.onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
            return
          }
          redirectToLogin('expired')
          return
        }
        setError(describeAccountError(err))
      } finally {
        if (
          mountedRef.current &&
          reqSeqRef.current === seq &&
          activeCustomerIdRef.current === requestCustomerId
        ) {
          setLoading(false)
        }
      }
    },
    [isPreview, previewFetchImpl, readCtx, redirectToLogin]
  )

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    reqSeqRef.current += 1
    setOrders([])
    setTotalCount(0)
    setOffset(0)
    setError(null)
    void loadOrders(0)
  }, [customer.id, loadOrders])

  const filteredOrders = useMemo(() => {
    if (filter === 'all') return orders
    if (filter === 'active') return orders.filter((o) => o.status === 'active')
    if (filter === 'draft') return orders.filter((o) => o.status === 'draft')
    return orders.filter(
      (o) => o.status === 'shipped' || o.status === 'completed'
    )
  }, [orders, filter])

  const hasPrevious = offset > 0
  const hasNext = offset + orders.length < totalCount
  const showingFrom = totalCount === 0 ? 0 : offset + 1
  const showingTo = offset + orders.length
  const pendingReviewCount = isPreview
    ? previewPendingApprovalsCount
    : (customer.custom_orders_summary?.pending_review_count ?? 0)

  return (
    <div className="space-y-6">
      {pendingReviewCount > 0 ? (
        <div className="rounded-xl border border-[#C9A96E]/55 bg-[#FAF7F0] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs sm:text-sm">
          <p className="text-[#0D0D0D]">
            <span className="font-semibold text-[#9A783A]">
              Action requested:{' '}
            </span>
            You have{' '}
            <strong className="tabular-nums">{pendingReviewCount}</strong>{' '}
            design preview{pendingReviewCount === 1 ? '' : 's'} ready for review.
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        {orders.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { key: 'all', label: 'All Pieces' },
              { key: 'active', label: 'In Studio' },
              { key: 'draft', label: 'Awaiting Deposit' },
              { key: 'shipped', label: 'Shipped & Delivered' },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                filter === item.key
                  ? 'bg-[#0D0D0D] text-white'
                  : 'border border-[#E5E5E5] bg-white text-[#595959] hover:border-[#0D0D0D] hover:text-[#0D0D0D]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        ) : null}
        <Button variant="secondary" size="sm" loading={loading} onClick={() => void loadOrders(offset)}>Refresh</Button>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loading && orders.length === 0 ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
          <p className="text-sm text-[#595959]">
            Loading custom orders…
          </p>
        </Card>
      ) : orders.length === 0 && !error ? (
        <Card padding="lg" className="text-center space-y-4">
          <h2 className="font-serif-luxury text-2xl font-semibold text-[#0D0D0D]">
            No custom orders yet
          </h2>
          {!isPreview ? (
            <ButtonLink href="/" variant="secondary" size="sm">
              Explore Jewelry
            </ButtonLink>
          ) : null}
        </Card>
      ) : orders.length > 0 ? (
        <div className="space-y-6">
          {filteredOrders.length === 0 ? (
            <Card padding="lg" className="text-center space-y-3">
              <p className="text-sm font-medium text-[#0D0D0D]">
                No custom orders match this filter on the current page.
              </p>
              {totalCount > PAGE_SIZE ? (
                <p className="text-xs text-[#595959]">
                  Use Previous or Next below to check other pages, or reset the filter to show all pieces on this page.
                </p>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => setFilter('all')}>
                Show All Pieces
              </Button>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {filteredOrders.map((order) => {
              const carrier = formatStorefrontCarrier(order.shipping_carrier)
              const grandTotal =
                order.product_total_cents + order.shipping_fee_cents
              const netPaid = Math.max(
                0,
                order.paid_total_cents - order.refunded_total_cents
              )
              const progressPct =
                grandTotal > 0
                  ? Math.min(100, Math.round((netPaid / grandTotal) * 100))
                  : 0
              const badge = statusBadge(order)

              return (
                <Link
                  key={order.id}
                  href={
                    readCtx.buildOrderHref
                      ? readCtx.buildOrderHref({
                          kind: 'custom-detail',
                          customOrderId: order.id,
                        })
                      : `/account/custom-orders/${encodeURIComponent(order.id)}`
                  }
                  prefetch={isPreview ? false : undefined}
                  className="min-w-0 break-words rounded-xl border border-[#E5E5E5] bg-white p-5 flex flex-col justify-between gap-5 hover:border-[#0D0D0D] transition-colors group"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold tracking-wider uppercase text-[#595959] tabular-nums break-all">
                          {order.order_no}
                        </span>
                        {order.bundle_group_no ? (
                          <Badge variant="neutral">
                            Suite {order.bundle_group_no}
                          </Badge>
                        ) : null}
                      </div>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </div>

                    <div>
                      <h2 className="text-lg sm:text-xl font-bold text-[#0D0D0D] group-hover:underline underline-offset-4">
                        {order.title}
                      </h2>
                    </div>

                    {/* 4-Stage Compact Stepper */}
                    <div className="grid grid-cols-4 gap-1.5 pt-1">
                      {STAGE_SHORT_NAMES.map((stageName, idx) => {
                        const stageNo = idx + 1
                        const reached =
                          order.status === 'shipped' ||
                          order.status === 'completed' ||
                          (order.stage_started && stageNo <= order.current_stage)
                        return (
                          <div key={stageName} className="space-y-1">
                            <div
                              className={`h-1.5 rounded-full ${
                                reached ? 'bg-[#15803D]' : 'bg-[#E5E5E5]'
                              }`}
                            />
                            <p
                              className={`text-[10px] truncate ${
                                reached
                                  ? 'text-[#0D0D0D] font-semibold'
                                  : 'text-[#737373]'
                              }`}
                            >
                              {stageNo}. {stageName}
                            </p>
                          </div>
                        )
                      })}
                    </div>

                    {(order.status === 'shipped' ||
                      order.status === 'completed') &&
                    (carrier || order.tracking_number) ? (
                      <div className="rounded-lg border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        {carrier ? (
                          <span className="text-[#595959] truncate">{carrier}</span>
                        ) : null}
                        {order.tracking_number ? (
                          <span className="font-mono font-medium text-[#0D0D0D] truncate">
                            {order.tracking_number}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-2.5 pt-4 border-t border-[#E5E5E5]">
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="text-[#595959]">
                        Paid{' '}
                        <strong className="text-[#0D0D0D]">
                          <MoneyText
                            cents={netPaid}
                            currencyCode={order.currency_code}
                          />
                        </strong>
                      </span>
                      <span className="text-xs text-[#737373]">
                        of{' '}
                        <MoneyText
                          cents={grandTotal}
                          currencyCode={order.currency_code}
                        />
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[#F7F7F7] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#0D0D0D] transition-all"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs pt-1">
                      <span className="text-[#737373] tabular-nums">
                        {progressPct}% funded
                      </span>
                      <span className="font-semibold text-[#0D0D0D]">
                        {order.status === 'shipped'
                          ? 'Track Shipment →'
                          : order.status === 'completed' ||
                              order.status === 'cancelled'
                            ? 'View Order Details →'
                            : isPreview
                              ? 'View Timeline & Details →'
                              : 'View Timeline & Pay →'}
                      </span>
                    </div>
                  </div>
                </Link>
              )
            })}
            </div>
          )}

          {totalCount > PAGE_SIZE ? (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-[#E5E5E5]">
              <p className="text-xs text-[#595959] tabular-nums">
                Showing {showingFrom}–{showingTo} of {totalCount} custom orders
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasPrevious || loading}
                  onClick={() =>
                    void loadOrders(Math.max(0, offset - PAGE_SIZE))
                  }
                >
                  ← Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasNext || loading}
                  onClick={() => void loadOrders(offset + PAGE_SIZE)}
                >
                  Next →
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const categories = [
  { key: 'custom', label: 'Custom Orders', icon: Gem, kind: 'custom' },
  { key: 'cart', label: 'Cart Orders', icon: ShoppingBag, kind: 'standard' },
  { key: 'payments', label: 'Payment Links', icon: Link2, kind: 'invoice' },
] as const

export function MyOrders({ ctx }: { ctx: AccountShellContext }) {
  const search = useSearchParams()
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const authorizedKinds = readCtx.authorizedOrderKinds
  const visibleCategories =
    isPreview && authorizedKinds && authorizedKinds.length > 0
      ? categories.filter((item) => authorizedKinds.includes(item.kind))
      : categories
  const selected =
    visibleCategories.find((item) => item.key === search.get('tab')) ??
    visibleCategories[0] ??
    categories[0]
  const baseCustomListHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'custom-list' })
    : '/account/custom-orders'
  const allOrdersHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'all' })
    : '/account/orders'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">My Orders</h1>
        {isPreview ? (
          <Link
            href={allOrdersHref}
            prefetch={false}
            data-testid="preview-back-all-orders"
            className="text-xs font-medium text-[#595959] hover:text-[#0B0B0B] underline underline-offset-4"
          >
            ← All Orders
          </Link>
        ) : null}
      </div>
      <nav aria-label="Order categories" className="grid grid-cols-3 gap-2">
        {visibleCategories.map(({ key, label, icon: Icon }) => (
          <Link key={key} href={key === 'custom' ? baseCustomListHref : `${baseCustomListHref}?tab=${key}`}
            scroll={false} prefetch={false} aria-current={key === selected.key ? 'page' : undefined}
            className={`flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl border px-1 py-3 text-center text-xs sm:flex-row sm:gap-2 sm:px-2 sm:py-3.5 sm:text-sm font-medium transition-colors ${
              key === selected.key ? 'border-[#0D0D0D] bg-[#0D0D0D] text-white' :
                'border-[#E5E5E5] text-[#595959] hover:border-[#0D0D0D] hover:text-[#0D0D0D]'
            }`}>
            <Icon size={16} aria-hidden className="shrink-0" />{label}
          </Link>
        ))}
      </nav>
      <section key={selected.key} aria-label={selected.label} className="space-y-6">
        {selected.key === 'custom' && <CustomOrdersContent ctx={ctx} />}
        {selected.key === 'cart' && <UnifiedOrdersContent ctx={ctx} fixedKind="standard" />}
        {selected.key === 'payments' && (
          <>
            {!isPreview ? <PaymentRequests ctx={ctx} /> : null}
            <UnifiedOrdersContent ctx={ctx} fixedKind="invoice" />
          </>
        )}
      </section>
    </div>
  )
}

export function AccountOrdersClient() {
  return (
    <AccountShell activeTab="custom-orders" hideMobileChrome>
      {(ctx) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <MyOrders key={ctx.customer.id} ctx={ctx} />
        </div>
      )}
    </AccountShell>
  )
}
