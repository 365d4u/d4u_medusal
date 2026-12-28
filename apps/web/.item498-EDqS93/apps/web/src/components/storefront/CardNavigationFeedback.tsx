'use client'

import { useLinkStatus } from 'next/link'

/**
 * Lightweight immediate pending-navigation visual indicator for product cards.
 * Must be rendered inside a Next.js `<Link>`:
 * - Activates immediately upon click while the target route transitions
 * - Never intercepts clicks, disables back navigation, or blocks re-navigation
 * - Strictly solid surfaces (`#111111` / `#ECE9E2`), zero glassmorphism, respects reduced motion
 */
export function CardNavigationFeedback() {
  const { pending } = useLinkStatus()
  if (!pending) return null

  return (
    <span
      aria-hidden="true"
      data-card-nav-pending="true"
      className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] ring-1 ring-inset ring-[#111111]/25"
    >
      <span className="absolute inset-x-0 top-0 h-[2px] bg-[#111111] animate-pulse motion-reduce:animate-none" />
    </span>
  )
}
