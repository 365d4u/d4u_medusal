'use client'

import { CheckCircle2, Globe2, Truck } from 'lucide-react'
import { formatMajorDecimalCurrency, parseMajorToCents } from '@/lib/format'

const FREE_INTL_THRESHOLD_CENTS = 30_000

export interface FreeShippingProgressProps {
  preDiscountSubtotal: string
  freeIntlRemaining: string
  currencyCode?: string
  compact?: boolean
}

export function FreeShippingProgress({
  preDiscountSubtotal,
  freeIntlRemaining,
  currencyCode = 'usd',
  compact = false,
}: FreeShippingProgressProps) {
  const subtotalCents =
    parseMajorToCents(preDiscountSubtotal, { allowZero: true }) ?? 0
  const remainingCents =
    parseMajorToCents(freeIntlRemaining, { allowZero: true }) ??
    Math.max(0, FREE_INTL_THRESHOLD_CENTS - subtotalCents)

  const unlocked = remainingCents <= 0
  const progressPct = Math.min(
    100,
    Math.max(0, Math.round((subtotalCents / FREE_INTL_THRESHOLD_CENTS) * 100))
  )

  return (
    <div
      data-testid="free-shipping-progress"
      className={`rounded-[12px] border border-[#e8e8e8] bg-[#f8f9fa] ${
        compact ? 'p-3.5 space-y-2' : 'p-4 space-y-2.5'
      }`}
    >
      <div className="flex items-start justify-between gap-2 text-[12.5px] leading-snug">
        <div className="flex items-start gap-2 min-w-0">
          {unlocked ? (
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-[#15803d] mt-0.5"
              strokeWidth={2}
            />
          ) : (
            <Globe2
              className="h-4 w-4 shrink-0 text-[#111111] mt-0.5"
              strokeWidth={1.8}
            />
          )}
          <p className="m-0 text-[#111111]">
            {unlocked ? (
              <span className="font-semibold text-[#15803d]">
                Free International Standard Shipping Unlocked
              </span>
            ) : (
              <>
                Add{' '}
                <span className="font-semibold tabular-nums">
                  {formatMajorDecimalCurrency(freeIntlRemaining, currencyCode)}
                </span>{' '}
                more (pre-discount) for{' '}
                <span className="font-semibold">
                  Free International Shipping
                </span>
              </>
            )}
          </p>
        </div>
        <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#737373] tabular-nums">
          {progressPct}%
        </span>
      </div>

      <div
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Free international shipping progress"
        className="h-1.5 w-full overflow-hidden rounded-full bg-[#e5e5e5]"
      >
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            unlocked ? 'bg-[#15803d]' : 'bg-[#111111]'
          }`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <div className="flex items-center gap-1.5 text-[11.5px] text-[#595959]">
        <Truck className="h-3.5 w-3.5 shrink-0 text-[#111111]" strokeWidth={1.75} />
        <span>
          US orders always enjoy{' '}
          <strong className="font-semibold text-[#111111]">
            Free Standard Shipping
          </strong>{' '}
          with no minimum.
        </span>
      </div>
    </div>
  )
}
