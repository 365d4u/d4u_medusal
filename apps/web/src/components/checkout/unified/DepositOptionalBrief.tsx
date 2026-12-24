'use client'

import type {
  SelfServeDepositBriefErrors,
  SelfServeDepositBriefField,
  SelfServeDepositBriefInput,
} from '@/lib/self-serve-deposit'

export interface DepositOptionalBriefProps {
  open: boolean
  onToggle: (open: boolean) => void
  brief: SelfServeDepositBriefInput
  errors: SelfServeDepositBriefErrors
  disabled: boolean
  onChange: (field: SelfServeDepositBriefField, value: string) => void
}

export function DepositOptionalBrief({
  open,
  onToggle,
  brief,
  errors,
  disabled,
  onChange,
}: DepositOptionalBriefProps) {
  return (
    <details
      data-testid="deposit-optional-brief"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
      className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3"
    >
      <summary className="cursor-pointer select-none text-sm font-medium text-[#111111]">
        Add custom design notes (optional)
      </summary>
      <div className="mt-3 space-y-3 pt-2 border-t border-[#E5E2DC]">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="deposit-brief-metal"
              className="block text-xs font-medium text-[#333333]"
            >
              Metal preference
            </label>
            <input
              id="deposit-brief-metal"
              name="metal_preference"
              type="text"
              value={brief.metal_preference}
              disabled={disabled}
              onChange={(e) => onChange('metal_preference', e.target.value)}
              placeholder="e.g. 14K Yellow Gold, 925 Silver"
              aria-invalid={Boolean(errors.metal_preference)}
              className="w-full h-10 rounded-lg border border-[#D4D2CC] bg-white px-3 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
            />
            {errors.metal_preference ? (
              <p
                role="alert"
                data-testid="self-serve-error-metal_preference"
                className="m-0 text-xs font-medium text-[#B91C1C]"
              >
                {errors.metal_preference}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <label
              htmlFor="deposit-brief-size"
              className="block text-xs font-medium text-[#333333]"
            >
              Size / Length
            </label>
            <input
              id="deposit-brief-size"
              name="size_note"
              type="text"
              value={brief.size_note}
              disabled={disabled}
              onChange={(e) => onChange('size_note', e.target.value)}
              placeholder="e.g. Ring size 9, 20 in chain"
              aria-invalid={Boolean(errors.size_note)}
              className="w-full h-10 rounded-lg border border-[#D4D2CC] bg-white px-3 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
            />
            {errors.size_note ? (
              <p
                role="alert"
                data-testid="self-serve-error-size_note"
                className="m-0 text-xs font-medium text-[#B91C1C]"
              >
                {errors.size_note}
              </p>
            ) : null}
          </div>
        </div>
        <div className="space-y-1">
          <label
            htmlFor="deposit-brief-contact"
            className="block text-xs font-medium text-[#333333]"
          >
            Preferred contact
          </label>
          <input
            id="deposit-brief-contact"
            name="preferred_contact"
            type="text"
            value={brief.preferred_contact}
            disabled={disabled}
            onChange={(e) => onChange('preferred_contact', e.target.value)}
            placeholder="e.g. Text message, WhatsApp, or Email"
            aria-invalid={Boolean(errors.preferred_contact)}
            className="w-full h-10 rounded-lg border border-[#D4D2CC] bg-white px-3 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
          />
          {errors.preferred_contact ? (
            <p
              role="alert"
              data-testid="self-serve-error-preferred_contact"
              className="m-0 text-xs font-medium text-[#B91C1C]"
            >
              {errors.preferred_contact}
            </p>
          ) : null}
        </div>
        <div className="space-y-1">
          <label
            htmlFor="deposit-brief-notes"
            className="block text-xs font-medium text-[#333333]"
          >
            Design notes
          </label>
          <textarea
            id="deposit-brief-notes"
            name="notes"
            rows={3}
            value={brief.notes}
            disabled={disabled}
            onChange={(e) => onChange('notes', e.target.value)}
            placeholder="Share custom letters, logo details, stone choices, or inspiration (optional)"
            aria-invalid={Boolean(errors.notes)}
            className="w-full rounded-lg border border-[#D4D2CC] bg-white px-3 py-2 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none resize-y disabled:bg-[#F7F6F3]"
          />
          {errors.notes ? (
            <p
              role="alert"
              data-testid="self-serve-error-notes"
              className="m-0 text-xs font-medium text-[#B91C1C]"
            >
              {errors.notes}
            </p>
          ) : null}
        </div>
      </div>
    </details>
  )
}
