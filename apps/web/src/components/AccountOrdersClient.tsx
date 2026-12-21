'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { UnifiedOrdersContent } from './account/AccountStandardOrdersClient'
import { PaymentRequests } from './account/PaymentRequests'
import { ArrowRight, Gem, History, Link2, ShoppingBag } from 'lucide-react'
import {
  describeAccountError,
  fetchBffCustomOrders,
  fetchStudioOrders,
  type StudioOrder,
} from '@/lib/account-api'
import { StoreApiError, type PublicCustomOrder } from '@/lib/store-api'
import {
  AccountShell,
  type AccountShellContext,
} from '@/components/account/AccountShell'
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

function StudioOrderList({ orders }: { orders: StudioOrder[] }) {
  const [visible, setVisible] = useState(PAGE_SIZE)
  return (
    <section aria-label="Past custom orders" className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {orders.slice(0, visible).map(order => (
          <Link key={order.order_no} href={'/account/custom-orders/studio/' + encodeURIComponent(order.order_no)}
            prefetch={false}
            className="group flex min-w-0 flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-white p-5 transition-colors hover:border-[#999] focus-visible:outline-2 focus-visible:outline-offset-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wider text-[#595959] break-all">
                Order #{order.order_no}
              </span>
              {order.status && <Badge variant="neutral">{order.status}</Badge>}
            </div>
            <div className="flex items-center gap-4">
              {order.preview_url && (
                <img src={order.preview_url} alt="" loading="lazy" referrerPolicy="no-referrer"
                  className="h-20 w-20 shrink-0 rounded-lg object-cover" />
              )}
              <div className="min-w-0 space-y-1.5">
                <h3 className="text-base font-semibold break-words">{order.title || 'Custom jewelry'}</h3>
                {order.total_cents !== null && order.total_cents > 0 && (
                  <p className="text-sm text-[#595959]">
                    {order.paid_cents !== null ? (
                      <>Paid <strong className="text-[#0D0D0D]"><MoneyText cents={order.paid_cents} /></strong> of{' '}</>
                    ) : 'Total '}
                    <MoneyText cents={order.total_cents} />
                  </p>
                )}
              </div>
            </div>
            <span className="mt-auto flex items-center justify-end gap-2 text-sm font-medium group-hover:underline">
              View details <ArrowRight aria-hidden size={15} />
            </span>
          </Link>
        ))}
      </div>
      {visible < orders.length && (
        <Button variant="secondary" size="sm" onClick={() => setVisible(n => n + PAGE_SIZE)}>
          Show more orders
        </Button>
      )}
    </section>
  )
}

function CustomOrdersContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const [orders, setOrders] = useState<PublicCustomOrder[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [offset, setOffset] = useState(0)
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
        const res = await fetchBffCustomOrders({
          limit: PAGE_SIZE,
          offset: nextOffset,
        })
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
      } catch (err) {
        if (
          !mountedRef.current ||
          reqSeqRef.current !== seq ||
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
          reqSeqRef.current === seq &&
          activeCustomerIdRef.current === requestCustomerId
        ) {
          setLoading(false)
        }
      }
    },
    [redirectToLogin]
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
  const pendingReviewCount =
    customer.custom_orders_summary?.pending_review_count ?? 0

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
          <ButtonLink href="/" variant="secondary" size="sm">
            Explore Jewelry
          </ButtonLink>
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
                  href={`/account/custom-orders/${encodeURIComponent(order.id)}`}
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
                    (order.shipping_carrier || order.tracking_number) ? (
                      <div className="rounded-lg border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                        <span className="text-[#595959] truncate">
                          {order.shipping_carrier || 'Insured Courier'}
                        </span>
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

function PastOrders({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const [studioOrders, setStudioOrders] = useState<StudioOrder[]>([])
  const [studioLoading, setStudioLoading] = useState(true)
  const [studioError, setStudioError] = useState<string | null>(null)
  const [studioRefresh, setStudioRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setStudioLoading(true)
    setStudioError(null)
    setStudioOrders([])
    fetchStudioOrders(signal).then(rows => {
      if (!signal.aborted) setStudioOrders(rows)
    }).catch(err => {
      if (signal.aborted) return
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      if (err instanceof StoreApiError && err.code === 'STUDIO_EMAIL_VERIFICATION_REQUIRED') {
        setStudioError('Sign out and sign in with an email code to view past custom orders.')
      } else if (err instanceof StoreApiError && err.status === 409) {
        setStudioError('Please contact us to confirm which orders belong to your account.')
      } else {
        setStudioError('We couldn’t load past custom orders. Select Refresh to try again.')
      }
    }).finally(() => {
      if (!signal.aborted) setStudioLoading(false)
    })
    return () => controller.abort()
  }, [customer.id, redirectToLogin, studioRefresh])

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Past Custom Orders</h2>
        <Button variant="secondary" size="sm" loading={studioLoading} onClick={() => setStudioRefresh(n => n + 1)}>Refresh</Button>
      </div>
      {studioError ? <Alert variant="warning">{studioError}</Alert> :
        studioLoading ? <p role="status">Loading past custom orders…</p> :
        studioOrders.length ? <StudioOrderList orders={studioOrders} /> :
        <Card padding="lg" className="text-center text-sm">No past custom orders found.</Card>}
    </div>
  )
}

const categories = [
  { key: 'custom', label: 'Custom Orders', icon: Gem },
  { key: 'cart', label: 'Cart Orders', icon: ShoppingBag },
  { key: 'payments', label: 'Payment Links', icon: Link2 },
  { key: 'history', label: 'Past Custom Orders', icon: History },
] as const

function MyOrders({ ctx }: { ctx: AccountShellContext }) {
  const search = useSearchParams()
  const selected = categories.find(item => item.key === search.get('tab')) ?? categories[0]
  return (
    <div className="space-y-6">
      <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">My Orders</h1>
      <nav aria-label="Order categories" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {categories.map(({ key, label, icon: Icon }) => (
          <Link key={key} href={key === 'custom' ? '/account/custom-orders' : '/account/custom-orders?tab=' + key}
            scroll={false} prefetch={false} aria-current={key === selected.key ? 'page' : undefined}
            className={`flex items-center justify-center gap-2 rounded-xl border px-2 py-3.5 text-center text-xs sm:text-sm font-medium transition-colors ${
              key === selected.key ? 'border-[#0D0D0D] bg-[#0D0D0D] text-white' :
                'border-[#E5E5E5] text-[#595959] hover:border-[#0D0D0D] hover:text-[#0D0D0D]'
            }`}>
            <Icon size={16} aria-hidden className="shrink-0" />{label}
          </Link>
        ))}
      </nav>
      <section key={selected.key} aria-label={selected.label} className="space-y-6">
        {selected.key === 'custom' && <CustomOrdersContent ctx={ctx} />}
        {selected.key === 'history' && <PastOrders ctx={ctx} />}
        {selected.key === 'cart' && <UnifiedOrdersContent ctx={ctx} fixedKind="standard" />}
        {selected.key === 'payments' && (
          <>
            <PaymentRequests ctx={ctx} />
            <UnifiedOrdersContent ctx={ctx} fixedKind="invoice" />
          </>
        )}
      </section>
    </div>
  )
}

export function AccountOrdersClient() {
  return (
    <AccountShell activeTab="custom-orders">
      {(ctx) => <MyOrders key={ctx.customer.id} ctx={ctx} />}
    </AccountShell>
  )
}
