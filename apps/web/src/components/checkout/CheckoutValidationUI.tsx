'use client'

import { AlertCircle } from 'lucide-react'
import {
  formatSummaryBannerMessage,
  type ValidationIssue,
} from '@/lib/checkout-validation'

export interface CheckoutValidationSummaryBannerProps {
  issues: readonly ValidationIssue[]
  onJumpToFirst: () => void
  id?: string
  testId?: string
  announce?: boolean
}

export function CheckoutValidationSummaryBanner({
  issues,
  onJumpToFirst,
  id,
  testId = 'checkout-validation-summary',
  announce = true,
}: CheckoutValidationSummaryBannerProps) {
  if (issues.length === 0) return null
  return (
    <div
      id={id}
      data-testid={testId}
      role={announce ? 'alert' : 'status'}
      aria-live={announce ? 'assertive' : 'polite'}
      aria-atomic="true"
      className="relative overflow-hidden rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] pl-4 pr-3.5 py-3 flex flex-wrap items-center justify-between gap-2.5 before:content-[''] before:absolute before:inset-y-0 before:left-0 before:w-[3.5px] before:bg-[#B91C1C]"
    >
      <div className="flex items-center gap-2 text-[13px] sm:text-sm font-semibold text-[#991B1B] min-w-0">
        <AlertCircle
          className="size-4 shrink-0 text-[#B91C1C]"
          strokeWidth={2}
          aria-hidden="true"
        />
        <span className="tabular-nums">
          {formatSummaryBannerMessage(issues.length)}
        </span>
      </div>
      <button
        type="button"
        onClick={onJumpToFirst}
        data-testid={`${testId}-jump`}
        className="text-xs sm:text-[13px] font-semibold text-[#991B1B] underline underline-offset-[3px] hover:text-[#7F1D1D] whitespace-nowrap cursor-pointer"
      >
        Jump to first field →
      </button>
    </div>
  )
}

export function CheckoutFieldErrorText({
  id,
  message,
}: {
  id: string
  message?: string | null
}) {
  if (!message) return null
  return (
    <p
      id={id}
      data-testid={id}
      className="mt-1.5 flex items-start gap-1.5 text-xs font-medium leading-[1.4] text-[#B91C1C]"
    >
      <AlertCircle
        className="size-3.5 shrink-0 mt-[1px] text-[#B91C1C]"
        strokeWidth={2}
        aria-hidden="true"
      />
      <span>{message}</span>
    </p>
  )
}
