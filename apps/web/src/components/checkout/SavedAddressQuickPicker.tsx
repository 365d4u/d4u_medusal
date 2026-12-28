'use client'

import type { AccountAddress } from '@/lib/account-api'
import type { CheckoutAddressShape } from '@/lib/checkout-validation'
import { matchesSavedAccountAddress } from '@/lib/address-book-helpers'

export interface SavedAddressQuickPickerProps {
  addresses: readonly AccountAddress[]
  currentAddress: Partial<CheckoutAddressShape>
  disabled?: boolean
  onSelect: (address: AccountAddress) => void
  testId?: string
}

function formatSavedAddressPillLabel(addr: AccountAddress): {
  primary: string
  secondary: string
} {
  const fullName = [addr.first_name, addr.last_name]
    .map((part) => part?.trim() || '')
    .filter(Boolean)
    .join(' ')
  const primary =
    addr.address_name?.trim() ||
    fullName ||
    addr.address_1?.trim() ||
    'Saved address'
  const secondary = [addr.city?.trim(), addr.country_code?.trim()?.toUpperCase()]
    .filter(Boolean)
    .join(', ')
  return { primary, secondary }
}

/**
 * Compact monochrome luxury single-row capsule bar for one-click saved address
 * selection across /checkout, /pay/[token], /pay/deposit/[handle], and /payit.
 */
export function SavedAddressQuickPicker({
  addresses,
  currentAddress,
  disabled = false,
  onSelect,
  testId = 'saved-address-picker',
}: SavedAddressQuickPickerProps) {
  if (!addresses.length) return null

  return (
    <div
      data-testid={testId}
      className="rounded-[8px] border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2.5 space-y-2"
    >
      <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#595959]">
        Saved addresses
      </p>
      <div
        role="group"
        aria-label="Saved addresses"
        className="flex items-center gap-2 overflow-x-auto pb-0.5"
      >
        {addresses.map((addr) => {
          const isSelected = matchesSavedAccountAddress(currentAddress, addr)
          const { primary, secondary } = formatSavedAddressPillLabel(addr)
          return (
            <button
              key={addr.id}
              type="button"
              disabled={disabled}
              aria-pressed={isSelected}
              data-testid={`saved-address-pill-${addr.id}`}
              onClick={() => onSelect(addr)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                isSelected
                  ? 'border-[#0B0B0B] bg-[#0B0B0B] text-[#FFFFFF]'
                  : 'border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:border-[#0B0B0B]'
              }`}
            >
              <span>{primary}</span>
              {secondary ? (
                <span className={isSelected ? 'text-[#D4D2CC]' : 'text-[#595959]'}>
                  · {secondary}
                </span>
              ) : null}
              {addr.is_default_shipping ? (
                <span
                  className={`text-[10px] uppercase tracking-[0.08em] ${
                    isSelected ? 'text-[#D4D2CC]' : 'text-[#737373]'
                  }`}
                >
                  · Default
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function SaveAddressToAccountCheckbox({
  id,
  checked,
  onChange,
  disabled = false,
  label = 'Save this address to my account',
  testId = 'save-address-to-account',
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  label?: string
  testId?: string
}) {
  return (
    <label
      htmlFor={id}
      className="flex items-center gap-3 text-sm sm:text-base text-[#111111] cursor-pointer"
    >
      <input
        id={id}
        data-testid={testId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="size-5 shrink-0 accent-[#0B0B0B]"
      />
      <span>{label}</span>
    </label>
  )
}
;(SavedAddressQuickPicker as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
;(SaveAddressToAccountCheckbox as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
