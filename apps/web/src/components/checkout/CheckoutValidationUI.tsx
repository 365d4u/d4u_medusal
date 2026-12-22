'use client'

import { AlertCircle } from 'lucide-react'
import {
  formatRemainingFieldsMessage,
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

export interface CheckoutMobileStickyBarProps {
  buttonLabel: string
  loading?: boolean
  disabled?: boolean
  issues: readonly ValidationIssue[]
  showIssues: boolean
  onSubmitClick: () => void
  onJumpNext: () => void
  testIdPrefix: string
}

/**
 * Solid monochrome mobile sticky Pay dock (100% opaque surfaces).
 * Uses type="button" to trigger the page's form submission without creating
 * duplicate button[type=submit] elements inside the form.
 */
export function CheckoutMobileStickyBar({
  buttonLabel,
  loading = false,
  disabled = false,
  issues,
  showIssues,
  onSubmitClick,
  onJumpNext,
  testIdPrefix,
}: CheckoutMobileStickyBarProps) {
  return (
    <div
      data-testid={`${testIdPrefix}-mobile-sticky-bar`}
      className="lg:hidden fixed inset-x-0 bottom-0 z-30 bg-white border-t border-[#E5E2DC] shadow-[0_-6px_18px_rgba(11,11,11,0.06)]"
    >
      {showIssues && issues.length > 0 ? (
        <div
          data-testid={`${testIdPrefix}-mobile-sticky-hint`}
          className="bg-[#FEF2F2] border-b border-[#FECACA] px-4 py-2 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold text-[#991B1B] min-w-0">
            <AlertCircle
              className="size-3.5 shrink-0 text-[#B91C1C]"
              strokeWidth={2}
              aria-hidden="true"
            />
            <span className="tabular-nums truncate">
              {formatRemainingFieldsMessage(issues.length)}
            </span>
          </span>
          <button
            type="button"
            onClick={onJumpNext}
            data-testid={`${testIdPrefix}-mobile-jump-next`}
            className="text-xs font-semibold text-[#991B1B] underline underline-offset-2 whitespace-nowrap cursor-pointer"
          >
            Jump to next →
          </button>
        </div>
      ) : null}
      <div className="px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          data-checkout-submit="true"
          disabled={disabled || loading}
          aria-busy={loading || undefined}
          onClick={onSubmitClick}
          data-testid={`${testIdPrefix}-mobile-pay-button`}
          className="w-full min-h-12 rounded-[8px] bg-[#0B0B0B] text-white text-[15px] font-semibold tracking-[-0.01em] px-5 py-3 flex items-center justify-center gap-2 hover:bg-[#262626] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer tabular-nums transition-colors"
        >
          {loading ? (
            <span
              aria-hidden="true"
              className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin"
            />
          ) : null}
          <span>{buttonLabel}</span>
        </button>
      </div>
    </div>
  )
}
