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
import { PaymentAddressFields } from '../checkout/PaymentContactAddressForm'

export function InvoiceOrder({ invoice }: { invoice: PublicInvoiceView }) {
  return (
    <aside className="min-w-0 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)]">
      <div className={checkoutUI.summary}>
        <h2 className={checkoutUI.summaryTitle}>Order summary</h2>
        <ul className="divide-y divide-[#eee] max-h-[300px] overflow-y-auto">
          {invoice.items.map((item, index) => {
            const thumb = toSafeHttpUrl(item.thumbnail)
            return (
              <li key={index} className="flex gap-3 py-3 first:pt-0 last:pb-0">
                {thumb && <img loading="lazy" decoding="async" src={thumb} alt="" width={52} height={52} referrerPolicy="no-referrer"
                  className="size-13 shrink-0 rounded-md border border-[#eee] object-cover"
                  onError={event => { event.currentTarget.hidden = true }} />}
                <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                  <p className="text-sm sm:text-base font-semibold">{item.title}</p>
                  <p className="text-sm text-[#595959]">Qty {item.quantity}</p>
                </div>
                <span className="text-sm sm:text-base font-semibold tabular-nums">
                  {formatInvoiceLineTotal(item.unit_price, item.quantity, invoice.currency_code)}
                </span>
              </li>
            )
          })}
        </ul>
        {invoice.customer_note && <p className="whitespace-pre-line text-sm text-[#595959] [overflow-wrap:anywhere]">{invoice.customer_note}</p>}
        <div className="border-t border-[#e5e5e5] pt-3 flex items-baseline justify-between gap-2">
          <span className="font-semibold">Total</span>
          <span className={checkoutUI.total} data-testid="invoice-total-due">
            {formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)}
          </span>
        </div>
      </div>
      <div className="flex justify-between gap-3 mt-5">
        {[
          ['111', '50+ repurchases'],
          ['2222', '1.5-year warranty'],
          ['333', 'You’re part of every step'],
        ].map(([name, alt]) => (
          <img loading="lazy" decoding="async" key={name} alt={alt} src={'https://img.3654u.top/c365/2025/11/' + name + '.png'}
            className="w-[30%] aspect-[4.2] object-contain" />
        ))}
      </div>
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
