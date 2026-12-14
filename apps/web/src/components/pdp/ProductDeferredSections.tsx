import { ProductDiscussionClient } from '@/components/pdp/ProductDiscussionClient'
import { ProductPoliciesAccordion } from '@/components/pdp/ProductPoliciesAccordion'
import type {
  GlobalPoliciesFetchResult,
  ProductDetailView,
  ProductDiscussionFetchResult,
  StoreReviewsFetchResult,
} from '@/lib/catalog-api'
import {
  computeStoreReviewSummary,
  DEFAULT_PDP_CURATED_REVIEW_LIMIT,
  selectCuratedStoreReviews,
} from '@/lib/pdp-reviews-qa'

const SKELETON_PULSE = 'animate-pulse motion-reduce:animate-none'

/**
 * Proposal C above-the-fold hero skeleton shared by `loading.tsx` and the PDP
 * Suspense boundary. Uses strictly solid surfaces (`#FFFFFF`, `#F7F6F3`, `#ECE9E2`)
 * with zero glassmorphism and restrained motion respecting `prefers-reduced-motion`.
 */
export function ProductHeroSkeleton() {
  return (
    <div
      data-pdp-hero-skeleton="true"
      className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 xl:gap-12 items-start"
    >
      {/* Left Column (~58%): Desktop 96px Left Rail + 1:1 Hero Stage */}
      <div className="lg:col-span-7 relative lg:pl-[96px]">
        <div
          className={`aspect-square w-full rounded-2xl bg-[#f7f6f3] border border-[#ece9e2] ${SKELETON_PULSE}`}
        />

        {/* Responsive Thumbnail Rail: Vertical Left Rail on Desktop, Horizontal Strip on Mobile */}
        <div
          aria-hidden="true"
          className="mt-3.5 flex flex-row items-center gap-2.5 overflow-hidden px-1 py-1 lg:mt-0 lg:absolute lg:inset-y-0 lg:left-0 lg:w-[84px] lg:flex-col lg:items-center lg:gap-2.5 lg:p-1"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className={`h-[70px] w-[70px] sm:h-[76px] sm:w-[76px] lg:h-[74px] lg:w-[74px] shrink-0 rounded-xl bg-[#f7f6f3] border border-[#ece9e2] ${SKELETON_PULSE}`}
            />
          ))}
        </div>
      </div>

      {/* Right Column (~42%): Title, Price, Craftsmanship Strip, Options & CTA */}
      <div className="lg:col-span-5 flex flex-col gap-5">
        <div className="flex flex-col gap-2.5">
          {/* Eyebrow + Ask Atelier row */}
          <div className="flex items-center justify-between gap-3 h-[18px]">
            <div className={`h-3 w-28 rounded-full bg-[#ece9e2] ${SKELETON_PULSE}`} />
            <div className={`h-3 w-20 rounded-full bg-[#f7f6f3] ${SKELETON_PULSE}`} />
          </div>

          {/* H1 Title (2 lines) */}
          <div className="space-y-2 pt-0.5">
            <div className={`h-8 w-11/12 rounded-lg bg-[#ece9e2] ${SKELETON_PULSE}`} />
            <div className={`h-8 w-3/5 rounded-lg bg-[#f7f6f3] ${SKELETON_PULSE}`} />
          </div>

          {/* Price + Stock/SKU Row */}
          <div className="flex items-center justify-between gap-4 pt-1">
            <div className={`h-7 w-32 rounded-lg bg-[#ece9e2] ${SKELETON_PULSE}`} />
            <div className={`h-4 w-24 rounded-full bg-[#f7f6f3] ${SKELETON_PULSE}`} />
          </div>
        </div>

        {/* Craftsmanship Warm-Stone Strip */}
        <div
          className={`h-[44px] w-full rounded-xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
        />

        {/* Option Group 1: Metallic Swatch Row */}
        <div className="flex flex-col gap-2.5 pt-1">
          <div className={`h-3.5 w-28 rounded-full bg-[#ece9e2] ${SKELETON_PULSE}`} />
          <div className="flex items-center gap-3.5 px-1 py-1">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className={`h-9 w-9 rounded-full border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
              />
            ))}
          </div>
        </div>

        {/* Option Group 2: Segmented / Pill Selector */}
        <div className="flex flex-col gap-2.5">
          <div className={`h-3.5 w-32 rounded-full bg-[#ece9e2] ${SKELETON_PULSE}`} />
          <div className="grid grid-cols-2 gap-2.5">
            <div
              className={`h-11 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
            />
            <div
              className={`h-11 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
            />
          </div>
        </div>

        {/* Primary CTA + Wishlist Button */}
        <div className="flex items-center gap-2.5 pt-1">
          <div
            className={`h-12 flex-1 rounded-full bg-[#ece9e2] ${SKELETON_PULSE}`}
          />
          <div
            className={`h-12 w-12 shrink-0 rounded-full border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
          />
        </div>

        {/* Trust / Assurance Strip */}
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <div
            className={`h-12 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
          />
          <div
            className={`h-12 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
          />
        </div>
      </div>
    </div>
  )
}

export function ProductPoliciesSkeleton() {
  return (
    <section
      aria-label="Loading product details and policies"
      data-pdp-policies-skeleton="true"
      className="mt-14 border-t border-[#ece9e2] divide-y divide-[#ece9e2]"
    >
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="py-5 flex items-center justify-between gap-4">
          <div
            className={`h-4 rounded-full bg-[#ece9e2] ${SKELETON_PULSE} ${
              idx % 2 === 0 ? 'w-48' : 'w-60'
            }`}
          />
          <div className={`h-4 w-4 rounded bg-[#f7f6f3] ${SKELETON_PULSE}`} />
        </div>
      ))}
    </section>
  )
}

export function ProductDiscussionSkeleton() {
  return (
    <section
      id="questions-discussion"
      aria-label="Loading customer reviews and product questions"
      data-pdp-discussion-skeleton="true"
      className="mt-16 border-t border-[#ece9e2] pt-12 space-y-7"
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <div className={`h-3 w-36 rounded-full bg-[#ece9e2] ${SKELETON_PULSE}`} />
          <div className={`h-7 w-72 max-w-full rounded-lg bg-[#ece9e2] ${SKELETON_PULSE}`} />
        </div>
        <div className="flex items-center gap-6 border-b border-[#ece9e2] pb-3.5">
          <div className={`h-4 w-36 rounded-full bg-[#ece9e2] ${SKELETON_PULSE}`} />
          <div className={`h-4 w-40 rounded-full bg-[#f7f6f3] ${SKELETON_PULSE}`} />
        </div>
      </div>

      <div
        className={`h-24 rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
        <div
          className={`h-48 rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
        />
        <div
          className={`h-48 rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] ${SKELETON_PULSE}`}
        />
      </div>
    </section>
  )
}

export interface ProductDiscussionCountAnchorProps {
  discussionPromise: Promise<ProductDiscussionFetchResult>
}

/**
 * Streams the real `discussion.total` count into the fixed-height (`18px`) Q&A anchor
 * slot above the fold without blocking initial PDP render or causing CLS.
 * Strictly NEVER substitutes star-rating summary counts for `discussion.total`.
 */
export async function ProductDiscussionCountAnchor({
  discussionPromise,
}: ProductDiscussionCountAnchorProps) {
  let total = 0
  try {
    const result = await discussionPromise
    if (result.ok && Number.isFinite(result.page.total) && result.page.total > 0) {
      total = result.page.total
    }
  } catch {
    total = 0
  }

  return (
    <a
      href="#questions-discussion"
      data-pdp-qa-anchor="resolved"
      data-pdp-discussion-total={total}
      className="inline-flex h-[18px] items-center justify-end whitespace-nowrap text-[12px] leading-[18px] font-medium text-[#737373] hover:text-[#111111] no-underline transition-colors shrink-0"
    >
      {total > 0 ? `${total} Q&A · Ask Atelier` : 'Ask Atelier'}
    </a>
  )
}

export interface ProductPoliciesSectionProps {
  product: ProductDetailView
  policiesPromise: Promise<GlobalPoliciesFetchResult>
}

/**
 * Independent async Server Component for PDP specifications & global policies.
 * Streams inside its own `<Suspense>` boundary and gracefully preserves product
 * description/specifications even if global policies fail to load.
 */
export async function ProductPoliciesSection({
  product,
  policiesPromise,
}: ProductPoliciesSectionProps) {
  let result: GlobalPoliciesFetchResult
  try {
    result = await policiesPromise
  } catch {
    result = {
      ok: false,
      policies: {
        processStandard: [],
        processCustom: [],
        shipping: [],
        refundReturns: [],
        faqs: [],
        readyToShipFaqs: [],
      },
      status: 503,
    }
  }

  return (
    <div data-pdp-policies-section="true" data-pdp-policies-status={result.ok ? 'ok' : 'degraded'}>
      <ProductPoliciesAccordion product={product} policies={result.policies} />
      {!result.ok ? (
        <p
          role="status"
          className="mt-4 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-4 py-3 text-[12.5px] text-[#595959]"
        >
          Studio shipping, warranty, and FAQ policies are temporarily unavailable. Please
          refresh or contact our concierge for details.
        </p>
      ) : null}
    </div>
  )
}

export interface ProductDiscussionSectionProps {
  productId: string
  productHandle: string
  discussionPageNum: number
  discussionPromise: Promise<ProductDiscussionFetchResult>
  storeReviewsPromise?: Promise<StoreReviewsFetchResult>
}

/**
 * Independent async Server Component for the PDP bottom interaction section:
 * - Tab 1: Verified 365D4U Store Reviews (`fetchStoreReviewsDetailed`)
 * - Tab 2: Per-product Questions & Answers (`no-store` `discussionPromise`)
 * Streams inside its own `<Suspense>` boundary without blocking above-the-fold render.
 */
export async function ProductDiscussionSection({
  productId,
  productHandle,
  discussionPageNum,
  discussionPromise,
  storeReviewsPromise,
}: ProductDiscussionSectionProps) {
  const [discussionResult, storeReviewsResult] = await Promise.all([
    discussionPromise.catch(
      (): ProductDiscussionFetchResult => ({
        ok: false,
        page: {
          threads: [],
          total: 0,
          currentPage: discussionPageNum,
          maxPages: 0,
        },
        status: 503,
      })
    ),
    storeReviewsPromise
      ? storeReviewsPromise.catch(
          (): StoreReviewsFetchResult => ({
            ok: false,
            page: {
              reviews: [],
              total: 0,
              currentPage: 1,
              maxPages: 0,
            },
            status: 503,
          })
        )
      : Promise.resolve<StoreReviewsFetchResult>({
          ok: true,
          page: {
            reviews: [],
            total: 0,
            currentPage: 1,
            maxPages: 0,
          },
        }),
  ])

  const storeReviewsSummary = storeReviewsResult.ok
    ? computeStoreReviewSummary(
        storeReviewsResult.page.reviews,
        storeReviewsResult.page.total
      )
    : undefined
  const curatedAllReviews = storeReviewsResult.ok
    ? selectCuratedStoreReviews(
        storeReviewsResult.page.reviews,
        'all',
        DEFAULT_PDP_CURATED_REVIEW_LIMIT
      )
    : []
  const curatedMediaReviews = storeReviewsResult.ok
    ? selectCuratedStoreReviews(
        storeReviewsResult.page.reviews,
        'with_media',
        DEFAULT_PDP_CURATED_REVIEW_LIMIT
      )
    : []

  return (
    <ProductDiscussionClient
      productId={productId}
      productHandle={productHandle}
      initialPage={discussionResult.page}
      loadError={!discussionResult.ok}
      initialStoreReviewsPreview={
        storeReviewsSummary
          ? {
              summary: storeReviewsSummary,
              allReviews: curatedAllReviews,
              mediaReviews: curatedMediaReviews,
            }
          : undefined
      }
      storeReviewsLoadError={!storeReviewsResult.ok}
    />
  )
}
