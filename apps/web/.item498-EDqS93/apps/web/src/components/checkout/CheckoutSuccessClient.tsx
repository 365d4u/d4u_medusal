'use client'

import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, PackageCheck, ShieldCheck } from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { trackConfirmedPurchases } from '@/lib/tracking'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { useCart } from '@/components/cart/CartProvider'
import { clearCheckoutDraft } from '@/lib/checkout-draft'
import {
  fetchCheckoutReceipt,
  type OrderReceiptCookiePayload,
} from '@/lib/cart-api'
import { formatDateTime, formatMajorDecimalCurrency } from '@/lib/format'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export function CheckoutSuccessClient() {
  const { cart, clearCartLocal } = useCart()
  const activeCartId = useRef(cart?.id)
  activeCartId.current = cart?.id
  const [receipt, setReceipt] = useState<OrderReceiptCookiePayload | null>(null)
  const [loading, setLoading] = useState(true)
  const clearedOrderIdRef = useRef<string | null>(null)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const res = await fetchCheckoutReceipt()
        if (active) {
          setReceipt(res.order)
          // Only clear the specific cart associated with this confirmed order receipt (P2-3);
          // manually visiting /checkout/success without a receipt or with an older receipt
          // must never wipe a different unpaid shopping bag's draft.
          if (res.order?.id && clearedOrderIdRef.current !== res.order.id) {
            clearedOrderIdRef.current = res.order.id
            if (res.order.cart_id) {
              if (res.order.cart_id === activeCartId.current) clearCartLocal()
              clearCheckoutDraft?.({ kind: 'cart', target: res.order.cart_id })
            }
          }
          trackConfirmedPurchases?.(res.order.tracking_purchases)
        }
      } catch {
        if (active) setReceipt(null)
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [clearCartLocal])

  if (loading) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-12 text-center space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
          <p className="m-0 text-sm font-semibold text-[#111111]">
            Loading your order confirmation…
          </p>
        </Card>
      </PageContainer>
    )
  }

  if (!receipt) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5 text-center" data-testid="checkout-success-fallback">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111111]">
            <PackageCheck className="h-6 w-6" strokeWidth={1.7} />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h1 className="m-0 font-serif-luxury text-2xl sm:text-3xl font-semibold text-[#111111]">
              Order Confirmation Expired
            </h1>
            <p className="m-0 text-sm text-[#595959] leading-relaxed">
              Temporary order receipts stay visible on this browser for 30
              minutes after checkout. You can view your full order details
              anytime in your 365D4U account or confirmation email.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3 pt-1">
            <ButtonLink href="/account/orders" variant="primary" size="md">
              View My Orders
            </ButtonLink>
            <ButtonLink href="/shop" variant="secondary" size="md">
              Continue Shopping
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  return (
    <PageContainer width="narrow">
      <Card padding="lg" className="my-10 space-y-6" data-testid="checkout-success-receipt">
        <div className="text-center space-y-3 border-b border-[#eeeeee] pb-6">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]">
            <CheckCircle2 className="h-7 w-7" strokeWidth={2} />
          </div>
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#15803d]">
            Order Confirmed
          </p>
          <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#111111]">
            Thank You for Your Order
          </h1>
          <p className="m-0 text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            Your payment has been verified and our workshop has received your
            order. A confirmation email with insured tracking updates is on its
            way.
          </p>
        </div>

        <dl className="m-0 grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl bg-[#f8f9fa] p-5 text-sm">
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Order Number
            </dt>
            <dd
              data-testid="receipt-display-id"
              className="m-0 mt-1 text-lg font-semibold text-[#111111] tabular-nums"
            >
              #{receipt.display_id}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Total Paid
            </dt>
            <dd
              data-testid="receipt-total"
              className="m-0 mt-1 text-lg font-semibold text-[#111111] tabular-nums"
            >
              {formatMajorDecimalCurrency(receipt.total, receipt.currency_code)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Status
            </dt>
            <dd className="m-0 mt-1">
              <Badge variant="success">
                {receipt.status
                  ? receipt.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
                  : 'Confirmed'}
              </Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Confirmed At
            </dt>
            <dd className="m-0 mt-1 font-medium text-[#111111]">
              {formatDateTime(receipt.completed_at)}
            </dd>
          </div>
        </dl>

        <div className="flex items-start gap-2.5 rounded-xl border border-[#e5e5e5] p-4 text-xs text-[#595959]">
          <ShieldCheck className="h-4 w-4 text-[#111111] shrink-0 mt-0.5" strokeWidth={1.8} />
          <p className="m-0 leading-relaxed">
            Every 365D4U piece is covered by our 1.5-year complimentary warranty
            and shipped with full insurance. Questions? Email{' '}
            <TrackedContactLink placement="checkout_help"
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#111111] underline"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </TrackedContactLink>
            .
          </p>
        </div>

        <div className="flex flex-wrap justify-center gap-3 pt-1">
          <ButtonLink href="/account/orders" variant="primary" size="md">
            View Order History
          </ButtonLink>
          <ButtonLink href="/shop" variant="secondary" size="md">
            Continue Shopping
          </ButtonLink>
        </div>
      </Card>
    </PageContainer>
  )
}
