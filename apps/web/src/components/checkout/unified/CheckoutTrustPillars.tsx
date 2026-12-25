'use client'

import type { ReactNode } from 'react'

interface TrustPillarItem {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly icon: ReactNode
}

const TRUST_PILLARS: readonly TrustPillarItem[] = [
  {
    id: 'repurchases',
    title: '50+ Repurchases',
    description: 'Long-term collectors who keep coming back',
    icon: (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
        aria-hidden="true"
      >
        <path d="M6 3h12l4 6-10 12L2 9l4-6Z" />
        <path d="M2 9h20" />
        <path d="M12 21 8.5 9 12 3l3.5 6L12 21Z" />
      </svg>
    ),
  },
  {
    id: 'warranty',
    title: '1.5-Year Warranty',
    description: 'Backed by our 1.5-year limited craftsmanship warranty',
    icon: (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
        aria-hidden="true"
      >
        <path d="M12 2.75 19.5 6v5.5c0 5.1-3.2 8.9-7.5 10.5-4.3-1.6-7.5-5.4-7.5-10.5V6L12 2.75Z" />
        <path d="m8.8 12.1 2.2 2.2 4.3-4.5" />
      </svg>
    ),
  },
  {
    id: 'every-step',
    title: "You're Part of Every Step",
    description: 'Real-time design previews & crafting milestones',
    icon: (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
        aria-hidden="true"
      >
        <path d="M2.5 12s3.5-6.25 9.5-6.25S21.5 12 21.5 12s-3.5 6.25-9.5 6.25S2.5 12 2.5 12Z" />
        <circle cx="12" cy="12" r="2.75" />
      </svg>
    ),
  },
] as const

export interface CheckoutTrustPillarsProps {
  className?: string
}

/**
 * Unified Style B 3-row brand assurance list displayed across /checkout,
 * /pay/[token] (/pay/deposit/[handle]), and /payit/[id]/[token].
 * Strictly solid monochrome and warm stone surfaces.
 */
export function CheckoutTrustPillars({ className = '' }: CheckoutTrustPillarsProps) {
  return (
    <section
      aria-label="365D4U brand assurances"
      data-testid="checkout-trust-pillars"
      className={`rounded-[12px] border border-[#E5E2DC] bg-[#FAF9F7] px-4 py-1 ${className}`.trim()}
    >
      <ul className="m-0 list-none divide-y divide-[#ECEAE4] p-0">
        {TRUST_PILLARS.map((pillar) => (
          <li
            key={pillar.id}
            data-trust-pillar={pillar.id}
            className="flex items-center gap-3 py-3"
          >
            <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[8px] border border-[#DEDAD2] bg-white text-[#111111]">
              {pillar.icon}
            </span>
            <div className="min-w-0 flex-1">
              <p className="m-0 text-[13px] font-semibold leading-snug text-[#111111]">
                {pillar.title}
              </p>
              <p className="m-0 mt-0.5 text-[12px] leading-snug text-[#595959]">
                {pillar.description}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
;(CheckoutTrustPillars as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
