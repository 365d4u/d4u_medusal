'use client'

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Heart, MessageCircle } from 'lucide-react'
import {
  computeOptimisticFavoritesCount,
  resolveHighCustomCardSocialStats,
} from '@/content/pages/hot'
import {
  beginInFlightWishlistMutation,
  describeAccountError,
  endInFlightWishlistMutation,
  ensureFavoritesHydrated,
  getWishlistSessionEpoch,
  invalidateWishlistSessionState,
  isWishlistSessionEpochCurrent,
  readWishlistProductState,
  savePendingWishlistIntent,
  subscribeWishlistProductState,
  updateStorefrontFavorite,
  writeConfirmedWishlistState,
} from '@/lib/account-api'
import {
  resolveCustomProductPricingDisplay,
  type CustomProductPricingDisplay,
} from '@/lib/custom-product-pricing'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '@/lib/format'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  toSafeCoverVideoUrl,
  toSafeVideoUrl,
} from '@/lib/media-url'
import {
  retryOriginalImage,
  thumbnailSrcSet,
  WATERFALL_SIZES,
} from '@/lib/responsive-images'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'
import { CardCoverVideo } from '@/components/storefront/CardCoverVideo'
import { ObsidianPlaceholder } from '@/components/storefront/ObsidianPlaceholder'
import { useIntentPrefetch } from '@/components/storefront/useIntentPrefetch'
import { HotHeartIcon, HotOutIcon } from './HotIcons'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

export interface HighCustomProductCardProps {
  product: CatalogProductCard
  index: number
  ratio: number
  cssAspectRatio?: string
  needsAspectProbe?: boolean
  onMediaAspectResolved?: (
    productId: string,
    mediaUrl: string,
    ratio: number
  ) => void
}

function isMemberSessionUnauthorizedError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 401 &&
    (error as { code?: unknown }).code !== 'INVALID_GUEST_TOKEN'
  )
}

function formatCatalogMoney(amount: string, currencyCode: string): string {
  const num = Number(amount)
  if (!Number.isFinite(num)) return amount.startsWith('$') ? amount : `$${amount}`
  const currency = /^[A-Z]{3}$/.test(currencyCode.toUpperCase())
    ? currencyCode.toUpperCase()
    : 'USD'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: num % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(num)
  } catch {
    return `$${num.toFixed(2)}`
  }
}

function HighCustomQuotePill({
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
      className="relative mt-1.5 flex h-6 w-fit max-w-full items-center gap-1 rounded-full border border-[#dfd4bf] bg-[#faf7f1] px-2 text-[11px] font-medium leading-none text-[#674d26] no-underline transition-colors hover:border-[#ad9369] hover:bg-[#f3ecdf] focus-visible:outline-2 focus-visible:outline-offset-1 sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
      onClick={(event) => {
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
            ...(event.detail > 0
              ? { clientX: event.clientX, clientY: event.clientY }
              : {}),
          })
        ) {
          event.preventDefault()
        }
      }}
    >
      <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
      Request a quote
    </a>
  )
}

function HighCustomCardPricing({
  product,
  customDisplay,
}: {
  product: CatalogProductCard
  customDisplay: CustomProductPricingDisplay | null
}) {
  if (customDisplay) {
    const quotePrimary =
      customDisplay.kind === 'quote_only' ||
      customDisplay.kind === 'deposit_only'
    return (
      <div
        className="mt-1 min-w-0 w-full tabular-nums"
        data-custom-pricing-kind={customDisplay.kind}
      >
        {quotePrimary ? (
          <HighCustomQuotePill title={product.title} />
        ) : (
          <span
            data-card-price-primary="true"
            className="block text-[13px] sm:text-[13.5px] leading-[1.24] sm:leading-[1.3] font-semibold text-[#111111]"
          >
            {customDisplay.primary_label}
          </span>
        )}
        {!quotePrimary && !customDisplay.deposit_label ? (
          <HighCustomQuotePill title={product.title} secondary />
        ) : (
          <span
            data-card-price-secondary="true"
            className="block mt-[3px] text-[11.5px] sm:text-[12px] leading-[1.28] font-normal text-[#595959]"
          >
            {customDisplay.kind === 'quote_only'
              ? 'Made to order'
              : customDisplay.card_secondary_label}
          </span>
        )}
      </div>
    )
  }

  if (product.requiresQuote) {
    return (
      <div className="mt-1 min-w-0 w-full">
        <HighCustomQuotePill title={product.title} />
        <span
          data-card-price-secondary="true"
          className="block mt-[3px] text-[11.5px] sm:text-[12px] leading-[1.28] font-normal text-[#595959]"
        >
          Custom Quote
        </span>
      </div>
    )
  }

  if (product.price) {
    const formatted = formatCatalogMoney(
      product.price,
      product.currencyCode || 'USD'
    )
    const formattedCompare = product.compareAtPrice
      ? formatCatalogMoney(
          product.compareAtPrice,
          product.currencyCode || 'USD'
        )
      : null
    return (
      <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-[13px] sm:text-[13.5px] leading-[1.28] tabular-nums">
        <span
          data-card-price-primary="true"
          className="font-medium text-[#111111]"
        >
          {product.hasFromPrefix ? `From ${formatted}` : formatted}
        </span>
        {formattedCompare && formattedCompare !== formatted ? (
          <span className="text-[12px] text-[#737373] line-through">
            {formattedCompare}
          </span>
        ) : null}
      </div>
    )
  }

  return (
    <span className="hc-sub" data-card-price-secondary="true">
      Custom Quote
    </span>
  )
}

export const HighCustomProductCard = memo(function HighCustomProductCard({
  product,
  index,
  ratio,
  cssAspectRatio,
  needsAspectProbe = false,
  onMediaAspectResolved,
}: HighCustomProductCardProps) {
  const router = useRouter()
  const intentPrefetch = useIntentPrefetch(product.href)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const onMediaAspectResolvedRef = useRef(onMediaAspectResolved)
  onMediaAspectResolvedRef.current = onMediaAspectResolved
  const reportedAspectKeyRef = useRef<string | null>(null)

  const [hovered, setHovered] = useState(false)
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [favoritesCount, setFavoritesCount] = useState<number>(() =>
    normalizeFavoritesCount(product.favoritesCount)
  )
  const [busy, setBusy] = useState(false)
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null)

  const coverVideoUrl = toSafeCoverVideoUrl(product.cover_video_url)
  const detailVideoUrl = !coverVideoUrl
    ? toSafeVideoUrl(product.video_url || product.video)
    : null
  const activeVideoUrl = coverVideoUrl ?? detailVideoUrl
  const hasActiveVideo = Boolean(activeVideoUrl)
  const failedImage = Boolean(product.image && failedImageSrc === product.image)
  const posterSrc =
    !failedImage && product.image ? product.image : PLACEHOLDER_JEWELRY_IMAGE
  const allowAspectProbe = Boolean(needsAspectProbe && onMediaAspectResolved)
  const needsVideoAspectProbe = Boolean(hasActiveVideo && allowAspectProbe)
  const needsImageAspectProbe = Boolean(
    !hasActiveVideo &&
      allowAspectProbe &&
      posterSrc !== PLACEHOLDER_JEWELRY_IMAGE
  )
  const activeMediaUrl =
    activeVideoUrl ??
    (posterSrc !== PLACEHOLDER_JEWELRY_IMAGE ? posterSrc : null)
  const customPricingDisplay = resolveCustomProductPricingDisplay(
    product.customPricing
  )

  const reportMediaDimensions = useCallback(
    (mediaUrl: string, width: number, height: number) => {
      const callback = onMediaAspectResolvedRef.current
      if (!callback || !mediaUrl || !activeMediaUrl || mediaUrl !== activeMediaUrl) {
        return
      }
      if (
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return
      }
      const key = `${product.id}:${mediaUrl}`
      if (reportedAspectKeyRef.current === key) return
      reportedAspectKeyRef.current = key
      callback(product.id, mediaUrl, width / height)
    },
    [product.id, activeMediaUrl]
  )

  const handleVideoNaturalDimensions = useCallback(
    (width: number, height: number, mediaUrl: string) => {
      if (!activeVideoUrl || mediaUrl !== activeVideoUrl) return
      reportMediaDimensions(mediaUrl, width, height)
    },
    [activeVideoUrl, reportMediaDimensions]
  )

  const handleImageLoad = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      if (!needsImageAspectProbe) return
      const img = event.currentTarget
      if (
        img.getAttribute('src') === posterSrc &&
        posterSrc !== PLACEHOLDER_JEWELRY_IMAGE &&
        img.naturalWidth > 0 &&
        img.naturalHeight > 0
      ) {
        reportMediaDimensions(posterSrc, img.naturalWidth, img.naturalHeight)
      }
    },
    [needsImageAspectProbe, posterSrc, reportMediaDimensions]
  )

  useIsomorphicLayoutEffect(() => {
    if (!needsImageAspectProbe || posterSrc === PLACEHOLDER_JEWELRY_IMAGE) return
    const img = imgRef.current
    if (
      img &&
      img.complete &&
      img.naturalWidth > 0 &&
      img.naturalHeight > 0 &&
      img.getAttribute('src') === posterSrc
    ) {
      reportMediaDimensions(posterSrc, img.naturalWidth, img.naturalHeight)
    }
  }, [needsImageAspectProbe, posterSrc, reportMediaDimensions])

  // Subscribe to shared client wishlist store and hydrate active guest/member saved IDs once
  useEffect(() => {
    const sync = () => {
      const snap = readWishlistProductState(product.id)
      if (snap.inFlight) {
        setBusy(true)
        setSaved(snap.inFlight.pendingSaved)
        setFavoritesCount(normalizeFavoritesCount(snap.inFlight.pendingCount))
      } else if (snap.confirmed) {
        setBusy(false)
        setSaved(snap.confirmed.saved)
        setFavoritesCount(normalizeFavoritesCount(snap.confirmed.favoritesCount))
      } else {
        setBusy(false)
        setSaved(snap.hydratedSaved)
        setFavoritesCount(
          snap.hydratedCount !== null
            ? snap.hydratedCount
            : normalizeFavoritesCount(product.favoritesCount)
        )
      }
    }
    sync()
    void ensureFavoritesHydrated()
    return subscribeWishlistProductState(product.id, sync)
  }, [product.id, product.favoritesCount])

  const handleToggleWishlist = useCallback(async () => {
    if (busy || readWishlistProductState(product.id).inFlight) return
    const reqEpoch = getWishlistSessionEpoch()
    const previousSaved = saved
    const previousCount = favoritesCount
    const nextSaved = !previousSaved
    const nextCount = computeOptimisticFavoritesCount(previousCount, nextSaved)
    setBusy(true)
    setStatusFeedback(null)
    setSaved(nextSaved)
    setFavoritesCount(nextCount)
    beginInFlightWishlistMutation(product.id, {
      pendingSaved: nextSaved,
      pendingCount: nextCount,
      reqEpoch,
    })

    try {
      const res = await updateStorefrontFavorite({
        productId: product.id,
        action: nextSaved ? 'save' : 'remove',
        expectedSaved: previousSaved,
      })
      if (!isWishlistSessionEpochCurrent(reqEpoch)) return
      const confirmedSaved =
        typeof res.saved === 'boolean' ? res.saved : nextSaved
      const resolvedCount =
        typeof res.favorites_count === 'number'
          ? normalizeFavoritesCount(res.favorites_count)
          : nextCount
      writeConfirmedWishlistState(
        product.id,
        {
          saved: confirmedSaved,
          favoritesCount: resolvedCount,
        },
        reqEpoch
      )
      setSaved(confirmedSaved)
      setFavoritesCount(resolvedCount)
    } catch (error) {
      if (!isWishlistSessionEpochCurrent(reqEpoch)) return
      if (isMemberSessionUnauthorizedError(error)) {
        invalidateWishlistSessionState()
      } else {
        endInFlightWishlistMutation(product.id, reqEpoch)
      }
      setSaved(previousSaved)
      setFavoritesCount(previousCount)
      if (isMemberSessionUnauthorizedError(error)) {
        const returnTo = `${product.href}?wishlist=pending`
        savePendingWishlistIntent({
          productId: product.id,
          returnTo,
        })
        navigateRespectingPrivacyBoundary(
          `/account/login?next=${encodeURIComponent(returnTo)}`,
          (href) => router.push(href)
        )
        return
      }
      setStatusFeedback(describeAccountError(error))
    } finally {
      if (isWishlistSessionEpochCurrent(reqEpoch)) {
        endInFlightWishlistMutation(product.id, reqEpoch)
      }
      setBusy(false)
    }
  }, [busy, favoritesCount, product.href, product.id, router, saved])

  const socialStats = resolveHighCustomCardSocialStats({
    favoritesCount,
    ratingAvg: product.ratingAvg,
    reviewCount: product.reviewCount,
  })
  const hasSocialMeta =
    socialStats.showRating ||
    socialStats.showReviewCountOnly ||
    socialStats.showFavorites

  return (
    <article
      className="hc-tile"
      data-testid="high-custom-product-card"
      data-track-id="product_card"
      data-product-id={product.id}
      onMouseEnter={() => {
        setHovered(true)
        intentPrefetch.onHoverStart()
      }}
      onMouseLeave={() => {
        setHovered(false)
        intentPrefetch.onHoverEnd()
      }}
    >
      <Link
        href={product.href}
        prefetch={false}
        className="hc-tile-main"
        aria-label={product.title}
        onFocus={intentPrefetch.onFocusPrefetch}
      >
        <span
          className="hc-photo"
          data-hc-aspect-ratio={String(Number(ratio.toFixed(4)))}
          style={{ aspectRatio: cssAspectRatio ?? String(ratio) }}
        >
          {activeVideoUrl ? (
            <span className="hc-photo-media">
              <CardCoverVideo
                productId={product.id}
                coverVideoUrl={activeVideoUrl}
                posterUrl={product.image}
                alt={product.title}
                order={index}
                hovered={hovered}
                probeAspectRatio={needsVideoAspectProbe}
                onNaturalDimensions={handleVideoNaturalDimensions}
              />
            </span>
          ) : posterSrc === PLACEHOLDER_JEWELRY_IMAGE ? (
            <ObsidianPlaceholder
              alt={product.title}
              className="hc-photo-img"
              loading={index > 7 ? 'lazy' : 'eager'}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={imgRef}
              className="hc-photo-img"
              src={posterSrc}
              srcSet={thumbnailSrcSet(posterSrc)}
              sizes={WATERFALL_SIZES}
              alt={product.title}
              loading={index > 7 ? 'lazy' : 'eager'}
              decoding="async"
              onLoad={handleImageLoad}
              onError={(event) => {
                if (retryOriginalImage(event.currentTarget)) {
                  return
                }
                if (product.image) {
                  setFailedImageSrc(product.image)
                }
              }}
            />
          )}
        </span>
      </Link>

      <div className="hc-item-name">
        <Link
          href={product.href}
          prefetch={false}
          className="hc-item-title-link"
          onFocus={intentPrefetch.onFocusPrefetch}
        >
          <span className="hc-item-name-text">{product.title}</span>
        </Link>

        {hasSocialMeta ? (
          <div className="hc-item-stats" data-testid="high-custom-card-stats">
            {socialStats.showRating && socialStats.ratingAvg !== null ? (
              <span
                className="hc-stat-item hc-stat-rating"
                data-card-rating="true"
                data-testid="card-reviews-count"
                aria-label={`Rated ${socialStats.ratingAvg.toFixed(1)} out of 5 from ${socialStats.reviewCount} reviews`}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="text-[#c89b3c]"
                >
                  <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                </svg>
                <span>{socialStats.ratingAvg.toFixed(1)}</span>
                <span className="text-[#8c8c8c]">
                  ({socialStats.reviewCount})
                </span>
              </span>
            ) : socialStats.showReviewCountOnly ? (
              <span
                className="hc-stat-item hc-stat-reviews"
                data-card-reviews="true"
                data-testid="card-reviews-count"
                aria-label={
                  socialStats.reviewCount === 1
                    ? '1 review'
                    : `${socialStats.reviewCount} reviews`
                }
              >
                <MessageCircle
                  aria-hidden="true"
                  className="text-[#737373]"
                  strokeWidth={1.65}
                />
                <span>{socialStats.reviewCount}</span>
              </span>
            ) : null}

            {socialStats.showFavorites ? (
              <button
                type="button"
                disabled={busy}
                aria-pressed={saved}
                data-card-favorites="true"
                data-testid="card-favorites-count"
                aria-label={formatFavoritesAriaLabel(socialStats.favoritesCount)}
                className="hc-stat-item hc-stat-fav"
                onClick={handleToggleWishlist}
              >
                <Heart
                  aria-hidden="true"
                  className={
                    saved ? 'fill-[#de284e] text-[#de284e]' : 'text-[#737373]'
                  }
                  strokeWidth={1.65}
                />
                <span>{formatFavoritesCount(socialStats.favoritesCount)}</span>
              </button>
            ) : null}
          </div>
        ) : (
          <HotOutIcon className="hc-icon-svg hc-item-out-icon" />
        )}
      </div>

      <HighCustomCardPricing
        product={product}
        customDisplay={customPricingDisplay}
      />

      <button
        type="button"
        className="hc-save"
        disabled={busy}
        aria-pressed={saved}
        aria-label={`${saved ? 'Remove ' : 'Save '}${product.title}`}
        title={statusFeedback ?? undefined}
        data-testid="high-custom-wishlist-btn"
        onClick={handleToggleWishlist}
      >
        <HotHeartIcon filled={saved} className="hc-icon-svg" />
      </button>
      {statusFeedback ? (
        <span role="status" className="sr-only">
          {statusFeedback}
        </span>
      ) : null}
    </article>
  )
})
