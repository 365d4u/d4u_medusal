'use client'

import type { ReactNode } from 'react'

interface TrustPillarItem {
  readonly id: string
  readonly line1: string
  readonly line2: string
  readonly icon: ReactNode
}

const TRUST_PILLARS: readonly TrustPillarItem[] = [
  {
    id: 'repurchases',
    line1: '50+',
    line2: 'Repurchases',
    icon: (
      <svg
        viewBox="0 0 28 28"
        fill="none"
        className="h-6 w-6 shrink-0"
        aria-hidden="true"
      >
        <path
          d="M7.5 6.5h13L24 11.8 14 23 4 11.8l3.5-5.3z"
          fill="#faf7f0"
          stroke="#141311"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
        <path d="M4.3 11.8h19.4" stroke="#141311" strokeWidth="1.1" />
        <path
          d="M10.5 6.5L9.2 11.8 14 22.7l4.8-10.9-1.3-5.3"
          stroke="#141311"
          strokeWidth="1"
          strokeOpacity="0.45"
          strokeLinejoin="round"
        />
        <path d="M14 8.2l1.6 2.1L14 12.4l-1.6-2.1L14 8.2z" fill="#b5945b" />
      </svg>
    ),
  },
  {
    id: 'warranty',
    line1: '1.5-Year',
    line2: 'Warranty',
    icon: (
      <svg
        viewBox="0 0 28 28"
        fill="none"
        className="h-6 w-6 shrink-0"
        aria-hidden="true"
      >
        <path
          d="M14 4l8 3v6.2c0 5.1-3.3 9.4-8 11.3-4.7-1.9-8-6.2-8-11.3V7l8-3z"
          fill="#faf7f0"
          stroke="#141311"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
        <path
          d="M14 6.6l5.6 2.1v4.4c0 3.7-2.3 6.8-5.6 8.3-3.3-1.5-5.6-4.6-5.6-8.3V8.7L14 6.6z"
          stroke="#141311"
          strokeWidth="0.85"
          strokeOpacity="0.28"
          strokeLinejoin="round"
        />
        <path d="M14 10.1l2.7 3.5-2.7 3.5-2.7-3.5L14 10.1z" fill="#b5945b" />
      </svg>
    ),
  },
  {
    id: 'every-step',
    line1: 'Every Step',
    line2: 'Shared',
    icon: (
      <svg
        viewBox="0 0 28 28"
        fill="none"
        className="h-6 w-6 shrink-0"
        aria-hidden="true"
      >
        <path
          d="M7.8 14h3.5M16.7 14h3.5"
          stroke="#141311"
          strokeWidth="1.15"
          strokeOpacity="0.45"
          strokeLinecap="round"
        />
        <circle
          cx="5.6"
          cy="14"
          r="2.2"
          fill="#faf7f0"
          stroke="#141311"
          strokeWidth="1.3"
        />
        <path
          d="M14 9.8l4.2 4.2-4.2 4.2-4.2-4.2L14 9.8z"
          fill="#b5945b"
          stroke="#141311"
          strokeWidth="1.15"
          strokeLinejoin="round"
        />
        <circle
          cx="22.4"
          cy="14"
          r="2.2"
          fill="#faf7f0"
          stroke="#141311"
          strokeWidth="1.3"
        />
      </svg>
    ),
  },
] as const

export interface CheckoutTrustPillarsProps {
  className?: string
}

/**
 * Unified 3-column horizontal brand assurance strip (Refinement 1 + Material A:
 * Obsidian #141311 + Warm Ivory #faf7f0 + Matte Champagne Gold #b5945b accent)
 * integrated at the bottom of the Order summary card across /checkout,
 * /pay/[token] (/pay/deposit/[handle]), and /payit/[id]/[token].
 */
export function CheckoutTrustPillars({ className = '' }: CheckoutTrustPillarsProps) {
  return (
    <section
      aria-label="365D4U brand assurances"
      data-testid="checkout-trust-pillars"
      className={`border-t border-[#efece6] pt-[18px] ${className}`.trim()}
    >
      <ul className="m-0 grid list-none grid-cols-3 gap-[10px] p-0">
        {TRUST_PILLARS.map((pillar) => (
          <li
            key={pillar.id}
            data-trust-pillar={pillar.id}
            className="flex min-w-0 flex-col items-center gap-[9px] text-center"
          >
            {pillar.icon}
            <span className="text-[11px] font-medium leading-[1.35] tracking-[0.01em] text-[#262421]">
              {pillar.line1}
              <br />
              {pillar.line2}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
;(CheckoutTrustPillars as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
