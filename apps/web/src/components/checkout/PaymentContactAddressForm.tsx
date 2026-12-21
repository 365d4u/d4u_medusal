'use client'

import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
import { states } from '@/lib/us-states'
import type {
  InvoiceAddressErrors,
  InvoiceAddressFormState,
} from '@/lib/invoice-api'
import { CheckoutField, fieldStyle } from './CheckoutForm'
import { SameBillingAddress, checkoutUI } from './CheckoutLayout'
import styles from '../invoice/OrderPay.module.css'

export { SameBillingAddress }

const provinces: Record<string, string> = {
  AB: 'Alberta',
  BC: 'British Columbia',
  MB: 'Manitoba',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  ON: 'Ontario',
  PE: 'Prince Edward Island',
  QC: 'Quebec',
  SK: 'Saskatchewan',
  YT: 'Yukon',
}

const countries = [...PRIMARY_COUNTRIES, ...OTHER_COUNTRIES]

export type PostalRequiredMode = 'us_ca' | 'always' | 'optional'

export type PaymentAddressFieldMaxLengths = Partial<
  Record<keyof InvoiceAddressFormState, number>
>

export function revealCheckoutControl(element: HTMLElement | null) {
  if (!element) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'center', behavior: 'instant' })
}

export interface PaymentAddressFieldsProps {
  idPrefix: string
  kind: 'shipping' | 'billing'
  address: InvoiceAddressFormState
  errors: InvoiceAddressErrors
  email?: string
  emailError?: string | null
  onEmail?: (value: string) => void
  onChange: (key: keyof InvoiceAddressFormState, value: string) => void
  contactDescription?: string
  shippingDescription?: string
  billingDescription?: string
  postalRequiredMode?: PostalRequiredMode
  emailMaxLength?: number
  fieldMaxLengths?: PaymentAddressFieldMaxLengths
}

export function PaymentAddressFields({
  idPrefix,
  kind,
  address,
  errors,
  email,
  emailError,
  onEmail,
  onChange,
  contactDescription = "We'll use this email to send you details and updates about your order.",
  shippingDescription = 'Enter the address where you want your order delivered.',
  billingDescription = 'Enter the billing address that matches your payment method.',
  postalRequiredMode = 'us_ca',
  emailMaxLength = 254,
  fieldMaxLengths,
}: PaymentAddressFieldsProps) {
  const us = address.country_code === 'US'
  const ca = address.country_code === 'CA'
  const regions = us ? states : ca ? provinces : null
  const postalRequired =
    postalRequiredMode === 'always'
      ? true
      : postalRequiredMode === 'optional'
        ? false
        : us || ca
  const postalLabel =
    postalRequiredMode === 'always'
      ? us
        ? 'ZIP Code'
        : 'Postal code'
      : postalRequiredMode === 'optional'
        ? us
          ? 'ZIP Code (optional)'
          : 'Postal code (optional)'
        : us
          ? 'ZIP Code'
          : ca
            ? 'Postal code'
            : 'Postal code (optional)'

  const field = (
    key: keyof InvoiceAddressFormState,
    label: string,
    completion: string,
    required = true
  ) => {
    const id =
      idPrefix +
      '-' +
      kind +
      '-' +
      (key === 'country_code' ? 'country' : key.replaceAll('_', '-'))
    const value = address[key]
    const maxLength = fieldMaxLengths?.[key] ?? 200
    const props = {
      id,
      'data-testid': id,
      autoComplete: kind + ' ' + completion,
      value,
      required,
      'aria-invalid': errors[key] ? true : undefined,
      'aria-describedby': errors[key] ? id + '-error' : undefined,
    }
    return (
      <div className={styles.field}>
        {key === 'country_code' ? (
          <label className="relative block">
            <span className={styles.selectLabel}>{label} *</span>
            <select
              {...props}
              className={fieldStyle}
              onChange={(e) => onChange(key, e.target.value)}
            >
              <option value="">Select a country / region…</option>
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                  {c.code === 'US' ? ' (US)' : ''}
                </option>
              ))}
            </select>
          </label>
        ) : key === 'province' && regions ? (
          <label className="relative block">
            <span className={styles.selectLabel}>{label} *</span>
            <select
              {...props}
              className={fieldStyle}
              onChange={(e) => onChange(key, e.target.value)}
            >
              <option value="">Select an option…</option>
              {value && !Object.hasOwn(regions, value) && (
                <option value={value}>{value}</option>
              )}
              {Object.entries(regions).map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <CheckoutField
            {...props}
            label={required ? label + ' *' : label}
            type={key === 'phone' ? 'tel' : 'text'}
            maxLength={maxLength}
            onChange={(e) => onChange(key, e.target.value)}
          />
        )}
        {errors[key] && <p id={id + '-error'}>{errors[key]}</p>}
      </div>
    )
  }

  const emailId = idPrefix + '-email'

  return (
    <div className="space-y-7">
      {onEmail && (
        <section className="space-y-3">
          <h2 className={checkoutUI.heading}>Contact</h2>
          <p className="text-[13px] lg:text-base">{contactDescription}</p>
          <div className={styles.field}>
            <CheckoutField
              id={emailId}
              label="Email address *"
              type="email"
              autoComplete="email"
              required
              maxLength={emailMaxLength}
              value={email}
              onChange={(e) => onEmail(e.target.value)}
              aria-invalid={emailError ? true : undefined}
              aria-describedby={emailError ? emailId + '-error' : undefined}
            />
            {emailError && <p id={emailId + '-error'}>{emailError}</p>}
          </div>
        </section>
      )}
      <section className="space-y-3 lg:space-y-4">
        <h2 className={checkoutUI.heading}>
          {kind === 'shipping' ? 'Delivery' : 'Billing address'}
        </h2>
        <p className="text-[13px] lg:text-base">
          {kind === 'shipping' ? shippingDescription : billingDescription}
        </p>
        {field('country_code', 'Country/Region', 'country')}
        <div className={styles.pair}>
          {field('first_name', 'First name', 'given-name')}
          {field('last_name', 'Last name', 'family-name')}
        </div>
        {field('address_1', 'Address', 'address-line1')}
        {field(
          'address_2',
          'Apartment, suite, etc. (optional)',
          'address-line2',
          false
        )}
        <div className={styles.pair}>
          {field('city', 'City', 'address-level2')}
          {field(
            'province',
            ca ? 'Province' : us ? 'State' : 'State / Region (optional)',
            'address-level1',
            !!regions
          )}
          {field('postal_code', postalLabel, 'postal-code', postalRequired)}
          {field('phone', 'Phone', 'tel')}
        </div>
      </section>
    </div>
  )
}

export interface PaymentContactAddressFormProps {
  idPrefix: string
  email: string
  emailError?: string | null
  onEmailChange: (value: string) => void
  shipping: InvoiceAddressFormState
  shippingErrors: InvoiceAddressErrors
  onShippingChange: (key: keyof InvoiceAddressFormState, value: string) => void
  sameAddress: boolean
  onSameAddressChange: (checked: boolean) => void
  billing: InvoiceAddressFormState
  billingErrors: InvoiceAddressErrors
  onBillingChange: (key: keyof InvoiceAddressFormState, value: string) => void
  disabled?: boolean
  contactDescription?: string
  shippingDescription?: string
  billingDescription?: string
  postalRequiredMode?: PostalRequiredMode
  emailMaxLength?: number
  fieldMaxLengths?: PaymentAddressFieldMaxLengths
}

export function PaymentContactAddressForm({
  idPrefix,
  email,
  emailError,
  onEmailChange,
  shipping,
  shippingErrors,
  onShippingChange,
  sameAddress,
  onSameAddressChange,
  billing,
  billingErrors,
  onBillingChange,
  disabled = false,
  contactDescription,
  shippingDescription,
  billingDescription,
  postalRequiredMode = 'us_ca',
  emailMaxLength = 254,
  fieldMaxLengths,
}: PaymentContactAddressFormProps) {
  return (
    <fieldset disabled={disabled} className="space-y-5 min-w-0">
      <PaymentAddressFields
        idPrefix={idPrefix}
        kind="shipping"
        address={shipping}
        errors={shippingErrors}
        email={email}
        emailError={emailError}
        onEmail={onEmailChange}
        onChange={onShippingChange}
        contactDescription={contactDescription}
        shippingDescription={shippingDescription}
        postalRequiredMode={postalRequiredMode}
        emailMaxLength={emailMaxLength}
        fieldMaxLengths={fieldMaxLengths}
      />
      <SameBillingAddress
        id={idPrefix + '-same-billing-address'}
        checked={sameAddress}
        onChange={onSameAddressChange}
      />
      {!sameAddress && (
        <PaymentAddressFields
          idPrefix={idPrefix}
          kind="billing"
          address={billing}
          errors={billingErrors}
          onChange={onBillingChange}
          billingDescription={billingDescription}
          postalRequiredMode={postalRequiredMode}
          fieldMaxLengths={fieldMaxLengths}
        />
      )}
    </fieldset>
  )
}
