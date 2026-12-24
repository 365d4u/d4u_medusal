'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { PageContainer } from '@/components/layout/PageContainer'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { CheckoutTitle, checkoutUI } from '../CheckoutLayout'
import {
  CheckoutFieldErrorText,
  CheckoutValidationSummaryBanner,
} from '../CheckoutValidationUI'
import type { ValidationIssue } from '@/lib/checkout-validation'
import styles from '@/components/invoice/OrderPay.module.css'

export interface UnifiedCheckoutLayoutProps {
  title: ReactNode
  titleDetail?: ReactNode
  titleAccessory?: ReactNode
  testId?: string
  pageClassName?: string
  pageWidth?: 'default' | 'narrow'
  headSlot?: ReactNode
  banners?: ReactNode
  summary: ReactNode
  summaryFirst?: boolean
  children: ReactNode
}

/**
 * Shared two-column (desktop) / single-column (mobile) checkout shell.
 * Strictly solid surfaces (#ffffff / #0b0b0b / warm stone) with zero floating bottom bars.
 */
export function UnifiedCheckoutLayout({
  title,
  titleDetail,
  titleAccessory,
  testId,
  pageClassName,
  pageWidth,
  headSlot,
  banners,
  summary,
  summaryFirst = true,
  children,
}: UnifiedCheckoutLayoutProps) {
  return (
    <PageContainer
      maskSensitiveContent
      width={pageWidth}
      className={pageClassName ? `${pageClassName} ${checkoutUI.page}` : checkoutUI.page}
    >
      {headSlot}
      <div className="space-y-8 pb-8 lg:pb-0" data-testid={testId}>
        <CheckoutTitle detail={titleDetail} accessory={titleAccessory}>
          {title}
        </CheckoutTitle>
        {banners}
        <div className={checkoutUI.columns}>
          {summaryFirst ? (
            <>
              {summary}
              {children}
            </>
          ) : (
            <>
              {children}
              {summary}
            </>
          )}
        </div>
      </div>
    </PageContainer>
  )
}
;(UnifiedCheckoutLayout as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true

export interface UnifiedCheckoutLoadingStateProps {
  title: string
  subtitle: string
  action?: ReactNode
  testId?: string
  narrow?: boolean
}

export function UnifiedCheckoutLoadingState({
  title,
  subtitle,
  action,
  testId,
  narrow = false,
}: UnifiedCheckoutLoadingStateProps) {
  return (
    <Card
      padding="lg"
      className={`${narrow ? 'mx-auto max-w-xl ' : ''}text-center space-y-3`}
      data-testid={testId}
    >
      <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
      <p className="text-base font-semibold text-[#0B0B0B]">{title}</p>
      <p className="text-xs text-[#737373]">{subtitle}</p>
      {action ? <div className="pt-2">{action}</div> : null}
    </Card>
  )
}
;(UnifiedCheckoutLoadingState as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true

export interface UnifiedCheckoutStatusCardProps {
  eyebrow?: string
  badge?: { label: string; variant?: 'neutral' | 'warning' | 'success' | 'dark' }
  title: string
  body: ReactNode
  details?: ReactNode
  actions?: ReactNode
  testId?: string
}

export function UnifiedCheckoutStatusCard({
  eyebrow,
  badge,
  title,
  body,
  details,
  actions,
  testId,
}: UnifiedCheckoutStatusCardProps) {
  return (
    <Card
      padding="lg"
      className="mx-auto max-w-xl text-center space-y-5"
      data-testid={testId}
    >
      {eyebrow ? (
        <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
          {eyebrow}
        </p>
      ) : null}
      {badge ? (
        <Badge variant={badge.variant ?? 'neutral'}>{badge.label}</Badge>
      ) : null}
      <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">{title}</h1>
      <p className="text-sm text-[#595959] leading-relaxed">{body}</p>
      {details}
      {actions ? (
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          {actions}
        </div>
      ) : null}
    </Card>
  )
}
;(UnifiedCheckoutStatusCard as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true

export interface UnifiedCheckoutTermsRowProps {
  mode: 'checkbox' | 'notice'
  id?: string
  testId?: string
  checked?: boolean
  disabled?: boolean
  error?: string | null
  onChange?: (checked: boolean) => void
}

export function UnifiedCheckoutTermsRow({
  mode,
  id,
  testId,
  checked = true,
  disabled = false,
  error,
  onChange,
}: UnifiedCheckoutTermsRowProps) {
  if (mode === 'notice') {
    return (
      <p className="m-0 text-xs leading-relaxed text-[#595959]">
        By proceeding with your purchase, you agree to our{' '}
        <Link
          target="_blank"
          href="/terms-conditions"
          className="text-[#111111] underline underline-offset-2 transition-colors hover:text-[#595959]"
        >
          Terms and Conditions
        </Link>
        ,{' '}
        <Link
          target="_blank"
          href="/privacy-policy"
          className="text-[#111111] underline underline-offset-2 transition-colors hover:text-[#595959]"
        >
          Privacy Policy
        </Link>{' '}
        and{' '}
        <Link
          target="_blank"
          href="/refund_returns"
          className="text-[#111111] underline underline-offset-2 transition-colors hover:text-[#595959]"
        >
          Refund &amp; Warranty
        </Link>
        .
      </p>
    )
  }

  const errorId = id ? `${id}-error` : undefined

  return (
    <div className="space-y-1">
      <label className={styles.terms}>
        <input
          id={id}
          data-testid={testId}
          type="checkbox"
          required
          checked={checked}
          disabled={disabled}
          aria-required="true"
          aria-invalid={error ? true : undefined}
          aria-describedby={error && errorId ? errorId : undefined}
          className="scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0"
          onChange={(event) => onChange?.(event.target.checked)}
        />
        <span>
          By proceeding with your purchase, you agree to our{' '}
          <Link href="/terms-conditions" target="_blank">
            Terms and Conditions
          </Link>
          ,{' '}
          <Link href="/privacy-policy" target="_blank">
            Privacy Policy
          </Link>{' '}
          and{' '}
          <Link href="/refund_returns" target="_blank">
            Refund &amp; Warranty
          </Link>
        </span>
      </label>
      {error && errorId ? (
        <div className="pl-7">
          <CheckoutFieldErrorText id={errorId} message={error} />
        </div>
      ) : null}
    </div>
  )
}
;(UnifiedCheckoutTermsRow as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true

export interface UnifiedCheckoutSubmitAreaProps {
  terms?: ReactNode
  errorAlert?: ReactNode
  showValidationSummary?: boolean
  validationIssues?: ValidationIssue[]
  onJumpToFirstError?: () => void
  validationSummaryTestId?: string
  primaryButton: ReactNode
  secondaryAction?: ReactNode
  actionsTestId?: string
  className?: string
}

/**
 * Shared in-flow submit action area rendered identically on desktop & mobile.
 * Never renders a fixed-bottom floating bar.
 */
export function UnifiedCheckoutSubmitArea({
  terms,
  errorAlert,
  showValidationSummary = false,
  validationIssues = [],
  onJumpToFirstError,
  validationSummaryTestId,
  primaryButton,
  secondaryAction,
  actionsTestId,
  className = 'space-y-5',
}: UnifiedCheckoutSubmitAreaProps) {
  return (
    <div className={className}>
      {terms}
      {errorAlert}
      {showValidationSummary && onJumpToFirstError ? (
        <CheckoutValidationSummaryBanner
          issues={validationIssues}
          onJumpToFirst={onJumpToFirstError}
          testId={validationSummaryTestId}
          announce={false}
        />
      ) : null}
      {actionsTestId ? (
        <div
          data-testid={actionsTestId}
          className="flex flex-col items-center gap-3.5 pt-1"
        >
          {primaryButton}
          {secondaryAction}
        </div>
      ) : (
        <>
          {primaryButton}
          {secondaryAction}
        </>
      )}
    </div>
  )
}
;(UnifiedCheckoutSubmitArea as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
