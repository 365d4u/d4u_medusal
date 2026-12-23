'use client'

import { memo, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { MessageCircle } from 'lucide-react'
import {
  beginInFlightWishlistMutation,
  endInFlightWishlistMutation,
  getWishlistSessionEpoch,
  isWishlistSessionEpochCurrent,
  readWishlistProductState,
  savePendingWishlistIntent,
  subscribeWishlistProductState,
  toggleAccountWishlist,
  writeConfirmedWishlistState,
} from '@/lib/account-api'
import {
  resolveCustomProductPricingDisplay,
  type CustomProductPricingDisplay,
} from '@/lib/custom-product-pricing'
import { openFloatingContactWidget } from '@/lib/floating-contact-bus'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeCoverVideoUrl } from '@/lib/media-url'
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

export interface HighCustomProductCardProps {
  product: CatalogProductCard
  index: number
  ratio: number
}

function isUnauthorizedError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 401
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
}: HighCustomProductCardProps) {
  const router = useRouter()
  const intentPrefetch = useIntentPrefetch(product.href)
  const [hovered, setHovered] = useState(false)
  const [failedImage, setFailedImage] = useState(false)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  const coverVideoUrl = toSafeCoverVideoUrl(
    product.cover_video_url || product.video_url || product.video
  )
  const posterSrc =
    !failedImage && product.image ? product.image : PLACEHOLDER_JEWELRY_IMAGE
  const customPricingDisplay = resolveCustomProductPricingDisplay(
    product.customPricing
  )

  // Subscribe to shared client wishlist store without triggering idle session probes
  useEffect(() => {
    const sync = () => {
      const snap = readWishlistProductState(product.id)
      if (snap.inFlight) {
        setSaved(snap.inFlight.pendingSaved)
      } else if (snap.confirmed) {
        setSaved(snap.confirmed.saved)
      }
    }
    sync()
    return subscribeWishlistProductState(product.id, sync)
  }, [product.id])

  const handleToggleWishlist = useCallback(async () => {
    if (busy) return
    const reqEpoch = getWishlistSessionEpoch()
    const nextSaved = !saved
    const nextCount = Math.max(
      0,
      (product.favoritesCount || 0) + (nextSaved ? 1 : -1)
    )
    setBusy(true)
    setSaved(nextSaved)
    beginInFlightWishlistMutation(product.id, {
      pendingSaved: nextSaved,
      pendingCount: nextCount,
      reqEpoch,
    })

    try {
      const res = await toggleAccountWishlist(product.id, {
        action: nextSaved ? 'save' : 'remove',
      })
      if (!isWishlistSessionEpochCurrent(reqEpoch)) return
      const confirmedSaved =
        typeof res.saved === 'boolean' ? res.saved : nextSaved
      writeConfirmedWishlistState(
        product.id,
        {
          saved: confirmedSaved,
          favoritesCount:
            typeof res.favorites_count === 'number'
              ? res.favorites_count
              : nextCount,
        },
        reqEpoch
      )
      setSaved(confirmedSaved)
    } catch (error) {
      endInFlightWishlistMutation(product.id, reqEpoch)
      setSaved(!nextSaved)
      if (isUnauthorizedError(error)) {
        const returnTo = `${product.href}?wishlist=pending`
        savePendingWishlistIntent({
          productId: product.id,
          returnTo,
        })
        navigateRespectingPrivacyBoundary(
          `/account/login?next=${encodeURIComponent(returnTo)}`,
          (href) => router.push(href)
        )
      }
    } finally {
      setBusy(false)
    }
  }, [busy, product.favoritesCount, product.href, product.id, router, saved])

  return (
    <article
      className="hc-tile"
      data-testid="high-custom-product-card"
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
        onFocus={intentPrefetch.onFocusPrefetch}
      >
        <span
          className="hc-photo"
          style={{ aspectRatio: String(ratio) }}
        >
          {coverVideoUrl ? (
            <CardCoverVideo
              productId={product.id}
              coverVideoUrl={coverVideoUrl}
              posterUrl={product.image}
              alt={product.title}
              order={index}
              hovered={hovered}
            />
          ) : posterSrc === PLACEHOLDER_JEWELRY_IMAGE ? (
            <ObsidianPlaceholder
              alt={product.title}
              className="hc-photo-img"
              loading={index > 7 ? 'lazy' : 'eager'}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              className="hc-photo-img"
              src={posterSrc}
              srcSet={thumbnailSrcSet(posterSrc)}
              sizes={WATERFALL_SIZES}
              alt={product.title}
              loading={index > 7 ? 'lazy' : 'eager'}
              decoding="async"
              onError={(event) => {
                if (retryOriginalImage(event.currentTarget)) {
                  return
                }
                setFailedImage(true)
              }}
            />
          )}
        </span>

        <span className="hc-item-name">
          <span className="hc-item-name-text">{product.title}</span>
          <HotOutIcon className="hc-icon-svg" />
        </span>
      </Link>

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
        data-testid="high-custom-wishlist-btn"
        onClick={handleToggleWishlist}
      >
        <HotHeartIcon filled={saved} className="hc-icon-svg" />
      </button>
    </article>
  )
})
