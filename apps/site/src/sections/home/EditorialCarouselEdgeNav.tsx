import type { MouseEvent } from 'react'

export interface EditorialCarouselEdgeNavProps {
  sectionKey: 'fresh-drops' | 'whats-hot' | 'collections' | 'customer-says' | (string & {})
  onPrev: () => void
  onNext: () => void
  canPrev: boolean
  canNext: boolean
  prevAriaLabel: string
  nextAriaLabel: string
}

const EDGE_BUTTON_BASE_CLASS =
  'hidden md:flex items-center justify-center absolute top-1/2 -translate-y-1/2 z-10 h-10 w-10 rounded-full bg-white text-[#111111] border border-[#E5E2DC] shadow-[0_4px_14px_rgba(17,17,17,0.10)] hover:border-[#111111] hover:bg-[#111111] hover:text-white transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 focus-visible:ring-offset-white'

export function EditorialCarouselEdgeNav({
  sectionKey,
  onPrev,
  onNext,
  canPrev,
  canNext,
  prevAriaLabel,
  nextAriaLabel,
}: EditorialCarouselEdgeNavProps) {
  const handlePrev = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (canPrev) onPrev()
  }

  const handleNext = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (canNext) onNext()
  }

  return (
    <>
      <button
        type="button"
        onClick={handlePrev}
        disabled={!canPrev}
        aria-label={prevAriaLabel}
        aria-hidden={!canPrev}
        tabIndex={canPrev ? 0 : -1}
        data-carousel-edge-nav="prev"
        data-editorial-prev={sectionKey}
        className={`${EDGE_BUTTON_BASE_CLASS} left-2 md:left-3 xl:-left-5 ${
          canPrev
            ? 'opacity-100 visible pointer-events-auto'
            : 'opacity-0 invisible pointer-events-none'
        }`}
      >
        <svg aria-hidden="true" fill="none" height="18" viewBox="0 0 24 24" width="18">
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
        onClick={handleNext}
        disabled={!canNext}
        aria-label={nextAriaLabel}
        aria-hidden={!canNext}
        tabIndex={canNext ? 0 : -1}
        data-carousel-edge-nav="next"
        data-editorial-next={sectionKey}
        className={`${EDGE_BUTTON_BASE_CLASS} right-2 md:right-3 xl:-right-5 ${
          canNext
            ? 'opacity-100 visible pointer-events-auto'
            : 'opacity-0 invisible pointer-events-none'
        }`}
      >
        <svg aria-hidden="true" fill="none" height="18" viewBox="0 0 24 24" width="18">
          <path
            d="M9 18L15 12L9 6"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
          />
        </svg>
      </button>
    </>
  )
}
