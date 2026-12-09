'use client'

import {
  isOceanProvider,
  type BillingAddressInput,
  type CustomProvider,
} from '@/lib/store-api'

interface PaymentMethodSelectorProps {
  selectedProvider: CustomProvider
  onSelectProvider: (provider: CustomProvider) => void
  oceanBlocked: boolean
  oceanLimitNotice?: string
  billingAddress: BillingAddressInput
  onChangeBillingAddress: (next: BillingAddressInput) => void
  disabled?: boolean
}

const COUNTRY_OPTIONS = [
  { code: 'US', label: 'United States' },
  { code: 'CA', label: 'Canada' },
  { code: 'GB', label: 'United Kingdom' },
  { code: 'AU', label: 'Australia' },
  { code: 'SG', label: 'Singapore' },
  { code: 'JP', label: 'Japan' },
]

export function PaymentMethodSelector({
  selectedProvider,
  onSelectProvider,
  oceanBlocked,
  oceanLimitNotice,
  billingAddress,
  onChangeBillingAddress,
  disabled = false,
}: PaymentMethodSelectorProps) {
  const showBillingForm = isOceanProvider(selectedProvider) && !oceanBlocked

  const methods: Array<{
    id: CustomProvider
    title: string
    subtitle: string
    badge?: string
    blocked?: boolean
  }> = [
    {
      id: 'paypal_ppcp',
      title: 'PayPal',
      subtitle: 'Express checkout with Buyer Protection & instant studio confirmation',
      badge: oceanBlocked ? 'Recommended' : undefined,
    },
    {
      id: 'paypal_pay_in_4',
      title: 'PayPal Pay Later / Pay in 4',
      subtitle: 'Flexible installments where eligible · Applied in full to your piece',
      badge: oceanBlocked ? 'Flexible Option' : 'Pay Later',
    },
    {
      id: 'ocean_card',
      title: 'Credit or Debit Card',
      subtitle: 'Visa, Mastercard, American Express · Encrypted hosted checkout',
      blocked: oceanBlocked,
    },
    {
      id: 'ocean_applepay',
      title: 'Apple Pay',
      subtitle: 'Express biometric checkout on supported Safari & Apple devices',
      blocked: oceanBlocked,
    },
  ]

  const updateField = (key: keyof BillingAddressInput, value: string) => {
    onChangeBillingAddress({ ...billingAddress, [key]: value })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-editorial text-lg text-[#171513]">
          Select Payment Method
        </h3>
        <span className="text-[11px] tracking-[0.12em] uppercase text-[#8C8377]">
          Encrypted Gateway
        </span>
      </div>

      {oceanBlocked ? (
        <div className="rounded-xl border border-[#C4A265]/50 bg-[#FEF6EB] p-3.5 text-xs sm:text-sm text-[#7A470E]">
          <p className="font-medium text-[#171513]">
            Single-Transaction Card Limit Applies
          </p>
          <p className="mt-1 leading-relaxed">
            {oceanLimitNotice ||
              'For higher-value bespoke transactions, Credit Card and Apple Pay are unavailable for this payment. Please complete checkout seamlessly with PayPal or PayPal Pay Later.'}
          </p>
        </div>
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
                  ? 'border-[#A88443] bg-[#F7F1E4]/45 ring-1 ring-[#A88443]'
                  : isDisabled
                    ? 'border-[#E8E2D8] bg-[#F5F1EA]/60 opacity-60 cursor-not-allowed'
                    : 'border-[#E8E2D8] bg-white hover:border-[#C4A265] cursor-pointer'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span
                    className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      isSelected
                        ? 'border-[#A88443] bg-[#A88443]'
                        : 'border-[#C4B9A8] bg-white'
                    }`}
                  >
                    {isSelected ? (
                      <span className="h-1.5 w-1.5 rounded-full bg-white" />
                    ) : null}
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-[#171513]">
                        {method.title}
                      </span>
                      {method.badge ? (
                        <span className="inline-flex items-center rounded-full bg-[#F7F1E4] border border-[#C4A265]/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#A88443]">
                          {method.badge}
                        </span>
                      ) : null}
                      {method.blocked ? (
                        <span className="inline-flex items-center rounded-full bg-[#F5F1EA] border border-[#E8E2D8] px-2 py-0.5 text-[10px] font-medium text-[#8C8377]">
                          Over Card Limit
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-[#5D564E]">
                      {method.subtitle}
                    </p>
                  </div>
                </div>
              </div>
            </button>
          )
        })}
      </div>

      {showBillingForm ? (
        <div className="rounded-xl border border-[#E8E2D8] bg-[#FAF8F5]/80 p-4 sm:p-5 space-y-4">
          <div>
            <h4 className="text-sm font-medium text-[#171513]">
              Cardholder Billing Address
            </h4>
            <p className="mt-0.5 text-xs text-[#8C8377]">
              Required for card fraud verification. Payment confirmations are emailed automatically to the address on your custom order.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                First Name *
              </label>
              <input
                type="text"
                required
                autoComplete="given-name"
                value={billingAddress.first_name}
                onChange={(e) => updateField('first_name', e.target.value)}
                disabled={disabled}
                placeholder="Evelyn"
                className="maison-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                Last Name *
              </label>
              <input
                type="text"
                required
                autoComplete="family-name"
                value={billingAddress.last_name}
                onChange={(e) => updateField('last_name', e.target.value)}
                disabled={disabled}
                placeholder="Sterling"
                className="maison-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                Phone Number *
              </label>
              <input
                type="tel"
                required
                autoComplete="tel"
                value={billingAddress.phone}
                onChange={(e) => updateField('phone', e.target.value)}
                disabled={disabled}
                placeholder="+1 (212) 555-0194"
                className="maison-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                Country / Region *
              </label>
              <select
                value={billingAddress.country_code || 'US'}
                onChange={(e) => updateField('country_code', e.target.value)}
                disabled={disabled}
                className="maison-input"
              >
                {COUNTRY_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label} ({c.code})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5D564E] mb-1">
              Street Address *
            </label>
            <input
              type="text"
              required
              autoComplete="address-line1"
              value={billingAddress.address_1}
              onChange={(e) => updateField('address_1', e.target.value)}
              disabled={disabled}
              placeholder="725 Fifth Avenue, Suite 1400"
              className="maison-input"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                City
              </label>
              <input
                type="text"
                autoComplete="address-level2"
                value={billingAddress.city ?? ''}
                onChange={(e) => updateField('city', e.target.value)}
                disabled={disabled}
                placeholder="New York"
                className="maison-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                State / Province
              </label>
              <input
                type="text"
                autoComplete="address-level1"
                value={billingAddress.province ?? ''}
                onChange={(e) => updateField('province', e.target.value)}
                disabled={disabled}
                placeholder="NY"
                className="maison-input"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5D564E] mb-1">
                ZIP / Postal Code
              </label>
              <input
                type="text"
                autoComplete="postal-code"
                value={billingAddress.postal_code ?? ''}
                onChange={(e) => updateField('postal_code', e.target.value)}
                disabled={disabled}
                placeholder="10022"
                className="maison-input"
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
