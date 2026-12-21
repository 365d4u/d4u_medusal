'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { InstallmentBadge } from '@/components/checkout/InstallmentBadge'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
import {
  isOceanProvider,
  resolveFallbackCardProvider,
  resolvePaymentCardChannels,
  type BillingAddressInput,
  type BillingValidationErrors,
  type CustomProvider,
  type PaymentCardChannel,
  type PaymentCardPolicy,
} from '@/lib/store-api'
import { checkoutUI } from './checkout/CheckoutLayout'
import styles from './invoice/OrderPay.module.css'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Input, Select } from '@/components/ui/Input'

export interface PaymentMethodFallbackInfo {
  from: CustomProvider
  to: PaymentCardChannel | null
  reason: 'billing_country' | 'unavailable'
  countryCode: string
}

interface PaymentMethodSelectorProps {
  checkout?: boolean
  selectedProvider: CustomProvider
  onSelectProvider: (
    provider: CustomProvider,
    meta?: { isFallback?: boolean }
  ) => void
  /** Optional server policy controlling enabled channels, hosted Apple Pay, and installment eligibility. */
  paymentPolicy?: PaymentCardPolicy | null
  /** Card / order currency code (e.g. 'usd'). Used with paymentPolicy for installment eligibility. */
  currencyCode?: string
  /** True when the current selection exceeds the Oceanpayment single-transaction limit. */
  oceanBlocked: boolean
  /** Advisory notice (e.g. card issued over typical card limit) without disabling Card/Apple Pay. */
  oceanAdvisory?: string | null
  oceanLimitNotice?: string
  /** Effective billing country used for Klarna/Afterpay market eligibility when billing is collected upfront. */
  billingCountry?: string
  /** Hide inline Oceanpayment billing panel when Contact/Delivery/Billing is collected upfront above Payment. */
  hideBillingForm?: boolean
  /** Inline notice shown when changing billing country disqualifies the selected installment channel. */
  fallbackNotice?: string | null
  /** Called when eligibility rules automatically fall back from the selected method. */
  onMethodFallback?: (info: PaymentMethodFallbackInfo) => void
  billingAddress?: BillingAddressInput
  onChangeBillingAddress?: (next: BillingAddressInput) => void
  billingErrors?: BillingValidationErrors
  /** True on combined payment cards so Oceanpayment collects the actual payer's email. */
  requireBillingEmail?: boolean
  /** True on combined payment cards so city and ZIP / postal code are required for Ocean channels. */
  requireCityAndPostal?: boolean
  /** Optional custom expanded detail drawer content for checkout mode (e.g. embedded Oceanpayment iframe). */
  renderSelectedDetail?: (method: PaymentCardChannel) => ReactNode
  disabled?: boolean
}

export function detectIosInAppBrowser(userAgent: string): boolean {
  if (!userAgent) return false
  const isIos = /iPhone|iPad|iPod/i.test(userAgent)
  if (!isIos) return false
  return /(Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|BytedanceWebview|musical_ly|TikTok|Snapchat|Line\/|MicroMessenger)/i.test(
    userAgent
  )
}

export function detectApplePaySupport(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const win = window as {
      ApplePaySession?: { canMakePayments?: () => boolean }
    }
    return Boolean(win.ApplePaySession?.canMakePayments?.())
  } catch {
    return false
  }
}

export function PaymentMethodSelector({
  checkout = false,
  selectedProvider,
  onSelectProvider,
  paymentPolicy,
  currencyCode = 'usd',
  oceanBlocked,
  oceanAdvisory,
  oceanLimitNotice,
  billingCountry,
  hideBillingForm = false,
  fallbackNotice = null,
  onMethodFallback,
  billingAddress,
  onChangeBillingAddress,
  billingErrors = {},
  requireBillingEmail = false,
  requireCityAndPostal = false,
  renderSelectedDetail,
  disabled = false,
}: PaymentMethodSelectorProps) {
  const [applePaySupported, setApplePaySupported] = useState(false)
  const [applePayChecked, setApplePayChecked] = useState(false)
  const [isIosInApp, setIsIosInApp] = useState(false)

  useEffect(() => {
    const supported = detectApplePaySupport()
    const iosInApp =
      typeof navigator !== 'undefined' &&
      detectIosInAppBrowser(navigator.userAgent ?? '')
    setApplePaySupported(supported)
    setIsIosInApp(iosInApp)
    setApplePayChecked(true)
  }, [])

  const countryCode = (
    (billingCountry ?? billingAddress?.country_code ?? '').trim() || 'US'
  ).toUpperCase()
  const stateRequired = countryCode === 'US' || countryCode === 'CA'
  const applePayHosted = paymentPolicy ? paymentPolicy.applepay_hosted : true
  const hideApplePayForIosIab =
    applePayChecked && !applePayHosted && !applePaySupported && isIosInApp

  const resolvedChannels = useMemo(
    () =>
      resolvePaymentCardChannels({
        policy: paymentPolicy,
        currencyCode,
        billingCountry: countryCode,
        oceanBlocked,
        applePaySupported,
      }),
    [paymentPolicy, currencyCode, countryCode, oceanBlocked, applePaySupported]
  )

  useEffect(() => {
    if (!applePayChecked) return
    const currentStillSelectable = resolvedChannels.some(
      (channel) => channel.id === selectedProvider && !channel.blocked
    )
    if (currentStillSelectable) return
    const fallback = resolveFallbackCardProvider(resolvedChannels)
    const normalizedCurrency = currencyCode.trim().toUpperCase()
    const installmentCountryDisqualified =
      (selectedProvider === 'klarna' || selectedProvider === 'afterpay') &&
      Boolean(paymentPolicy) &&
      paymentPolicy?.methods?.[selectedProvider]?.enabled === true &&
      !paymentPolicy.ocean_sandbox &&
      !oceanBlocked &&
      (paymentPolicy.installment_currencies ?? [])
        .map((c) => c.trim().toUpperCase())
        .includes(normalizedCurrency) &&
      !(paymentPolicy.installment_countries ?? [])
        .map((c) => c.trim().toUpperCase())
        .includes(countryCode)

    if (installmentCountryDisqualified) {
      onMethodFallback?.({
        from: selectedProvider,
        to: fallback,
        reason: 'billing_country',
        countryCode,
      })
    }
    if (fallback && fallback !== selectedProvider) {
      onSelectProvider(fallback, { isFallback: true })
    }
  }, [
    applePayChecked,
    resolvedChannels,
    selectedProvider,
    onSelectProvider,
    onMethodFallback,
    paymentPolicy,
    oceanBlocked,
    currencyCode,
    countryCode,
  ])

  const channelMeta: Record<
    PaymentCardChannel,
    {
      logoProvider: string
      title: string
      checkoutTitle: string
      subtitle: string
      detailNote: string
      checkoutDetailNote: string
      badge?: string
      unavailableLabel?: string
    }
  > = {
    paypal_ppcp: {
      logoProvider: 'pp_paypal_paypal',
      title: 'PayPal',
      checkoutTitle: 'PayPal',
      subtitle: 'Pay in full or Pay in 4 with PayPal',
      detailNote: 'Continue to PayPal to complete your payment securely.',
      checkoutDetailNote: 'Pay via PayPal.',
      badge: oceanBlocked || oceanAdvisory ? 'Recommended' : undefined,
    },
    ocean_card: {
      logoProvider: 'pp_oceanpayment_oceanpayment',
      title: 'Credit or Debit Card',
      checkoutTitle: 'Debit or Credit Card Payment',
      subtitle: 'Visa, Mastercard, and American Express',
      detailNote:
        'Continue to our secure card payment page to enter your card details.',
      checkoutDetailNote:
        'Continue to our secure card payment page to enter your card details.',
      unavailableLabel: oceanBlocked ? 'Over Card Limit' : undefined,
    },
    ocean_applepay: {
      logoProvider: 'pp_oceanpayment-applepay_oceanpayment',
      title: 'Apple Pay',
      checkoutTitle: 'Apple Pay',
      subtitle: 'Pay securely with Apple Pay',
      detailNote:
        'Continue to complete payment with Apple Pay on a compatible Apple device.',
      checkoutDetailNote: 'Pay with Apple Pay on a compatible Apple device.',
      unavailableLabel: oceanBlocked ? 'Over Card Limit' : undefined,
    },
    klarna: {
      logoProvider: 'pp_oceanpayment-klarna_oceanpayment',
      title: 'Klarna',
      checkoutTitle: 'Pay with Klarna',
      subtitle: '4 interest-free payments or flexible monthly plans',
      detailNote: 'Continue with Klarna to view your payment options.',
      checkoutDetailNote: 'Continue with Klarna to view your payment options.',
    },
    afterpay: {
      logoProvider: 'pp_oceanpayment-afterpay_oceanpayment',
      title: 'Afterpay',
      checkoutTitle: 'Afterpay',
      subtitle: '4 interest-free payments over 6 weeks',
      detailNote: 'Continue with Afterpay to view your payment options.',
      checkoutDetailNote: 'Continue with Afterpay to view your payment options.',
    },
  }

  const methods = resolvedChannels.map((channel) => ({
    id: channel.id,
    blocked: channel.blocked,
    ...channelMeta[channel.id],
  }))

  const hasSelectableMethod = methods.some((m) => !m.blocked)
  const selectedMethodIsAvailable = methods.some(
    (m) => m.id === selectedProvider && !m.blocked
  )
  const showBillingForm =
    !hideBillingForm &&
    Boolean(billingAddress && onChangeBillingAddress) &&
    selectedMethodIsAvailable &&
    isOceanProvider(selectedProvider) &&
    !oceanBlocked

  const updateField = (key: keyof BillingAddressInput, value: string) => {
    if (!billingAddress || !onChangeBillingAddress) return
    onChangeBillingAddress({ ...billingAddress, [key]: value })
  }

  return (
    <div className="space-y-4">
      {checkout ? <h2 className={checkoutUI.heading}>Payment</h2> : (
        <h3 className="text-base sm:text-lg font-semibold text-[#0B0B0B]">Select Payment Method</h3>
      )}

      {checkout ? (
        oceanBlocked ? (
          <p className={styles.notice}>
            {oceanLimitNotice ||
              `Credit Card and Apple Pay are unavailable for this order total.${
                methods.some(
                  (m) => !m.blocked && (m.id === 'klarna' || m.id === 'afterpay')
                )
                  ? ' Choose PayPal or an installment option below. Installments are subject to approval.'
                  : ' Please complete checkout securely with PayPal.'
              }`}
          </p>
        ) : oceanAdvisory ? (
          <p className={styles.notice}>{oceanAdvisory}</p>
        ) : null
      ) : oceanBlocked ? (
        <Alert variant="warning" title="Single-Transaction Card Limit Reached">
          {oceanLimitNotice ||
            'Your current payment total exceeds the single-transaction limit for Credit Card, Apple Pay, and installment options. Please complete checkout with PayPal (including Pay Later inside PayPal) or adjust your selection.'}
        </Alert>
      ) : oceanAdvisory ? (
        <Alert variant="info" title="PayPal Recommended for Higher-Value Totals">
          {oceanAdvisory}
        </Alert>
      ) : null}

      {fallbackNotice ? (
        <div data-testid="card-method-fallback-notice">
          <Alert variant="info">{fallbackNotice}</Alert>
        </div>
      ) : null}

      {!hasSelectableMethod ? (
        <Alert variant="warning" title="Online Payment Unavailable">
          No online payment methods are currently available for this selection.
          Please adjust your selection or contact your jewelry advisor.
        </Alert>
      ) : null}

      <div
        className={checkout ? checkoutUI.methods : 'grid grid-cols-1 gap-2.5'}
        role={checkout ? 'radiogroup' : undefined}
        aria-label={checkout ? 'Payment method' : undefined}
      >
        {methods.map((method) => {
          const isSelected = selectedProvider === method.id
          const isDisabled = disabled || Boolean(method.blocked)

          if (checkout) {
            const isCard = method.id === 'ocean_card'
            return (
              <div
                key={method.id}
                className={styles.option}
                data-selected={isSelected}
              >
                <label>
                  <input
                    type="radio"
                    name="card_payment_method"
                    value={method.id}
                    aria-checked={isSelected}
                    checked={isSelected}
                    disabled={isDisabled}
                    data-testid={`card-payment-method-${method.id}`}
                    onChange={() => onSelectProvider(method.id)}
                  />
                  <span>{method.checkoutTitle}</span>
                  {(!isCard || !isSelected) && (
                    <span className={styles.methodLogo} aria-hidden="true">
                      <InstallmentBadge provider={method.logoProvider} compact />
                    </span>
                  )}
                  {method.unavailableLabel ? (
                    <small>{method.unavailableLabel}</small>
                  ) : null}
                </label>
                {hideBillingForm && isSelected && !method.blocked ? (
                  <div className={styles.detail}>
                    {renderSelectedDetail ? (
                      renderSelectedDetail(method.id)
                    ) : (
                      <>
                        {isCard ? (
                          <div className={styles.brands}>
                            <InstallmentBadge provider={method.logoProvider} />
                          </div>
                        ) : null}
                        <p>{method.checkoutDetailNote}</p>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            )
          }

          return (
            <button
              key={method.id}
              type="button"
              data-testid={`card-payment-method-${method.id}`}
              disabled={isDisabled}
              onClick={() => onSelectProvider(method.id)}
              aria-pressed={isSelected}
              className={`w-full text-left rounded-xl border p-4 transition-all ${
                isSelected
                  ? 'border-[#0B0B0B] bg-[#F7F6F3] ring-1 ring-[#0B0B0B]'
                  : isDisabled
                    ? 'border-[#E5E2DC] bg-[#F7F6F3] opacity-60 cursor-not-allowed'
                    : 'border-[#E5E2DC] bg-white hover:border-[#0B0B0B] cursor-pointer'
              }`}
            >
              <div className="flex items-start gap-3">
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    isSelected
                      ? 'border-[#0B0B0B] bg-[#0B0B0B]'
                      : 'border-[#A3A3A3] bg-white'
                  }`}
                >
                  {isSelected ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-white" />
                  ) : null}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#0B0B0B]">
                      {method.title}
                    </span>
                    {method.badge ? (
                      <Badge variant={oceanBlocked || oceanAdvisory ? 'dark' : 'neutral'}>
                        {method.badge}
                      </Badge>
                    ) : null}
                    {method.unavailableLabel ? (
                      <Badge variant="neutral">{method.unavailableLabel}</Badge>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-[#595959] leading-relaxed">
                    {method.subtitle}
                  </p>
                </div>
                <span className="shrink-0" aria-hidden="true">
                  <InstallmentBadge provider={method.logoProvider} compact />
                </span>
              </div>
            </button>
          )
        })}
      </div>

      {hideApplePayForIosIab && !oceanBlocked ? (
        <p className="text-xs text-[#737373] leading-relaxed px-1">
          Prefer Apple Pay? Open this link in Safari via the menu above.
        </p>
      ) : null}

      {showBillingForm && billingAddress ? (
        <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:p-5 space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-[#0B0B0B]">
              Cardholder Billing Details
            </h4>
            <p className="mt-0.5 text-xs text-[#595959]">
              {requireBillingEmail
                ? 'Required by the payment processor for verification. Enter the payer’s billing details.'
                : 'Required by the payment processor for verification. When email notifications are enabled, a payment receipt is sent to the order’s contact email.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              id="billing-first-name"
              label="First Name *"
              type="text"
              required
              maxLength={50}
              autoComplete="given-name"
              value={billingAddress.first_name}
              onChange={(e) => updateField('first_name', e.target.value)}
              disabled={disabled}
              placeholder="Evelyn"
              error={billingErrors.first_name}
            />
            <Input
              id="billing-last-name"
              label="Last Name *"
              type="text"
              required
              maxLength={50}
              autoComplete="family-name"
              value={billingAddress.last_name}
              onChange={(e) => updateField('last_name', e.target.value)}
              disabled={disabled}
              placeholder="Sterling"
              error={billingErrors.last_name}
            />
          </div>

          {requireBillingEmail ? (
            <Input
              id="billing-email"
              label="Cardholder Email *"
              type="email"
              inputMode="email"
              required
              maxLength={50}
              autoComplete="email"
              value={billingAddress.email ?? ''}
              onChange={(e) => updateField('email', e.target.value)}
              disabled={disabled}
              placeholder="you@example.com"
              hint="Used solely for payment processor verification — does not need to match the order owner’s email."
              error={billingErrors.email}
            />
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              id="billing-phone"
              label="Phone Number *"
              type="tel"
              required
              maxLength={50}
              autoComplete="tel"
              value={billingAddress.phone}
              onChange={(e) => updateField('phone', e.target.value)}
              disabled={disabled}
              placeholder="+1 (212) 555-0194"
              error={billingErrors.phone}
            />
            <Select
              id="billing-country"
              label="Country / Region *"
              autoComplete="country"
              value={countryCode}
              onChange={(e) => updateField('country_code', e.target.value)}
              disabled={disabled}
              error={billingErrors.country_code}
            >
              <optgroup label="Popular Markets">
                {PRIMARY_COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </optgroup>
              <optgroup label="All Countries &amp; Regions">
                {OTHER_COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </optgroup>
            </Select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              id="billing-address-1"
              label="Street Address *"
              type="text"
              required
              maxLength={500}
              autoComplete="address-line1"
              value={billingAddress.address_1}
              onChange={(e) => updateField('address_1', e.target.value)}
              disabled={disabled}
              placeholder="725 Fifth Avenue"
              error={billingErrors.address_1}
            />
            <Input
              id="billing-address-2"
              label="Apartment, Suite, Unit (Optional)"
              type="text"
              maxLength={250}
              autoComplete="address-line2"
              value={billingAddress.address_2 ?? ''}
              onChange={(e) => updateField('address_2', e.target.value)}
              disabled={disabled}
              placeholder="Suite 1400"
              error={billingErrors.address_2}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              id="billing-city"
              label={requireCityAndPostal ? 'City *' : 'City'}
              type="text"
              required={requireCityAndPostal}
              maxLength={500}
              autoComplete="address-level2"
              value={billingAddress.city ?? ''}
              onChange={(e) => updateField('city', e.target.value)}
              disabled={disabled}
              placeholder="New York"
              error={billingErrors.city}
            />
            <Input
              id="billing-province"
              label={stateRequired ? 'State / Province *' : 'State / Province'}
              type="text"
              required={stateRequired}
              maxLength={100}
              autoComplete="address-level1"
              value={billingAddress.province ?? ''}
              onChange={(e) => updateField('province', e.target.value)}
              disabled={disabled}
              placeholder={
                countryCode === 'CA'
                  ? 'ON'
                  : countryCode === 'US'
                    ? 'NY'
                    : 'Region / Province'
              }
              error={billingErrors.province}
            />
            <Input
              id="billing-postal-code"
              label={requireCityAndPostal ? 'ZIP / Postal Code *' : 'ZIP / Postal Code'}
              type="text"
              required={requireCityAndPostal}
              maxLength={50}
              autoComplete="postal-code"
              value={billingAddress.postal_code ?? ''}
              onChange={(e) => updateField('postal_code', e.target.value)}
              disabled={disabled}
              placeholder={countryCode === 'US' ? '10022' : 'Postal Code'}
              error={billingErrors.postal_code}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
