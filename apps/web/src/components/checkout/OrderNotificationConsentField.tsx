'use client'

import {
  ORDER_NOTIFICATION_CONSENT_COPY,
  ORDER_NOTIFICATION_CONSENT_DISCLOSURE,
} from '@/lib/checkout-validation'

export interface OrderNotificationConsentFieldProps {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

export function OrderNotificationConsentField({
  id,
  checked,
  onChange,
  disabled = false,
}: OrderNotificationConsentFieldProps) {
  const disclosureId = `${id}-disclosure`
  return (
    <label
      htmlFor={id}
      className={`relative flex items-start gap-3 rounded-[10px] border-[1.5px] px-3.5 py-3 transition-colors focus-within:ring-2 focus-within:ring-[#0b0b0b]/20 ${
        checked
          ? 'border-[#0b0b0b] bg-[#faf7f0]'
          : `border-[#d9d0c1] bg-[#faf8f4]${disabled ? '' : ' hover:border-[#9e9689]'}`
      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
    >
      <input
        id={id}
        data-testid={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-describedby={disclosureId}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
          checked
            ? 'border-[#0b0b0b] bg-[#0b0b0b] text-white'
            : 'border-[#b8b1a6] bg-[#ffffff] text-transparent'
        }`}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 6.2L4.9 8.6L9.5 3.6"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="min-w-0 flex-1 space-y-1.5">
        <span className="block text-[13.5px] font-semibold leading-[1.4] text-[#0b0b0b]">
          {ORDER_NOTIFICATION_CONSENT_COPY}
        </span>
        <span
          id={disclosureId}
          className="block text-[11.5px] leading-[1.45] text-[#6b655c]"
        >
          {ORDER_NOTIFICATION_CONSENT_DISCLOSURE}
        </span>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
            checked
              ? 'bg-[#f2eadb] text-[#7c6234]'
              : 'bg-[#f2efe9] text-[#756e64]'
          }`}
        >
          <svg
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <path
              d="M12.5 11.25H3.5L4.55 9.75V6.75C4.55 4.84 6.1 3.3 8 3.3C9.9 3.3 11.45 4.84 11.45 6.75V9.75L12.5 11.25Z"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M6.55 11.25C6.75 12.1 7.32 12.65 8 12.65C8.68 12.65 9.25 12.1 9.45 11.25"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <path
              d="M8 2.1V3.3"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
          <span>Design proofs &amp; tracking alerts</span>
        </span>
      </span>
    </label>
  )
}
