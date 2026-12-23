'use client'

import { CheckCircle2, ShieldCheck } from 'lucide-react'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { formatDateTime } from '@/lib/format'
import {
  formatPaymentMethodLabel,
  formatSelfServeDisplayOrderNo,
  isFlowMilestoneItem,
  isShippingFeeBillItem,
  type PaymentCardReceipt,
} from '@/lib/store-api'

export interface SelfServeOrderConfirmedCardProps {
  receipt: PaymentCardReceipt
  variant: 'return' | 'reopen'
  testId: string
  totalTestId: string
  fallbackAmountCents?: number | null
  fallbackCurrencyCode?: string
  fallbackPaidAt?: string | null
  fallbackMaskedEmail?: string | null
}

export function SelfServeOrderConfirmedCard({
  receipt,
  variant,
  testId,
  totalTestId,
  fallbackAmountCents,
  fallbackCurrencyCode,
  fallbackPaidAt,
  fallbackMaskedEmail,
}: SelfServeOrderConfirmedCardProps) {
  const rawItem = receipt.items[0]
  const customItem =
    rawItem && !isShippingFeeBillItem(rawItem) && !isFlowMilestoneItem(rawItem)
      ? rawItem
      : null
  const displayOrderNo = formatSelfServeDisplayOrderNo(customItem?.order_no)
  const rawTitle = customItem?.title?.trim() || ''
  const pieceTitle =
    rawTitle && rawTitle !== displayOrderNo && rawTitle !== '—'
      ? rawTitle
      : null
  const amountCents =
    typeof receipt.amount_cents === 'number'
      ? receipt.amount_cents
      : fallbackAmountCents
  const currencyCode = receipt.currency_code || fallbackCurrencyCode || 'usd'
  const paidAt = receipt.paid_at || fallbackPaidAt || null
  const paymentMethodLabel = receipt.payment_method?.trim()
    ? formatPaymentMethodLabel(receipt.payment_method)
    : null
  const receiptEmail = [receipt.masked_customer_email, fallbackMaskedEmail]
    .map((value) => value?.trim())
    .find((value) => value && /^[^@\s]\*{3}@[^@\s]+$/.test(value))

  const subtitle =
    variant === 'reopen'
      ? 'Your deposit has been verified and our workshop has received your custom order. This payment link has already been paid in full.'
      : 'Your deposit has been verified and our workshop has received your custom order. A confirmation email with next steps is on its way.'

  const hasDetailRows = Boolean(pieceTitle || paymentMethodLabel || receiptEmail)

  return (
    <Card
      padding="lg"
      className="my-6 sm:my-10 rounded-2xl border-[#E5E2DC] space-y-6 min-w-0 overflow-hidden"
      data-testid={testId}
      data-receipt-layout="self-serve-confirmed"
    >
      <div className="text-center space-y-3 border-b border-[#E5E2DC] pb-6">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]">
          <CheckCircle2 className="h-7 w-7" strokeWidth={2} aria-hidden="true" />
        </div>
        <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#15803d]">
          Order Confirmed
        </p>
        <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
          Thank You for Your Order
        </h1>
        <p className="m-0 text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
          {subtitle}
        </p>
      </div>

      <div className="rounded-xl bg-[#F7F6F3] p-5 text-sm">
        <dl className="m-0 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Order Number
            </dt>
            <dd
              data-testid="receipt-display-id"
              className="m-0 mt-1 text-lg font-semibold text-[#0B0B0B] tabular-nums"
            >
              {displayOrderNo}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Deposit Paid
            </dt>
            <dd
              data-testid={totalTestId}
              className="m-0 mt-1 text-lg font-semibold text-[#0B0B0B] tabular-nums"
            >
              <MoneyText cents={amountCents} currencyCode={currencyCode} />
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Status
            </dt>
            <dd className="m-0 mt-1">
              <Badge variant="success">Deposit Paid</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
              Confirmed At
            </dt>
            <dd className="m-0 mt-1 font-medium text-[#0B0B0B] tabular-nums">
              {formatDateTime(paidAt)}
            </dd>
          </div>
        </dl>

        {hasDetailRows ? (
          <dl className="m-0 mt-4 pt-4 border-t border-[#E5E2DC] space-y-2 text-sm">
            {pieceTitle ? (
              <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4">
                <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373] shrink-0">
                  Piece
                </dt>
                <dd className="m-0 font-medium text-[#0B0B0B] sm:text-right break-words [overflow-wrap:anywhere]">
                  {pieceTitle}
                </dd>
              </div>
            ) : null}
            {paymentMethodLabel ? (
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373] shrink-0">
                  Payment Method
                </dt>
                <dd className="m-0 font-medium text-[#0B0B0B] text-right">
                  {paymentMethodLabel}
                </dd>
              </div>
            ) : null}
            {receiptEmail ? (
              <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4">
                <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373] shrink-0">
                  Receipt Sent To
                </dt>
                <dd
                  data-testid="receipt-email"
                  className="m-0 text-[13px] font-medium text-[#0B0B0B] sm:text-right break-words [overflow-wrap:anywhere]"
                >
                  {receiptEmail}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-[#E5E2DC] p-4 text-xs text-[#595959]">
        <ShieldCheck
          className="h-4 w-4 text-[#0B0B0B] shrink-0 mt-0.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <p className="m-0 leading-relaxed">
          Every 365D4U piece is covered by our 1.5-year complimentary warranty
          and shipped with full insurance. Questions? Email{' '}
          <TrackedContactLink
            placement="checkout_help"
            href={SITE_CONTACT_CONFIG.email.href}
            className="font-medium text-[#0B0B0B] underline"
          >
            {SITE_CONTACT_CONFIG.email.displayValue}
          </TrackedContactLink>
          .
        </p>
      </div>

      <p className="m-0 text-center text-sm text-[#595959]">
        Sign in with the same email and a 6-digit code to see your design previews and track your order.
      </p>
      <div className="flex flex-wrap justify-center gap-3 pt-1">
        <ButtonLink href="/account/products" prefetch={false} variant="primary" size="md">
          Track My Custom Order
        </ButtonLink>
        <ButtonLink href="/" variant="secondary" size="md" prefetch={false}>
          Continue Shopping
        </ButtonLink>
      </div>
    </Card>
  )
}
