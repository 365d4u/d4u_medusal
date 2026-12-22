import Image from 'next/image'
import Link from 'next/link'
import { AlertCircle, Award, ChevronDown, Package, ShieldCheck } from 'lucide-react'
import { useState, type InputHTMLAttributes } from 'react'
import type { StorefrontCartAddress } from '@/lib/cart-api'
import {
  CA_PROVINCES,
  isSubmitTriggerTarget,
  type CheckoutAddressErrors,
  type CheckoutAddressFieldKey,
} from '@/lib/checkout-validation'
import { checkoutUI } from './CheckoutLayout'
import { CheckoutFieldErrorText } from './CheckoutValidationUI'
import { states } from '@/lib/us-states'

export function CheckoutPerks() {
  return (
    <div className="flex items-center justify-between gap-1">
      {([[Package, 'Free', 'shipping'], [ShieldCheck, '14-day', 'returns'], [Award, '1.5-year', 'warranty']] as const).map(([Icon, title, line]) => (
        <div key={String(title)} className="flex items-center gap-1 rounded-md bg-[#f6f6f6] py-2 px-1.5 sm:px-2 xl:px-3 min-w-0">
          <Icon strokeWidth={1.6} className="size-4 sm:size-5 xl:size-6" aria-hidden />
          <span className="text-[9px] sm:text-[10px] xl:text-[11px] font-bold uppercase leading-[1.12]">{String(title)}<br />{String(line)}</span>
        </div>
      ))}
    </div>
  )
}

export function CheckoutReviews() {
  return (
    <div className="mt-10 space-y-6">
      <CheckoutPerks />
      {['Trinae', 'Quis'].map((name,i) => (
        <Image key={name} src={`/brand/checkout/p${i+1}.png`} width={751} height={506} unoptimized
          alt={`Trustpilot review by ${name}`} className="w-full h-auto" />
      ))}
      <details open className="group bg-[#f8f9fa] border border-[#e9ecef] rounded-xl text-[13px] text-[#374151]">
        <summary className="flex gap-3 items-center cursor-pointer p-3 text-sm font-semibold text-[#111]">
          <ShieldCheck className="size-8 p-1.5 rounded-full bg-[#e8f5e8] text-[#28a745]" />
          365d4u Guarantee
          <ChevronDown className="ml-auto size-5 group-open:rotate-180" />
        </summary>
        <p className="m-0 p-4 border-t border-[#e9ecef] leading-relaxed">
          We stand behind the quality of our jewelry. For details about repairs, replacements and our 1.5-year limited warranty, see our{' '}
          <Link href="/refund_returns" className="underline" target="_blank">Refund &amp; Warranty policy</Link>.
        </p>
      </details>
    </div>
  )
}

export const fieldStyle =
  'block w-full h-[52px] lg:h-[56px] rounded-[8px] border border-[#D4D2CC] bg-white px-3 pt-4 text-base text-[#111111] transition-colors hover:border-[#8C8A84] focus:outline-none focus:border-[1.5px] focus:border-[#0B0B0B] focus:shadow-[0_0_0_3px_#E5E2DC] aria-[invalid=true]:border-[1.5px] aria-[invalid=true]:border-[#B91C1C] aria-[invalid=true]:bg-[#FEF2F2] aria-[invalid=true]:focus:border-2 aria-[invalid=true]:focus:border-[#B91C1C] aria-[invalid=true]:focus:shadow-[0_0_0_3px_#FEE2E2] disabled:bg-[#F7F6F3] disabled:border-[#E5E2DC] disabled:text-[#737373] disabled:cursor-not-allowed scroll-mt-36 lg:scroll-mt-44'

export function CheckoutField({
  id,
  label,
  error,
  errorId,
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  id: string
  label: string
  error?: string | null
  errorId?: string
}) {
  const hasError = Boolean(error)
  const resolvedErrorId = errorId || `${id}-error`
  const ariaInvalid = hasError ? true : props['aria-invalid']
  const ariaDescribedBy = hasError ? resolvedErrorId : props['aria-describedby']

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="relative block min-w-0">
        <input
          {...props}
          id={id}
          data-testid={id}
          placeholder=" "
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          aria-required={props.required || undefined}
          className={`${fieldStyle} peer placeholder:text-transparent ${hasError ? 'pr-9' : ''} ${className}`}
        />
        <span
          className={`absolute left-3 top-1.5 text-[11px] lg:text-xs transition-all pointer-events-none peer-placeholder-shown:top-3.5 peer-placeholder-shown:text-sm lg:peer-placeholder-shown:top-4 lg:peer-placeholder-shown:text-base peer-focus:top-1.5 peer-focus:text-[11px] lg:peer-focus:text-xs ${
            hasError
              ? 'text-[#991B1B] font-medium'
              : 'text-[#595959] peer-focus:text-[#0B0B0B]'
          }`}
        >
          {label}
        </span>
        {hasError ? (
          <AlertCircle
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 size-4 text-[#B91C1C]"
            strokeWidth={2}
            aria-hidden="true"
          />
        ) : null}
      </label>
      <CheckoutFieldErrorText id={resolvedErrorId} message={error} />
    </div>
  )
}

type Address = StorefrontCartAddress
export function CheckoutAddress({
  kind,
  value,
  countries,
  onChange,
  onFieldBlur,
  saved,
  errors = {},
  invalidId,
}: {
  kind: 'shipping' | 'billing'
  value: Address
  countries: { iso_2: string; display_name: string }[]
  onChange: (data: Address) => void
  onFieldBlur?: (key: CheckoutAddressFieldKey, value: string) => void
  saved: boolean
  errors?: CheckoutAddressErrors
  invalidId?: string
}) {
  const [editing, setEditing] = useState(false)
  const [apartment, setApartment] = useState(false)
  const us = value.country_code === 'US'
  const ca = value.country_code === 'CA'
  const regions = us ? states : ca ? CA_PROVINCES : null
  const hasVisibleError = Object.values(errors).some(Boolean)

  const edit = (next: Address) => {
    setEditing(true)
    onChange(next)
  }

  const field = (
    key: CheckoutAddressFieldKey,
    label: string,
    autoComplete: string,
    required = true
  ) => {
    const id = kind + '-' + key.replaceAll('_', '-')
    const err = errors[key]
    const fallbackInvalid =
      !err && invalidId === id
        ? { 'aria-invalid': true as const, 'aria-describedby': 'checkout-required-message' }
        : {}
    return (
      <CheckoutField
        id={id}
        label={required ? label + ' *' : label}
        type={key === 'phone' ? 'tel' : 'text'}
        error={err}
        errorId={`${id}-error`}
        {...fallbackInvalid}
        autoComplete={kind + ' ' + autoComplete}
        required={required}
        value={value[key]}
        onChange={(e) => edit({ ...value, [key]: e.target.value })}
        onBlur={(e) => {
          if (isSubmitTriggerTarget(e.relatedTarget)) return
          onFieldBlur?.(key, e.target.value)
        }}
      />
    )
  }

  const countryId = `${kind}-country`
  const countryErr = errors.country_code
  const provinceId = `${kind}-province`
  const provinceErr = errors.province

  return (
    <section className="flex flex-col gap-3 lg:gap-4">
      <h2 className={checkoutUI.heading}>{kind === 'shipping' ? 'Delivery' : 'Billing address'}</h2>
      <p className="m-0 text-[13px] lg:text-base text-[#595959]">
        {kind === 'shipping'
          ? 'Enter the address where you want your order delivered.'
          : 'Enter the billing address that matches your payment method.'}
      </p>
      {saved && !editing && !hasVisibleError ? (
        <div className="flex justify-between items-start border border-[#E5E2DC] rounded-[8px] bg-[#F7F6F3] p-4 text-sm">
          <div className="min-w-0 break-words">
            <strong>{value.first_name} {value.last_name}</strong><br />
            {[value.address_1, value.address_2, value.city, value.province, value.postal_code,
              countries.find((c) => c.iso_2.toUpperCase() === value.country_code)?.display_name || value.country_code].filter(Boolean).join(', ')}
            <br />{value.phone}
          </div>
          <button type="button" className="ml-4 font-medium underline cursor-pointer" onClick={() => setEditing(true)}>Edit</button>
        </div>
      ) : (
        <div className="space-y-3 lg:space-y-4">
          <div className="min-w-0">
            <label className="relative block">
              <span
                className={`absolute left-3 top-1.5 text-[11px] lg:text-xs pointer-events-none ${
                  countryErr ? 'text-[#991B1B] font-medium' : 'text-[#595959]'
                }`}
              >
                Country/Region *
              </span>
              <select
                id={countryId}
                data-testid={countryId}
                className={fieldStyle}
                required
                aria-required="true"
                aria-invalid={countryErr ? true : invalidId === countryId ? true : undefined}
                aria-describedby={
                  countryErr
                    ? `${countryId}-error`
                    : invalidId === countryId
                      ? 'checkout-required-message'
                      : undefined
                }
                autoComplete={kind + ' country'}
                value={value.country_code}
                onChange={(e) =>
                  edit({
                    ...value,
                    country_code: e.target.value.toUpperCase(),
                    province: '',
                    postal_code: '',
                  })
                }
                onBlur={(e) => {
                  if (isSubmitTriggerTarget(e.relatedTarget)) return
                  onFieldBlur?.('country_code', e.target.value)
                }}
              >
                <option value="">Select a country or region</option>
                {countries.map((c) => (
                  <option key={c.iso_2} value={c.iso_2.toUpperCase()}>
                    {c.display_name} ({c.iso_2.toUpperCase()})
                  </option>
                ))}
              </select>
            </label>
            <CheckoutFieldErrorText id={`${countryId}-error`} message={countryErr} />
          </div>

          <div className="grid grid-cols-2 gap-2.5 lg:gap-4 items-start">
            {field('first_name', 'First name', 'given-name')}
            {field('last_name', 'Last name', 'family-name')}
          </div>

          {field('address_1', 'Address', 'address-line1')}

          {apartment || value.address_2 ? (
            field('address_2', 'Apartment, suite, etc. (optional)', 'address-line2', false)
          ) : (
            <button
              type="button"
              className="text-sm lg:text-base text-[#595959] hover:text-[#0B0B0B] cursor-pointer hover:underline"
              onClick={() => setApartment(true)}
            >
              + Add apartment, suite, etc.
            </button>
          )}

          <div className="grid grid-cols-2 gap-2.5 lg:gap-4 items-start">
            {field('city', 'City', 'address-level2')}
            {regions ? (
              <div className="min-w-0">
                <label className="relative block">
                  <span
                    className={`absolute left-3 top-1.5 text-[11px] lg:text-xs pointer-events-none ${
                      provinceErr ? 'text-[#991B1B] font-medium' : 'text-[#595959]'
                    }`}
                  >
                    {us ? 'State *' : 'Province *'}
                  </span>
                  <select
                    className={fieldStyle}
                    id={provinceId}
                    data-testid={provinceId}
                    required
                    aria-required="true"
                    aria-invalid={provinceErr ? true : invalidId === provinceId ? true : undefined}
                    aria-describedby={
                      provinceErr
                        ? `${provinceId}-error`
                        : invalidId === provinceId
                          ? 'checkout-required-message'
                          : undefined
                    }
                    autoComplete={kind + ' address-level1'}
                    value={value.province}
                    onChange={(e) => edit({ ...value, province: e.target.value })}
                    onBlur={(e) => {
                      if (isSubmitTriggerTarget(e.relatedTarget)) return
                      onFieldBlur?.('province', e.target.value)
                    }}
                  >
                    <option value="">{us ? 'Select state' : 'Select province'}</option>
                    {value.province && !Object.hasOwn(regions, value.province) ? (
                      <option value={value.province}>{value.province}</option>
                    ) : null}
                    {Object.entries(regions).map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <CheckoutFieldErrorText id={`${provinceId}-error`} message={provinceErr} />
              </div>
            ) : (
              field('province', 'State / Region (optional)', 'address-level1', false)
            )}
            {field(
              'postal_code',
              us ? 'ZIP Code' : ca ? 'Postal code' : 'Postal code (optional)',
              'postal-code',
              us || ca
            )}
            {field('phone', 'Phone', 'tel')}
          </div>
        </div>
      )}
    </section>
  )
}
