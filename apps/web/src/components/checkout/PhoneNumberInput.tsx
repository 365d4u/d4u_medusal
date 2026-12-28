'use client'

import { AlertCircle, ChevronDown } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { getPhoneCountryCallingCode } from '@/lib/checkout-validation'
import {
  DIAL_COUNTRY_DATA,
  detectDialCountryFromInternationalPhone,
  extractDisplayLocalPhone,
  normalizeDialCountryCode,
  phonePlaceholderForCountry,
} from '@/lib/phone-input'
import { CheckoutFieldErrorText } from './CheckoutValidationUI'

export {
  detectDialCountryFromInternationalPhone,
  extractDisplayLocalPhone,
  normalizeDialCountryCode,
  phonePlaceholderForCountry,
}

export interface PhoneNumberInputProps {
  id: string
  label: string
  value: string
  countryCode: string
  required?: boolean
  maxLength?: number
  autoComplete?: string
  error?: string | null
  errorId?: string
  disabled?: boolean
  'aria-invalid'?: boolean
  'aria-describedby'?: string
  onChange: (nextValue: string) => void
  onBlur?: (currentValue: string) => void
}

/**
 * Monochrome luxury phone input with compact country calling-code selector.
 * Automatically tracks the shipping/billing country unless manually overridden
 * or an international "+..." phone number is pasted/restored.
 */
export function PhoneNumberInput({
  id,
  label,
  value,
  countryCode,
  required = true,
  maxLength = 50,
  autoComplete = 'tel',
  error,
  errorId,
  disabled = false,
  onChange,
  onBlur,
  ...ariaProps
}: PhoneNumberInputProps) {
  const normalizedAddressCountry = normalizeDialCountryCode(countryCode)
  const detectedFromValue = useMemo(
    () => detectDialCountryFromInternationalPhone(value, normalizedAddressCountry),
    [value, normalizedAddressCountry]
  )
  const [manualDialCountry, setManualDialCountry] = useState<string | null>(null)

  useEffect(() => {
    if (detectedFromValue && manualDialCountry && detectedFromValue !== manualDialCountry) {
      setManualDialCountry(detectedFromValue)
    }
  }, [detectedFromValue, manualDialCountry])

  const activeDialCountry =
    detectedFromValue ?? manualDialCountry ?? normalizedAddressCountry
  const activeOption =
    DIAL_COUNTRY_DATA.byCode.get(activeDialCountry) ??
    DIAL_COUNTRY_DATA.byCode.get('US')!
  const addressCallingCode = getPhoneCountryCallingCode(normalizedAddressCountry)
  const displayLocal = extractDisplayLocalPhone(value, activeDialCountry)
  const placeholder = phonePlaceholderForCountry(activeDialCountry)

  const hasError = Boolean(error)
  const resolvedErrorId = errorId || `${id}-error`
  const ariaInvalid = hasError ? true : ariaProps['aria-invalid']
  const ariaDescribedBy = hasError ? resolvedErrorId : ariaProps['aria-describedby']

  const handleDialCountryChange = (nextCountry: string) => {
    const normalized = normalizeDialCountryCode(nextCountry)
    setManualDialCountry(normalized === normalizedAddressCountry ? null : normalized)
    const nextCallingCode = getPhoneCountryCallingCode(normalized)
    const localTrimmed = displayLocal.trim()
    if (!localTrimmed || !nextCallingCode) {
      return
    }
    const nextAddressCC = getPhoneCountryCallingCode(normalizedAddressCountry)
    if (nextCallingCode === nextAddressCC && !value.trim().startsWith('+')) {
      onChange(displayLocal)
    } else {
      onChange(`+${nextCallingCode} ${localTrimmed}`)
    }
  }

  const handleLocalChange = (raw: string) => {
    if (!raw.trim()) {
      onChange(raw)
      return
    }
    const trimmed = raw.trim()
    if (trimmed.startsWith('+')) {
      const detected = detectDialCountryFromInternationalPhone(
        trimmed,
        activeDialCountry
      )
      if (detected) {
        setManualDialCountry(detected === normalizedAddressCountry ? null : detected)
      }
      onChange(trimmed)
      return
    }
    const shouldPrefix =
      Boolean(activeOption.callingCode) &&
      (activeOption.callingCode !== addressCallingCode ||
        manualDialCountry !== null ||
        value.trim().startsWith('+'))
    if (shouldPrefix) {
      onChange(`+${activeOption.callingCode} ${raw}`)
    } else {
      onChange(raw)
    }
  }

  const shellBorder = hasError
    ? 'border-[1.5px] border-[#B91C1C] bg-[#FEF2F2] focus-within:border-2 focus-within:border-[#B91C1C] focus-within:shadow-[0_0_0_3px_#FEE2E2]'
    : 'border border-[#D4D2CC] bg-white hover:border-[#8C8A84] focus-within:border-[1.5px] focus-within:border-[#0B0B0B] focus-within:shadow-[0_0_0_3px_#E5E2DC]'

  return (
    <div className="min-w-0">
      <div
        className={`relative flex h-[52px] lg:h-[56px] w-full items-stretch rounded-[8px] transition-colors ${shellBorder} ${
          disabled ? 'bg-[#F7F6F3] border-[#E5E2DC] text-[#737373] cursor-not-allowed' : ''
        }`}
      >
        <div className="relative flex shrink-0 items-center border-r border-[#E5E2DC]">
          <span
            aria-hidden="true"
            className={`pointer-events-none flex items-center gap-1 pl-2.5 pr-1.5 text-xs lg:text-sm font-medium tabular-nums select-none ${
              disabled ? 'text-[#737373]' : 'text-[#111111]'
            }`}
          >
            <span>{activeOption.code}</span>
            <span className="text-[#595959]">+{activeOption.callingCode}</span>
            <ChevronDown className="size-3.5 text-[#595959]" strokeWidth={1.75} />
          </span>
          <select
            id={`${id}-country`}
            data-testid={`${id}-country`}
            aria-label="Phone country code"
            disabled={disabled}
            value={activeOption.code}
            onChange={(e) => handleDialCountryChange(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          >
            <optgroup label="Popular">
              {DIAL_COUNTRY_DATA.primary.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code} +{c.callingCode})
                </option>
              ))}
            </optgroup>
            <optgroup label="All countries / regions">
              {DIAL_COUNTRY_DATA.other.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code} +{c.callingCode})
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <label htmlFor={id} className="relative flex-1 min-w-0">
          <span
            className={`absolute left-3 top-1.5 text-[11px] lg:text-xs pointer-events-none ${
              hasError ? 'text-[#991B1B] font-medium' : 'text-[#595959]'
            }`}
          >
            {label}
          </span>
          <input
            id={id}
            data-testid={id}
            type="tel"
            inputMode="tel"
            autoComplete={autoComplete}
            required={required}
            disabled={disabled}
            maxLength={maxLength}
            placeholder={placeholder}
            aria-required={required || undefined}
            aria-invalid={ariaInvalid}
            aria-describedby={ariaDescribedBy}
            value={displayLocal}
            onChange={(e) => handleLocalChange(e.target.value)}
            onBlur={() => onBlur?.(value)}
            className={`block h-full w-full bg-transparent pl-3 pt-4 text-base text-[#111111] placeholder:text-[#8C8A84] focus:outline-none disabled:text-[#737373] disabled:cursor-not-allowed scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0 ${
              hasError ? 'pr-9' : 'pr-3'
            }`}
          />
          {hasError ? (
            <AlertCircle
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 size-4 text-[#B91C1C]"
              strokeWidth={2}
              aria-hidden="true"
            />
          ) : null}
        </label>
      </div>
      <CheckoutFieldErrorText id={resolvedErrorId} message={error} />
    </div>
  )
}
