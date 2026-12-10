'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Check,
  Heart,
  Mail,
  MessageCircle,
  Minus,
  Play,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Truck,
  ZoomIn,
} from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { StructuredBlocksView } from '@/components/storefront/StructuredBlocksView'
import {
  consumePendingWishlistIntent,
  savePendingWishlistIntent,
  toggleAccountWishlist,
} from '@/lib/account-api'
import { formatMajorDecimalCurrency } from '@/lib/format'
import { StoreApiError } from '@/lib/store-api'
import type {
  ProductDetailView,
  ProductMediaItem,
  ProductVariantView,
} from '@/lib/catalog-api'

export interface ProductDetailClientProps {
  product: ProductDetailView
}

interface CartIntentSummary {
  variantId: string
  variantTitle: string
  sku: string | null
  quantity: number
  unitPriceFormatted: string
}

function findMatchingVariant(
  variants: ProductVariantView[],
  selection: Record<string, string>
): ProductVariantView | null {
  const entries = Object.entries(selection)
  if (entries.length === 0) return variants[0] ?? null
  return (
    variants.find((v) =>
      entries.every(([optId, val]) => v.options[optId] === val)
    ) ?? null
  )
}

export function ProductDetailClient({ product }: ProductDetailClientProps) {
  const router = useRouter()
  const searchParams = useSearchParams()

  // Gallery state
  const [activeMediaIndex, setActiveMediaIndex] = useState(0)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [overrideVariantImage, setOverrideVariantImage] = useState<string | null>(null)

  // Standard variant selection & quantity state
  const [selection, setSelection] = useState<Record<string, string>>(
    () => product.defaultSelection
  )
  const [quantity, setQuantity] = useState(1)
  const [cartIntent, setCartIntent] = useState<CartIntentSummary | null>(null)

  // Wishlist state (strictly NO /account/api/auth/session probe on public PDP mount)
  const [savedInWishlist, setSavedInWishlist] = useState(false)
  const [wishlistBusy, setWishlistBusy] = useState(false)
  const [wishlistMessage, setWishlistMessage] = useState<string | null>(null)
  const resumedIntentRef = useRef(false)

  const selectedVariant = useMemo(() => {
    if (product.isCustomQuote) return null
    return findMatchingVariant(product.variants, selection)
  }, [product.isCustomQuote, product.variants, selection])

  // Sync variant-specific image when switching options
  useEffect(() => {
    if (!selectedVariant?.image) {
      setOverrideVariantImage(null)
      return
    }
    const existingIdx = product.media.findIndex(
      (m) => m.type === 'image' && m.url === selectedVariant.image
    )
    if (existingIdx >= 0) {
      setOverrideVariantImage(null)
      setActiveMediaIndex(existingIdx)
    } else {
      setOverrideVariantImage(selectedVariant.image)
    }
  }, [selectedVariant, product.media])

  // Complete pending wishlist save ONLY when explicitly returning from `/account/login?next=/product/<handle>?wishlist=pending`
  useEffect(() => {
    if (resumedIntentRef.current) return
    if (searchParams.get('wishlist') !== 'pending') return
    const intent = consumePendingWishlistIntent(product.id)
    if (!intent) return
    resumedIntentRef.current = true
    setWishlistBusy(true)
    void (async () => {
      try {
        const res = await toggleAccountWishlist(product.id)
        const nowSaved = Array.isArray(res.ids) && res.ids.includes(product.id)
        setSavedInWishlist(nowSaved)
        setWishlistMessage(
          nowSaved
            ? 'Saved to your 365D4U wishlist.'
            : 'Removed from your wishlist.'
        )
        router.replace(`/product/${encodeURIComponent(product.handle)}`, {
          scroll: false,
        })
      } catch {
        setWishlistMessage('Please sign in to save this piece to your wishlist.')
      } finally {
        setWishlistBusy(false)
      }
    })()
  }, [product.id, product.handle, router, searchParams])

  const handleOptionSelect = (optionId: string, value: string) => {
    const candidateSelection = { ...selection, [optionId]: value }
    const exact = findMatchingVariant(product.variants, candidateSelection)
    if (exact) {
      setSelection(candidateSelection)
    } else {
      // Snap cleanly to the first available variant matching the newly clicked value
      const fallback = product.variants.find((v) => v.options[optionId] === value)
      if (fallback) {
        setSelection({ ...selection, ...fallback.options })
      } else {
        setSelection(candidateSelection)
      }
    }
    setCartIntent(null)
  }

  const isOptionValueAvailable = (optionId: string, value: string): boolean => {
    return product.variants.some((v) => v.options[optionId] === value)
  }

  const handleWishlistClick = async () => {
    if (wishlistBusy) return
    setWishlistBusy(true)
    setWishlistMessage(null)
    try {
      const res = await toggleAccountWishlist(product.id)
      const nowSaved = Array.isArray(res.ids) && res.ids.includes(product.id)
      setSavedInWishlist(nowSaved)
      setWishlistMessage(
        nowSaved ? 'Saved to your wishlist.' : 'Removed from your wishlist.'
      )
    } catch (err) {
      if (err instanceof StoreApiError && err.status === 401) {
        const returnTo = `/product/${encodeURIComponent(product.handle)}?wishlist=pending`
        savePendingWishlistIntent({
          productId: product.id,
          returnTo,
        })
        router.push(`/account/login?next=${encodeURIComponent(returnTo)}`)
        return
      }
      setWishlistMessage('Unable to update wishlist right now. Please try again.')
    } finally {
      setWishlistBusy(false)
    }
  }

  const handleAddToBag = () => {
    if (product.isCustomQuote || !selectedVariant || !selectedVariant.inStock) return
    setCartIntent({
      variantId: selectedVariant.id,
      variantTitle: selectedVariant.title,
      sku: selectedVariant.sku,
      quantity,
      unitPriceFormatted: formatMajorDecimalCurrency(
        selectedVariant.price,
        selectedVariant.currencyCode
      ),
    })
  }

  const activeMedia: ProductMediaItem | null = overrideVariantImage
    ? {
        id: 'variant-override',
        type: 'image',
        url: overrideVariantImage,
        posterUrl: null,
        alt: product.title,
      }
    : product.media[activeMediaIndex] ?? product.media[0] ?? null

  const formattedSelectedPrice =
    !product.isCustomQuote && selectedVariant
      ? formatMajorDecimalCurrency(
          selectedVariant.price,
          selectedVariant.currencyCode
        )
      : !product.isCustomQuote && product.minPrice
        ? formatMajorDecimalCurrency(product.minPrice, product.currencyCode)
        : null

  const formattedCompareAt =
    !product.isCustomQuote && selectedVariant?.compareAtPrice
      ? formatMajorDecimalCurrency(
          selectedVariant.compareAtPrice,
          selectedVariant.currencyCode
        )
      : null

  const discountPercent =
    selectedVariant?.compareAtPrice && selectedVariant.price
      ? Math.round(
          ((Number(selectedVariant.compareAtPrice) - Number(selectedVariant.price)) /
            Number(selectedVariant.compareAtPrice)) *
            100
        )
      : null

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
      {/* Left Column: Studio Media Gallery + Thumbnail Rail */}
      <div className="lg:col-span-7 space-y-3.5">
        <div className="relative aspect-square w-full overflow-hidden rounded-[16px] bg-[#f5f5f5] border border-[#ebebeb]">
          {activeMedia?.type === 'video' ? (
            <video
              key={activeMedia.url}
              src={activeMedia.url}
              poster={activeMedia.posterUrl || undefined}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full object-contain bg-black block"
            />
          ) : (
            <button
              type="button"
              onClick={() => activeMedia && setZoomOpen(true)}
              aria-label="Zoom product photo"
              className="group relative block h-full w-full border-0 p-0 bg-transparent cursor-zoom-in"
            >
              <SafeMediaImage
                src={activeMedia?.url ?? null}
                alt={activeMedia?.alt ?? product.title}
                loading="eager"
                className="h-full w-full object-cover block transition-transform duration-300 group-hover:scale-[1.02]"
              />
              {activeMedia ? (
                <span className="pointer-events-none absolute bottom-3.5 right-3.5 inline-flex items-center gap-1.5 rounded-full bg-white/90 px-3 py-1.5 text-[12px] font-medium text-[#111111] shadow-sm backdrop-blur-xs">
                  <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Zoom</span>
                </span>
              ) : null}
            </button>
          )}

          {product.isCustomQuote ? (
            <span className="pointer-events-none absolute top-4 left-4 inline-flex items-center gap-1.5 rounded-full bg-[#111111]/90 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.04em] text-white backdrop-blur-xs">
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Bespoke · Made to Order</span>
            </span>
          ) : product.isFlashSale || (discountPercent && discountPercent >= 5) ? (
            <span className="pointer-events-none absolute top-4 left-4 inline-flex items-center rounded-full bg-[#111111]/90 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.04em] text-white backdrop-blur-xs">
              {discountPercent && discountPercent >= 5
                ? `Save ${discountPercent}%`
                : 'Flash Offer'}
            </span>
          ) : product.isReadyToShip ? (
            <span className="pointer-events-none absolute top-4 left-4 inline-flex items-center rounded-full bg-[#111111]/90 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.04em] text-white backdrop-blur-xs">
              Ready to Ship
            </span>
          ) : null}
        </div>

        {/* Thumbnail Rail */}
        {product.media.length > 1 ? (
          <div
            role="list"
            aria-label="Product media thumbnails"
            className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar"
          >
            {product.media.map((item, idx) => {
              const isSelected = !overrideVariantImage && idx === activeMediaIndex
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setOverrideVariantImage(null)
                    setActiveMediaIndex(idx)
                  }}
                  aria-label={
                    item.type === 'video'
                      ? `Play product video ${idx + 1}`
                      : `View product image ${idx + 1}`
                  }
                  aria-pressed={isSelected}
                  className={`relative h-[74px] w-[74px] sm:h-[84px] sm:w-[84px] shrink-0 overflow-hidden rounded-[10px] border-2 bg-[#f5f5f5] p-0 cursor-pointer transition-all ${
                    isSelected
                      ? 'border-[#111111] ring-1 ring-[#111111]'
                      : 'border-transparent hover:border-[#cccccc]'
                  }`}
                >
                  {item.type === 'video' ? (
                    <>
                      <SafeMediaImage
                        src={item.posterUrl}
                        alt={item.alt}
                        className="h-full w-full object-cover block"
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
                        <Play className="h-5 w-5 fill-white" />
                      </span>
                    </>
                  ) : (
                    <SafeMediaImage
                      src={item.url}
                      alt={item.alt}
                      className="h-full w-full object-cover block"
                    />
                  )}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      {/* Right Column: Title, Price/Custom Quote, Option Matrix, Actions */}
      <div className="lg:col-span-5 lg:sticky lg:top-[150px] space-y-6">
        <div className="space-y-2.5 border-b border-[#ebebeb] pb-5">
          {product.categories.length > 0 ? (
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#737373]">
              {product.categories
                .slice(0, 2)
                .map((c) => c.name)
                .join(' · ')}
            </p>
          ) : null}

          <div className="flex items-start justify-between gap-3">
            <h1 className="m-0 text-[26px] sm:text-[30px] font-semibold tracking-[-0.02em] leading-[1.2] text-[#111111]">
              {product.title}
            </h1>

            <button
              type="button"
              onClick={handleWishlistClick}
              disabled={wishlistBusy}
              aria-label={
                savedInWishlist ? 'Remove from wishlist' : 'Save to wishlist'
              }
              aria-pressed={savedInWishlist}
              className={`mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                savedInWishlist
                  ? 'border-[#111111] bg-[#111111] text-white'
                  : 'border-[#e0e0e0] bg-white text-[#111111] hover:border-[#111111]'
              }`}
            >
              <Heart
                className={`h-4 w-4 ${savedInWishlist ? 'fill-current' : ''}`}
                strokeWidth={1.8}
              />
            </button>
          </div>

          {product.subtitle ? (
            <p className="m-0 text-[14px] text-[#595959] leading-[1.55]">
              {product.subtitle}
            </p>
          ) : null}

          {wishlistMessage ? (
            <p
              role="status"
              className="m-0 text-[12.5px] font-medium text-[#111111] bg-[#f4f4f5] rounded-[8px] px-3 py-1.5"
            >
              {wishlistMessage}
            </p>
          ) : null}

          {/* STRICT BINARY BUSINESS BOUNDARY: High-Custom Quote vs Standard Full Price */}
          {product.isCustomQuote ? (
            <div className="pt-2 space-y-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#111111] bg-[#111111] px-4 py-1.5 text-[13px] font-semibold tracking-[0.02em] text-white">
                <span>Custom Quote · Made to Order</span>
              </div>
              <p className="m-0 text-[13.5px] text-[#595959] leading-[1.6]">
                Every bespoke piece is individually priced based on your letters,
                dimensions, metal purity (925 Silver, 14K/18K Solid Gold), and VVS
                moissanite or lab diamond selection.
              </p>
            </div>
          ) : (
            <div className="pt-2 space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-2.5 tabular-nums">
                <span
                  data-testid="pdp-price"
                  className="text-[26px] font-semibold text-[#111111] tracking-[-0.01em]"
                >
                  {formattedSelectedPrice}
                </span>
                {formattedCompareAt ? (
                  <span className="text-[16px] line-through text-[#8c8c8c]">
                    {formattedCompareAt}
                  </span>
                ) : null}
                {discountPercent && discountPercent >= 5 ? (
                  <span className="rounded-full bg-[#fef2f2] px-2.5 py-0.5 text-[12px] font-semibold text-[#b91c1c]">
                    -{discountPercent}%
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
                {selectedVariant?.inStock ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#15803d]">
                    <span className="h-2 w-2 rounded-full bg-[#16a34a]" />
                    <span>In Stock</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#b91c1c]">
                    <span className="h-2 w-2 rounded-full bg-[#dc2626]" />
                    <span>Out of Stock</span>
                  </span>
                )}
                {selectedVariant?.sku ? (
                  <span className="text-[#737373] tabular-nums">
                    SKU: {selectedVariant.sku}
                  </span>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {/* Purchase / Inquiry Controls */}
        {product.isCustomQuote ? (
          <div className="space-y-4">
            <Link
              href="/contact"
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#111111] px-6 py-3.5 text-[15px] font-semibold text-white no-underline hover:bg-[#2a2a2a] transition-colors"
            >
              <span>Request a Custom Quote</span>
            </Link>

            <div className="rounded-[14px] border border-[#e5e5e5] bg-[#f8f9fa] p-4 space-y-3">
              <p className="m-0 text-[12px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                Direct Concierge Channels
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <a
                  href="sms:+16173097363"
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-[#e0e0e0] bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>SMS / WhatsApp</span>
                </a>
                <a
                  href="https://www.instagram.com/custom365d/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-[#e0e0e0] bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  <span>IG @custom365d</span>
                </a>
                <a
                  href="mailto:support@custom365d.com"
                  className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-[#e0e0e0] bg-white px-3 py-2.5 text-[12.5px] font-medium text-[#111111] no-underline hover:border-[#111111] transition-colors"
                >
                  <Mail className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Email Studio</span>
                </a>
              </div>
              <p className="m-0 text-[12.5px] text-[#595959]">
                Want to see how 2D sketches, 3D CAD, and 4-stage milestone approvals
                work?{' '}
                <Link
                  href="/custom-jewelry-process"
                  className="font-medium text-[#111111] underline underline-offset-2"
                >
                  Read Custom Jewelry Process →
                </Link>
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Multi-Option Variant Matrix */}
            {product.optionGroups.map((group) => {
              const currentVal = selection[group.id] ?? ''
              const currentLabel =
                group.values.find((v) => v.value === currentVal)?.label ?? currentVal
              return (
                <fieldset key={group.id} className="border-0 m-0 p-0 space-y-2.5">
                  <legend className="flex items-center gap-2 text-[13px] font-semibold text-[#111111] p-0">
                    <span>{group.title}:</span>
                    <span className="font-normal text-[#595959]">{currentLabel}</span>
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {group.values.map((opt) => {
                      const isSelected = currentVal === opt.value
                      const available = isOptionValueAvailable(group.id, opt.value)
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={!available}
                          aria-pressed={isSelected}
                          onClick={() => handleOptionSelect(group.id, opt.value)}
                          className={`rounded-full px-3.5 py-2 text-[13px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                            isSelected
                              ? 'border-[#111111] bg-[#111111] text-white'
                              : 'border-[#d4d4d4] bg-white text-[#111111] hover:border-[#111111]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
              )
            })}

            {/* Quantity Stepper + Add to Bag */}
            <div className="flex items-stretch gap-3 pt-1">
              <div
                aria-label="Quantity"
                className="inline-flex items-center rounded-full border border-[#d4d4d4] bg-white px-1.5"
              >
                <button
                  type="button"
                  aria-label="Decrease quantity"
                  disabled={quantity <= 1}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="inline-flex h-10 w-9 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                >
                  <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
                <span
                  data-testid="pdp-qty"
                  className="w-8 text-center text-[14px] font-semibold text-[#111111] tabular-nums"
                >
                  {quantity}
                </span>
                <button
                  type="button"
                  aria-label="Increase quantity"
                  disabled={quantity >= 20}
                  onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                  className="inline-flex h-10 w-9 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              </div>

              <button
                type="button"
                data-testid="pdp-add-to-bag"
                disabled={!selectedVariant || !selectedVariant.inStock}
                onClick={handleAddToBag}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-[#111111] px-6 py-3.5 text-[15px] font-semibold text-white hover:bg-[#2a2a2a] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ShoppingBag className="h-4 w-4" strokeWidth={1.8} />
                <span>
                  {selectedVariant?.inStock ? 'Add to Bag' : 'Out of Stock'}
                </span>
              </button>
            </div>

            {/* Honest CartIntentBridge Status (Ready for Step 2C Cart/Checkout BFF) */}
            {cartIntent ? (
              <div
                role="status"
                data-testid="cart-intent-notice"
                className="rounded-[12px] border border-[#111111]/15 bg-[#f8f9fa] p-4 space-y-2 text-[13px]"
              >
                <div className="flex items-center gap-2 font-semibold text-[#111111]">
                  <Check className="h-4 w-4 text-[#15803d]" strokeWidth={2.2} />
                  <span>Selection Confirmed ({cartIntent.quantity}× {cartIntent.unitPriceFormatted})</span>
                </div>
                <p className="m-0 text-[#555555] leading-[1.55]">
                  Online bag checkout is finishing rollout shortly. No order or charge has
                  been created yet. You can save this piece to your wishlist or message our
                  concierge with SKU{' '}
                  <span className="font-mono font-medium text-[#111111]">
                    {cartIntent.sku ?? cartIntent.variantId}
                  </span>{' '}
                  to complete your order immediately.
                </p>
                <div className="flex flex-wrap gap-3 pt-1">
                  <Link
                    href="/contact"
                    className="font-semibold text-[#111111] underline underline-offset-2"
                  >
                    Order via Concierge →
                  </Link>
                  <Link
                    href="/pay"
                    className="font-medium text-[#555555] hover:text-[#111111] underline underline-offset-2"
                  >
                    Have a Payment Card?
                  </Link>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* Short Summary & Studio Trust Promises */}
        {product.shortDescriptionBlocks.length > 0 ? (
          <div className="border-t border-[#ebebeb] pt-5">
            <StructuredBlocksView blocks={product.shortDescriptionBlocks} />
          </div>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[#ebebeb] pt-5 text-[12.5px] text-[#404040]">
          <div className="flex items-start gap-2.5 rounded-[12px] bg-[#f8f9fa] p-3">
            <ShieldCheck className="h-4 w-4 text-[#111111] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div>
              <p className="m-0 font-semibold text-[#111111]">1.5-Year Free Warranty</p>
              <p className="m-0 text-[#666666]">Complimentary stone &amp; clasp care.</p>
            </div>
          </div>
          <div className="flex items-start gap-2.5 rounded-[12px] bg-[#f8f9fa] p-3">
            <Truck className="h-4 w-4 text-[#111111] shrink-0 mt-0.5" strokeWidth={1.75} />
            <div>
              <p className="m-0 font-semibold text-[#111111]">Insured Global Shipping</p>
              <p className="m-0 text-[#666666]">Free US shipping; free intl $300+.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Click-to-Zoom Lightbox */}
      <Drawer
        open={zoomOpen && activeMedia?.type === 'image'}
        onOpenChange={setZoomOpen}
        side="center"
        title={product.title}
      >
        {activeMedia?.type === 'image' ? (
          <div className="bg-black flex items-center justify-center p-2 sm:p-4 max-h-[82vh]">
            <SafeMediaImage
              src={activeMedia.url}
              alt={activeMedia.alt}
              loading="eager"
              className="max-h-[75vh] w-auto max-w-full object-contain"
            />
          </div>
        ) : null}
      </Drawer>
    </div>
  )
}
