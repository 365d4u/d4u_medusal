'use client'

import { useState, type ReactNode } from 'react'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
import {
  CA_PROVINCES,
  PAYMENT_ADDRESS_MAX_LENGTHS,
  PAYMENT_CONTACT_LIMITS,
  scrollAndFocusField,
  type PostalRequiredMode,
} from '@/lib/checkout-validation'
import { states } from '@/lib/us-states'
import type {
  InvoiceAddressErrors,
  InvoiceAddressFormState,
} from '@/lib/invoice-api'
import { CheckoutField, fieldStyle } from './CheckoutForm'
import { SameBillingAddress, checkoutUI } from './CheckoutLayout'
import { CheckoutFieldErrorText } from './CheckoutValidationUI'
import { OrderNotificationConsentField } from './OrderNotificationConsentField'
import { PhoneNumberInput } from './PhoneNumberInput'
import styles from '../invoice/OrderPay.module.css'

export { SameBillingAddress }
export type { PostalRequiredMode }

const countries = [...PRIMARY_COUNTRIES, ...OTHER_COUNTRIES]

export type PaymentAddressFieldMaxLengths = Partial<
  Record<keyof InvoiceAddressFormState, number>
>

export function revealCheckoutControl(element: HTMLElement | null) {
  if (!element) return
  if (element.id) {
    scrollAndFocusField(element.id)
    return
  }
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  element.scrollIntoView({
    block: 'center',
    behavior: reducedMotion ? 'auto' : 'smooth',
  })
  element.focus({ preventScroll: true })
}

export interface PaymentAddressFieldsProps {
  idPrefix: string
  kind: 'shipping' | 'billing'
  address: InvoiceAddressFormState
  errors: InvoiceAddressErrors
  email?: string
  emailError?: string | null
  onEmail?: (value: string) => void
  onEmailBlur?: (value: string) => void
  orderNotificationConsent?: boolean
  onOrderNotificationConsentChange?: (checked: boolean) => void
  onChange: (key: keyof InvoiceAddressFormState, value: string) => void
  onBlur?: (key: keyof InvoiceAddressFormState, value: string) => void
  contactDescription?: string
  shippingDescription?: string
  billingDescription?: string
  topSlot?: ReactNode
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
  onEmailBlur,
  orderNotificationConsent = true,
  onOrderNotificationConsentChange,
  onChange,
  onBlur,
  contactDescription,
  shippingDescription,
  billingDescription,
  topSlot,
  postalRequiredMode = 'us_ca',
  emailMaxLength = PAYMENT_CONTACT_LIMITS.email,
  fieldMaxLengths,
}: PaymentAddressFieldsProps) {
  const [showApartment, setShowApartment] = useState(false)
  const us = address.country_code === 'US'
  const ca = address.country_code === 'CA'
  const regions = us ? states : ca ? CA_PROVINCES : null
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
    const maxLength = fieldMaxLengths?.[key] ?? PAYMENT_ADDRESS_MAX_LENGTHS[key]
    const err = errors[key]
    const errorId = id + '-error'
    const sharedProps = {
      id,
      'data-testid': id,
      autoComplete: kind + ' ' + completion,
      value,
      required,
      'aria-required': required || undefined,
      'aria-invalid': err ? true : undefined,
      'aria-describedby': err ? errorId : undefined,
    }

    if (key === 'country_code') {
      return (
        <div className={styles.field}>
          <label className="relative block">
            <span
              className={`absolute left-3 top-1.5 text-[11px] lg:text-xs pointer-events-none ${
                err ? 'text-[#991B1B] font-medium' : 'text-[#595959]'
              }`}
            >
              {label} *
            </span>
            <select
              {...sharedProps}
              className={fieldStyle}
              onChange={(e) => onChange(key, e.target.value)}
              onBlur={(e) => {
                onBlur?.(key, e.target.value)
              }}
            >
              <option value="">Select a country or region</option>
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                  {c.code === 'US' ? ' (US)' : ''}
                </option>
              ))}
            </select>
          </label>
          <CheckoutFieldErrorText id={errorId} message={err} />
        </div>
      )
    }

    if (key === 'province' && regions) {
      return (
        <div className={styles.field}>
          <label className="relative block">
            <span
              className={`absolute left-3 top-1.5 text-[11px] lg:text-xs pointer-events-none ${
                err ? 'text-[#991B1B] font-medium' : 'text-[#595959]'
              }`}
            >
              {label} *
            </span>
            <select
              {...sharedProps}
              className={fieldStyle}
              onChange={(e) => onChange(key, e.target.value)}
              onBlur={(e) => {
                onBlur?.(key, e.target.value)
              }}
            >
              <option value="">{us ? 'Select state' : 'Select province'}</option>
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
          <CheckoutFieldErrorText id={errorId} message={err} />
        </div>
      )
    }

    if (key === 'phone') {
      return (
        <div className={styles.field}>
          <PhoneNumberInput
            id={id}
            label={required ? label + ' *' : label}
            value={value}
            countryCode={address.country_code}
            required={required}
            maxLength={maxLength}
            autoComplete={kind + ' ' + completion}
            error={err}
            errorId={errorId}
            onChange={(nextPhone) => onChange('phone', nextPhone)}
            onBlur={(currentPhone) => {
              onBlur?.('phone', currentPhone)
            }}
          />
        </div>
      )
    }

    return (
      <div className={styles.field}>
        <CheckoutField
          {...sharedProps}
          label={required ? label + ' *' : label}
          type="text"
          maxLength={maxLength}
          error={err}
          errorId={errorId}
          onChange={(e) => onChange(key, e.target.value)}
          onBlur={(e) => {
            onBlur?.(key, e.target.value)
          }}
        />
      </div>
    )
  }

  const emailId = idPrefix + '-email'

  return (
    <div className="space-y-8">
      {onEmail && (
        <section className="space-y-3">
          <h2 className={checkoutUI.heading}>Contact</h2>
          {contactDescription ? (
            <p className="text-[13px] lg:text-base text-[#595959]">{contactDescription}</p>
          ) : null}
          <div className={styles.field}>
            <CheckoutField
              id={emailId}
              label="Email address *"
              type="email"
              autoComplete="email"
              required
              maxLength={emailMaxLength}
              value={email}
              error={emailError}
              errorId={emailId + '-error'}
              onChange={(e) => onEmail(e.target.value)}
              onBlur={(e) => {
                onEmailBlur?.(e.target.value)
              }}
            />
          </div>
        </section>
      )}
      <section className="space-y-3 lg:space-y-4">
        <h2 className={checkoutUI.heading}>
          {kind === 'shipping' ? 'Delivery' : 'Billing address'}
        </h2>
        {topSlot}
        {(kind === 'shipping' ? shippingDescription : billingDescription) ? (
          <p className="text-[13px] lg:text-base text-[#595959]">
            {kind === 'shipping' ? shippingDescription : billingDescription}
          </p>
        ) : null}
        {field('country_code', 'Country/Region', 'country')}
        <div className="grid grid-cols-2 gap-2.5 lg:gap-4 items-start">
          {field('first_name', 'First name', 'given-name')}
          {field('last_name', 'Last name', 'family-name')}
        </div>
        {field('address_1', 'Address', 'address-line1')}
        {showApartment || Boolean(address.address_2) || Boolean(errors.address_2) ? (
          field(
            'address_2',
            'Apartment, suite, etc. (optional)',
            'address-line2',
            false
          )
        ) : (
          <button
            type="button"
            onClick={() => setShowApartment(true)}
            className="text-sm lg:text-base text-[#595959] hover:text-[#0B0B0B] cursor-pointer hover:underline"
          >
            + Add apartment, suite, etc.
          </button>
        )}
        <div className="grid grid-cols-2 gap-2.5 lg:gap-4 items-start">
          {field('city', 'City', 'address-level2')}
          {field(
            'province',
            ca ? 'Province' : us ? 'State' : 'State / Region (optional)',
            'address-level1',
            !!regions
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 lg:gap-4 items-start">
          {field('postal_code', postalLabel, 'postal-code', postalRequired)}
          {field('phone', 'Phone', 'tel')}
        </div>
        {kind === 'shipping' && onOrderNotificationConsentChange ? (
          <div className="pt-1">
            <OrderNotificationConsentField
              id={`${idPrefix}-order-notification-consent`}
              checked={orderNotificationConsent}
              onChange={onOrderNotificationConsentChange}
            />
          </div>
        ) : null}
      </section>
    </div>
  )
}

export interface PaymentContactAddressFormProps {
  idPrefix: string
  email: string
  emailError?: string | null
  onEmailChange: (value: string) => void
  onEmailBlur?: (value: string) => void
  shipping: InvoiceAddressFormState
  shippingErrors: InvoiceAddressErrors
  onShippingChange: (key: keyof InvoiceAddressFormState, value: string) => void
  onShippingBlur?: (key: keyof InvoiceAddressFormState, value: string) => void
  sameAddress: boolean
  onSameAddressChange: (checked: boolean) => void
  billing: InvoiceAddressFormState
  billingErrors: InvoiceAddressErrors
  onBillingChange: (key: keyof InvoiceAddressFormState, value: string) => void
  onBillingBlur?: (key: keyof InvoiceAddressFormState, value: string) => void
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
  onEmailBlur,
  shipping,
  shippingErrors,
  onShippingChange,
  onShippingBlur,
  sameAddress,
  onSameAddressChange,
  billing,
  billingErrors,
  onBillingChange,
  onBillingBlur,
  disabled = false,
  contactDescription,
  shippingDescription,
  billingDescription,
  postalRequiredMode = 'us_ca',
  emailMaxLength = PAYMENT_CONTACT_LIMITS.email,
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
        onEmailBlur={onEmailBlur}
        onChange={onShippingChange}
        onBlur={onShippingBlur}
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
          onBlur={onBillingBlur}
          billingDescription={billingDescription}
          postalRequiredMode={postalRequiredMode}
          fieldMaxLengths={fieldMaxLengths}
        />
      )}
    </fieldset>
  )
}
