'use client'

import Link, { useLinkStatus } from 'next/link'
import { isHighIntentPublicPrefetchHref } from '@/lib/site-header-layout'

export interface EditorialSectionHeaderProps {
  eyebrow: string
  title: string
  headingId?: string
  viewAllHref: string
  viewAllLabel?: string
  sectionKey: 'fresh-drops' | 'whats-hot' | 'collections' | 'customer-says'
  marginClassName?: string
}

function ViewAllPendingDot() {
  const { pending } = useLinkStatus()
  if (!pending) return null
  return (
    <span
      aria-hidden="true"
      data-editorial-view-all-pending="true"
      className="inline-block h-1.5 w-1.5 rounded-full bg-[#111111] animate-pulse motion-reduce:animate-none"
    />
  )
}

/**
 * Shared architectural section header for all 4 unified pure-white homepage showcase
 * sections (`Fresh Drops`, `What's Hot`, `Collections`, `Customer Says`).
 * Fixed single-row contract: Left eyebrow + title, Right clean `View All ->` link so all
 * 4 sections share 100% identical header baseline, height, and typography.
 * Carousel `< >` navigation lives directly on the left/right edges of each card rail via
 * `EditorialCarouselEdgeNav`. Strictly solid surfaces — zero backdrop-blur / glassmorphism.
 */
export function EditorialSectionHeader({
  eyebrow,
  title,
  headingId,
  viewAllHref,
  viewAllLabel = 'View All',
  sectionKey,
  marginClassName = 'mb-7 sm:mb-8',
}: EditorialSectionHeaderProps) {
  const allowPrefetch = isHighIntentPublicPrefetchHref(viewAllHref)

  return (
    <div
      data-editorial-header={sectionKey}
      className={`flex items-end justify-between gap-4 ${marginClassName}`}
    >
      {/* Left: Muted uppercase eyebrow + crisp bold DM Sans title */}
      <div className="min-w-0">
        <p className="m-0 mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] leading-none">
          {eyebrow}
        </p>
        <h2
          id={headingId}
          className="m-0 text-[26px] sm:text-[32px] font-semibold tracking-[-0.02em] text-[#111111] leading-[1.12]"
        >
          {title}
        </h2>
      </div>

      {/* Right: Unified clean View All -> link */}
      <div className="flex items-center justify-end shrink-0 pb-0.5">
        <Link
          href={viewAllHref}
          prefetch={allowPrefetch ? undefined : false}
          data-editorial-view-all={sectionKey}
          data-whats-hot-view-all={sectionKey === 'whats-hot' ? 'true' : undefined}
          className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#111111] no-underline hover:text-[#525252] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white rounded"
        >
          <span>{viewAllLabel}</span>
          <ViewAllPendingDot />
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </div>
  )
}
