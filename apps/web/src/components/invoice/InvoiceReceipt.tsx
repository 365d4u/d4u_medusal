'use client'

import type { ReactNode } from 'react'
import { CheckCircle2, Clock, ShieldCheck } from 'lucide-react'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { Badge } from '@/components/ui/Badge'
import { ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { toSafeHttpUrl } from '@/lib/format'
import { installmentMethod } from '@/lib/installments'
import {
  formatInvoiceLineTotal,
  formatInvoiceMajorMoney,
  type InvoiceAddress,
  type PublicInvoiceView,
} from '@/lib/invoice-api'

const paidDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'Asia/Shanghai',
})
const paidClock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Shanghai',
})

function receiptTime(value: number) {
  return (
    <time dateTime={new Date(value).toISOString()}>
      {paidDate.format(value)} {paidClock.format(value)} (UTC+8)
    </time>
  )
}

const countries = new Intl.DisplayNames(['en-US'], { type: 'region' })

const paymentLabels = new Map([
  ['pp_paypal_paypal', 'PayPal'],
  ['paypal', 'PayPal'],
  ['pp_oceanpayment_oceanpayment', 'Debit or Credit Card Payment'],
  ['ocean_card', 'Debit or Credit Card Payment'],
  ['pp_oceanpayment-applepay_oceanpayment', 'Apple Pay'],
  ['applepay_hosted', 'Apple Pay'],
  ['klarna', 'Klarna'],
  ['afterpay', 'Afterpay'],
])

function resolveInvoicePaymentLabel(providerId?: string | null): string | null {
  if (!providerId) return null
  return paymentLabels.get(providerId) ?? installmentMethod(providerId) ?? null
}

function BillingAddress({ address }: { address?: InvoiceAddress | null }) {
  if (!address?.address_1) return null
  const country = address.country_code?.toUpperCase() ?? ''
  const fullName = [address.first_name, address.last_name].filter(Boolean).join(' ')
  const lines = [
    address.company,
    address.address_1,
    address.address_2,
    [address.city, address.province, address.postal_code].filter(Boolean).join(', '),
    /^[A-Z]{2}$/.test(country) ? countries.of(country) : country,
    address.phone,
  ].filter(Boolean)

  return (
    <section aria-labelledby="invoice-billing-address-title" className="space-y-2.5">
      <h2
        id="invoice-billing-address-title"
        className="m-0 text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]"
      >
        Billing Address
      </h2>
      <address className="not-italic rounded-xl border border-[#E5E2DC] bg-white p-4 text-sm space-y-0.5 leading-relaxed break-words [overflow-wrap:anywhere]">
        {fullName ? (
          <div className="font-semibold text-[#0B0B0B]">{fullName}</div>
        ) : null}
        {lines.map((line, index) => (
          <div key={index} className="text-[#595959]">
            {line}
          </div>
        ))}
      </address>
    </section>
  )
}

export interface InvoiceReceiptProps {
  invoice: PublicInvoiceView
  variant?: 'return' | 'reopen'
}

export function InvoiceReceipt({
  invoice,
  variant = 'return',
}: InvoiceReceiptProps) {
  const payment = invoice.receipt_payment
  const paidAt = Date.parse(payment?.paid_at ?? '')
  const heldAt = Date.parse(payment?.held_at ?? '')
  const method = resolveInvoicePaymentLabel(payment?.provider_id)
  const total = formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)

  const subtitle =
    variant === 'reopen'
      ? 'Your payment was successful and this payment link has already been paid in full.'
      : 'Thank you for your order. Your payment has been verified and our workshop has received your order.'

  const hasHeldAt = Number.isFinite(heldAt) && Number.isFinite(paidAt) && heldAt < paidAt
  const hasPaidAt = Number.isFinite(paidAt)
  const hasMetaRows = Boolean(hasHeldAt || hasPaidAt || invoice.email)

  return (
    <div
      className="mx-auto max-w-2xl min-w-0"
      data-testid="invoice-paid-receipt"
      data-receipt-layout="invoice-confirmed"
      data-receipt-variant={variant}
    >
      <Card
        padding="lg"
        className="my-4 sm:my-8 rounded-2xl border-[#E5E2DC] space-y-6 min-w-0 overflow-hidden"
      >
        <div className="text-center space-y-3 border-b border-[#E5E2DC] pb-6">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]">
            <CheckCircle2 className="h-7 w-7" strokeWidth={2} aria-hidden="true" />
          </div>
          <div className="flex justify-center">
            <Badge variant="success" className="uppercase tracking-[0.14em]">
              Order Confirmed
            </Badge>
          </div>
          <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
            Payment Confirmed
          </h1>
          <p className="m-0 text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {subtitle}
          </p>
        </div>

        <section
          aria-label="Order summary"
          className="rounded-xl bg-[#F7F6F3] p-5 text-sm"
        >
          <dl className="m-0 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                Order Number
              </dt>
              <dd
                data-testid="receipt-display-id"
                className="m-0 mt-1 text-lg font-semibold text-[#0B0B0B] tabular-nums"
              >
                #{invoice.display_id}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                Total Paid
              </dt>
              <dd
                data-testid="invoice-receipt-total"
                className="m-0 mt-1 text-lg font-semibold text-[#0B0B0B] tabular-nums"
              >
                {total}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                Status
              </dt>
              <dd className="m-0 mt-1">
                <Badge variant="success">Paid</Badge>
              </dd>
            </div>
            {method ? (
              <div>
                <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                  Payment Method
                </dt>
                <dd className="m-0 mt-1 font-semibold text-[#0B0B0B]">
                  {method}
                </dd>
              </div>
            ) : null}
          </dl>

          {hasMetaRows ? (
            <dl className="m-0 mt-4 pt-4 border-t border-[#E5E2DC] space-y-2 text-sm">
              {hasHeldAt ? (
                <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4">
                  <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373] shrink-0">
                    On Hold
                  </dt>
                  <dd className="m-0 font-medium text-[#595959] sm:text-right tabular-nums">
                    {receiptTime(heldAt)}
                  </dd>
                </div>
              ) : null}
              {hasPaidAt ? (
                <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4">
                  <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373] shrink-0">
                    {payment?.time_basis === 'receipt_received_at'
                      ? 'Payment Successful'
                      : 'Payment Date'}
                  </dt>
                  <dd className="m-0 font-medium text-[#0B0B0B] sm:text-right tabular-nums">
                    {payment?.time_basis === 'receipt_received_at' ? (
                      receiptTime(paidAt)
                    ) : (
                      <time dateTime={new Date(paidAt).toISOString()}>
                        {paidDate.format(paidAt)}
                      </time>
                    )}
                  </dd>
                </div>
              ) : null}
              {invoice.email ? (
                <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-4">
                  <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373] shrink-0">
                    Email
                  </dt>
                  <dd
                    data-testid="receipt-email"
                    className="m-0 font-medium text-[#0B0B0B] sm:text-right break-words [overflow-wrap:anywhere]"
                  >
                    {invoice.email}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </section>

        <section aria-labelledby="invoice-receipt-details" className="space-y-3">
          <h2
            id="invoice-receipt-details"
            className="m-0 text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]"
          >
            Order Details
          </h2>
          <div className="rounded-xl border border-[#E5E2DC] overflow-hidden">
            {invoice.items.length > 0 ? (
              <ul className="m-0 p-0 list-none divide-y divide-[#E5E2DC]">
                {invoice.items.map((item, index) => {
                  const thumb = toSafeHttpUrl(item.thumbnail)
                  return (
                    <li
                      key={index}
                      className="p-4 flex items-start justify-between gap-4 bg-white"
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        {thumb ? (
                          <img
                            loading="lazy"
                            decoding="async"
                            src={thumb}
                            alt=""
                            width={48}
                            height={48}
                            referrerPolicy="no-referrer"
                            className="size-12 shrink-0 rounded-lg border border-[#E5E2DC] object-cover"
                          />
                        ) : null}
                        <div className="min-w-0 space-y-1">
                          <p className="m-0 text-sm font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                            {item.title}
                          </p>
                          <p className="m-0 text-xs text-[#595959] tabular-nums">
                            Qty {item.quantity}
                            {item.quantity > 1
                              ? ` · ${formatInvoiceMajorMoney(item.unit_price, invoice.currency_code)} each`
                              : ''}
                          </p>
                        </div>
                      </div>
                      <p className="m-0 text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                        {formatInvoiceLineTotal(
                          item.unit_price,
                          item.quantity,
                          invoice.currency_code
                        )}
                      </p>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="m-0 p-4 text-sm text-[#595959] bg-white">
                This order has been paid in full and recorded.
              </p>
            )}
            <div className="border-t border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 space-y-2 text-sm">
              <div className="flex items-center justify-between text-[#595959]">
                <span>Subtotal</span>
                <span className="font-medium text-[#0B0B0B] tabular-nums">
                  {total}
                </span>
              </div>
              <div className="border-t border-[#E5E2DC] pt-2.5 flex items-baseline justify-between gap-2">
                <span className="font-semibold text-[#0B0B0B]">Total Paid</span>
                <span className="text-base font-bold text-[#0B0B0B] tabular-nums">
                  {total}
                </span>
              </div>
            </div>
          </div>
        </section>

        {invoice.customer_note ? (
          <section aria-labelledby="invoice-customer-note-title" className="space-y-2.5">
            <h2
              id="invoice-customer-note-title"
              className="m-0 text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]"
            >
              Order Note
            </h2>
            <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 text-sm text-[#595959] whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
              {invoice.customer_note}
            </div>
          </section>
        ) : null}

        <BillingAddress address={invoice.billing_address} />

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
              className="font-medium text-[#0B0B0B] underline underline-offset-2"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </TrackedContactLink>
            .
          </p>
        </div>

        <div className="flex flex-col sm:flex-row justify-center gap-3 pt-1">
          <ButtonLink
            href="/contact"
            variant="primary"
            size="md"
            className="w-full sm:w-auto"
          >
            Message Us
          </ButtonLink>
          <ButtonLink
            href="/"
            variant="secondary"
            size="md"
            className="w-full sm:w-auto"
          >
            Continue Shopping
          </ButtonLink>
        </div>
      </Card>
    </div>
  )
}

export function InvoiceAlreadyPaid({
  number,
  receiptPath,
}: {
  number: number
  receiptPath: string
}) {
  return (
    <div className="mx-auto max-w-2xl min-w-0" data-testid="invoice-already-paid">
      <Card
        padding="lg"
        className="my-4 sm:my-8 rounded-2xl border-[#E5E2DC] space-y-6 text-center min-w-0 overflow-hidden"
      >
        <div className="space-y-3">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]">
            <CheckCircle2 className="h-7 w-7" strokeWidth={2} aria-hidden="true" />
          </div>
          <div className="flex justify-center">
            <Badge variant="success" className="uppercase tracking-[0.14em]">
              Order Confirmed
            </Badge>
          </div>
          <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
            Order #{number} Paid
          </h1>
          <p className="m-0 text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            Your payment was successful and this payment link has already been paid in full.
            No further payment is needed.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row justify-center gap-3 pt-1">
          <ButtonLink
            href={receiptPath}
            variant="primary"
            size="md"
            className="w-full sm:w-auto"
          >
            View Receipt
          </ButtonLink>
          <ButtonLink
            href="/contact"
            variant="secondary"
            size="md"
            className="w-full sm:w-auto"
          >
            Message Us
          </ButtonLink>
        </div>
      </Card>
    </div>
  )
}

export function InvoiceOnHold({
  invoice,
  refreshFailed,
  action,
}: {
  invoice: PublicInvoiceView
  refreshFailed: boolean
  action: ReactNode
}) {
  const approved = invoice.status === 'approved'
  const method = installmentMethod(invoice.payment_choice.provider_id)
  const message =
    invoice.payment_reason === 'echeck'
      ? 'Your PayPal eCheck is still clearing.'
      : method
        ? `We are waiting for ${method} to confirm your payment.`
        : 'We are waiting for confirmation of your payment.'
  return (
    <div className="mx-auto max-w-2xl min-w-0">
      <Card
        padding="lg"
        className="my-4 sm:my-8 rounded-2xl border-[#E5E2DC] space-y-5 min-w-0 overflow-hidden"
        data-testid="invoice-payment-status"
        data-approved={approved || undefined}
        aria-labelledby="invoice-payment-status-title"
      >
        <div className="flex items-start gap-4">
          <div
            className={
              approved
                ? 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]'
                : 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#FFFBEB] text-[#B45309]'
            }
            aria-hidden="true"
          >
            {approved ? (
              <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
            ) : (
              <Clock className="h-5 w-5" strokeWidth={2} />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <h1
              id="invoice-payment-status-title"
              className="m-0 text-xl sm:text-2xl font-semibold text-[#0B0B0B]"
            >
              Order #{invoice.display_id}
            </h1>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="m-0 text-base font-semibold text-[#0B0B0B]">
                {approved ? 'Payment Approved' : 'On Hold'}
              </h2>
              <span className="text-sm font-semibold text-[#595959] tabular-nums">
                {formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)}
              </span>
            </div>
            {approved ? (
              <div className="space-y-1 text-sm text-[#595959] leading-relaxed">
                <p className="m-0">
                  {method ?? 'Your payment provider'} has approved your payment.{' '}
                  <strong className="text-[#0B0B0B]">No further payment is needed.</strong>
                </p>
                <p className="m-0">
                  Your receipt will be available here once the payment is complete.
                </p>
              </div>
            ) : (
              <div className="space-y-1 text-sm text-[#595959] leading-relaxed">
                <p className="m-0">
                  {message}{' '}
                  <strong className="text-[#0B0B0B]">Please do not pay again.</strong>
                </p>
                <p className="m-0">
                  This page will update automatically. You can retry if the payment fails or is canceled.
                </p>
              </div>
            )}
            <p className="m-0 text-sm text-[#595959]">
              If you need any assistance, please feel free to{' '}
              <a
                href="/contact"
                className="font-semibold text-[#0B0B0B] underline underline-offset-2"
              >
                Message Us
              </a>
              .
            </p>
            {refreshFailed ? (
              <p role="status" className="m-0 text-xs font-medium text-[#B45309]">
                We couldn&apos;t refresh the payment status. We&apos;ll keep checking.
              </p>
            ) : null}
          </div>
        </div>
        {action ? <div>{action}</div> : null}
      </Card>
    </div>
  )
}
