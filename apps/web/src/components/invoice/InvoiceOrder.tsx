'use client'

import {
  formatInvoiceLineTotal,
  formatInvoiceMajorMoney,
  type InvoiceAddressErrors,
  type InvoiceAddressFormState,
  type PublicInvoiceView,
} from '@/lib/invoice-api'
import { toSafeHttpUrl } from '@/lib/format'
import { checkoutUI } from '../checkout/CheckoutLayout'
import { CheckoutTrustPillars } from '../checkout/unified/CheckoutTrustPillars'
import { PaymentAddressFields } from '../checkout/PaymentContactAddressForm'

export function InvoiceOrder({ invoice }: { invoice: PublicInvoiceView }) {
  return (
    <aside className={checkoutUI.summaryAside}>
      <div className={`${checkoutUI.summary} order-1 lg:order-none`}>
        <h2 className={checkoutUI.summaryTitle}>Order summary</h2>
        <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee] max-h-[300px] overflow-y-auto">
          {invoice.items.map((item, index) => {
            const thumb = toSafeHttpUrl(item.thumbnail)
            return (
              <li key={index} className="flex gap-3 py-3 first:pt-0 last:pb-0">
                {thumb && <img loading="lazy" decoding="async" src={thumb} alt="" width={48} height={48} referrerPolicy="no-referrer"
                  className="size-12 shrink-0 rounded-[6px] border border-[#ebebeb] object-cover"
                  onError={event => { event.currentTarget.hidden = true }} />}
                <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                  <p className="m-0 text-sm lg:text-base font-semibold text-[#111111]">{item.title}</p>
                  <p className="m-0 text-xs sm:text-sm text-[#595959]">Qty {item.quantity}</p>
                </div>
                <span className="text-sm lg:text-base font-semibold text-[#111111] tabular-nums shrink-0">
                  {formatInvoiceLineTotal(item.unit_price, item.quantity, invoice.currency_code)}
                </span>
              </li>
            )
          })}
        </ul>
        {invoice.customer_note && <p className="whitespace-pre-line text-sm text-[#595959] [overflow-wrap:anywhere]">{invoice.customer_note}</p>}
        <dl className="m-0 space-y-2 text-sm lg:text-base border-t border-[#e5e5e5] pt-4">
          <div className="flex items-center justify-between text-[#595959]">
            <dt>Subtotal</dt>
            <dd className="m-0 font-medium text-[#111111] tabular-nums">
              {formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)}
            </dd>
          </div>
          <div className="border-t border-[#e5e5e5] pt-3 flex items-baseline justify-between gap-2">
            <dt className="text-base font-bold text-[#0B0B0B]">Total</dt>
            <dd className={checkoutUI.total} data-testid="invoice-total-due">
              {formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)}
            </dd>
          </div>
        </dl>
      </div>
      <CheckoutTrustPillars className="order-3 lg:order-none" />
    </aside>
  )
}

export function InvoiceAddressFields({
  kind,
  address,
  errors,
  email,
  emailError,
  onEmail,
  onEmailBlur,
  onChange,
  onBlur,
}: {
  kind: 'shipping' | 'billing'
  address: InvoiceAddressFormState
  errors: InvoiceAddressErrors
  email?: string
  emailError?: string | null
  onEmail?: (value: string) => void
  onEmailBlur?: (value: string) => void
  onChange: (key: keyof InvoiceAddressFormState, value: string) => void
  onBlur?: (key: keyof InvoiceAddressFormState, value: string) => void
}) {
  return (
    <PaymentAddressFields
      idPrefix="invoice"
      kind={kind}
      address={address}
      errors={errors}
      email={email}
      emailError={emailError}
      onEmail={onEmail}
      onEmailBlur={onEmailBlur}
      onChange={onChange}
      onBlur={onBlur}
      postalRequiredMode="us_ca"
      emailMaxLength={254}
    />
  )
}
