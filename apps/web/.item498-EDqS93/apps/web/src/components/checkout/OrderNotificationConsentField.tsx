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
    <div className="pt-0.5 space-y-1">
      <label
        htmlFor={id}
        className={`flex items-start gap-2.5 text-sm leading-snug text-[#111111] ${
          disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
        }`}
      >
        <input
          id={id}
          data-testid={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={disclosureId}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 rounded border-[#8C8A84] accent-[#0B0B0B]"
        />
        <span>{ORDER_NOTIFICATION_CONSENT_COPY}</span>
      </label>
      <p
        id={disclosureId}
        className="m-0 pl-6.5 text-xs leading-relaxed text-[#737373]"
      >
        {ORDER_NOTIFICATION_CONSENT_DISCLOSURE}
      </p>
    </div>
  )
}
