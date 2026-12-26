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
    description: 'Returning collectors',
    icon: (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[19px] w-[19px] sm:h-5 sm:w-5"
        aria-hidden="true"
      >
        <path d="M6.5 4.5h11L21 9.5 12 20 3 9.5l3.5-5z" />
        <path d="M3 9.5h18" />
        <path d="M9.2 4.5L7.8 9.5 12 20l4.2-10.5-1.4-5" />
      </svg>
    ),
  },
  {
    id: 'warranty',
    title: '1.5-Year Warranty',
    description: 'Craftsmanship cover',
    icon: (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[19px] w-[19px] sm:h-5 sm:w-5"
        aria-hidden="true"
      >
        <path d="M12 3l7 2.8v5.6c0 4.6-2.9 8.4-7 10.1-4.1-1.7-7-5.5-7-10.1V5.8L12 3z" />
        <path d="M12 8.2l2.6 3.3L12 14.8l-2.6-3.3L12 8.2z" />
      </svg>
    ),
  },
  {
    id: 'every-step',
    title: 'Every Step Shared',
    description: 'Live design previews',
    icon: (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[19px] w-[19px] sm:h-5 sm:w-5"
        aria-hidden="true"
      >
        <circle cx="4.5" cy="12" r="2.2" />
        <circle cx="12" cy="12" r="2.2" />
        <circle cx="19.5" cy="12" r="2.2" />
        <path d="M6.7 12h3.1M14.2 12h3.1" />
        <path d="M12 6.5v1.3M12 16.2v1.3" />
      </svg>
    ),
  },
] as const

export interface CheckoutTrustPillarsProps {
  className?: string
}

/**
 * Unified Plan B 3-column horizontal brand assurance strip integrated at the
 * bottom of the Order summary card across /checkout, /pay/[token]
 * (/pay/deposit/[handle]), and /payit/[id]/[token].
 * Fine Jewelry Monoline (1.25px) icons on solid surfaces.
 */
export function CheckoutTrustPillars({ className = '' }: CheckoutTrustPillarsProps) {
  return (
    <section
      aria-label="365D4U brand assurances"
      data-testid="checkout-trust-pillars"
      className={`border-t border-[#ece9e2] pt-3 sm:pt-[15px] ${className}`.trim()}
    >
      <ul className="m-0 grid list-none grid-cols-3 p-0">
        {TRUST_PILLARS.map((pillar, index) => (
          <li
            key={pillar.id}
            data-trust-pillar={pillar.id}
            className={`flex min-w-0 flex-col items-center px-1 py-0.5 text-center sm:px-2 ${
              index > 0 ? 'border-l border-[#eeeae3]' : ''
            }`.trim()}
          >
            <span className="mb-1.5 flex h-[22px] items-center justify-center text-[#0b0b0b] sm:mb-2 sm:h-6">
              {pillar.icon}
            </span>
            <p className="m-0 text-[9.5px] font-semibold uppercase leading-[1.35] tracking-[0.04em] text-[#111111] sm:text-[10.5px] sm:tracking-[0.06em]">
              {pillar.title}
            </p>
            <p className="m-0 mt-[3px] hidden text-[10.5px] leading-[1.3] text-[#827c74] sm:block">
              {pillar.description}
            </p>
          </li>
        ))}
      </ul>
    </section>
  )
}
;(CheckoutTrustPillars as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
