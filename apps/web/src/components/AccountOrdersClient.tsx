'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  clearCustomerSessionIfMatches,
  describeStoreError,
  fetchCustomerOrders,
  getCustomerToken,
  SESSION_CHANGE_EVENT,
  StoreApiError,
  type PublicCustomOrder,
} from '@/lib/store-api'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import { CustomerSignInCard } from './CustomerSignInCard'

const STAGE_SHORT_NAMES = ['Sketch', '3D CAD', 'Production', 'Delivery'] as const
const PAGE_SIZE = 20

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

export function AccountOrdersClient() {
  const [token, setToken] = useState<string | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)

  const [orders, setOrders] = useState<PublicCustomOrder[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const activeTokenRef = useRef<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const resetPortalState = useCallback((notice: string | null) => {
    reqSeqRef.current += 1
    activeTokenRef.current = null
    setToken(null)
    setOrders([])
    setTotalCount(0)
    setOffset(0)
    setError(null)
    setLoading(false)
    setSessionNotice(notice)
  }, [])

  const loadOrders = useCallback(async (jwt: string, nextOffset: number) => {
    const seq = ++reqSeqRef.current
    activeTokenRef.current = jwt
    setLoading(true)
    setError(null)

    try {
      const res = await fetchCustomerOrders(jwt, {
        limit: PAGE_SIZE,
        offset: nextOffset,
      })
      if (
        !mountedRef.current ||
        reqSeqRef.current !== seq ||
        activeTokenRef.current !== jwt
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
        activeTokenRef.current !== jwt
      ) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        activeTokenRef.current = null
        clearCustomerSessionIfMatches(jwt)
        resetPortalState(
          'Your private client session expired. Please sign in again to continue.'
        )
      } else {
        setError(describeStoreError(err))
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === seq) {
        setLoading(false)
      }
    }
  }, [resetPortalState])

  const switchToSession = useCallback(
    (newToken: string) => {
      reqSeqRef.current += 1
      activeTokenRef.current = newToken
      setToken(newToken)
      setOrders([])
      setTotalCount(0)
      setOffset(0)
      setError(null)
      setSessionNotice(null)
      void loadOrders(newToken, 0)
    },
    [loadOrders]
  )

  useEffect(() => {
    const storedToken = getCustomerToken()
    activeTokenRef.current = storedToken
    setToken(storedToken)
    setAuthChecked(true)
    if (storedToken) {
      void loadOrders(storedToken, 0)
    }

    const handleSessionChange = () => {
      const current = getCustomerToken()
      if (current === activeTokenRef.current) {
        return
      }
      if (!current) {
        resetPortalState('You have signed out cleanly.')
      } else {
        switchToSession(current)
      }
    }
    window.addEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    return () => {
      window.removeEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    }
  }, [loadOrders, resetPortalState, switchToSession])

  const handleSignedIn = (newToken: string) => {
    if (activeTokenRef.current === newToken) {
      return
    }
    switchToSession(newToken)
  }

  const hasPrevious = offset > 0
  const hasNext = offset + orders.length < totalCount
  const showingFrom = totalCount === 0 ? 0 : offset + 1
  const showingTo = offset + orders.length

  return (
    <PageContainer>
      {!authChecked ? (
        <Card padding="lg" className="text-center">
          <p className="text-sm text-[#595959]">Loading client portal…</p>
        </Card>
      ) : !token ? (
        <CustomerSignInCard
          onSignedIn={handleSignedIn}
          notice={sessionNotice}
        />
      ) : (
        <div className="space-y-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E5E5E5] pb-6">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
                365D4U Client Portal
              </p>
              <h1 className="mt-2 text-3xl sm:text-4xl font-bold text-[#0B0B0B]">
                My Custom Jewelry Orders
              </h1>
              <p className="mt-2 text-sm text-[#595959]">
                Follow each custom piece from complimentary concept sketches through insured physical delivery.
              </p>
            </div>
            <Button
              variant="secondary"
              size="md"
              loading={loading}
              onClick={() => void loadOrders(token, offset)}
              className="shrink-0"
            >
              {loading ? 'Refreshing…' : 'Refresh Orders'}
            </Button>
          </div>

          {error ? <Alert variant="danger">{error}</Alert> : null}

          {loading && orders.length === 0 ? (
            <Card padding="lg" className="text-center space-y-3">
              <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
              <p className="text-sm text-[#595959]">
                Retrieving your custom jewelry commissions…
              </p>
            </Card>
          ) : orders.length === 0 ? (
            <Card padding="lg" className="text-center space-y-4">
              <h2 className="text-2xl font-bold text-[#0B0B0B]">
                No Custom Commissions Yet
              </h2>
              <p className="text-sm text-[#595959] max-w-md mx-auto">
                When your 365D4U advisor prepares a custom jewelry piece for your account, it will appear here with live milestones and design previews.
              </p>
              <ButtonLink href="/" variant="secondary">
                Return to Studio Home
              </ButtonLink>
            </Card>
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {orders.map((order) => {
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
                      className="rounded-xl border border-[#E5E5E5] bg-white p-6 flex flex-col justify-between gap-5 hover:border-[#0B0B0B] transition-colors group"
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold tracking-wider uppercase text-[#595959] tabular-nums">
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
                          <h2 className="text-lg sm:text-xl font-bold text-[#0B0B0B] group-hover:underline underline-offset-4">
                            {order.title}
                          </h2>
                          <p className="mt-1 text-xs text-[#737373]">
                            Physical Fine Jewelry · Ref SKU {order.sku}
                          </p>
                        </div>

                        {/* 4-Stage Compact Stepper */}
                        <div className="grid grid-cols-4 gap-1.5 pt-1">
                          {STAGE_SHORT_NAMES.map((stageName, idx) => {
                            const stageNo = idx + 1
                            const reached =
                              order.status === 'shipped' ||
                              order.status === 'completed' ||
                              (order.stage_started &&
                                stageNo <= order.current_stage)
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
                                      ? 'text-[#0B0B0B] font-semibold'
                                      : 'text-[#737373]'
                                  }`}
                                >
                                  {stageNo}. {stageName}
                                </p>
                              </div>
                            )
                          })}
                        </div>
                        {(order.status === 'shipped' || order.status === 'completed') &&
                        (order.shipping_carrier || order.tracking_number) ? (
                          <div className="rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                            <span className="text-[#595959] truncate">
                              {order.shipping_carrier || 'Insured Courier'}
                            </span>
                            {order.tracking_number ? (
                              <span className="font-mono font-medium text-[#0B0B0B] truncate">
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
                            <strong className="text-[#0B0B0B]">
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
                        <div className="h-2 w-full rounded-full bg-[#F6F6F6] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#0B0B0B] transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs pt-1">
                          <span className="text-[#737373] tabular-nums">
                            {progressPct}% funded
                          </span>
                          <span className="font-semibold text-[#0B0B0B]">
                            {order.status === 'shipped'
                              ? 'Track Shipment →'
                              : order.status === 'completed' || order.status === 'cancelled'
                                ? 'View Order Details →'
                                : 'View Timeline & Pay →'}
                          </span>
                        </div>
                      </div>
                    </Link>
                  )
                })}
              </div>

              {/* Pagination Controls */}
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
                        void loadOrders(token, Math.max(0, offset - PAGE_SIZE))
                      }
                    >
                      ← Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!hasNext || loading}
                      onClick={() => void loadOrders(token, offset + PAGE_SIZE)}
                    >
                      Next →
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          <ComplianceAssurance />
        </div>
      )}
    </PageContainer>
  )
}
