'use client'

import { memo, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { resolveHighCustomCardSubtitle } from '@/content/pages/hot'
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
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeCoverVideoUrl } from '@/lib/media-url'
import {
  retryOriginalImage,
  thumbnailSrcSet,
  WATERFALL_SIZES,
} from '@/lib/responsive-images'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'
import { CardCoverVideo } from '@/components/storefront/CardCoverVideo'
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
  const subtitle = resolveHighCustomCardSubtitle(product)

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
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              className="hc-photo-img"
              src={posterSrc}
              srcSet={
                posterSrc !== PLACEHOLDER_JEWELRY_IMAGE
                  ? thumbnailSrcSet(posterSrc)
                  : undefined
              }
              sizes={WATERFALL_SIZES}
              alt={product.title}
              loading={index > 7 ? 'lazy' : 'eager'}
              decoding="async"
              onError={(event) => {
                if (
                  posterSrc !== PLACEHOLDER_JEWELRY_IMAGE &&
                  retryOriginalImage(event.currentTarget)
                ) {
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
        <span className="hc-sub">{subtitle}</span>
      </Link>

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
