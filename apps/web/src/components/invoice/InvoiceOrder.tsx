'use client'

import { useState } from 'react'
import { Menu, UserRound, X } from 'lucide-react'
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
import styles from './OrderPay.module.css'

const assets = 'https://img.3654u.top/c365'
const benefits = [
  ['111', '50+ repurchases'],
  ['2222', '1.5-year warranty'],
  ['333', 'You’re part of every step'],
]

export function InvoiceHeader() {
  const [open, setOpen] = useState(false)
  return (
    <header className={styles.header}>
      <button type="button" aria-label={open ? 'Close menu' : 'Open menu'} aria-controls="invoice-navigation"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X size={22} /> : <Menu size={22} strokeWidth={1.6} />}
      </button>
      <a className={styles.brand} href="/">
        <img src={assets + '/2025/09/20251022-101954-1.jpg'} alt="365D4U" width="50" height="50" />
      </a>
      <nav id="invoice-navigation" aria-label="Shop navigation" data-open={open}>
        <a href="/full-custom">FULL CUSTOM</a>
        <a href="/semi-custom">SEMI CUSTOM</a>
        <a href="/shop">STORE</a>
      </nav>
      <a href="/account" aria-label="My account"><UserRound size={20} strokeWidth={1.8} /></a>
    </header>
  )
}

export function InvoiceOrder({ invoice }: { invoice: PublicInvoiceView }) {
  return (
    <>
      <div className={styles.benefits}>
        {benefits.map(([name, alt]) => (
          <img src={assets + '/2025/11/' + name + '.png'} key={name} alt={alt} />
        ))}
      </div>
      <h1 className={styles.number}>Order Number : {invoice.display_id}</h1>
      <table className={styles.summary}>
        <thead><tr><th scope="col">Product</th><th scope="col">Qty</th><th scope="col">Totals</th></tr></thead>
        <tbody>
          {invoice.items.map((item, index) => {
            const thumb = toSafeHttpUrl(item.thumbnail)
            return (
              <tr key={index}>
                <td>
                  {thumb && <img src={thumb} alt="" width="60" height="60" />}
                  {item.title}
                </td>
                <td>{item.quantity}</td>
                <td>{formatInvoiceLineTotal(item.unit_price, item.quantity, invoice.currency_code)}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={2} scope="row">Total:</th>
            <td data-testid="invoice-total-due" data-long={invoice.amount >= 1000}>
              {formatInvoiceMajorMoney(invoice.amount, invoice.currency_code)}
            </td>
          </tr>
        </tfoot>
      </table>
      {invoice.customer_note && <p className={styles.note}>{invoice.customer_note}</p>}
    </>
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
    required = true, placeholder = ''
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
        <label htmlFor={id} className={key === 'address_2' ? 'sr-only' : undefined}>
          {label}{required && <span> *</span>}
        </label>
        {key === 'country_code' ? (
          <select {...props} onChange={e => onChange(key, e.target.value)}>
            <option value="">Select a country / region…</option>
            {countries.map(c => <option key={c.code} value={c.code}>{c.name}{c.code === 'US' ? ' (US)' : ''}</option>)}
          </select>
        ) : key === 'province' && regions ? (
          <select {...props} onChange={e => onChange(key, e.target.value)}>
            <option value="">Select an option…</option>
            {value && !Object.hasOwn(regions, value) && <option value={value}>{value}</option>}
            {Object.entries(regions).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
        ) : (
          <input {...props} type={key === 'phone' ? 'tel' : 'text'} placeholder={placeholder} maxLength={200}
            onChange={e => onChange(key, e.target.value)} />
        )}
        {errors[key] && <p id={id + '-error'}>{errors[key]}</p>}
      </div>
    )
  }
  return (
    <section className={styles.address}>
      <h2>{kind === 'shipping' ? 'Shipping Address' : 'Billing Address'}</h2>
      {onEmail && (
        <div className={styles.field}>
          <label htmlFor="invoice-email">Email address<span> *</span></label>
          <input id="invoice-email" data-testid="invoice-email" type="email" autoComplete="email" required
            maxLength={254} value={email} onChange={e => onEmail(e.target.value)}
            aria-invalid={emailError ? true : undefined} aria-describedby={emailError ? 'invoice-email-error' : undefined} />
          {emailError && <p id="invoice-email-error">{emailError}</p>}
        </div>
      )}
      <div className={styles.names}>
        {field('first_name', 'First name', 'given-name')}
        {field('last_name', 'Last name', 'family-name')}
      </div>
      {field('address_1', 'Street address', 'address-line1', true, 'House number and street name')}
      {field('address_2', 'Apartment, suite, unit, etc.', 'address-line2', false, 'Apartment, suite, unit, etc. (optional)')}
      {field('country_code', 'Country / Region', 'country')}
      <div className={styles.pair}>
        {field('province', ca ? 'Province' : 'State', 'address-level1', !!regions)}
        {field('city', 'Town / City', 'address-level2')}
      </div>
      <div className={styles.pair}>
        {field('postal_code', us ? 'ZIP Code' : 'Postcode / ZIP', 'postal-code', false)}
        {field('phone', 'Phone', 'tel')}
      </div>
    </section>
  )
}
