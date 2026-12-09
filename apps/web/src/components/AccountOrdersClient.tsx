'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { formatMoney } from '@/lib/format'
import {
  clearCustomerSession,
  describeStoreError,
  fetchCustomerOrders,
  getCustomerEmail,
  getCustomerToken,
  StoreApiError,
  type PublicCustomOrder,
} from '@/lib/store-api'
import { BrandHeader } from './BrandHeader'
import { ComplianceAssurance } from './ComplianceAssurance'
import { CustomerSignInCard } from './CustomerSignInCard'

const STAGE_SHORT_NAMES = ['Sketch', '3D CAD', 'Production', 'Delivery'] as const

function statusBadge(order: PublicCustomOrder): {
  label: string
  className: string
} {
  if (order.status === 'completed') {
    return {
      label: 'Delivered & Completed',
      className: 'bg-[#ECF6F2] text-[#1F6F54] border border-[#1F6F54]/20',
    }
  }
  if (order.status === 'cancelled') {
    return {
      label: 'Cancelled',
      className: 'bg-[#F5F1EA] text-[#8C8377] border border-[#E8E2D8]',
    }
  }
  if (order.status === 'draft') {
    return {
      label: 'Awaiting Initial Deposit',
      className: 'bg-[#FEF6EB] text-[#9A5B13] border border-[#C4A265]/40',
    }
  }
  if (!order.stage_started) {
    return {
      label: 'Deposit Received · Onboarding',
      className: 'bg-[#F7F1E4] text-[#A88443] border border-[#C4A265]/40',
    }
  }
  const labels = [
    'Stage 1 · Concept Sketch',
    'Stage 2 · 3D CAD Design',
    'Stage 3 · In Production',
    'Stage 4 · Ready for Insured Delivery',
  ]
  return {
    label: labels[order.current_stage - 1] ?? 'In Studio',
    className: 'bg-[#ECF6F2] text-[#1F6F54] border border-[#1F6F54]/20',
  }
}

export function AccountOrdersClient() {
  const [token, setToken] = useState<string | null>(null)
  const [email, setEmail] = useState<string | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)

  const [orders, setOrders] = useState<PublicCustomOrder[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadOrders = useCallback(async (jwt: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchCustomerOrders(jwt, { limit: 50, offset: 0 })
      setOrders(res.orders)
    } catch (err) {
      if (err instanceof StoreApiError && err.status === 401) {
        clearCustomerSession()
        setToken(null)
        setEmail(null)
        setSessionNotice(
          'Your private client session expired. Please sign in again to continue.'
        )
      } else {
        setError(describeStoreError(err))
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const storedToken = getCustomerToken()
    const storedEmail = getCustomerEmail()
    setToken(storedToken)
    setEmail(storedEmail)
    setAuthChecked(true)
    if (storedToken) {
      void loadOrders(storedToken)
    }
  }, [loadOrders])

  const handleSignOut = () => {
    clearCustomerSession()
    setToken(null)
    setEmail(null)
    setOrders([])
    setSessionNotice('You have signed out cleanly.')
  }

  const handleSignedIn = (newToken: string, newEmail: string) => {
    setToken(newToken)
    setEmail(newEmail)
    setSessionNotice(null)
    void loadOrders(newToken)
  }

  return (
    <>
      <BrandHeader
        active="orders"
        customerEmail={email}
        onSignOut={token ? handleSignOut : undefined}
      />

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        {!authChecked ? (
          <div className="maison-card p-10 text-center">
            <p className="text-sm text-[#8C8377]">Loading studio portal…</p>
          </div>
        ) : !token ? (
          <CustomerSignInCard
            onSignedIn={handleSignedIn}
            notice={sessionNotice}
          />
        ) : (
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E8E2D8] pb-6">
              <div>
                <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
                  Private Client Salon
                </p>
                <h1 className="mt-2 font-editorial text-3xl sm:text-4xl text-[#171513]">
                  My Custom Jewelry Orders
                </h1>
                <p className="mt-2 text-sm text-[#5D564E]">
                  Follow each handcrafted piece from complimentary concept sketches through insured physical delivery.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadOrders(token)}
                disabled={loading}
                className="maison-btn-secondary shrink-0"
              >
                {loading ? 'Refreshing…' : 'Refresh Orders'}
              </button>
            </div>

            {error ? (
              <div
                role="alert"
                className="rounded-xl border border-[#9E2A2B]/25 bg-[#FDF2F2] p-4 text-sm text-[#9E2A2B]"
              >
                {error}
              </div>
            ) : null}

            {loading && orders.length === 0 ? (
              <div className="maison-card p-10 text-center space-y-3">
                <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E8E2D8] border-t-[#A88443] animate-spin" />
                <p className="text-sm text-[#5D564E]">
                  Retrieving your custom jewelry commissions…
                </p>
              </div>
            ) : orders.length === 0 ? (
              <div className="maison-card p-10 text-center space-y-4">
                <h2 className="font-editorial text-2xl text-[#171513]">
                  No Bespoke Commissions Yet
                </h2>
                <p className="text-sm text-[#5D564E] max-w-md mx-auto">
                  When your private jewelry advisor prepares a custom piece for your account, it will appear here with live milestones and design previews.
                </p>
                <Link href="/" className="maison-btn-secondary">
                  Return to Studio Home
                </Link>
              </div>
            ) : (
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
                      className="maison-card p-6 flex flex-col justify-between gap-5 hover:border-[#C4A265] transition-all group"
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-medium tracking-wider uppercase text-[#8C8377] tabular-nums">
                              {order.order_no}
                            </span>
                            {order.bundle_group_no ? (
                              <span className="inline-flex items-center rounded-full bg-[#F7F1E4] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#A88443]">
                                Suite {order.bundle_group_no}
                              </span>
                            ) : null}
                          </div>
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>

                        <div>
                          <h2 className="font-editorial text-xl text-[#171513] group-hover:text-[#A88443] transition-colors">
                            {order.title}
                          </h2>
                          <p className="mt-1 text-xs text-[#8C8377]">
                            Physical Fine Jewelry · Ref SKU {order.sku}
                          </p>
                        </div>

                        {/* 4-Stage Compact Visual Stepper */}
                        <div className="grid grid-cols-4 gap-1.5 pt-1">
                          {STAGE_SHORT_NAMES.map((stageName, idx) => {
                            const stageNo = idx + 1
                            const reached =
                              order.status === 'completed' ||
                              (order.stage_started &&
                                stageNo <= order.current_stage)
                            return (
                              <div key={stageName} className="space-y-1">
                                <div
                                  className={`h-1.5 rounded-full ${
                                    reached ? 'bg-[#1F6F54]' : 'bg-[#E8E2D8]'
                                  }`}
                                />
                                <p
                                  className={`text-[10px] truncate ${
                                    reached
                                      ? 'text-[#171513] font-medium'
                                      : 'text-[#8C8377]'
                                  }`}
                                >
                                  {stageNo}. {stageName}
                                </p>
                              </div>
                            )
                          })}
                        </div>
                      </div>

                      <div className="space-y-2.5 pt-4 border-t border-[#E8E2D8]">
                        <div className="flex items-baseline justify-between text-sm">
                          <span className="text-[#5D564E]">
                            Paid{' '}
                            <strong className="text-[#171513] tabular-nums">
                              {formatMoney(netPaid, order.currency_code)}
                            </strong>
                          </span>
                          <span className="text-xs text-[#8C8377] tabular-nums">
                            of {formatMoney(grandTotal, order.currency_code)}
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-[#F5F1EA] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#A88443] transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs pt-1">
                          <span className="text-[#8C8377] tabular-nums">
                            {progressPct}% funded
                          </span>
                          <span className="font-medium text-[#171513] group-hover:text-[#A88443]">
                            View Timeline &amp; Pay →
                          </span>
                        </div>
                      </div>
                    </Link>
                  )
                })}
              </div>
            )}

            <ComplianceAssurance />
          </div>
        )}
      </main>
    </>
  )
}
