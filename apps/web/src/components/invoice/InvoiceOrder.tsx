'use client'

import { states } from '@/lib/us-states'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
import {
  formatInvoiceLineTotal,
  formatInvoiceMajorMoney,
  type InvoiceAddressErrors,
  type InvoiceAddressFormState,
  type PublicInvoiceView,
} from '@/lib/invoice-api'
import { toSafeHttpUrl } from '@/lib/format'
import { CheckoutField, fieldStyle } from '../checkout/CheckoutForm'
import { checkoutUI } from '../checkout/CheckoutLayout'
import styles from './OrderPay.module.css'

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
                {thumb && <img src={thumb} alt="" width={52} height={52} referrerPolicy="no-referrer"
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
          <img key={name} alt={alt} src={'https://img.3654u.top/c365/2025/11/' + name + '.png'}
            className="w-[30%] aspect-[4.2] object-contain" />
        ))}
      </div>
    </aside>
  )
}

const provinces: Record<string, string> = {
  AB:'Alberta', BC:'British Columbia', MB:'Manitoba', NB:'New Brunswick', NL:'Newfoundland and Labrador',
  NS:'Nova Scotia', NT:'Northwest Territories', NU:'Nunavut', ON:'Ontario', PE:'Prince Edward Island',
  QC:'Quebec', SK:'Saskatchewan', YT:'Yukon',
}
const countries = [...PRIMARY_COUNTRIES, ...OTHER_COUNTRIES]

export function InvoiceAddressFields({ kind, address, errors, email, emailError, onEmail, onChange }: {
  kind: 'shipping' | 'billing'
  address: InvoiceAddressFormState
  errors: InvoiceAddressErrors
  email?: string
  emailError?: string | null
  onEmail?: (value: string) => void
  onChange: (key: keyof InvoiceAddressFormState, value: string) => void
}) {
  const us = address.country_code === 'US'
  const ca = address.country_code === 'CA'
  const regions = us ? states : ca ? provinces : null
  const field = (
    key: keyof InvoiceAddressFormState, label: string, completion: string,
    required = true
  ) => {
    const id = 'invoice-' + kind + '-' + (key === 'country_code' ? 'country' : key.replaceAll('_', '-'))
    const value = address[key]
    const props = {
      id, 'data-testid': id, autoComplete: kind + ' ' + completion, value, required,
      'aria-invalid': errors[key] ? true : undefined,
      'aria-describedby': errors[key] ? id + '-error' : undefined,
    }
    return (
      <div className={styles.field}>
        {key === 'country_code' ? (
          <label className="relative block">
            <span className={styles.selectLabel}>{label} *</span>
            <select {...props} className={fieldStyle} onChange={e => onChange(key, e.target.value)}>
              <option value="">Select a country / region…</option>
              {countries.map(c => <option key={c.code} value={c.code}>{c.name}{c.code === 'US' ? ' (US)' : ''}</option>)}
            </select>
          </label>
        ) : key === 'province' && regions ? (
          <label className="relative block">
            <span className={styles.selectLabel}>{label} *</span>
            <select {...props} className={fieldStyle} onChange={e => onChange(key, e.target.value)}>
              <option value="">Select an option…</option>
              {value && !Object.hasOwn(regions, value) && <option value={value}>{value}</option>}
              {Object.entries(regions).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </select>
          </label>
        ) : (
          <CheckoutField {...props} label={required ? label + ' *' : label} type={key === 'phone' ? 'tel' : 'text'} maxLength={200}
            onChange={e => onChange(key, e.target.value)} />
        )}
        {errors[key] && <p id={id + '-error'}>{errors[key]}</p>}
      </div>
    )
  }
  return (
    <div className="space-y-7">
      {onEmail && (
        <section className="space-y-3">
          <h2 className={checkoutUI.heading}>Contact</h2>
          <p className="text-[13px] lg:text-base">We'll use this email to send you details and updates about your order.</p>
          <div className={styles.field}>
            <CheckoutField id="invoice-email" label="Email address *" type="email" autoComplete="email" required
              maxLength={254} value={email} onChange={e => onEmail(e.target.value)}
              aria-invalid={emailError ? true : undefined} aria-describedby={emailError ? 'invoice-email-error' : undefined} />
            {emailError && <p id="invoice-email-error">{emailError}</p>}
          </div>
        </section>
      )}
      <section className="space-y-3 lg:space-y-4">
        <h2 className={checkoutUI.heading}>{kind === 'shipping' ? 'Delivery' : 'Billing address'}</h2>
        <p className="text-[13px] lg:text-base">{kind === 'shipping'
          ? 'Enter the address where you want your order delivered.'
          : 'Enter the billing address that matches your payment method.'}</p>
        {field('country_code', 'Country/Region', 'country')}
        <div className={styles.pair}>
          {field('first_name', 'First name', 'given-name')}
          {field('last_name', 'Last name', 'family-name')}
        </div>
        {field('address_1', 'Address', 'address-line1')}
        {field('address_2', 'Apartment, suite, etc. (optional)', 'address-line2', false)}
        <div className={styles.pair}>
          {field('city', 'City', 'address-level2')}
          {field('province', ca ? 'Province' : us ? 'State' : 'State / Region (optional)', 'address-level1', !!regions)}
          {field('postal_code', us ? 'ZIP Code' : ca ? 'Postal code' : 'Postal code (optional)', 'postal-code', us || ca)}
          {field('phone', 'Phone', 'tel')}
        </div>
      </section>
    </div>
  )
}
