'use client'

import Link from 'next/link'

export interface EditorialSectionHeaderProps {
  eyebrow: string
  title: string
  headingId?: string
  viewAllHref: string
  viewAllLabel?: string
  onPrev: () => void
  onNext: () => void
  canPrev: boolean
  canNext: boolean
  prevAriaLabel: string
  nextAriaLabel: string
  sectionKey: 'fresh-drops' | 'whats-hot' | 'collections' | 'customer-says'
  marginClassName?: string
}

/**
 * Shared architectural section header for all 4 unified pure-white homepage showcase
 * sections (`Fresh Drops`, `What's Hot`, `Collections`, `Customer Says`).
 * Fixed single-row contract: Left eyebrow + title, Right `View All ->` + circular `< >`
 * controls so all 4 sections share 100% identical header baseline, height, and typography.
 * Strictly solid surfaces — zero backdrop-blur / glassmorphism.
 */
export function EditorialSectionHeader({
  eyebrow,
  title,
  headingId,
  viewAllHref,
  viewAllLabel = 'View All',
  onPrev,
  onNext,
  canPrev,
  canNext,
  prevAriaLabel,
  nextAriaLabel,
  sectionKey,
  marginClassName = 'mb-7 sm:mb-8',
}: EditorialSectionHeaderProps) {
  return (
    <div
      data-editorial-header={sectionKey}
      className={`flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 sm:gap-4 ${marginClassName}`}
    >
      {/* Left: Muted uppercase eyebrow + crisp bold DM Sans title */}
      <div className="shrink-0">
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

      {/* Right: Unified View All -> link + solid-white circular prev/next arrows */}
      <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
        <Link
          href={viewAllHref}
          prefetch={false}
          data-editorial-view-all={sectionKey}
          data-whats-hot-view-all={sectionKey === 'whats-hot' ? 'true' : undefined}
          className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#111111] no-underline hover:text-[#525252] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white rounded"
        >
          <span>{viewAllLabel}</span>
          <span aria-hidden="true">→</span>
        </Link>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onPrev}
            disabled={!canPrev}
            aria-label={prevAriaLabel}
            data-editorial-prev={sectionKey}
            data-whats-hot-prev={sectionKey === 'whats-hot' ? 'true' : undefined}
            className="h-9 w-9 rounded-full bg-white border border-[#E5E2DC] text-[#111111] flex items-center justify-center cursor-pointer transition-colors duration-200 hover:border-[#111111] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:border-[#E5E2DC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
          >
            <svg
              aria-hidden="true"
              fill="none"
              height="16"
              viewBox="0 0 24 24"
              width="16"
            >
              <path
                d="M15 18L9 12L15 6"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.8"
              />
            </svg>
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={!canNext}
            aria-label={nextAriaLabel}
            data-editorial-next={sectionKey}
            data-whats-hot-next={sectionKey === 'whats-hot' ? 'true' : undefined}
            className="h-9 w-9 rounded-full bg-white border border-[#E5E2DC] text-[#111111] flex items-center justify-center cursor-pointer transition-colors duration-200 hover:border-[#111111] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:border-[#E5E2DC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-1"
          >
            <svg
              aria-hidden="true"
              fill="none"
              height="16"
              viewBox="0 0 24 24"
              width="16"
            >
              <path
                d="M9 18L15 12L9 6"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.8"
              />
            </svg>
          </button>
        </div>
      </div>
    </div>
  )
}
