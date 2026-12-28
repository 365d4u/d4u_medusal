'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useWaterfallVideoCoordinator } from '@/components/catalog/WaterfallVideoContext'
import { WATERFALL_SIZES } from '@/lib/responsive-images'
import { SafeMediaImage } from './SafeMediaImage'

export interface CardCoverVideoProps {
  productId: string
  coverVideoUrl: string
  posterUrl: string | null
  posterLoading?: 'eager' | 'lazy'
  sizes?: string
  alt?: string
  order?: number
  hovered?: boolean
  className?: string
  probeAspectRatio?: boolean
  onNaturalDimensions?: (width: number, height: number, mediaUrl: string) => void
  onPlaybackStateChange?: (state: { isPlaying: boolean; failed: boolean }) => void
}

function hasDecodedVideoFrame(video: HTMLVideoElement | null): boolean {
  return Boolean(
    video &&
      video.hasAttribute('src') &&
      video.readyState >= 2 &&
      video.videoWidth > 0
  )
}

function releaseCoverVideoElement(video: HTMLVideoElement | null): void {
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

interface NavigatorConnectionLike {
  saveData?: boolean
}

function isSaveDataEnabledLocally(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike }).connection
  return Boolean(conn?.saveData)
}

function isPlaybackRestrictedLocally(hovered: boolean): boolean {
  if (typeof document !== 'undefined' && document.hidden) return true
  if (isSaveDataEnabledLocally()) return true
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !hovered
  ) {
    return true
  }
  return false
}

/**
 * Product-card cover video player shared across home shelves, catalog waterfall,
 * wishlist, shared collection, and live-sale cards:
 * - Always renders a permanent, never-hidden `z-0` `<SafeMediaImage>` poster underlay
 *   (no hover image swap, automatic studio placeholder fallback on broken image URLs,
 *   keyed cleanly for DOM-recycled waterfall slots).
 * - Gates the `z-[1]` `<video>` layer strictly behind decoded frame readiness
 *   (`readyState >= 2 && videoWidth > 0`) so WebKit/Gecko/Blink never expose a solid
 *   dark/black container while re-fetching, scrolling, or pausing mid-load.
 * - Omits `backface-hidden` on `<video>` to avoid Safari CoreAnimation compositing
 *   bugs when fading an opacity-gated `<video>` over `<img>` inside `transform-gpu` parents.
 * - Muted, looping, inline playback strictly coordinated by `WaterfallVideoProvider`
 *   (mobile 2 / tablet 3 / desktop 4 concurrent decoders, +-240px mount/unmount with decoder release).
 */
export function CardCoverVideo({
  productId,
  coverVideoUrl,
  posterUrl,
  posterLoading = 'lazy',
  sizes = WATERFALL_SIZES,
  alt = '',
  order = 0,
  hovered = false,
  className,
  probeAspectRatio = false,
  onNaturalDimensions,
  onPlaybackStateChange,
}: CardCoverVideoProps) {
  const coordinator = useWaterfallVideoCoordinator()
  const instanceId = useId()
  const registrationId = `${instanceId}:${productId}`
  const activeVideoKey = `${productId}:${coverVideoUrl}`
  const posterKey = `${productId}:${posterUrl ?? ''}`

  const containerRef = useRef<HTMLDivElement | null>(null)
  const videoElRef = useRef<HTMLVideoElement | null>(null)
  const hoveredRef = useRef(hovered)
  hoveredRef.current = hovered
  const onNaturalDimensionsRef = useRef(onNaturalDimensions)
  onNaturalDimensionsRef.current = onNaturalDimensions
  const reportedAspectKeyRef = useRef<string | null>(null)
  const transientRetryCountRef = useRef<Record<string, number>>({})

  const [playbackState, setPlaybackState] = useState<{
    videoKey: string
    shouldMount: boolean
    shouldPlay: boolean
  }>({
    videoKey: activeVideoKey,
    shouldMount: false,
    shouldPlay: false,
  })
  const [readyVideoKey, setReadyVideoKey] = useState<string | null>(null)
  const [playingVideoKey, setPlayingVideoKey] = useState<string | null>(null)
  const [failedState, setFailedState] = useState<{
    videoKey: string
    transient: boolean
  } | null>(null)

  const failed = failedState?.videoKey === activeVideoKey
  const failedIsTransient = Boolean(failed && failedState?.transient)
  const shouldMount =
    !failed && playbackState.videoKey === activeVideoKey && playbackState.shouldMount
  const shouldPlay = shouldMount && playbackState.shouldPlay
  const shouldPreloadMetadata =
    probeAspectRatio && shouldMount && !isSaveDataEnabledLocally()
  const isFrameReady = shouldMount && readyVideoKey === activeVideoKey
  const isPlaying = shouldPlay && playingVideoKey === activeVideoKey

  const reportNaturalDimensionsIfValid = useCallback(
    (video: HTMLVideoElement | null) => {
      if (!video || !onNaturalDimensionsRef.current) return
      if (reportedAspectKeyRef.current === activeVideoKey) return
      const width = video.videoWidth
      const height = video.videoHeight
      if (
        typeof width === 'number' &&
        typeof height === 'number' &&
        Number.isFinite(width) &&
        Number.isFinite(height) &&
        Number.isInteger(width) &&
        Number.isInteger(height) &&
        width > 0 &&
        height > 0
      ) {
        reportedAspectKeyRef.current = activeVideoKey
        onNaturalDimensionsRef.current(width, height, coverVideoUrl)
      }
    },
    [activeVideoKey, coverVideoUrl]
  )

  const markFrameReadyIfDecoded = useCallback(
    (video: HTMLVideoElement | null) => {
      if (!hasDecodedVideoFrame(video)) return
      setReadyVideoKey((prev) => (prev === activeVideoKey ? prev : activeVideoKey))
    },
    [activeVideoKey]
  )

  const clearFrameReady = useCallback(() => {
    setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
  }, [activeVideoKey])

  // Notify parent cards (e.g. WaterfallProductCard play indicator) when playback state changes
  useEffect(() => {
    onPlaybackStateChange?.({ isPlaying, failed })
  }, [isPlaying, failed, onPlaybackStateChange])

  // Allow one clean recovery on the next fresh mount cycle after leaving +-240px for transient network errors
  useEffect(() => {
    if (!failedIsTransient) return
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return

    const recoveryObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            setFailedState((prev) =>
              prev?.videoKey === activeVideoKey ? null : prev
            )
            recoveryObserver.disconnect()
            break
          }
        }
      },
      { rootMargin: '240px 0px', threshold: 0 }
    )
    recoveryObserver.observe(el)
    return () => {
      recoveryObserver.disconnect()
    }
  }, [failedIsTransient, activeVideoKey])

  // Register with the shared viewport coordinator (or fallback local IntersectionObserver)
  useEffect(() => {
    if (failed) return
    const el = containerRef.current
    if (!el) return

    if (coordinator) {
      return coordinator.registerCard(registrationId, el, order, (nextState) => {
        setPlaybackState((prev) =>
          prev.videoKey === activeVideoKey &&
          prev.shouldMount === nextState.shouldMount &&
          prev.shouldPlay === nextState.shouldPlay
            ? prev
            : {
                videoKey: activeVideoKey,
                shouldMount: nextState.shouldMount,
                shouldPlay: nextState.shouldPlay,
              }
        )
      })
    }

    if (typeof IntersectionObserver === 'undefined') {
      setPlaybackState({
        videoKey: activeVideoKey,
        shouldMount: true,
        shouldPlay: !isPlaybackRestrictedLocally(hoveredRef.current),
      })
      return
    }

    let mounted = false
    let inViewport = false

    const syncLocal = () => {
      const nextPlay =
        mounted && inViewport && !isPlaybackRestrictedLocally(hoveredRef.current)
      setPlaybackState((prev) =>
        prev.videoKey === activeVideoKey &&
        prev.shouldMount === mounted &&
        prev.shouldPlay === nextPlay
          ? prev
          : {
              videoKey: activeVideoKey,
              shouldMount: mounted,
              shouldPlay: nextPlay,
            }
      )
    }

    const mountObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          mounted = entry.isIntersecting
          if (!mounted) inViewport = false
        }
        syncLocal()
      },
      { rootMargin: '240px 0px', threshold: 0 }
    )

    const playObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          inViewport = entry.isIntersecting && entry.intersectionRatio >= 0.25
        }
        syncLocal()
      },
      { rootMargin: '0px', threshold: [0, 0.25, 0.5] }
    )

    const handleVisibilityChange = () => syncLocal()
    mountObserver.observe(el)
    playObserver.observe(el)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      mountObserver.disconnect()
      playObserver.disconnect()
    }
  }, [coordinator, registrationId, order, activeVideoKey, failed])

  // Forward hover state to coordinator for priority promotion (including under reduced motion)
  useEffect(() => {
    if (!coordinator || failed) return
    coordinator.setCardHovered(registrationId, hovered)
  }, [coordinator, registrationId, hovered, failed])

  const bindVideoRef = useCallback((el: HTMLVideoElement | null) => {
    const prev = videoElRef.current
    if (prev && prev !== el) {
      releaseCoverVideoElement(prev)
    }
    videoElRef.current = el
  }, [])

  useEffect(() => {
    return () => {
      releaseCoverVideoElement(videoElRef.current)
      videoElRef.current = null
    }
  }, [])

  // Attach/release src and drive play/pause strictly according to coordinator state
  useEffect(() => {
    const video = videoElRef.current
    if (!video) return

    if (!shouldMount || failed) {
      // Drop readiness before tearing down src/decoder so the base <img> is already uncovered
      setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
      releaseCoverVideoElement(video)
      return
    }

    video.muted = true
    video.loop = true
    video.playsInline = true
    video.preload = shouldPreloadMetadata ? 'metadata' : 'none'

    if (video.getAttribute('src') !== coverVideoUrl) {
      setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
      video.setAttribute('src', coverVideoUrl)
      if (shouldPreloadMetadata && !shouldPlay) {
        try {
          video.load()
        } catch {
          // Ignore load errors on detached elements
        }
      }
    } else if (shouldPreloadMetadata && !shouldPlay && video.readyState === 0) {
      try {
        video.load()
      } catch {
        // Ignore load errors on detached elements
      }
    }

    if (video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0) {
      reportNaturalDimensionsIfValid(video)
    }

    if (shouldPlay) {
      if (hasDecodedVideoFrame(video)) {
        setReadyVideoKey((prev) => (prev === activeVideoKey ? prev : activeVideoKey))
      }
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Swallow autoplay AbortError/NotAllowedError silently; base <img> stays crisp
          if (!hasDecodedVideoFrame(videoElRef.current)) {
            setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
            setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
          }
        })
      }
    } else {
      try {
        video.pause()
      } catch {
        // Ignore
      }
      if (!hasDecodedVideoFrame(video)) {
        setReadyVideoKey((prev) => (prev === activeVideoKey ? null : prev))
      }
      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
    }
  }, [
    shouldMount,
    shouldPlay,
    shouldPreloadMetadata,
    failed,
    coverVideoUrl,
    activeVideoKey,
    reportNaturalDimensionsIfValid,
  ])

  const sanitizedExtraClassName = (className ?? '')
    .replace(/\bbackface-hidden\b/g, '')
    .replace(
      /\bobject-(?:contain|fill|none|scale-down|top|bottom|left|right|left-top|left-bottom|right-top|right-bottom|cover|center)\b/g,
      ''
    )
    .replace(/\b(?:block|h-full|w-full|pointer-events-none)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return (
    <div ref={containerRef} data-track-id="product_video" className="relative h-full w-full overflow-hidden">
      <SafeMediaImage
        key={posterKey}
        src={posterUrl}
        sizes={sizes}
        alt={alt}
        loading={posterLoading}
        data-cover-video-poster="true"
        className="relative z-0 block h-full w-full object-cover object-center opacity-100"
      />
      <video
        key={activeVideoKey}
        ref={bindVideoRef}
        muted
        loop
        playsInline
        preload={shouldPreloadMetadata ? 'metadata' : 'none'}
        disablePictureInPicture
        disableRemotePlayback
        aria-hidden="true"
        tabIndex={-1}
        data-cover-video="true"
        data-cover-video-url={coverVideoUrl}
        data-cover-video-mounted={shouldMount ? 'true' : 'false'}
        data-cover-video-ready={isFrameReady ? 'true' : 'false'}
        data-cover-video-playing={isPlaying ? 'true' : 'false'}
        onLoadedMetadata={(event) => {
          reportNaturalDimensionsIfValid(event.currentTarget)
        }}
        onLoadedData={(event) => {
          reportNaturalDimensionsIfValid(event.currentTarget)
          markFrameReadyIfDecoded(event.currentTarget)
        }}
        onPlaying={(event) => {
          markFrameReadyIfDecoded(event.currentTarget)
          setPlayingVideoKey(activeVideoKey)
        }}
        onPause={(event) => {
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
          if (!hasDecodedVideoFrame(event.currentTarget)) {
            clearFrameReady()
          }
        }}
        onWaiting={(event) => {
          if (!hasDecodedVideoFrame(event.currentTarget)) {
            clearFrameReady()
          }
        }}
        onStalled={(event) => {
          if (!hasDecodedVideoFrame(event.currentTarget)) {
            clearFrameReady()
          }
        }}
        onAbort={() => {
          clearFrameReady()
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
        }}
        onEmptied={() => {
          clearFrameReady()
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
        }}
        onError={(event) => {
          const video = event.currentTarget
          clearFrameReady()
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
          if (!video.hasAttribute('src') || !video.error) {
            return
          }
          // MEDIA_ERR_ABORTED (1) is a transient scroll/load interruption; never brick the card
          if (video.error.code === 1) {
            return
          }
          const priorRetries = transientRetryCountRef.current[activeVideoKey] ?? 0
          const isTransientNetwork = video.error.code === 2 && priorRetries < 1
          if (isTransientNetwork) {
            transientRetryCountRef.current[activeVideoKey] = priorRetries + 1
          }
          setFailedState({
            videoKey: activeVideoKey,
            transient: isTransientNetwork,
          })
          releaseCoverVideoElement(video)
        }}
        className={`pointer-events-none absolute inset-0 z-[1] block h-full w-full object-cover object-center transition-opacity duration-200 ease-out ${
          isFrameReady ? 'opacity-100' : 'opacity-0'
        }${sanitizedExtraClassName ? ` ${sanitizedExtraClassName}` : ''}`}
      />
    </div>
  )
}
