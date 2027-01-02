import { useEffect, useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Globe2,
  Heart,
  Loader2,
  Maximize2,
  Minus,
  Play,
  Plus,
  Ruler,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  ZoomIn,
} from 'lucide-react'
import {
  findMatchingVariant,
  isColorOptionGroup,
  isOptionValueAvailableForSelection,
  resolveColorSwatch,
  resolvePdpPriceState,
  shouldUseSegmentedOptionBar,
  type GlobalPoliciesView,
  type ProductDetailView,
  type ProductDiscussionPage,
  type ProductMediaItem,
  type PublicReviewsPage,
} from '../../kit/pdp-shared'
import { PLACEHOLDER_JEWELRY_IMAGE } from '../../kit/site-assets'
import {
  addCartItem,
  toggleWishlistProduct,
  useStorefrontClientSession,
} from '../../kit/storefront-session'
import { ProductCommunitySection } from './ProductCommunitySection'
import { ProductGalleryLightbox } from './ProductGalleryLightbox'
import { ProductPoliciesAccordion } from './ProductPoliciesAccordion'

export interface StandardProductDetailViewProps {
  product: ProductDetailView
  policies: GlobalPoliciesView
  initialReviews: PublicReviewsPage
  initialDiscussion: ProductDiscussionPage
}

export default function StandardProductDetailView({
  product,
  policies,
  initialReviews,
  initialDiscussion,
}: StandardProductDetailViewProps) {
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

  const [activeMediaIndex, setActiveMediaIndex] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [selection, setSelection] = useState<Record<string, string>>(
    () => product.defaultSelection,
  )
  const [quantity, setQuantity] = useState(1)
  const [addingToBag, setAddingToBag] = useState(false)
  const [bagNotice, setBagNotice] = useState<string | null>(null)
  const [favDelta, setFavDelta] = useState(0)
  const [wishlistNotice, setWishlistNotice] = useState<string | null>(null)

  useEffect(() => {
    setActiveMediaIndex(0)
    setSelection(product.defaultSelection)
    setQuantity(1)
    setBagNotice(null)
    setWishlistNotice(null)
  }, [product.id, product.defaultSelection])

  const safeIndex = Math.max(0, Math.min(activeMediaIndex, slides.length - 1))
  const activeMedia = slides[safeIndex] ?? slides[0]!
  const hasMultiMedia = slides.length > 1

  const selectedVariant = useMemo(
    () => findMatchingVariant(product.variants, selection),
    [product.variants, selection],
  )

  const priceState = useMemo(
    () =>
      resolvePdpPriceState({
        isCustomQuote: false,
        selectedVariantPrice: selectedVariant?.price ?? null,
        selectedVariantCompareAtPrice: selectedVariant?.compareAtPrice ?? null,
        minPrice: product.minPrice,
        currencyCode: selectedVariant?.currencyCode ?? product.currencyCode,
        quantity,
      }),
    [
      product.minPrice,
      product.currencyCode,
      selectedVariant?.price,
      selectedVariant?.compareAtPrice,
      selectedVariant?.currencyCode,
      quantity,
    ],
  )

  const handleOptionSelect = (optionId: string, value: string) => {
    setBagNotice(null)
    const next = { ...selection, [optionId]: value }
    // If exact combination doesn't exist, auto-snap to first matching variant that carries `value`
    if (!findMatchingVariant(product.variants, next)) {
      const fallback =
        product.variants.find((v) => v.options[optionId] === value && v.inStock) ??
        product.variants.find((v) => v.options[optionId] === value)
      if (fallback) {
        setSelection({ ...fallback.options })
        return
      }
    }
    setSelection(next)
  }

  const handleAddToBag = async () => {
    if (!selectedVariant || !selectedVariant.inStock || addingToBag) return
    setAddingToBag(true)
    setBagNotice(null)
    const result = await addCartItem({
      variant_id: selectedVariant.id,
      quantity,
      sales_channel_id: product.salesChannelId,
      product_handle: product.handle,
      openDrawer: true,
    })
    setAddingToBag(false)
    if (!result.ok) {
      setBagNotice(result.error)
    }
  }

  const isSaved = session.favoriteIds.has(product.id)
  const favoritesCount = Math.max(0, (product.favoritesCount || 0) + favDelta)

  const handleWishlistClick = async () => {
    setWishlistNotice(null)
    const wasSaved = session.favoriteIds.has(product.id)
    setFavDelta((d) => d + (wasSaved ? -1 : 1))
    const res = await toggleWishlistProduct(product.id)
    if (res.saved === wasSaved) {
      setFavDelta((d) => d + (wasSaved ? 1 : -1))
      if (!res.authenticated) {
        setWishlistNotice('Sign in to save pieces permanently to your wishlist.')
      }
    }
  }

  const eyebrowLabel =
    product.categories.length > 0
      ? product.categories
          .slice(0, 2)
          .map((c) => c.name)
          .join(' · ')
      : product.isReadyToShip
        ? 'Ready To Ship'
        : null

  return (
    <div
      className="w-full bg-white text-[#111111]"
      data-testid="standard-pdp-view"
      data-product-handle={product.handle}
    >
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8 pt-4 pb-20 sm:pt-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 xl:gap-12 items-start">
          {/* Left Column (7/12): Vertical Left-Rail Thumbnails (Desktop) + Square Hero Stage */}
          <div className={`lg:col-span-7 relative ${hasMultiMedia ? 'lg:pl-[96px]' : ''}`}>
            <div
              data-testid="pdp-main-stage"
              className="group/stage relative aspect-square w-full overflow-hidden rounded-[16px] bg-[#f7f6f3] border border-[#ece9e2] select-none"
            >
              {activeMedia.type === 'video' ? (
                <video
                  key={activeMedia.url}
                  src={activeMedia.url}
                  poster={activeMedia.posterUrl || undefined}
                  controls
                  playsInline
                  data-track-id="product_video"
                  className="h-full w-full object-contain bg-black block"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setLightboxOpen(true)}
                  aria-label="Open fullscreen product photo"
                  data-testid="pdp-stage-zoom-trigger"
                  className="group relative block h-full w-full border-0 p-0 bg-transparent cursor-zoom-in overflow-hidden"
                >
                  <img
                    src={activeMedia.url || PLACEHOLDER_JEWELRY_IMAGE}
                    alt={activeMedia.alt || product.title}
                    loading="eager"
                    decoding="async"
                    className="h-full w-full object-cover object-center block transition-transform duration-300 ease-out md:group-hover:scale-[1.06]"
                  />
                </button>
              )}

              {/* Expand / Zoom Hint Pill (solid dark, zero blur) */}
              {activeMedia.type === 'video' ? (
                <button
                  type="button"
                  onClick={() => setLightboxOpen(true)}
                  aria-label="Open fullscreen gallery"
                  className="absolute top-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-[#2a2927] bg-[#0B0B0B] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[#262626] cursor-pointer"
                >
                  <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Expand</span>
                </button>
              ) : (
                <span className="pointer-events-none absolute bottom-3.5 right-3.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-[#2a2927] bg-[#0B0B0B] px-3 py-1.5 text-[12px] font-medium text-white">
                  <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Click to expand</span>
                </span>
              )}

              {/* Slide Counter Pill */}
              {hasMultiMedia ? (
                <span
                  aria-live="polite"
                  className={`pointer-events-none absolute left-3.5 z-10 inline-flex items-center rounded-full border border-[#2a2927] bg-[#0B0B0B] px-3 py-1.5 text-[12px] font-medium tracking-[0.04em] text-white tabular-nums ${
                    activeMedia.type === 'video' ? 'bottom-14' : 'bottom-3.5'
                  }`}
                >
                  {safeIndex + 1} / {slides.length}
                </span>
              ) : null}

              {/* Prev / Next Chevrons */}
              {hasMultiMedia ? (
                <>
                  <button
                    type="button"
                    aria-label="Previous product media"
                    onClick={() => setActiveMediaIndex((safeIndex - 1 + slides.length) % slides.length)}
                    className="absolute left-3 top-1/2 z-10 -translate-y-1/2 inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#ece9e2] bg-white text-[#111111] shadow-sm hover:border-[#0B0B0B] cursor-pointer"
                  >
                    <ChevronLeft className="h-4 w-4" strokeWidth={1.8} />
                  </button>
                  <button
                    type="button"
                    aria-label="Next product media"
                    onClick={() => setActiveMediaIndex((safeIndex + 1) % slides.length)}
                    className="absolute right-3 top-1/2 z-10 -translate-y-1/2 inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#ece9e2] bg-white text-[#111111] shadow-sm hover:border-[#0B0B0B] cursor-pointer"
                  >
                    <ChevronRight className="h-4 w-4" strokeWidth={1.8} />
                  </button>
                </>
              ) : null}

              {/* Top-Left Status Badge */}
              {priceState.kind === 'priced' && (priceState.discountPercent || product.isFlashSale) ? (
                <span className="pointer-events-none absolute top-3.5 left-3.5 z-10 inline-flex items-center rounded-full border border-[#f5d0d3] bg-[#fae8e8] px-3 py-1 text-[12px] font-semibold text-[#b42336]">
                  {priceState.discountPercent ? `Save ${priceState.discountPercent}%` : 'Flash Offer'}
                </span>
              ) : product.isReadyToShip ? (
                <span className="pointer-events-none absolute top-3.5 left-3.5 z-10 inline-flex items-center rounded-full bg-[#0B0B0B] px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.03em] text-white">
                  Ready to Ship
                </span>
              ) : null}
            </div>

            {/* Thumbnail Rail */}
            {hasMultiMedia ? (
              <div
                role="list"
                aria-label="Product media thumbnails"
                className="mt-3.5 flex flex-row items-center gap-2.5 overflow-x-auto px-1 py-1 no-scrollbar lg:mt-0 lg:absolute lg:inset-y-0 lg:left-0 lg:w-[84px] lg:flex-col lg:items-center lg:gap-2.5 lg:overflow-y-auto lg:overflow-x-hidden lg:p-1"
              >
                {slides.map((item, idx) => {
                  const selected = idx === safeIndex
                  const thumb = item.type === 'video' ? item.posterUrl : item.url
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveMediaIndex(idx)}
                      aria-label={
                        item.type === 'video'
                          ? `Play product video ${idx + 1}`
                          : `View product image ${idx + 1}`
                      }
                      aria-pressed={selected}
                      className={`relative h-[70px] w-[70px] sm:h-[74px] sm:w-[74px] shrink-0 overflow-hidden rounded-xl bg-[#f7f6f3] p-0 cursor-pointer transition-all ${
                        selected
                          ? 'ring-2 ring-[#0B0B0B] ring-offset-2 ring-offset-white opacity-100'
                          : 'border border-[#ece9e2] opacity-85 hover:opacity-100 hover:border-[#b8b4ab]'
                      }`}
                    >
                      <img
                        src={thumb || PLACEHOLDER_JEWELRY_IMAGE}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover block"
                      />
                      {item.type === 'video' ? (
                        <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
                            <Play className="h-3 w-3 fill-white ml-0.5" />
                          </span>
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>

          {/* Right Column (5/12): Sticky Conversion Buy Box */}
          <div
            id="pdp-buy-box"
            className="lg:col-span-5 min-w-0 lg:sticky lg:top-[calc(var(--d4u-header-height,105px)+20px)] flex flex-col gap-5"
          >
            {/* Header & Price */}
            <div className="flex flex-col gap-2.5 min-w-0">
              {eyebrowLabel ? (
                <p
                  data-testid="pdp-eyebrow-label"
                  className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]"
                >
                  {eyebrowLabel}
                </p>
              ) : null}

              <h1 className="m-0 text-[26px] sm:text-[32px] font-semibold tracking-[-0.02em] leading-[1.16] text-[#0B0B0B]">
                {product.title}
              </h1>

              {product.subtitle ? (
                <p className="m-0 text-[13.5px] text-[#595959] leading-[1.55]">
                  {product.subtitle}
                </p>
              ) : null}

              {priceState.kind === 'priced' ? (
                <div
                  data-track-id="price_section"
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 pt-0.5"
                >
                  <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
                    <span
                      data-testid="pdp-price"
                      className="text-[24px] sm:text-[26px] font-semibold tracking-[-0.015em] text-[#0B0B0B]"
                    >
                      {priceState.unitFormatted}
                    </span>
                    {priceState.compareAtFormatted ? (
                      <span className="text-[16px] line-through text-[#999999]">
                        {priceState.compareAtFormatted}
                      </span>
                    ) : null}
                    {priceState.discountPercent ? (
                      <span className="rounded-full bg-[#fae8e8] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#b42336]">
                        -{priceState.discountPercent}%
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#666666] tabular-nums">
                    {selectedVariant ? (
                      selectedVariant.inStock ? (
                        <span className="font-medium text-[#4a4a4a]">In Stock</span>
                      ) : (
                        <span className="font-medium text-[#b42336]">Out of Stock</span>
                      )
                    ) : null}
                    {selectedVariant?.sku ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>SKU: {selectedVariant.sku}</span>
                      </>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div data-track-id="price_section" className="pt-0.5">
                  <span data-testid="pdp-price" className="text-[22px] font-semibold text-[#737373]">
                    Currently Unavailable
                  </span>
                </div>
              )}
            </div>

            {/* Multi-Dimensional Option Matrix */}
            {product.optionGroups.length > 0 ? (
              <div data-testid="pdp-option-groups" className="flex flex-col gap-5">
                {product.optionGroups.map((group) => {
                  const currentVal = selection[group.id] ?? ''
                  const currentLabel =
                    group.values.find((v) => v.value === currentVal)?.label ?? currentVal
                  const isColor = isColorOptionGroup(group.title, group.values)
                  const useSegmented = shouldUseSegmentedOptionBar(group)

                  return (
                    <fieldset key={group.id} className="border-0 m-0 p-0">
                      <legend className="mb-2.5 flex items-center gap-1.5 text-[13px] text-[#595959] p-0">
                        <span className="font-medium">{group.title}:</span>
                        <span className="font-semibold text-[#0B0B0B]">{currentLabel}</span>
                      </legend>

                      {isColor ? (
                        <div className="flex flex-wrap items-center gap-3 px-1 py-1">
                          {group.values.map((opt) => {
                            const selected = currentVal === opt.value
                            const available = isOptionValueAvailableForSelection(
                              product.variants,
                              selection,
                              group.id,
                              opt.value,
                            )
                            const swatch =
                              resolveColorSwatch(opt.label) ?? resolveColorSwatch(opt.value)
                            if (!swatch) {
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  disabled={!available}
                                  aria-pressed={selected}
                                  onClick={() => handleOptionSelect(group.id, opt.value)}
                                  className={`rounded-full px-3.5 py-2 text-[12.5px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                    selected
                                      ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                                      : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#0B0B0B]'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              )
                            }
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={!available}
                                aria-label={`${group.title}: ${opt.label}`}
                                aria-pressed={selected}
                                title={opt.label}
                                onClick={() => handleOptionSelect(group.id, opt.value)}
                                className={`relative h-9 w-9 rounded-full p-0 border-0 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                                  selected
                                    ? 'ring-[1.5px] ring-[#0B0B0B] ring-offset-[3px] ring-offset-white'
                                    : 'hover:ring-[1.5px] hover:ring-[#b8b4ab] hover:ring-offset-[2px] hover:ring-offset-white'
                                }`}
                              >
                                <span
                                  className="block h-full w-full rounded-full"
                                  style={{
                                    background: swatch.background,
                                    boxShadow: `inset 0 0 0 1px ${swatch.borderColor}`,
                                  }}
                                />
                              </button>
                            )
                          })}
                        </div>
                      ) : useSegmented ? (
                        <div
                          className={`grid rounded-full border border-[#e5e2dc] bg-[#faf9f6] p-1 gap-1 ${
                            group.values.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
                          }`}
                        >
                          {group.values.map((opt) => {
                            const selected = currentVal === opt.value
                            const available = isOptionValueAvailableForSelection(
                              product.variants,
                              selection,
                              group.id,
                              opt.value,
                            )
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={!available}
                                aria-pressed={selected}
                                onClick={() => handleOptionSelect(group.id, opt.value)}
                                className={`rounded-full px-3 py-2 text-[13px] transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed truncate ${
                                  selected
                                    ? 'border border-[#0B0B0B] bg-white font-semibold text-[#0B0B0B]'
                                    : 'border border-transparent bg-transparent font-medium text-[#595959] hover:text-[#0B0B0B]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {group.values.map((opt) => {
                            const selected = currentVal === opt.value
                            const available = isOptionValueAvailableForSelection(
                              product.variants,
                              selection,
                              group.id,
                              opt.value,
                            )
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={!available}
                                aria-pressed={selected}
                                onClick={() => handleOptionSelect(group.id, opt.value)}
                                className={`rounded-full px-3.5 py-2 text-[13px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                  selected
                                    ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                                    : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#0B0B0B]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </fieldset>
                  )
                })}
              </div>
            ) : null}

            {/* Quantity + Add to Bag + Wishlist Row */}
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2 sm:gap-2.5">
                <div
                  aria-label="Quantity"
                  className="inline-flex h-12 shrink-0 items-center rounded-full border border-[#e5e2dc] bg-white px-1 sm:px-1.5"
                >
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="inline-flex h-9 w-7 sm:w-8 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                  >
                    <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                  <span
                    data-testid="pdp-qty"
                    className="w-6 sm:w-7 text-center text-[13.5px] sm:text-[14px] font-semibold text-[#111111] tabular-nums"
                  >
                    {quantity}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    disabled={quantity >= 20}
                    onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                    className="inline-flex h-9 w-7 sm:w-8 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="pdp-add-to-bag"
                  data-track-id="add_to_cart_cta"
                  disabled={
                    addingToBag ||
                    priceState.kind !== 'priced' ||
                    !selectedVariant ||
                    !selectedVariant.inStock
                  }
                  onClick={() => void handleAddToBag()}
                  className="flex h-12 flex-1 min-w-0 items-center justify-center gap-1.5 sm:gap-2 rounded-full bg-[#0B0B0B] px-3 sm:px-5 text-[13px] sm:text-[14.5px] font-semibold text-white hover:bg-[#262626] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {addingToBag ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" strokeWidth={2} />
                  ) : (
                    <ShoppingBag className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                  )}
                  <span className="truncate tabular-nums">
                    {addingToBag
                      ? 'Adding to Bag…'
                      : priceState.kind !== 'priced'
                        ? 'Currently Unavailable'
                        : selectedVariant?.inStock
                          ? `Add to Bag — ${priceState.totalFormatted}`
                          : 'Out of Stock'}
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="pdp-wishlist-button"
                  aria-label={isSaved ? 'Remove from wishlist' : 'Save to wishlist'}
                  aria-pressed={isSaved}
                  onClick={() => void handleWishlistClick()}
                  className={`inline-flex h-12 min-w-12 shrink-0 items-center justify-center rounded-full border bg-white transition-colors cursor-pointer ${
                    favoritesCount > 0 ? 'px-3.5 gap-1.5' : 'w-12'
                  } ${
                    isSaved
                      ? 'border-[#0B0B0B] text-[#0B0B0B]'
                      : 'border-[#e5e2dc] text-[#0B0B0B] hover:border-[#0B0B0B]'
                  }`}
                >
                  <Heart
                    aria-hidden="true"
                    className={`h-[18px] w-[18px] shrink-0 ${
                      isSaved ? 'fill-[#C81E1E] text-[#C81E1E]' : 'text-[#0B0B0B]'
                    }`}
                    strokeWidth={1.75}
                  />
                  {favoritesCount > 0 ? (
                    <span className="text-[13px] font-medium text-[#444444] tabular-nums">
                      {favoritesCount.toLocaleString('en-US')}
                    </span>
                  ) : null}
                </button>
              </div>

              {bagNotice ? (
                <p
                  role="alert"
                  className="m-0 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3.5 py-2.5 text-[12.5px] text-[#333333]"
                >
                  {bagNotice}
                </p>
              ) : null}

              {wishlistNotice ? (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ece9e2] bg-[#f7f6f3] px-3.5 py-2 text-[12.5px] text-[#333333]"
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

              <div className="flex justify-center">
                <a
                  href="#questions-discussion"
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#595959] underline decoration-[#cfcbc3] underline-offset-4 hover:text-[#0B0B0B] transition-colors"
                >
                  <Ruler className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Need Custom Sizing? Ask a Question</span>
                </a>
              </div>
            </div>

            {/* Trust Assurance Band */}
            <div className="rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px] text-[#404040]">
              <div className="flex items-center gap-2">
                <Globe2 className="h-4 w-4 shrink-0 text-[#0B0B0B]" strokeWidth={1.75} />
                <span>Insured Express Shipping</span>
              </div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#0B0B0B]" strokeWidth={1.75} />
                <span>1.5-Year Free Warranty</span>
              </div>
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 shrink-0 text-[#0B0B0B]" strokeWidth={1.75} />
                <span>Diamond-Tester Verified</span>
              </div>
            </div>
          </div>
        </div>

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
        onIndexChange={setActiveMediaIndex}
        productTitle={product.title}
      />
    </div>
  )
}
