'use client'

import { AlertCircle, ChevronDown } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { parsePhoneNumberFromString } from 'libphonenumber-js/min'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from '@/lib/countries'
import { getPhoneCountryCallingCode } from '@/lib/checkout-validation'
import { CheckoutFieldErrorText } from './CheckoutValidationUI'

export interface PhoneDialCountryOption {
  code: string
  name: string
  callingCode: string
}

const ALL_DIAL_COUNTRIES_CACHE = (() => {
  const toOption = (entry: { code: string; name: string }): PhoneDialCountryOption | null => {
    const callingCode = getPhoneCountryCallingCode(entry.code)
    if (!callingCode) return null
    return { code: entry.code, name: entry.name, callingCode }
  }
  const primary = PRIMARY_COUNTRIES.map(toOption).filter(
    (item): item is PhoneDialCountryOption => item !== null
  )
  const other = OTHER_COUNTRIES.map(toOption).filter(
    (item): item is PhoneDialCountryOption => item !== null
  )
  const byCode = new Map<string, PhoneDialCountryOption>()
  const ordered = [...primary, ...other]
  for (const item of ordered) byCode.set(item.code, item)
  // Longest calling code first for prefix matching while pasting/typing "+44..." etc.
  const byLongestPrefix = [...ordered].sort((a, b) => {
    if (b.callingCode.length !== a.callingCode.length) {
      return b.callingCode.length - a.callingCode.length
    }
    const aPrimary = PRIMARY_COUNTRIES.some((c) => c.code === a.code) ? 0 : 1
    const bPrimary = PRIMARY_COUNTRIES.some((c) => c.code === b.code) ? 0 : 1
    return aPrimary - bPrimary
  })
  return { primary, other, byCode, byLongestPrefix }
})()

const PHONE_PLACEHOLDERS: Record<string, string> = {
  US: '(310) 555-2345',
  CA: '(416) 555-2345',
  GB: '07911 123456',
  AU: '0412 345 678',
  NZ: '021 123 4567',
  SG: '9123 4567',
  HK: '9123 4567',
  TW: '0912 345 678',
  JP: '090-1234-5678',
  DE: '0151 23456789',
  FR: '06 12 34 56 78',
  AE: '050 123 4567',
  SA: '050 123 4567',
}

export function normalizeDialCountryCode(countryCode?: string): string {
  const upper = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : ''
  if (upper && ALL_DIAL_COUNTRIES_CACHE.byCode.has(upper)) return upper
  return 'US'
}

export function detectDialCountryFromInternationalPhone(
  value: string,
  fallbackCountry: string
): string | null {
  const trimmed = value.trim()
  if (!trimmed.startsWith('+')) return null
  const fallback = normalizeDialCountryCode(fallbackCountry)
  const parsed = parsePhoneNumberFromString(trimmed)
  if (parsed?.country && ALL_DIAL_COUNTRIES_CACHE.byCode.has(parsed.country)) {
    // Keep GB for shared +44 territories (GG/JE/IM) unless fallback is already that territory.
    if (
      parsed.countryCallingCode === '44' &&
      (parsed.country === 'GG' || parsed.country === 'JE' || parsed.country === 'IM') &&
      fallback !== parsed.country
    ) {
      return 'GB'
    }
    if (
      parsed.countryCallingCode === '1' &&
      parsed.country === 'US' &&
      fallback === 'CA'
    ) {
      return 'CA'
    }
    return parsed.country
  }
  const digits = trimmed.slice(1).replace(/\D/g, '')
  if (!digits) return null
  const fallbackOpt = ALL_DIAL_COUNTRIES_CACHE.byCode.get(fallback)
  if (fallbackOpt && digits.startsWith(fallbackOpt.callingCode)) {
    return fallbackOpt.code
  }
  const match = ALL_DIAL_COUNTRIES_CACHE.byLongestPrefix.find((opt) =>
    digits.startsWith(opt.callingCode)
  )
  return match?.code ?? null
}

export function extractDisplayLocalPhone(value: string, dialCountry: string): string {
  if (!value) return ''
  const trimmed = value.trim()
  if (!trimmed.startsWith('+')) return value
  const callingCode = getPhoneCountryCallingCode(dialCountry)
  if (!callingCode) return value
  const prefix = `+${callingCode}`
  if (!trimmed.startsWith(prefix)) return value
  const rest = trimmed.slice(prefix.length)
  if (rest === '') return ''
  if (/^[\s.-]/.test(rest)) {
    return rest.replace(/^[\s.-]+/, '')
  }
  if (/^\d{4,}$/.test(rest.replace(/\D/g, ''))) {
    return rest
  }
  return value
}

export function phonePlaceholderForCountry(dialCountry: string): string {
  return PHONE_PLACEHOLDERS[dialCountry] ?? 'Phone number'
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
    ALL_DIAL_COUNTRIES_CACHE.byCode.get(activeDialCountry) ??
    ALL_DIAL_COUNTRIES_CACHE.byCode.get('US')!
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
              {ALL_DIAL_COUNTRIES_CACHE.primary.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code} +{c.callingCode})
                </option>
              ))}
            </optgroup>
            <optgroup label="All countries / regions">
              {ALL_DIAL_COUNTRIES_CACHE.other.map((c) => (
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
