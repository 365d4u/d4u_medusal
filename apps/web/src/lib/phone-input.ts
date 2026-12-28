import { parsePhoneNumberFromString } from 'libphonenumber-js/min'
import { OTHER_COUNTRIES, PRIMARY_COUNTRIES } from './countries.ts'
import { getPhoneCountryCallingCode } from './checkout-validation.ts'

export interface PhoneDialCountryOption {
  code: string
  name: string
  callingCode: string
}

export const DIAL_COUNTRY_DATA = (() => {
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
  if (upper && DIAL_COUNTRY_DATA.byCode.has(upper)) return upper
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
  if (parsed?.country && DIAL_COUNTRY_DATA.byCode.has(parsed.country)) {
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
  const fallbackOpt = DIAL_COUNTRY_DATA.byCode.get(fallback)
  if (fallbackOpt && digits.startsWith(fallbackOpt.callingCode)) {
    return fallbackOpt.code
  }
  const match = DIAL_COUNTRY_DATA.byLongestPrefix.find((opt) =>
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
