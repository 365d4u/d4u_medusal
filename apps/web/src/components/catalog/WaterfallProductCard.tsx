'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import type { CatalogProductCard } from '@/lib/storefront-api'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  computeWaterfallAspectRatio,
  type WaterfallAspectRatio,
} from '@/lib/waterfall-layout'
import {
  useWaterfallVideoCoordinator,
  type WaterfallCardVideoState,
} from './WaterfallVideoContext'

export interface WaterfallProductCardProps {
  product: CatalogProductCard
  index: number
  aspect?: WaterfallAspectRatio
  priority?: boolean
}

function formatCatalogMoney(amount: string, currencyCode: string): string {
  const num = Number(amount)
  if (!Number.isFinite(num)) return `$${amount}`
  const currency = /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : 'USD'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num)
  } catch {
    return `$${num.toFixed(2)}`
  }
}

function releaseVideoElement(video: HTMLVideoElement | null): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // Ignore pause errors on detached elements
  }
  if (video.hasAttribute('src')) {
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // Ignore load reset errors on detached elements
    }
  }
}

/**
 * Masonry waterfall product card with:
 * - Zero-CLS explicit natural aspect-ratio box
 * - Poster-first R2 `<img>` underlay with `contain: layout style paint`
 * - Coordinated `<video>` mount/autoplay with immediate hardware decoder release on exit
 * - Smooth `hoverImage` crossfade for photo-only cards
 * - Honest luxury pricing (`Custom Quote` vs `Unavailable` vs `$0.00`/priced)
 */
export function WaterfallProductCard({
  product,
  index,
  aspect: providedAspect,
  priority = false,
}: WaterfallProductCardProps) {
  const coordinator = useWaterfallVideoCoordinator()
  const cardRef = useRef<HTMLAnchorElement | null>(null)
  const videoElRef = useRef<HTMLVideoElement | null>(null)

  const videoUrl = product.video_url ?? product.video ?? null
  const hasVideo = Boolean(videoUrl)
  const aspect = providedAspect ?? computeWaterfallAspectRatio(product)

  const [videoState, setVideoState] = useState<WaterfallCardVideoState>({
    shouldMount: false,
    shouldPlay: false,
  })
  const [videoVisible, setVideoVisible] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)

  // Register video cards with the shared dual-zone IntersectionObserver coordinator
  useEffect(() => {
    if (!hasVideo || videoFailed || !coordinator) return
    const el = cardRef.current
    if (!el) return
    return coordinator.registerCard(product.id, el, index, (nextState) => {
      setVideoState((prev) =>
        prev.shouldMount === nextState.shouldMount &&
        prev.shouldPlay === nextState.shouldPlay
          ? prev
          : nextState
      )
    })
  }, [coordinator, hasVideo, index, product.id, videoFailed])

  // Bind video ref and deterministically release hardware decoder when removed from DOM
  const bindVideoRef = useCallback((el: HTMLVideoElement | null) => {
    const prev = videoElRef.current
    if (prev && prev !== el) {
      releaseVideoElement(prev)
    }
    videoElRef.current = el
  }, [])

  // Release hardware decoder on card unmount
  useEffect(() => {
    return () => {
      releaseVideoElement(videoElRef.current)
      videoElRef.current = null
    }
  }, [])

  // Reset visual state whenever video unmounts from Zone A
  useEffect(() => {
    if (!videoState.shouldMount) {
      releaseVideoElement(videoElRef.current)
      setVideoVisible(false)
      setIsPlaying(false)
    }
  }, [videoState.shouldMount])

  // Drive playback only when promoted by the coordinator
  useEffect(() => {
    const video = videoElRef.current
    if (!video || !videoState.shouldMount || !videoUrl || videoFailed) return

    if (videoState.shouldPlay) {
      video.muted = true
      video.playsInline = true
      video.loop = true
      if (video.getAttribute('src') !== videoUrl) {
        video.setAttribute('src', videoUrl)
      }
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Swallow browser AbortError / NotAllowedError silently; poster stays crisp
        })
      }
    } else {
      try {
        video.pause()
      } catch {
        // Ignore
      }
      setIsPlaying(false)
    }
  }, [videoState.shouldMount, videoState.shouldPlay, videoUrl, videoFailed])

  const pillLabel =
    product.sale?.label ||
    product.badge ||
    (product.isReadyToShip ? 'Ready to Ship' : null) ||
    product.primaryTag?.name ||
    null

  const hasHoverSwap = Boolean(
    !hasVideo &&
      product.image &&
      product.hoverImage &&
      product.hoverImage !== product.image
  )

  const isQuoteOnly = product.requiresQuote
  const formattedPrice =
    !isQuoteOnly && product.price !== null
      ? formatCatalogMoney(product.price, product.currencyCode)
      : null
  const formattedCompareAt =
    !isQuoteOnly && product.compareAtPrice !== null
      ? formatCatalogMoney(product.compareAtPrice, product.currencyCode)
      : null
  const isSaleActive = Boolean(product.isFlashSale || product.sale?.active)

  return (
    <Link
      ref={cardRef}
      href={product.href}
      prefetch={false}
      data-waterfall-card={product.id}
      data-has-video={hasVideo ? 'true' : 'false'}
      onMouseEnter={
        hasVideo && coordinator
          ? () => coordinator.setCardHovered(product.id, true)
          : undefined
      }
      onMouseLeave={
        hasVideo && coordinator
          ? () => coordinator.setCardHovered(product.id, false)
          : undefined
      }
      className="group relative block w-full bg-white rounded-[12px] overflow-hidden text-inherit no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2"
    >
      <div
        style={{
          aspectRatio: aspect.cssAspectRatio,
          contain: 'layout style paint',
        }}
        className="relative w-full bg-[#f5f5f5] overflow-hidden rounded-[12px]"
      >
        {pillLabel ? (
          <span className="pointer-events-none absolute top-[10px] left-[10px] z-10 inline-flex items-center rounded-full bg-[#111111]/88 text-white backdrop-blur-[3px] px-[10px] py-[4px] text-[10.5px] font-medium tracking-[0.02em] leading-none">
            {pillLabel}
          </span>
        ) : null}

        {/* Subtle luxury video indicator (top-right) */}
        {hasVideo && !videoFailed ? (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-[10px] right-[10px] z-10 inline-flex items-center justify-center rounded-full bg-[#111111]/55 text-white backdrop-blur-[4px] transition-all duration-300 ${
              isPlaying ? 'h-[22px] px-2 gap-1 opacity-75' : 'h-[24px] w-[24px] opacity-90'
            }`}
          >
            {isPlaying ? (
              <>
                <span className="h-[5px] w-[5px] rounded-full bg-[#e6c88a]" />
                <svg
                  viewBox="0 0 12 12"
                  fill="currentColor"
                  className="h-[9px] w-[9px]"
                >
                  <path d="M2.5 2.2v7.6L9.5 6 2.5 2.2Z" />
                </svg>
              </>
            ) : (
              <svg
                viewBox="0 0 12 12"
                fill="currentColor"
                className="h-[10px] w-[10px] translate-x-[0.5px]"
              >
                <path d="M2.5 2.2v7.6L9.5 6 2.5 2.2Z" />
              </svg>
            )}
          </span>
        ) : null}

        {/* Poster-first crisp R2 thumbnail underlay (zero black flash) */}
        <SafeMediaImage
          src={product.image}
          alt={product.title}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          className={
            hasHoverSwap
              ? 'w-full h-full object-cover block transition-opacity duration-300 ease-out md:group-hover:opacity-0'
              : 'w-full h-full object-cover block transition-transform duration-300 ease-out md:group-hover:scale-[1.02]'
          }
        />

        {/* Smooth hover image swap for photo-only cards */}
        {hasHoverSwap && product.hoverImage ? (
          <SafeMediaImage
            src={product.hoverImage}
            alt=""
            aria-hidden="true"
            loading="lazy"
            hideOnError
            data-hover-image="true"
            className="pointer-events-none absolute inset-0 w-full h-full object-cover block opacity-0 transition-all duration-300 ease-out md:group-hover:opacity-100 md:group-hover:scale-[1.02]"
          />
        ) : null}

        {/* Coordinated video overlay (mounted ONLY while inside +-240px mount zone) */}
        {hasVideo && !videoFailed && videoState.shouldMount && videoUrl ? (
          <video
            ref={bindVideoRef}
            muted
            playsInline
            loop
            preload="none"
            disablePictureInPicture
            disableRemotePlayback
            aria-hidden="true"
            tabIndex={-1}
            onPlaying={() => {
              setVideoVisible(true)
              setIsPlaying(true)
            }}
            onPause={() => {
              setIsPlaying(false)
            }}
            onEmptied={() => {
              setVideoVisible(false)
              setIsPlaying(false)
            }}
            onError={() => {
              setVideoVisible(false)
              setIsPlaying(false)
              setVideoFailed(true)
              releaseVideoElement(videoElRef.current)
            }}
            className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ease-out ${
              videoVisible ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : null}
      </div>

      {/* Compact editorial footer */}
      <div className="pt-[10px] pb-[6px] px-[2px]">
        <h3 className="m-0 mb-[5px] text-[14px] sm:text-[14.5px] font-semibold text-[#222222] leading-[1.36] line-clamp-2 transition-colors duration-200 group-hover:text-[#000000]">
          {product.title}
        </h3>

        <div className="flex items-baseline justify-between gap-2">
          {formattedPrice !== null ? (
            <div className="flex flex-wrap items-baseline gap-x-[6px] gap-y-0.5 text-[13.5px] leading-[1.35] tabular-nums">
              <span
                className={
                  isSaleActive
                    ? 'font-semibold text-[#b91c1c]'
                    : 'font-medium text-[#111111]'
                }
              >
                {product.hasFromPrefix ? `From ${formattedPrice}` : formattedPrice}
              </span>
              {formattedCompareAt ? (
                <span className="text-[12px] line-through text-[#8c8c8c]">
                  {formattedCompareAt}
                </span>
              ) : null}
            </div>
          ) : isQuoteOnly ? (
            <div className="text-[13px] leading-[1.35] font-medium text-[#666666] tracking-[0.01em]">
              Custom Quote
            </div>
          ) : (
            <div className="text-[13px] leading-[1.35] font-medium text-[#737373] tracking-[0.01em]">
              Unavailable
            </div>
          )}

          {product.ratingAvg !== null && product.reviewCount > 0 ? (
            <span
              className="inline-flex items-center gap-[3px] text-[11.5px] text-[#555555] tabular-nums shrink-0"
              aria-label={`Rated ${product.ratingAvg.toFixed(1)} out of 5 from ${product.reviewCount} reviews`}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="w-[11.5px] h-[11.5px] text-[#c89b3c]"
              >
                <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
              </svg>
              <span>{product.ratingAvg.toFixed(1)}</span>
            </span>
          ) : null}
        </div>
      </div>
    </Link>
  )
}
