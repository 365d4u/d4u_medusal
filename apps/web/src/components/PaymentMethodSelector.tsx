'use client'

import { useEffect, useState } from 'react'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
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
  disabled?: boolean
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
  disabled = false,
}: PaymentMethodSelectorProps) {
  const [applePaySupported, setApplePaySupported] = useState(false)
  const [applePayChecked, setApplePayChecked] = useState(false)

  useEffect(() => {
    const supported = detectApplePaySupport()
    setApplePaySupported(supported)
    setApplePayChecked(true)
    if (!supported && selectedProvider === 'ocean_applepay') {
      onSelectProvider('paypal_ppcp')
    }
  }, [selectedProvider, onSelectProvider])

  const showBillingForm = isOceanProvider(selectedProvider) && !oceanBlocked
  const countryCode = (billingAddress.country_code || 'US').toUpperCase()
  const stateRequired = countryCode === 'US' || countryCode === 'CA'

  const methods: Array<{
    id: CustomProvider
    title: string
    subtitle: string
    badge?: string
    unavailableLabel?: string
    blocked?: boolean
  }> = [
    {
      id: 'paypal_ppcp',
      title: 'PayPal',
      subtitle:
        'PayPal · Pay in Full or Pay Later / Pay in 4 inside PayPal',
      badge:
        oceanBlocked || oceanAdvisory ? 'Recommended' : 'Pay Later Inside',
    },
    {
      id: 'ocean_card',
      title: 'Credit or Debit Card',
      subtitle:
        'Visa, Mastercard, American Express · Encrypted hosted checkout',
      blocked: oceanBlocked,
      unavailableLabel: oceanBlocked ? 'Over Card Limit' : undefined,
    },
    {
      id: 'ocean_applepay',
      title: 'Apple Pay',
      subtitle:
        applePayChecked && !applePaySupported
          ? 'Available in Safari on supported Apple devices'
          : 'Express biometric checkout on supported Safari & Apple devices',
      blocked: oceanBlocked || !applePaySupported,
      unavailableLabel: oceanBlocked
        ? 'Over Card Limit'
        : applePayChecked && !applePaySupported
          ? 'Safari / Apple Device Only'
          : undefined,
    },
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
          const isSelected = selectedProvider === method.id
          const isDisabled = disabled || Boolean(method.blocked)

          return (
            <button
              key={method.id}
              type="button"
              disabled={isDisabled}
              onClick={() => onSelectProvider(method.id)}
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
              </div>
            </button>
          )
        })}
      </div>

      {showBillingForm ? (
        <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6]/75 p-4 sm:p-5 space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-[#0B0B0B]">
              Cardholder Billing Address
            </h4>
            <p className="mt-0.5 text-xs text-[#595959]">
              Required by the card processor for verification. When email notifications are enabled, a payment receipt is sent to the order&apos;s contact email.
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
