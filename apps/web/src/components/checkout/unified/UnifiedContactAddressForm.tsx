'use client'

import type { ReactNode } from 'react'
import { Alert } from '@/components/ui/Alert'
import type { StorefrontCartAddress } from '@/lib/cart-api'
import {
  PAYMENT_ADDRESS_MAX_LENGTHS,
  PAYMENT_CONTACT_LIMITS,
  type CheckoutAddressErrors,
  type CheckoutAddressFieldKey,
  type PostalRequiredMode,
} from '@/lib/checkout-validation'
import type {
  InvoiceAddressErrors,
  InvoiceAddressFormState,
} from '@/lib/invoice-api'
import { CheckoutAddress, CheckoutField } from '../CheckoutForm'
import { SameBillingAddress, checkoutUI } from '../CheckoutLayout'
import { OrderNotificationConsentField } from '../OrderNotificationConsentField'
import {
  PaymentAddressFields,
  type PaymentAddressFieldMaxLengths,
} from '../PaymentContactAddressForm'

interface BaseUnifiedContactProps {
  email: string
  emailError?: string | null
  onEmailChange: (value: string) => void
  onEmailBlur?: (value: string) => void
  orderNotificationConsent?: boolean
  onOrderNotificationConsentChange?: (checked: boolean) => void
  sameAddress: boolean
  onSameAddressChange: (checked: boolean) => void
  disabled?: boolean
  contactAccessory?: ReactNode
  contactNotice?: string | null
  shippingTopSlot?: ReactNode
  afterShippingToggleSlot?: ReactNode
  footerError?: ReactNode
  afterBillingSlot?: ReactNode
}

export interface CartContactAddressFormProps extends BaseUnifiedContactProps {
  mode: 'cart'
  cartKey?: string
  shipping: StorefrontCartAddress
  shippingErrors: CheckoutAddressErrors
  onShippingChange: (next: StorefrontCartAddress) => void
  onShippingFieldBlur?: (key: CheckoutAddressFieldKey, value: string) => void
  savedShipping?: boolean
  billing: StorefrontCartAddress
  billingErrors: CheckoutAddressErrors
  onBillingChange: (next: StorefrontCartAddress) => void
  onBillingFieldBlur?: (key: CheckoutAddressFieldKey, value: string) => void
  savedBilling?: boolean
  countries: { iso_2: string; display_name: string }[]
}

export interface PaymentModeContactAddressFormProps extends BaseUnifiedContactProps {
  mode: 'payment'
  idPrefix: string
  shipping: InvoiceAddressFormState
  shippingErrors: InvoiceAddressErrors
  onShippingChange: (key: keyof InvoiceAddressFormState, value: string) => void
  onShippingBlur?: (key: keyof InvoiceAddressFormState, value: string) => void
  billing: InvoiceAddressFormState
  billingErrors: InvoiceAddressErrors
  onBillingChange: (key: keyof InvoiceAddressFormState, value: string) => void
  onBillingBlur?: (key: keyof InvoiceAddressFormState, value: string) => void
  postalRequiredMode?: PostalRequiredMode
  emailMaxLength?: number
  fieldMaxLengths?: PaymentAddressFieldMaxLengths
  sameAddressId?: string
}

export type UnifiedContactAddressFormProps =
  | CartContactAddressFormProps
  | PaymentModeContactAddressFormProps

/**
 * Unified Contact + Delivery + Billing form across /checkout, /pay/[token],
 * /pay/deposit/[handle], /pay/inv_..., and /payit/[id]/[token].
 * Zero redundant helper copy below inputs; editable freely prior to payment.
 */
export function UnifiedContactAddressForm(props: UnifiedContactAddressFormProps) {
  if (props.mode === 'cart') {
    const {
      cartKey,
      email,
      emailError,
      onEmailChange,
      onEmailBlur,
      orderNotificationConsent = true,
      onOrderNotificationConsentChange,
      contactAccessory,
      contactNotice,
      shippingTopSlot,
      shipping,
      shippingErrors,
      onShippingChange,
      onShippingFieldBlur,
      savedShipping = false,
      sameAddress,
      onSameAddressChange,
      afterShippingToggleSlot,
      billing,
      billingErrors,
      onBillingChange,
      onBillingFieldBlur,
      savedBilling = false,
      countries,
      disabled = false,
      footerError,
      afterBillingSlot,
    } = props

    return (
      <fieldset disabled={disabled} className="space-y-8 min-w-0">
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className={checkoutUI.heading}>Contact</h2>
            {contactAccessory}
          </div>
          <CheckoutField
            id="checkout-email"
            label="Email address *"
            type="email"
            required
            maxLength={PAYMENT_CONTACT_LIMITS.email}
            autoComplete="email"
            error={emailError}
            errorId="checkout-email-error"
            value={email}
            onChange={(e) => onEmailChange(e.target.value)}
            onBlur={(e) => onEmailBlur?.(e.target.value)}
          />
          {contactNotice ? <Alert variant="success">{contactNotice}</Alert> : null}
        </section>

        <div className="space-y-4">
          <CheckoutAddress
            key={cartKey}
            kind="shipping"
            value={shipping}
            countries={countries}
            errors={shippingErrors}
            onChange={onShippingChange}
            onFieldBlur={onShippingFieldBlur}
            saved={savedShipping}
            topSlot={shippingTopSlot}
          />
          <div className="space-y-3">
            {onOrderNotificationConsentChange ? (
              <OrderNotificationConsentField
                id="checkout-order-notification-consent"
                checked={orderNotificationConsent}
                onChange={onOrderNotificationConsentChange}
                disabled={disabled}
              />
            ) : null}
            <SameBillingAddress
              checked={sameAddress}
              onChange={onSameAddressChange}
            />
            {afterShippingToggleSlot}
          </div>
        </div>

        {!sameAddress && (
          <CheckoutAddress
            kind="billing"
            value={billing}
            countries={countries}
            errors={billingErrors}
            onChange={onBillingChange}
            onFieldBlur={onBillingFieldBlur}
            saved={savedBilling}
          />
        )}

        {footerError}
        {afterBillingSlot}
      </fieldset>
    )
  }

  const {
    idPrefix,
    email,
    emailError,
    onEmailChange,
    onEmailBlur,
    orderNotificationConsent = true,
    onOrderNotificationConsentChange,
    shippingTopSlot,
    shipping,
    shippingErrors,
    onShippingChange,
    onShippingBlur,
    sameAddress,
    onSameAddressChange,
    sameAddressId,
    afterShippingToggleSlot,
    billing,
    billingErrors,
    onBillingChange,
    onBillingBlur,
    disabled = false,
    postalRequiredMode = 'us_ca',
    emailMaxLength = PAYMENT_CONTACT_LIMITS.email,
    fieldMaxLengths = PAYMENT_ADDRESS_MAX_LENGTHS,
    afterBillingSlot,
  } = props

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
        orderNotificationConsent={orderNotificationConsent}
        onOrderNotificationConsentChange={onOrderNotificationConsentChange}
        onChange={onShippingChange}
        onBlur={onShippingBlur}
        topSlot={shippingTopSlot}
        postalRequiredMode={postalRequiredMode}
        emailMaxLength={emailMaxLength}
        fieldMaxLengths={fieldMaxLengths}
      />
      <div className="space-y-3">
        <SameBillingAddress
          id={sameAddressId}
          checked={sameAddress}
          onChange={onSameAddressChange}
        />
        {afterShippingToggleSlot}
      </div>
      {!sameAddress && (
        <PaymentAddressFields
          idPrefix={idPrefix}
          kind="billing"
          address={billing}
          errors={billingErrors}
          onChange={onBillingChange}
          onBlur={onBillingBlur}
          postalRequiredMode={postalRequiredMode}
          fieldMaxLengths={fieldMaxLengths}
        />
      )}
      {afterBillingSlot}
    </fieldset>
  )
}
;(UnifiedContactAddressForm as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
