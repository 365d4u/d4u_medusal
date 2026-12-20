'use client'

import { useEffect, useState } from 'react'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
import {
  resolvePaymentMethodDisplay,
  type PaymentBadgeImage,
} from '@/lib/payment-methods-registry'
import {
  isOceanProvider,
  type BillingAddressInput,
  type BillingValidationErrors,
  type CustomProvider,
} from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Input, Select } from '@/components/ui/Input'

interface PaymentMethodSelectorProps {
  selectedProvider: CustomProvider
  onSelectProvider: (provider: CustomProvider) => void
  /** True ONLY when the backend rejected the current selection with 422 OCEAN_LIMIT_EXCEEDED. */
  oceanBlocked: boolean
  /** Advisory notice (e.g. card issued over typical card limit) without disabling Card/Apple Pay. */
  oceanAdvisory?: string | null
  oceanLimitNotice?: string
  billingAddress: BillingAddressInput
  onChangeBillingAddress: (next: BillingAddressInput) => void
  billingErrors?: BillingValidationErrors
  /** True on combined payment cards so Oceanpayment collects the actual payer's email. */
  requireBillingEmail?: boolean
  disabled?: boolean
  /**
   * Reserved extension slot for backend-returned BNPL methods (e.g. Klarna, Afterpay).
   * Empty by default so BNPL options never appear publicly until backend integration lands.
   */
  extraMethods?: ReadonlyArray<{
    id: string
    label?: string
    enabled: boolean
  }>
  selectedExtraProviderId?: string | null
  onSelectExtraProvider?: (providerId: string) => void
}

export function detectIosInAppBrowser(userAgent: string): boolean {
  if (!userAgent) return false
  const isIos = /iPhone|iPad|iPod/i.test(userAgent)
  if (!isIos) return false
  return /(Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|BytedanceWebview|musical_ly|TikTok|Snapchat|Line\/|MicroMessenger)/i.test(
    userAgent
  )
}

function detectApplePaySupport(): boolean {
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
  selectedProvider,
  onSelectProvider,
  oceanBlocked,
  oceanAdvisory,
  oceanLimitNotice,
  billingAddress,
  onChangeBillingAddress,
  billingErrors = {},
  requireBillingEmail = false,
  disabled = false,
  extraMethods = [],
  selectedExtraProviderId = null,
  onSelectExtraProvider,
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
    if (!supported && selectedProvider === 'ocean_applepay') {
      onSelectProvider('paypal_ppcp')
    }
  }, [selectedProvider, onSelectProvider])

  const showBillingForm = isOceanProvider(selectedProvider) && !oceanBlocked
  const countryCode = (billingAddress.country_code || 'US').toUpperCase()
  const stateRequired = countryCode === 'US' || countryCode === 'CA'
  const hideApplePayForIosIab = applePayChecked && !applePaySupported && isIosInApp

  const paypalDisplay = resolvePaymentMethodDisplay('paypal_ppcp')
  const applePayDisplay = resolvePaymentMethodDisplay('ocean_applepay')
  const cardDisplay = resolvePaymentMethodDisplay('ocean_card')

  interface SelectorOption {
    id: string
    customProvider?: CustomProvider
    title: string
    subtitle: string
    badge?: string
    blocked: boolean
    unavailableLabel?: string
    badges: readonly PaymentBadgeImage[]
    brandPillLabel?: string
    brandPillClassName?: string
  }

  const paypalOption: SelectorOption = {
    id: 'paypal_ppcp',
    customProvider: 'paypal_ppcp',
    title: 'PayPal & Pay in 4',
    subtitle:
      paypalDisplay.hostedSubtitle ?? paypalDisplay.subtitle,
    badge:
      oceanBlocked || oceanAdvisory ? 'Recommended' : 'Fastest Checkout',
    blocked: false,
    unavailableLabel: undefined,
    badges: paypalDisplay.badges,
  }

  const applePayOption: SelectorOption = {
    id: 'ocean_applepay',
    customProvider: 'ocean_applepay',
    title: applePayDisplay.defaultLabel,
    subtitle:
      applePayChecked && !applePaySupported
        ? 'Available in Safari on supported Apple devices'
        : applePayDisplay.subtitle,
    badge: applePaySupported && !oceanBlocked ? applePayDisplay.defaultBadge : undefined,
    blocked: oceanBlocked || !applePaySupported,
    unavailableLabel: oceanBlocked
      ? 'Over Card Limit'
      : applePayChecked && !applePaySupported
        ? 'Safari / Apple Device Only'
        : undefined,
    badges: applePayDisplay.badges,
  }

  const cardOption: SelectorOption = {
    id: 'ocean_card',
    customProvider: 'ocean_card',
    title: cardDisplay.defaultLabel,
    subtitle: cardDisplay.hostedSubtitle ?? cardDisplay.subtitle,
    badge: undefined,
    blocked: oceanBlocked,
    unavailableLabel: oceanBlocked ? 'Over Card Limit' : undefined,
    badges: cardDisplay.badges,
  }

  const extraOptions: SelectorOption[] = extraMethods
    .filter((method) => method.enabled)
    .map((method) => {
      const display = resolvePaymentMethodDisplay(method.id)
      return {
        id: method.id,
        title: method.label || display.defaultLabel,
        subtitle: display.hostedSubtitle ?? display.subtitle,
        badge: display.defaultBadge,
        blocked: display.subjectToOceanCardLimit ? oceanBlocked : false,
        unavailableLabel:
          display.subjectToOceanCardLimit && oceanBlocked
            ? 'Over Card Limit'
            : undefined,
        badges: display.badges,
        brandPillLabel: display.brandPillLabel,
        brandPillClassName: display.brandPillClassName,
      }
    })

  // Prioritize zero-form express methods (Apple Pay + PayPal / Pay in 4) at the top on mobile.
  // Hide Apple Pay automatically inside iOS social in-app browsers where ApplePaySession is unavailable.
  const methods: SelectorOption[] = [
    ...(hideApplePayForIosIab
      ? [paypalOption, cardOption]
      : applePaySupported && !oceanBlocked
        ? [applePayOption, paypalOption, cardOption]
        : [paypalOption, cardOption, applePayOption]),
    ...extraOptions,
  ]

  const updateField = (key: keyof BillingAddressInput, value: string) => {
    onChangeBillingAddress({ ...billingAddress, [key]: value })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base sm:text-lg font-semibold text-[#0B0B0B]">
          Select Payment Method
        </h3>
        <span className="text-[11px] font-medium tracking-[0.08em] uppercase text-[#737373]">
          Encrypted Checkout
        </span>
      </div>

      {oceanBlocked ? (
        <Alert variant="warning" title="Single-Transaction Card Limit Reached">
          {oceanLimitNotice ||
            'Your current payment total exceeds the single-transaction limit for Credit Card and Apple Pay. Please complete checkout with PayPal (including Pay Later inside PayPal) or adjust your selection.'}
        </Alert>
      ) : oceanAdvisory ? (
        <Alert variant="info" title="PayPal Recommended for Higher-Value Totals">
          {oceanAdvisory}
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-2.5">
        {methods.map((method) => {
          const isSelected = method.customProvider
            ? !selectedExtraProviderId && selectedProvider === method.customProvider
            : selectedExtraProviderId === method.id
          const isDisabled = disabled || Boolean(method.blocked)

          return (
            <button
              key={method.id}
              type="button"
              disabled={isDisabled}
              data-testid={`payment-selector-${method.id}`}
              onClick={() => {
                if (method.customProvider) {
                  onSelectProvider(method.customProvider)
                } else {
                  onSelectExtraProvider?.(method.id)
                }
              }}
              className={`w-full text-left rounded-xl border p-4 transition-all ${
                isSelected
                  ? 'border-[#0B0B0B] bg-[#F6F6F6] ring-1 ring-[#0B0B0B]'
                  : isDisabled
                    ? 'border-[#E5E5E5] bg-[#F6F6F6]/70 opacity-60 cursor-not-allowed'
                    : 'border-[#E5E5E5] bg-white hover:border-[#0B0B0B] cursor-pointer'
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
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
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
                    {method.badges.length === 1 ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={method.badges[0].src}
                        alt={method.badges[0].alt}
                        width={100}
                        height={64}
                        loading="eager"
                        decoding="async"
                        className="h-[22px] w-auto aspect-[100/64] shrink-0 rounded-[4px] border border-[#E5E5E5] bg-white block"
                      />
                    ) : method.brandPillLabel ? (
                      <span
                        className={`inline-flex shrink-0 items-center rounded-[4px] px-2 py-0.5 text-[11px] font-bold tracking-[0.01em] ${
                          method.brandPillClassName ||
                          'bg-[#F6F6F6] text-[#0B0B0B] border border-[#E5E5E5]'
                        }`}
                      >
                        {method.brandPillLabel}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-[#595959] leading-relaxed">
                    {method.subtitle}
                  </p>
                  {method.badges.length > 1 ? (
                    <div
                      className="mt-2.5 flex flex-wrap items-center gap-1.5"
                      data-testid={`payment-selector-badges-${method.id}`}
                    >
                      {method.badges.map((badge) => (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          key={badge.id}
                          src={badge.src}
                          alt={badge.alt}
                          width={100}
                          height={64}
                          loading="eager"
                          decoding="async"
                          className="h-[20px] sm:h-[22px] w-auto aspect-[100/64] shrink-0 rounded-[4px] border border-[#E5E5E5] bg-white block"
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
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

      {showBillingForm ? (
        <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6]/75 p-4 sm:p-5 space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-[#0B0B0B]">
              Cardholder Billing Details
            </h4>
            <p className="mt-0.5 text-xs text-[#595959]">
              {requireBillingEmail
                ? 'Required by the card processor for payment verification. Enter the cardholder’s own billing details.'
                : 'Required by the card processor for verification. When email notifications are enabled, a payment receipt is sent to the order’s contact email.'}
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
              hint="Used solely for card processor verification — does not need to match the order owner’s email."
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
              label="City"
              type="text"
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
              label="ZIP / Postal Code"
              type="text"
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
