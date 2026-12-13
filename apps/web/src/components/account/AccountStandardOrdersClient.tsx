'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  describeAccountError,
  fetchStandardOrders,
  type AccountStandardOrderSummary,
} from '@/lib/account-api'
import { formatDateTime, formatMajorDecimalCurrency } from '@/lib/format'
import { StoreApiError } from '@/lib/store-api'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { Alert } from '@/components/ui/Alert'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

const PAGE_SIZE = 20

function formatStandardOrderStatus(status: string): {
  label: string
  variant: BadgeVariant
} {
  const normalized = status.trim().toLowerCase()
  switch (normalized) {
    case 'completed':
      return { label: 'Completed', variant: 'success' }
    case 'pending':
      return { label: 'Processing', variant: 'dark' }
    case 'canceled':
    case 'cancelled':
      return { label: 'Cancelled', variant: 'neutral' }
    case 'requires_action':
      return { label: 'Action Needed', variant: 'warning' }
    default:
      return {
        label: normalized
          ? normalized.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
          : 'Order',
        variant: 'neutral',
      }
  }
}

function StandardOrdersContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const [orders, setOrders] = useState<AccountStandardOrderSummary[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const seqRef = useRef(0)
  const activeCustomerIdRef = useRef(customer.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
    }
  }, [])

  const loadOrders = useCallback(
    async (nextOffset: number) => {
      const seq = ++seqRef.current
      const requestCustomerId = activeCustomerIdRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await fetchStandardOrders({
          limit: PAGE_SIZE,
          offset: nextOffset,
        })
        if (
          !mountedRef.current ||
          seq !== seqRef.current ||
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

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    seqRef.current += 1
    setOrders([])
    setTotalCount(0)
    setOffset(0)
    setError(null)
    void loadOrders(0)
  }, [customer.id, loadOrders])

  const hasPrevious = offset > 0
  const hasNext = offset + orders.length < totalCount
  const showingFrom = totalCount === 0 ? 0 : offset + 1
  const showingTo = offset + orders.length

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E5E5E5] pb-6">
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C9A96E]">
            Storefront Orders
          </p>
          <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
            Standard Orders
          </h1>
          <p className="text-sm text-[#595959]">
            Ready-to-wear fine jewelry orders placed directly on the 365D4U storefront.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          onClick={() => void loadOrders(offset)}
          className="shrink-0"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loading && orders.length === 0 ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
          <p className="text-xs text-[#595959]">Loading standard orders…</p>
        </Card>
      ) : orders.length === 0 ? (
        <Card padding="lg" className="text-center space-y-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#C9A96E]">
            No Standard Orders Yet
          </p>
          <h2 className="font-serif-luxury text-2xl font-semibold text-[#0D0D0D]">
            Your storefront order history is empty
          </h2>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            Ready-to-wear purchases placed on the new 365D4U storefront will appear here automatically. Looking for a bespoke commission?
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <ButtonLink
              href="/account/custom-orders"
              variant="primary"
              size="sm"
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              View Custom Orders
            </ButtonLink>
            <ButtonLink href="/" variant="secondary" size="sm">
              Return to Studio Home
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5] bg-white overflow-hidden">
            {orders.map((order) => {
              const badge = formatStandardOrderStatus(order.status)
              return (
                <div
                  key={order.id}
                  className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#F7F7F7]/50 transition-colors"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-sm font-semibold text-[#0D0D0D] tabular-nums">
                        Order #{order.display_id}
                      </span>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </div>
                    <p className="text-xs text-[#595959] tabular-nums">
                      Placed {formatDateTime(order.created_at)}
                    </p>
                  </div>

                  <div className="sm:text-right shrink-0">
                    <p className="text-base font-semibold text-[#0D0D0D] tabular-nums">
                      {formatMajorDecimalCurrency(order.total, order.currency_code)}
                    </p>
                    <p className="text-[11px] uppercase tracking-[0.08em] text-[#737373]">
                      {(order.currency_code || 'USD').toUpperCase()}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>

          {totalCount > PAGE_SIZE ? (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-[#E5E5E5]">
              <p className="text-xs text-[#595959] tabular-nums">
                Showing {showingFrom}–{showingTo} of {totalCount} orders
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasPrevious || loading}
                  onClick={() => void loadOrders(Math.max(0, offset - PAGE_SIZE))}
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
      )}
    </div>
  )
}

export function AccountStandardOrdersClient() {
  return (
    <AccountShell activeTab="orders">
      {(ctx) => <StandardOrdersContent ctx={ctx} />}
    </AccountShell>
  )
}
