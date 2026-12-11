'use client'

import Link from 'next/link'
import {
  Heart,
  Loader2,
  MessageCircle,
  Minus,
  Pencil,
  Plus,
  ShoppingBag,
} from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import type { PdpPriceDisplayState } from '@/lib/pdp-option-swatches'
import {
  formatStickyVariantSummary,
  resolveStickyBarAction,
} from '@/lib/pdp-sticky-bar'

export interface ProductStickyActionBarProps {
  visible: boolean
  productTitle: string
  thumbnailUrl: string | null
  priceState: PdpPriceDisplayState
  selectedOptions: Record<string, string>
  inStock: boolean
  quantity: number
  onQuantityChange: (nextQuantity: number) => void
  isSubmitting: boolean
  onAddToBag: () => void
  onEditOptions: () => void
  onAskAtelier: () => void
  savedInWishlist: boolean
  wishlistBusy: boolean
  onWishlistClick: () => void
}

export function ProductStickyActionBar({
  visible,
  productTitle,
  thumbnailUrl,
  priceState,
  selectedOptions,
  inStock,
  quantity,
  onQuantityChange,
  isSubmitting,
  onAddToBag,
  onEditOptions,
  onAskAtelier,
  savedInWishlist,
  wishlistBusy,
  onWishlistClick,
}: ProductStickyActionBarProps) {
  const tabIndex = visible ? 0 : -1
  const variantSummary = formatStickyVariantSummary(selectedOptions, 44)
  const mobileVariantSummary = formatStickyVariantSummary(selectedOptions, 28)

  const action = resolveStickyBarAction({
    priceState,
    inStock,
    isSubmitting,
    formattedTotal:
      priceState.kind === 'priced' ? priceState.totalFormatted : null,
  })

  const showDesktopStepper = priceState.kind === 'priced' && inStock

  return (
    <aside
      aria-label="Quick purchase bar"
      aria-hidden={!visible}
      data-pdp-sticky-bar="true"
      data-pdp-sticky-visible={visible ? 'true' : 'false'}
      className={`fixed inset-x-0 bottom-0 z-[40] border-t border-[#ece9e2] bg-white/95 backdrop-blur-md shadow-[0_-10px_30px_rgba(17,17,17,0.06)] pb-[env(safe-area-inset-bottom,0px)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none will-change-transform ${
        visible
          ? 'translate-y-0 opacity-100'
          : 'translate-y-full opacity-0 pointer-events-none'
      }`}
    >
      {/* Desktop Bar (>= md) */}
      <div className="hidden md:flex mx-auto max-w-[1280px] items-center justify-between gap-4 px-6 lg:px-8 py-3">
        {/* Left Cluster: 44x44 Thumbnail + Stacked Title & Editable Variant Summary */}
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[#ece9e2] bg-[#f7f6f3]">
            <SafeMediaImage
              src={thumbnailUrl}
              alt={productTitle}
              className="h-full w-full object-cover block"
            />
          </div>

          <div className="min-w-0">
            <p className="m-0 text-[14px] font-semibold leading-[1.3] text-[#111111] truncate max-w-[340px] lg:max-w-[440px]">
              {productTitle}
            </p>
            {variantSummary ? (
              <button
                type="button"
                tabIndex={tabIndex}
                data-pdp-sticky-edit="true"
                onClick={onEditOptions}
                className="mt-0.5 inline-flex max-w-full items-center gap-1.5 border-0 bg-transparent p-0 text-[12px] text-[#595959] hover:text-[#111111] transition-colors cursor-pointer"
              >
                <span className="truncate">{variantSummary}</span>
                <span aria-hidden="true" className="shrink-0 text-[#b0aba2]">
                  ·
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[#111111] underline decoration-[#cfcbc3] underline-offset-2">
                  <span>Edit</span>
                  <Pencil className="h-2.5 w-2.5" strokeWidth={1.9} />
                </span>
              </button>
            ) : priceState.kind === 'custom_quote' ? (
              <p className="m-0 mt-0.5 text-[12px] text-[#666666] truncate">
                {priceState.subtitle}
              </p>
            ) : null}
          </div>
        </div>

        {/* Right Cluster: Price + Compact Stepper + Obsidian CTA + Circular Wishlist */}
        <div className="flex items-center gap-3 shrink-0">
          {/* Live Price Readout */}
          <div className="flex items-baseline gap-2 tabular-nums pr-1">
            {priceState.kind === 'priced' ? (
              <>
                <span
                  data-pdp-sticky-price="true"
                  className="text-[16px] font-semibold tracking-[-0.01em] text-[#111111]"
                >
                  {priceState.unitFormatted}
                </span>
                {priceState.compareAtFormatted ? (
                  <span className="text-[13px] line-through text-[#999999]">
                    {priceState.compareAtFormatted}
                  </span>
                ) : null}
              </>
            ) : priceState.kind === 'custom_quote' ? (
              <span
                data-pdp-sticky-price="true"
                className="text-[14.5px] font-semibold text-[#111111]"
              >
                {priceState.label}
              </span>
            ) : (
              <span
                data-pdp-sticky-price="true"
                className="text-[14.5px] font-semibold text-[#737373]"
              >
                {priceState.label}
              </span>
            )}
          </div>

          {/* Compact Quantity Stepper (Standard Buyable Only, synced 1:1) */}
          {showDesktopStepper ? (
            <div
              aria-label="Sticky bar quantity"
              className="inline-flex h-10 shrink-0 items-center rounded-full border border-[#e5e2dc] bg-white px-1"
            >
              <button
                type="button"
                tabIndex={tabIndex}
                aria-label="Decrease quantity"
                disabled={quantity <= 1 || isSubmitting}
                onClick={() => onQuantityChange(Math.max(1, quantity - 1))}
                className="inline-flex h-8 w-7 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
              >
                <Minus className="h-3 w-3" strokeWidth={2} />
              </button>
              <span
                data-pdp-sticky-qty="true"
                className="w-6 text-center text-[13px] font-semibold text-[#111111] tabular-nums"
              >
                {quantity}
              </span>
              <button
                type="button"
                tabIndex={tabIndex}
                aria-label="Increase quantity"
                disabled={quantity >= 20 || isSubmitting}
                onClick={() => onQuantityChange(Math.min(20, quantity + 1))}
                className="inline-flex h-8 w-7 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
              >
                <Plus className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>
          ) : null}

          {/* Primary Obsidian Pill CTA */}
          {action.kind === 'custom_quote' ? (
            <Link
              href="/contact"
              tabIndex={tabIndex}
              data-pdp-sticky-cta="true"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111111] px-6 text-[14px] font-semibold text-white whitespace-nowrap no-underline hover:bg-[#222222] transition-colors"
            >
              <span>{action.desktopLabel}</span>
            </Link>
          ) : action.kind === 'unavailable' ? (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta="true"
              onClick={onAskAtelier}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111111] px-6 text-[14px] font-semibold text-white whitespace-nowrap hover:bg-[#222222] transition-colors cursor-pointer"
            >
              <MessageCircle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
              <span>{action.desktopLabel}</span>
            </button>
          ) : (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta="true"
              disabled={action.disabled}
              onClick={onAddToBag}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111111] px-6 text-[14px] font-semibold text-white whitespace-nowrap hover:bg-[#222222] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
            >
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin shrink-0" strokeWidth={2} />
              ) : (
                <ShoppingBag className="h-4 w-4 shrink-0" strokeWidth={1.8} />
              )}
              <span>{action.desktopLabel}</span>
            </button>
          )}

          {/* Circular Wishlist Heart (synced 1:1) */}
          <button
            type="button"
            tabIndex={tabIndex}
            onClick={onWishlistClick}
            disabled={wishlistBusy}
            aria-label={
              savedInWishlist ? 'Remove from wishlist' : 'Save to wishlist'
            }
            aria-pressed={savedInWishlist}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
              savedInWishlist
                ? 'border-[#111111] bg-[#111111] text-white'
                : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#111111]'
            }`}
          >
            <Heart
              className={`h-[16px] w-[16px] ${savedInWishlist ? 'fill-current' : ''}`}
              strokeWidth={1.75}
            />
          </button>
        </div>
      </div>

      {/* Mobile Compact Single-Row Bar (< md) */}
      <div className="flex md:hidden items-center justify-between gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5 tabular-nums">
            {priceState.kind === 'priced' ? (
              <>
                <span
                  data-pdp-sticky-price-mobile="true"
                  className="text-[15.5px] font-semibold leading-[1.2] text-[#111111]"
                >
                  {priceState.unitFormatted}
                </span>
                {priceState.compareAtFormatted ? (
                  <span className="text-[12px] line-through text-[#999999]">
                    {priceState.compareAtFormatted}
                  </span>
                ) : null}
              </>
            ) : priceState.kind === 'custom_quote' ? (
              <span
                data-pdp-sticky-price-mobile="true"
                className="text-[14.5px] font-semibold leading-[1.2] text-[#111111]"
              >
                {priceState.label}
              </span>
            ) : (
              <span
                data-pdp-sticky-price-mobile="true"
                className="text-[14.5px] font-semibold leading-[1.2] text-[#737373]"
              >
                {priceState.label}
              </span>
            )}
          </div>

          {mobileVariantSummary ? (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-edit-mobile="true"
              onClick={onEditOptions}
              className="mt-0.5 inline-flex max-w-full items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] leading-[1.3] text-[#595959] hover:text-[#111111] transition-colors cursor-pointer text-left"
            >
              <span className="truncate">{mobileVariantSummary}</span>
              <span aria-hidden="true" className="shrink-0 text-[#b0aba2]">
                ·
              </span>
              <span className="shrink-0 font-medium text-[#111111] underline decoration-[#cfcbc3] underline-offset-2">
                Edit
              </span>
            </button>
          ) : (
            <p className="m-0 mt-0.5 text-[11.5px] leading-[1.3] text-[#666666] truncate">
              {priceState.kind === 'custom_quote'
                ? priceState.subtitle
                : productTitle}
            </p>
          )}
        </div>

        <div className="shrink-0">
          {action.kind === 'custom_quote' ? (
            <Link
              href="/contact"
              tabIndex={tabIndex}
              data-pdp-sticky-cta-mobile="true"
              className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#111111] px-5 text-[13.5px] font-medium text-white whitespace-nowrap no-underline hover:bg-[#222222] transition-colors"
            >
              {action.mobileLabel}
            </Link>
          ) : action.kind === 'unavailable' ? (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta-mobile="true"
              onClick={onAskAtelier}
              className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#111111] px-5 text-[13.5px] font-medium text-white whitespace-nowrap hover:bg-[#222222] transition-colors cursor-pointer"
            >
              {action.mobileLabel}
            </button>
          ) : (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta-mobile="true"
              disabled={action.disabled}
              onClick={onAddToBag}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-[#111111] px-5 text-[13.5px] font-medium text-white whitespace-nowrap hover:bg-[#222222] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {isSubmitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" strokeWidth={2} />
              ) : null}
              <span>{action.mobileLabel}</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
