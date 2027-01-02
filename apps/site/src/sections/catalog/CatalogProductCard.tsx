import { useCallback, useState, type MouseEvent } from 'react'
import { Heart, MessageCircle, Star } from 'lucide-react'
import type { CatalogProductItem } from '../../kit/catalog-shared'
import { openFloatingContactWidget } from '../../kit/floating-contact-bus'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeCoverVideoUrl } from '../../kit/site-assets'
import {
  toggleWishlistProduct,
  useStorefrontClientSession,
} from '../../kit/storefront-session'
import { LazyAmbientVideo } from '../home/LazyAmbientVideo'
import {
  computeCardAspectRatio,
  formatCatalogMoney,
  resolveCustomPricingDisplay,
  resolveProductCardStyle,
  type CardRadiusOption,
  type ProductCardStyleInput,
} from './catalog-layout'

export interface CatalogProductCardProps {
  product: CatalogProductItem
  index: number
  cardStyle?: ProductCardStyleInput
  variant?: 'waterfall' | 'high-custom'
  ratioOverride?: string
}

const RADIUS_CLASSES: Record<CardRadiusOption, string> = {
  none: 'rounded-none',
  sm: 'rounded-[8px]',
  md: 'rounded-[12px]',
  lg: 'rounded-[16px]',
}

function QuotePill({
  title,
  secondary = false,
}: {
  title: string
  secondary?: boolean
}) {
  return (
    <a
      href="/contact"
      aria-label={`Request a quote for ${title}`}
      aria-haspopup="dialog"
      data-floating-contact-external-trigger="true"
      data-track-id="get_price_cta"
      data-card-price-primary={secondary ? undefined : 'true'}
      data-card-price-secondary={secondary ? 'true' : undefined}
      className="relative mt-1.5 inline-flex h-6 w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] no-underline transition-colors hover:border-[#ad9369] hover:bg-[#f3ecdf] focus-visible:outline-2 focus-visible:outline-offset-1 sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return
        }
        if (
          openFloatingContactWidget({
            source: 'catalog_quote',
            returnFocusEl: event.currentTarget,
            ...(event.detail > 0 ? { clientX: event.clientX, clientY: event.clientY } : {}),
          })
        ) {
          event.preventDefault()
        }
      }}
    >
      <MessageCircle aria-hidden="true" className="h-3 w-3 shrink-0" />
      <span className="truncate">Request a quote</span>
    </a>
  )
}

export function CatalogProductCard({
  product,
  index,
  cardStyle,
  variant = 'waterfall',
  ratioOverride,
}: CatalogProductCardProps) {
  const session = useStorefrontClientSession()
  const [hovered, setHovered] = useState(false)
  const [hoverReady, setHoverReady] = useState(false)
  const [hoverFailed, setHoverFailed] = useState(false)
  const [imageFailed, setImageFailed] = useState(false)
  const [favDelta, setFavDelta] = useState(0)

  const resolvedStyle = resolveProductCardStyle(cardStyle)
  const { visibility, media_behavior } = resolvedStyle
  const isHairline = resolvedStyle.surface === 'hairline'
  const radiusClass =
    variant === 'high-custom' ? 'rounded-[13px]' : RADIUS_CLASSES[resolvedStyle.radius]
  const titleClampClass =
    variant === 'high-custom' || resolvedStyle.title_lines === 2
      ? 'line-clamp-2'
      : 'line-clamp-1'

  const coverVideoUrl =
    media_behavior.cover_video_mode !== 'poster_only'
      ? toSafeCoverVideoUrl(product.cover_video_url)
      : null
  const shouldPlayCoverVideo =
    Boolean(coverVideoUrl) &&
    (media_behavior.cover_video_mode === 'autoplay_in_view' || hovered)

  const baseImage = !imageFailed && product.image ? product.image : PLACEHOLDER_JEWELRY_IMAGE
  const hoverImage =
    !coverVideoUrl &&
    media_behavior.hover_secondary_image &&
    product.hoverImage &&
    product.hoverImage !== baseImage &&
    !hoverFailed
      ? product.hoverImage
      : null

  const aspect = computeCardAspectRatio(product, resolvedStyle.aspect_ratio)
  const cssAspect = ratioOverride ?? aspect.cssAspectRatio

  const customDisplay = resolveCustomPricingDisplay(product.customPricing)
  const isSaved = session.favoriteIds.has(product.id)
  const favoritesCount = Math.max(0, (product.favoritesCount || 0) + favDelta)

  const handleToggleFavorite = useCallback(
    async (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      const wasSaved = session.favoriteIds.has(product.id)
      setFavDelta((d) => d + (wasSaved ? -1 : 1))
      const res = await toggleWishlistProduct(product.id)
      if (res.saved === wasSaved) {
        setFavDelta((d) => d + (wasSaved ? 1 : -1))
      }
    },
    [product.id, session.favoriteIds],
  )

  const badgeText =
    visibility.show_badges
      ? product.isFlashSale || product.sale?.active
        ? product.discountPercent && product.discountPercent >= 1
          ? `-${product.discountPercent}%`
          : product.sale?.isLive
            ? 'LIVE'
            : 'FLASH'
        : product.discountPercent && product.discountPercent >= 5
          ? `-${product.discountPercent}%`
          : product.isReadyToShip
            ? 'READY TO SHIP'
            : null
      : null

  const renderPriceBlock = () => {
    if (!visibility.show_price && !visibility.show_quote_cta) return null

    if (customDisplay) {
      const quotePrimary =
        customDisplay.kind === 'quote_only' || customDisplay.kind === 'deposit_only'
      return (
        <div className="mt-1 min-w-0 w-full tabular-nums" data-custom-pricing-kind={customDisplay.kind}>
          {quotePrimary ? (
            visibility.show_quote_cta ? <QuotePill title={product.title} /> : null
          ) : visibility.show_price ? (
            <span
              data-card-price-primary="true"
              className="block text-[13px] sm:text-[13.5px] leading-[1.28] font-semibold text-[#111111]"
            >
              {customDisplay.primary_label}
            </span>
          ) : null}
          {!quotePrimary && !customDisplay.deposit_label ? (
            visibility.show_quote_cta ? <QuotePill title={product.title} secondary /> : null
          ) : visibility.show_deposit_hint ? (
            <span
              data-card-price-secondary="true"
              className="block mt-[3px] text-[11px] sm:text-[12px] leading-[1.28] font-normal text-[#595959]"
            >
              {customDisplay.kind === 'quote_only'
                ? 'Made to order'
                : customDisplay.card_secondary_label}
            </span>
          ) : null}
        </div>
      )
    }

    if (product.requiresQuote) {
      return (
        <div className="mt-1 min-w-0 w-full tabular-nums">
          {visibility.show_quote_cta ? <QuotePill title={product.title} /> : null}
          {visibility.show_deposit_hint ? (
            <span
              data-card-price-secondary="true"
              className="block mt-[3px] text-[11px] sm:text-[12px] leading-[1.28] font-normal text-[#595959]"
            >
              {product.customQuoteLabel || 'Custom Quote'}
            </span>
          ) : null}
        </div>
      )
    }

    if (visibility.show_price && product.price) {
      const formatted = formatCatalogMoney(product.price, product.currencyCode)
      const formattedCompare =
        visibility.show_compare_at &&
        product.compareAtPrice &&
        Number(product.compareAtPrice) > Number(product.price) + 0.005
          ? formatCatalogMoney(product.compareAtPrice, product.currencyCode)
          : null

      return (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[13px] sm:text-[13.5px] leading-[1.28] tabular-nums">
          <span data-card-price-primary="true" className="font-semibold text-[#111111]">
            {product.hasFromPrefix ? `From ${formatted}` : formatted}
          </span>
          {formattedCompare ? (
            <span className="text-[12px] text-[#737373] line-through">{formattedCompare}</span>
          ) : null}
        </div>
      )
    }

    return null
  }

  return (
    <article
      data-testid={variant === 'high-custom' ? 'high-custom-product-card' : 'catalog-product-card'}
      data-track-id="product_card"
      data-product-handle={product.handle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`group relative flex flex-col min-w-0 w-full bg-white ${
        isHairline
          ? `${radiusClass} border border-[#E5E2DC] overflow-hidden hover:border-[#C9C4BA] transition-colors`
          : ''
      }`}
    >
      {/* Media Box */}
      <div className="relative w-full">
        <a
          href={product.href}
          className={`block w-full overflow-hidden bg-[#f4f2ee] isolate ${
            isHairline ? '' : radiusClass
          }`}
          style={{ aspectRatio: cssAspect }}
        >
          <div className="relative w-full h-full">
            <img
              src={baseImage}
              alt={product.title}
              loading={index < 8 ? 'eager' : 'lazy'}
              decoding="async"
              onError={() => {
                if (product.image) setImageFailed(true)
              }}
              className="absolute inset-0 w-full h-full object-cover object-center block transition-transform duration-500 ease-out md:group-hover:scale-[1.04]"
            />
            {shouldPlayCoverVideo && coverVideoUrl ? (
              <div data-track-id="product_video" className="absolute inset-0 w-full h-full">
                <LazyAmbientVideo
                  src={coverVideoUrl}
                  poster={baseImage}
                  className="absolute inset-0 w-full h-full object-cover object-center block"
                />
              </div>
            ) : hoverImage && hovered ? (
              <img
                src={hoverImage}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
                onLoad={() => setHoverReady(true)}
                onError={() => setHoverFailed(true)}
                className={`pointer-events-none absolute inset-0 w-full h-full object-cover object-center block transition-opacity duration-300 ease-out ${
                  hoverReady ? 'md:opacity-100' : 'opacity-0'
                }`}
              />
            ) : null}

            {/* Solid monochrome status badge */}
            {badgeText && variant !== 'high-custom' ? (
              <span
                className={`pointer-events-none absolute top-2.5 left-2.5 z-[2] inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] ${
                  badgeText.startsWith('-') || badgeText === 'FLASH' || badgeText === 'LIVE'
                    ? 'bg-[#0B0B0B] text-white'
                    : 'bg-white text-[#0B0B0B] border border-[#e5e2dc]'
                }`}
              >
                {badgeText}
              </span>
            ) : null}
          </div>
        </a>

        {/* High-Custom Floating Save Heart Button (solid white circle, zero blur) */}
        {variant === 'high-custom' ? (
          <button
            type="button"
            onClick={(e) => void handleToggleFavorite(e)}
            aria-label={isSaved ? `Remove ${product.title} from saved` : `Save ${product.title}`}
            aria-pressed={isSaved}
            className="absolute top-2.5 right-2.5 z-[3] inline-flex h-[34px] w-[34px] items-center justify-center rounded-full bg-white border border-[#ece9e2] text-[#111111] shadow-[0_2px_8px_rgba(0,0,0,0.1)] hover:scale-105 transition-transform cursor-pointer"
          >
            <Heart
              aria-hidden="true"
              className={`h-[17px] w-[17px] ${
                isSaved ? 'fill-[#de284e] text-[#de284e]' : 'text-[#111111]'
              }`}
              strokeWidth={1.8}
            />
          </button>
        ) : null}
      </div>

      {/* Meta Footer */}
      <div className={isHairline ? 'p-3 sm:p-3.5 bg-white' : 'pt-2.5 bg-white'}>
        {visibility.show_title ? (
          <div className="flex items-start justify-between gap-2 min-w-0">
            <a
              href={product.href}
              className="min-w-0 flex-1 text-inherit no-underline group-hover:underline underline-offset-[3px]"
            >
              <h3
                className={`m-0 text-[13.5px] sm:text-[14.5px] font-semibold tracking-[-0.015em] leading-[1.3] text-[#111111] ${titleClampClass}`}
              >
                {product.title}
              </h3>
            </a>

            {/* Inline rating + favorites social stats */}
            {(visibility.show_rating && product.ratingAvg !== null && product.reviewCount > 0) ||
            (visibility.show_favorites && favoritesCount > 0) ? (
              <div className="inline-flex items-center gap-1.5 shrink-0 pt-[2px] text-[11px] font-medium text-[#666666] tabular-nums">
                {visibility.show_rating &&
                product.ratingAvg !== null &&
                product.reviewCount > 0 ? (
                  <span className="inline-flex items-center gap-0.5 text-[#444444]">
                    <Star
                      aria-hidden="true"
                      className="h-[11px] w-[11px] fill-[#111111] text-[#111111]"
                    />
                    <span>{product.ratingAvg.toFixed(1)}</span>
                  </span>
                ) : null}
                {visibility.show_favorites && favoritesCount > 0 ? (
                  <span
                    aria-label={`${favoritesCount} favorites`}
                    className="inline-flex items-center gap-0.5"
                  >
                    <Heart
                      aria-hidden="true"
                      className={`h-[11px] w-[11px] ${
                        isSaved ? 'fill-[#de284e] text-[#de284e]' : 'text-[#737373]'
                      }`}
                      strokeWidth={1.75}
                    />
                    <span>{favoritesCount.toLocaleString('en-US')}</span>
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {renderPriceBlock()}
      </div>
    </article>
  )
}
