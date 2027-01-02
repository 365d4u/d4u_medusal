import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Globe2, Heart, Play, ShieldCheck, Sparkles } from 'lucide-react'
import {
  FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR,
  openFloatingContactWidget,
} from '../../kit/floating-contact-bus'
import {
  resolvePdpPriceState,
  type GlobalPoliciesView,
  type ProductDetailView,
  type ProductDiscussionPage,
  type ProductMediaItem,
  type PublicReviewsPage,
  type StructuredContentBlock,
} from '../../kit/pdp-shared'
import { PLACEHOLDER_JEWELRY_IMAGE } from '../../kit/site-assets'
import {
  toggleWishlistProduct,
  useStorefrontClientSession,
} from '../../kit/storefront-session'
import { ProductCommunitySection } from './ProductCommunitySection'
import { ProductGalleryLightbox } from './ProductGalleryLightbox'
import { ProductPoliciesAccordion } from './ProductPoliciesAccordion'
import { StructuredBlocksView } from './StructuredBlocksView'

export interface CustomProductDetailViewProps {
  product: ProductDetailView
  policies: GlobalPoliciesView
  initialReviews: PublicReviewsPage
  initialDiscussion: ProductDiscussionPage
}

const CUSTOM_PROCESS_STEPS = [
  { number: '01', label: 'Sketch', detail: 'Share your photo, logo, or dimensions' },
  { number: '02', label: '48h 3D CAD', detail: 'Review photoreal renders & revise freely' },
  { number: '03', label: 'Hand-Crafted', detail: 'Master casting, stone setting & polish' },
  { number: '04', label: 'Insured Ship', detail: 'Final workshop video & express delivery' },
] as const

const GENERIC_CATEGORY_HANDLES = new Set([
  'high-custom',
  'full-custom',
  'semi-custom',
  'custom',
  'ready-to-ship',
  'store',
  'uncategorized',
  'default',
])

function resolveCustomCategoryLabel(
  categories: ReadonlyArray<{ id: string; handle: string; name: string }>,
): string | null {
  for (let i = categories.length - 1; i >= 0; i -= 1) {
    const cat = categories[i]
    if (!cat) continue
    const handle = cat.handle.trim().toLowerCase()
    const name = cat.name.trim()
    if (!name || GENERIC_CATEGORY_HANDLES.has(handle)) continue
    return name.replace(/\s*personalized$/i, '').trim() || name
  }
  return null
}

function extractPlainSummary(blocks: readonly StructuredContentBlock[], maxChars = 260): string {
  const parts: string[] = []
  for (const block of blocks) {
    if ((block.type === 'paragraph' || block.type === 'heading') && block.text) {
      parts.push(block.text.trim())
    } else if (block.type === 'list' && block.items?.length) {
      parts.push(block.items.join(' · '))
    }
    if (maxChars > 0 && parts.join(' ').length >= maxChars) break
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

export default function CustomProductDetailView({
  product,
  policies,
  initialReviews,
  initialDiscussion,
}: CustomProductDetailViewProps) {
  const session = useStorefrontClientSession()

  const slides = useMemo<ProductMediaItem[]>(() => {
    if (product.media.length > 0) return product.media
    return [
      {
        id: 'placeholder-0',
        type: 'image',
        url: PLACEHOLDER_JEWELRY_IMAGE,
        posterUrl: null,
        alt: product.title,
      },
    ]
  }, [product.media, product.title])

  const [activeSlideIndex, setActiveSlideIndex] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [descExpanded, setDescExpanded] = useState(false)
  const [favDelta, setFavDelta] = useState(0)
  const [wishlistNotice, setWishlistNotice] = useState<string | null>(null)

  useEffect(() => {
    setActiveSlideIndex(0)
    setLightboxOpen(false)
    setDescExpanded(false)
    setWishlistNotice(null)
  }, [product.id])

  const safeIndex = Math.max(0, Math.min(activeSlideIndex, slides.length - 1))
  const activeSlide = slides[safeIndex] ?? slides[0]!
  const hasMultipleSlides = slides.length > 1
  const firstVideoIndex = useMemo(() => slides.findIndex((s) => s.type === 'video'), [slides])
  const firstImageIndex = useMemo(() => slides.findIndex((s) => s.type === 'image'), [slides])

  const rightPeekIndex = hasMultipleSlides ? (safeIndex + 1) % slides.length : null
  const leftPeekIndex = slides.length >= 3 ? (safeIndex - 1 + slides.length) % slides.length : null

  const priceState = useMemo(
    () =>
      resolvePdpPriceState({
        isCustomQuote: true,
        customPricing: product.customPricing,
        currencyCode: product.currencyCode,
      }),
    [product.customPricing, product.currencyCode],
  )

  const customDisplay = priceState.kind === 'custom_quote' ? priceState.customPricingDisplay : null
  const estimatedPriceNote =
    priceState.kind === 'custom_quote' ? priceState.estimatedPriceNote : null
  const priceLabel = priceState.kind === 'priced' ? priceState.unitFormatted : priceState.label
  const categoryLabel = useMemo(
    () => resolveCustomCategoryLabel(product.categories),
    [product.categories],
  )

  const summaryText = useMemo(() => {
    if (product.subtitle?.trim()) return product.subtitle.trim()
    return extractPlainSummary(product.descriptionBlocks)
  }, [product.subtitle, product.descriptionBlocks])

  const isSaved = session.favoriteIds.has(product.id)
  const favoritesCount = Math.max(0, (product.favoritesCount || 0) + favDelta)

  const handleOpenQuoteInquiry = (triggerEl?: HTMLElement | null) => {
    const canonicalUrl = `https://www.365d4u.com/product/${encodeURIComponent(product.handle)}`
    if (typeof window !== 'undefined') {
      window.__d4uTrackLpEvent?.({
        event_name: 'open_contact_widget',
        action: 'widget_open',
        slug: `product-${product.handle}`,
        cta_id: 'pdp_custom_quote_cta',
        placement: 'pdp_custom_cta',
        product_handle: product.handle,
      })
    }
    const opened = openFloatingContactWidget({
      source: 'pdp_custom_cta',
      returnFocusEl: triggerEl ?? null,
      productContext: {
        title: product.title,
        handle: product.handle,
        url: canonicalUrl,
        priceLabel,
      },
    })
    if (!opened && typeof window !== 'undefined') {
      window.location.assign('/contact')
    }
  }

  const handleWishlistClick = async () => {
    setWishlistNotice(null)
    const wasSaved = session.favoriteIds.has(product.id)
    setFavDelta((d) => d + (wasSaved ? -1 : 1))
    const res = await toggleWishlistProduct(product.id)
    if (res.saved === wasSaved) {
      setFavDelta((d) => d + (wasSaved ? 1 : -1))
      if (!res.authenticated) {
        setWishlistNotice('Sign in to save bespoke pieces to your wishlist.')
      }
    }
  }

  const showSelfServeDeposit = Boolean(
    product.customPricing?.self_serve_deposit_enabled &&
      customDisplay?.deposit_amount_label,
  )

  return (
    <div
      data-custom-pdp-hybrid="true"
      data-testid="custom-pdp-view"
      data-product-handle={product.handle}
      className="w-full bg-white text-[#111111]"
    >
      {/* Section 1: Full-Bleed Obsidian Lookbook Theater (#060606, zero blur) */}
      <section
        aria-label="Product lookbook gallery"
        data-testid="custom-pdp-theater"
        className="relative w-full h-[320px] sm:h-[420px] bg-[#060606] flex items-center justify-center overflow-hidden select-none"
      >
        <div className="relative flex h-full w-full items-center justify-center">
          {/* Left Peek Frame */}
          {leftPeekIndex !== null && slides[leftPeekIndex] ? (
            <button
              type="button"
              onClick={() => setActiveSlideIndex(leftPeekIndex)}
              aria-label="View previous photo"
              className="hidden sm:flex absolute left-[-60px] top-0 h-full w-[340px] shrink-0 overflow-hidden border-0 bg-[#060606] p-0 opacity-30 hover:opacity-45 transition-opacity cursor-pointer"
            >
              <img
                src={
                  (slides[leftPeekIndex]!.type === 'video'
                    ? slides[leftPeekIndex]!.posterUrl
                    : slides[leftPeekIndex]!.url) || PLACEHOLDER_JEWELRY_IMAGE
                }
                alt=""
                className="h-full w-full object-cover block"
              />
            </button>
          ) : null}

          {/* Center Hero Frame */}
          <div className="relative z-[2] h-full w-[310px] sm:w-[560px] max-w-full shrink-0 flex items-center justify-center overflow-hidden bg-[#060606]">
            {activeSlide.type === 'video' ? (
              <video
                key={activeSlide.url}
                src={activeSlide.url}
                poster={activeSlide.posterUrl ?? undefined}
                aria-label={activeSlide.alt || product.title}
                controls
                playsInline
                muted
                loop
                data-track-id="product_video"
                className="h-full w-full object-contain bg-[#060606] block"
              />
            ) : (
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                aria-label={`Zoom ${product.title} photo`}
                data-testid="custom-pdp-theater-zoom-trigger"
                className="block h-full w-full border-0 bg-transparent p-0 cursor-zoom-in"
              >
                <img
                  src={activeSlide.url || PLACEHOLDER_JEWELRY_IMAGE}
                  alt={activeSlide.alt || product.title}
                  loading={safeIndex === 0 ? 'eager' : 'lazy'}
                  decoding="async"
                  className="h-full w-full object-cover object-center block"
                />
              </button>
            )}
          </div>

          {/* Right Peek Frame */}
          {rightPeekIndex !== null && slides[rightPeekIndex] ? (
            <button
              type="button"
              onClick={() => setActiveSlideIndex(rightPeekIndex)}
              aria-label="View next photo"
              className="flex absolute right-[-58px] sm:right-[-60px] top-0 h-full w-[110px] sm:w-[340px] shrink-0 overflow-hidden border-0 bg-[#060606] p-0 opacity-35 hover:opacity-45 transition-opacity cursor-pointer"
            >
              <img
                src={
                  (slides[rightPeekIndex]!.type === 'video'
                    ? slides[rightPeekIndex]!.posterUrl
                    : slides[rightPeekIndex]!.url) || PLACEHOLDER_JEWELRY_IMAGE
                }
                alt=""
                className="h-full w-full object-cover block"
              />
            </button>
          ) : null}
        </div>

        {/* Desktop Prev / Next Controls */}
        {hasMultipleSlides ? (
          <>
            <button
              type="button"
              onClick={() => setActiveSlideIndex((safeIndex - 1 + slides.length) % slides.length)}
              aria-label="Previous product media"
              className="hidden sm:inline-flex absolute left-[28px] top-1/2 -translate-y-1/2 z-[5] h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-[#121212] text-white hover:bg-[#1f1f1f] cursor-pointer"
            >
              <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
            <button
              type="button"
              onClick={() => setActiveSlideIndex((safeIndex + 1) % slides.length)}
              aria-label="Next product media"
              className="hidden sm:inline-flex absolute right-[28px] top-1/2 -translate-y-1/2 z-[5] h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-[#121212] text-white hover:bg-[#1f1f1f] cursor-pointer"
            >
              <ChevronRight className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
          </>
        ) : null}

        {/* Bottom Controls Bar (solid dark pills) */}
        {hasMultipleSlides || firstVideoIndex >= 0 ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 sm:bottom-4 z-[5] px-3 sm:px-[28px] flex items-center justify-center gap-2">
            {hasMultipleSlides ? (
              <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/15 bg-[#111111] px-3 py-1.5">
                <div className="flex items-center gap-1.5">
                  {slides.slice(0, 7).map((slide, idx) => (
                    <button
                      key={slide.id}
                      type="button"
                      onClick={() => setActiveSlideIndex(idx)}
                      aria-label={`View slide ${idx + 1}`}
                      className={`h-[6px] rounded-full border-0 p-0 cursor-pointer transition-all ${
                        idx === safeIndex ? 'w-4 bg-white' : 'w-[6px] bg-white/35 hover:bg-white/60'
                      }`}
                    />
                  ))}
                </div>
                <span className="text-[11.5px] font-medium text-white/85 tabular-nums">
                  {safeIndex + 1} / {slides.length}
                </span>
              </div>
            ) : null}

            {firstVideoIndex >= 0 ? (
              <button
                type="button"
                onClick={() =>
                  setActiveSlideIndex(
                    activeSlide.type === 'video' && firstImageIndex >= 0
                      ? firstImageIndex
                      : firstVideoIndex,
                  )
                }
                className="pointer-events-auto sm:absolute sm:right-[28px] inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#111111] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#222222] cursor-pointer"
              >
                <Play className="h-3 w-3 fill-white text-white" />
                <span>
                  {activeSlide.type === 'video' && firstImageIndex >= 0
                    ? 'View Photos'
                    : 'Watch Video'}
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Sections 2 & 3 Container */}
      <div className="mx-auto max-w-[1180px] px-4 sm:px-8 pt-5 sm:pt-8 pb-20">
        {/* Section 2: Split Editorial Header & Custom Quote Bar */}
        <section
          id="pdp-buy-box"
          data-testid="custom-pdp-editorial-split"
          className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-5 md:gap-12 items-start pb-7 border-b border-[#EAE7E1]"
        >
          {/* Left Editorial Identity */}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-2 text-[11.5px] font-medium uppercase tracking-[0.06em] text-[#6B6862]">
              <span>Custom</span>
              {categoryLabel ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{categoryLabel}</span>
                </>
              ) : null}
              <span className="rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-0.5 text-[11px] font-medium tracking-[0.02em] text-[#111111] normal-case">
                Made to Order
              </span>
            </div>

            <h1 className="m-0 mb-2.5 max-w-[680px] text-[22px] sm:text-[28px] leading-[1.22] font-bold tracking-[-0.02em] text-[#0B0B0B]">
              {product.title}
            </h1>

            {summaryText ? (
              <div className="max-w-[660px] min-w-0">
                {descExpanded && product.descriptionBlocks.length > 0 ? (
                  <div className="space-y-2 text-[14px] leading-[1.62] text-[#55524D]">
                    <StructuredBlocksView blocks={product.descriptionBlocks} />
                  </div>
                ) : (
                  <p className="m-0 text-[14px] leading-[1.6] text-[#55524D] line-clamp-3">
                    {summaryText}
                  </p>
                )}
                {product.descriptionBlocks.length > 0 && summaryText.length > 120 ? (
                  <button
                    type="button"
                    onClick={() => setDescExpanded((v) => !v)}
                    className="mt-1.5 inline-flex items-center border-0 bg-transparent p-0 text-[12.5px] font-medium text-[#0B0B0B] underline decoration-[#C5C0B6] underline-offset-4 hover:decoration-[#0B0B0B] cursor-pointer"
                  >
                    {descExpanded ? 'Show less' : 'Read more'}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Right Quote & Action Box */}
          <div
            data-track-id="price_section"
            className="w-full md:w-auto md:min-w-[310px] flex flex-col items-start md:items-end text-left md:text-right min-w-0"
          >
            <div
              data-testid="pdp-price"
              className="text-[19px] sm:text-[22px] font-bold leading-[1.2] tracking-[-0.015em] text-[#0B0B0B] tabular-nums"
            >
              {priceLabel}
            </div>

            {customDisplay?.deposit_amount_label ? (
              <p
                data-testid="pdp-custom-deposit-label"
                className="m-0 mt-1 text-[13px] leading-[1.4] text-[#6B6862] tabular-nums"
              >
                Start with{' '}
                <strong className="font-semibold text-[#0B0B0B]">
                  {customDisplay.deposit_amount_label} deposit
                </strong>
                {' · 100% credited'}
              </p>
            ) : null}

            {estimatedPriceNote ? (
              <p className="m-0 mt-1.5 max-w-[340px] text-[12px] leading-[1.45] text-[#6B6862]">
                {estimatedPriceNote}
              </p>
            ) : null}

            <div className="mt-4 flex flex-col gap-2.5 w-full md:w-[310px]">
              {showSelfServeDeposit && customDisplay?.deposit_amount_label ? (
                <a
                  href={`/checkout/deposit?handle=${encodeURIComponent(product.handle)}`}
                  data-testid="pdp-self-serve-deposit-cta"
                  className="inline-flex h-[44px] w-full items-center justify-center rounded-full bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white no-underline hover:bg-[#262626] transition-colors whitespace-nowrap tabular-nums"
                >
                  Pay {customDisplay.deposit_amount_label} Deposit to Start
                </a>
              ) : null}

              <div className="flex items-center gap-2.5 w-full">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  data-testid="pdp-custom-quote-cta"
                  data-track-id="get_price_cta"
                  {...{ [FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR]: 'true' }}
                  onClick={(e) => handleOpenQuoteInquiry(e.currentTarget)}
                  className={
                    showSelfServeDeposit
                      ? 'inline-flex h-[44px] flex-1 min-w-0 items-center justify-center rounded-full border border-[#0B0B0B] bg-white px-4 text-[13.5px] font-semibold text-[#0B0B0B] hover:bg-[#F7F6F3] transition-colors cursor-pointer whitespace-nowrap'
                      : 'inline-flex h-[44px] flex-1 min-w-0 items-center justify-center rounded-full bg-[#0B0B0B] px-6 text-[14px] font-semibold text-white hover:bg-[#262626] transition-colors cursor-pointer whitespace-nowrap'
                  }
                >
                  {showSelfServeDeposit ? 'Request a Custom Quote' : 'Get Price'}
                </button>

                <button
                  type="button"
                  data-testid="pdp-wishlist-button"
                  aria-label={isSaved ? 'Remove from wishlist' : 'Save to wishlist'}
                  aria-pressed={isSaved}
                  onClick={() => void handleWishlistClick()}
                  className={`inline-flex h-[44px] shrink-0 items-center justify-center rounded-full border bg-white text-[13.5px] font-semibold tabular-nums transition-colors cursor-pointer ${
                    favoritesCount > 0 ? 'px-4 gap-1.5' : 'w-[44px]'
                  } ${
                    isSaved
                      ? 'border-[#0B0B0B] text-[#0B0B0B]'
                      : 'border-[#DFDCD5] text-[#0B0B0B] hover:border-[#0B0B0B]'
                  }`}
                >
                  <Heart
                    aria-hidden="true"
                    className={`h-[15px] w-[15px] shrink-0 ${
                      isSaved ? 'fill-[#C81E1E] text-[#C81E1E]' : 'text-[#0B0B0B]'
                    }`}
                    strokeWidth={1.8}
                  />
                  {favoritesCount > 0 ? (
                    <span>{favoritesCount.toLocaleString('en-US')}</span>
                  ) : null}
                </button>
              </div>
            </div>

            {wishlistNotice ? (
              <div
                role="status"
                className="mt-2.5 w-full md:w-[310px] flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3.5 py-2 text-[12px] text-[#333333] text-left"
              >
                <span>{wishlistNotice}</span>
                <a
                  href={`/account/login?next=${encodeURIComponent(`/product/${product.handle}`)}`}
                  className="font-semibold text-[#0B0B0B] underline"
                >
                  Sign In
                </a>
              </div>
            ) : null}
          </div>
        </section>

        {/* Custom Atelier Process Strip */}
        <section
          aria-label="How custom orders work"
          data-testid="pdp-custom-process-strip"
          data-track-id="custom_process_section"
          className="mt-8 rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373]">
                BESPOKE ATELIER PROCESS
              </p>
              <h2 className="m-0 mt-1 text-[18px] sm:text-[20px] font-semibold text-[#0B0B0B]">
                From Idea to Hallmarked Fine Jewelry
              </h2>
            </div>
            <a
              href="/custom-jewelry-process"
              className="text-[13px] font-medium text-[#0B0B0B] underline underline-offset-4 hover:opacity-70"
            >
              Full Custom Guide →
            </a>
          </div>

          <ol className="m-0 p-0 list-none grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {CUSTOM_PROCESS_STEPS.map((step) => (
              <li
                key={step.number}
                className="rounded-xl border border-[#ECE9E2] bg-white p-4 flex flex-col gap-1"
              >
                <span className="text-[11px] font-semibold tracking-[0.06em] text-[#8A6C34] tabular-nums">
                  {step.number}
                </span>
                <span className="text-[14.5px] font-semibold text-[#0B0B0B]">{step.label}</span>
                <span className="text-[12.5px] leading-[1.5] text-[#555555]">{step.detail}</span>
              </li>
            ))}
          </ol>

          <div className="mt-4 pt-4 border-t border-[#E5E2DC] flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px] text-[#404040]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-[#0B0B0B]" strokeWidth={1.75} />
              1.5-Year Free Warranty
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Globe2 className="h-4 w-4 text-[#0B0B0B]" strokeWidth={1.75} />
              Insured Worldwide Express Delivery
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-[#0B0B0B]" strokeWidth={1.75} />
              Hallmarked 925 Silver / 14K &amp; 18K Solid Gold
            </span>
          </div>
        </section>

        {/* Policies & Specifications Accordions */}
        <ProductPoliciesAccordion product={product} policies={policies} />

        {/* Verified Reviews & Product Q&A */}
        <ProductCommunitySection
          productId={product.id}
          productHandle={product.handle}
          productTitle={product.title}
          initialReviews={initialReviews}
          initialDiscussion={initialDiscussion}
        />
      </div>

      {/* Fullscreen Solid Lightbox */}
      <ProductGalleryLightbox
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        slides={slides}
        activeIndex={safeIndex}
        onIndexChange={setActiveSlideIndex}
        productTitle={product.title}
      />
    </div>
  )
}
