import { useCallback, useState, type MouseEvent } from 'react'
import { Heart } from 'lucide-react'
import { openFloatingContactWidget } from '../../kit/floating-contact-bus'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  type CatalogProductCard,
  type ShelfTabItem,
} from '../../kit/homepage-api'
import { toSafeCoverVideoUrl } from '../../kit/site-assets'
import { LazyAmbientVideo } from './LazyAmbientVideo'

export const EDITORIAL_CARD_WIDTH_CLASSES =
  'shrink-0 snap-start w-[58vw] min-w-[204px] max-w-[244px] sm:w-[calc((100%-24px)/2.5)] sm:min-w-0 sm:max-w-none md:w-[calc((100%-32px)/3)] lg:w-[calc((100%-54px)/4)]'

export const EDITORIAL_TRACK_GAP_CLASSES = 'flex gap-[14px] sm:gap-[16px] lg:gap-[18px]'

export interface EditorialShowcaseCardProps {
  product: CatalogProductCard
  activeTab?: Pick<ShelfTabItem, 'key' | 'label'> | null
  sectionKey: 'fresh-drops' | 'whats-hot' | 'collections'
}

function formatMoney(raw: string | null, currencyCode: string): string | null {
  if (raw === null) return null
  const num = Number(raw)
  if (!Number.isFinite(num) || num < 0) return null
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num)
  } catch {
    return `$${num.toFixed(2)}`
  }
}

function deriveMicroTag(
  product: CatalogProductCard,
  activeTab: Pick<ShelfTabItem, 'key' | 'label'> | null,
): { label: string; tone: 'flash' | 'muted' } | null {
  if (product.isFlashSale || product.sale?.active) {
    if (product.discountPercent && product.discountPercent >= 1) {
      return { label: `FLASH -${product.discountPercent}%`, tone: 'flash' }
    }
    return { label: product.sale?.isLive ? 'LIVE OFFER' : 'FLASH DROP', tone: 'flash' }
  }
  if (product.discountPercent && product.discountPercent >= 5) {
    return { label: `SAVE ${product.discountPercent}%`, tone: 'flash' }
  }
  if (product.requiresQuote) return null
  if (activeTab?.label) {
    return { label: activeTab.label.trim().toUpperCase(), tone: 'muted' }
  }
  if (product.isReadyToShip) return { label: 'READY TO SHIP', tone: 'muted' }
  if (product.badge) return { label: product.badge.toUpperCase(), tone: 'muted' }
  return { label: 'FEATURED', tone: 'muted' }
}

export function EditorialShowcaseCard({
  product,
  activeTab = null,
  sectionKey,
}: EditorialShowcaseCardProps) {
  const [isHovered, setIsHovered] = useState(false)
  const [hoverReady, setHoverReady] = useState(false)
  const [hoverFailed, setHoverFailed] = useState(false)

  const coverVideoUrl = toSafeCoverVideoUrl(product.cover_video_url)
  const hasCoverVideo = Boolean(coverVideoUrl)
  const baseImage = product.image || PLACEHOLDER_JEWELRY_IMAGE
  const hoverImage =
    !hasCoverVideo &&
    product.hoverImage &&
    product.hoverImage !== baseImage &&
    !hoverFailed
      ? product.hoverImage
      : null

  const microTag = deriveMicroTag(product, activeTab)
  const formattedPrice = formatMoney(product.price, product.currencyCode)
  const formattedCompare = formatMoney(product.compareAtPrice, product.currencyCode)
  const hasDiscountCompare =
    formattedPrice !== null &&
    formattedCompare !== null &&
    Number(product.compareAtPrice) > Number(product.price) + 0.005

  const handleCustomQuoteClick = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    if (openFloatingContactWidget({ source: 'catalog_quote', returnFocusEl: event.currentTarget })) {
      event.preventDefault()
    }
  }, [])

  const favorites =
    product.favoritesCount > 0 ? (
      <span
        data-card-favorites="true"
        aria-label={`${product.favoritesCount} favorites`}
        className="inline-flex items-center gap-[3px] text-[11px] font-medium text-[#666666] tabular-nums shrink-0 whitespace-nowrap leading-[1.25]"
      >
        <Heart aria-hidden="true" className="w-[11px] h-[11px] text-[#737373] shrink-0" strokeWidth={1.65} />
        <span>{product.favoritesCount.toLocaleString('en-US')}</span>
      </span>
    ) : null

  const mediaFrame = (
    <div
      data-editorial-media={sectionKey}
      className="relative w-full aspect-square overflow-hidden bg-[#111113] isolate"
    >
      <div className="relative w-full h-full transform-gpu transition-transform duration-500 ease-out md:group-hover:scale-[1.03]">
        <img
          src={baseImage}
          alt={product.title}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover object-center block opacity-100"
        />
        {hasCoverVideo && coverVideoUrl ? (
          <div data-track-id="product_video" className="absolute inset-0 w-full h-full">
            <LazyAmbientVideo
              src={coverVideoUrl}
              poster={baseImage}
              className="absolute inset-0 w-full h-full object-cover object-center block"
            />
          </div>
        ) : hoverImage && isHovered ? (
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
      </div>
    </div>
  )

  const headerRows = (
    <>
      {microTag ? (
        <div className="flex items-center justify-between gap-2 min-h-[14px]">
          <span
            className={`min-w-0 text-[10.5px] font-semibold uppercase tracking-[0.09em] leading-none truncate ${
              microTag.tone === 'flash' ? 'text-[#B42318]' : 'text-[#737373]'
            }`}
          >
            {microTag.label}
          </span>
          {favorites}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 min-w-0 text-[14px] font-semibold text-[#111111] leading-snug line-clamp-1">
          {product.title}
        </h3>
        {!microTag ? favorites : null}
      </div>
    </>
  )

  if (product.requiresQuote) {
    return (
      <div
        data-editorial-card={sectionKey}
        data-track-id="product_card"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className={`group relative ${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit transition-[color,border-color,transform] duration-200 hover:border-[#C9C4BA]`}
      >
        <a href={product.href} className="block text-inherit no-underline rounded-t-2xl">
          {mediaFrame}
          <div className="px-4 pt-4 pb-1.5 flex flex-col gap-1.5 bg-white">{headerRows}</div>
        </a>
        <div className="px-4 pb-4 bg-white flex-1">
          <a
            href="/contact"
            aria-label={`Request a custom quote for ${product.title}`}
            aria-haspopup="dialog"
            data-floating-contact-external-trigger="true"
            data-track-id="get_price_cta"
            onClick={handleCustomQuoteClick}
            className="group/quote relative z-10 block w-full cursor-pointer text-inherit no-underline"
          >
            <span className="flex flex-col gap-0.5 tabular-nums min-w-0 min-h-[20px]">
              <span className="text-[12px] leading-[1.4] font-medium text-[#674d26] group-hover/quote:underline underline-offset-[3px]">
                {product.customQuoteLabel || 'Custom Quote'}
              </span>
              {product.customQuoteSecondary ? (
                <span className="text-[11.5px] leading-[1.3] font-normal text-[#595959]">
                  {product.customQuoteSecondary}
                </span>
              ) : null}
            </span>
          </a>
        </div>
      </div>
    )
  }

  return (
    <a
      href={product.href}
      data-editorial-card={sectionKey}
      data-track-id="product_card"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`group relative ${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col text-inherit no-underline transition-[color,border-color,transform] duration-200 hover:border-[#C9C4BA]`}
    >
      {mediaFrame}
      <div className="p-4 flex flex-col gap-1.5 bg-white">
        {headerRows}
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13.5px] leading-snug tabular-nums min-w-0 min-h-[20px]">
          {formattedPrice ? (
            <>
              <span className="font-semibold text-[#111111]">
                {product.hasFromPrefix ? `From ${formattedPrice}` : formattedPrice}
              </span>
              {hasDiscountCompare ? (
                <span className="text-[12.5px] text-[#8C8C8C] line-through">{formattedCompare}</span>
              ) : null}
            </>
          ) : (
            <span className="font-normal text-[#525252]">Unavailable</span>
          )}
        </div>
      </div>
    </a>
  )
}

export function EditorialShowcaseCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      className={`${EDITORIAL_CARD_WIDTH_CLASSES} rounded-2xl bg-white border border-[#E5E2DC] overflow-hidden flex flex-col`}
    >
      <div className="w-full aspect-square bg-[#F2F0EB]" />
      <div className="p-4 flex flex-col gap-2 bg-white">
        <div className="h-2.5 w-20 rounded bg-[#ECE9E2]" />
        <div className="h-4 w-4/5 rounded bg-[#ECE9E2]" />
        <div className="h-4 w-24 rounded bg-[#F2F0EB]" />
      </div>
    </div>
  )
}
