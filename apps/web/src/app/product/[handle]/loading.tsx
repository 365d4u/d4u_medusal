import {
  ProductHeroSkeleton,
  ProductPoliciesSkeleton,
} from '@/components/pdp/ProductDeferredSections'

/**
 * Static route-level loading boundary for `/product/[handle]` aligned to Proposal C:
 * - Zero data dependencies (enables instant transition & bounded partial prefetch)
 * - Strictly solid `#FFFFFF` / `#F7F6F3` / `#ECE9E2` surfaces, zero glassmorphism
 * - Respects `prefers-reduced-motion` via `motion-reduce:animate-none`
 */
export default function ProductDetailLoading() {
  return (
    <main
      id="main-content"
      data-pdp-loading-skeleton="true"
      aria-busy="true"
      aria-label="Loading product details"
      className="w-full bg-white text-[#111111]"
    >
      {/* Proposal C Breadcrumb Band Skeleton */}
      <div className="border-b border-[#ece9e2]">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 py-3">
          <div className="flex items-center gap-2 h-[19px]">
            <div className="h-3 w-10 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
            <span aria-hidden="true" className="text-[12.5px] text-[#d4d0c8]">
              /
            </span>
            <div className="h-3 w-10 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
            <span aria-hidden="true" className="text-[12.5px] text-[#d4d0c8]">
              /
            </span>
            <div className="h-3 w-24 rounded-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
            <span aria-hidden="true" className="text-[12.5px] text-[#d4d0c8]">
              /
            </span>
            <div className="h-3 w-40 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
          </div>
        </div>
      </div>

      {/* Proposal C Main Container */}
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 pt-6 pb-20 sm:pt-7">
        {/* No-JS native fallback link visible immediately outside streamed hidden chunks */}
        <noscript>
          <div className="mb-6 rounded-2xl border border-[#e5e2dc] bg-[#f7f6f3] px-5 py-4 text-[14px] text-[#111111]">
            <p className="m-0 font-semibold">
              JavaScript is disabled in your browser.
            </p>
            <p className="m-0 mt-1 text-[#55524d]">
              Reach our 365D4U concierge directly for custom quotes, sizing, or order assistance:{' '}
              <a
                href="/contact"
                data-testid="pdp-nojs-contact-fallback"
                className="font-semibold text-[#111111] underline underline-offset-4"
              >
                Contact 365D4U for a custom quote
              </a>
            </p>
          </div>
        </noscript>
        <ProductHeroSkeleton />
        <ProductPoliciesSkeleton />
      </div>
    </main>
  )
}
