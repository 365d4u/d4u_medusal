'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { PLACEHOLDER_JEWELRY_IMAGE } from '@/lib/media-url'
import { useWaterfallVideoCoordinator } from '@/components/catalog/WaterfallVideoContext'

export interface CardCoverVideoProps {
  productId: string
  coverVideoUrl: string
  posterUrl: string | null
  order?: number
  hovered?: boolean
  className?: string
  onPlaybackStateChange?: (state: { isPlaying: boolean; failed: boolean }) => void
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

function isPlaybackRestrictedLocally(hovered: boolean): boolean {
  if (typeof document !== 'undefined' && document.hidden) return true
  if (typeof navigator !== 'undefined') {
    const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike }).connection
    if (conn?.saveData) return true
  }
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
 * Exclusive product-card cover video player shared across home shelves, catalog waterfall,
 * wishlist, and shared collection cards:
 * - Renders ONLY the cover `<video>` with the product's primary image as `poster` (zero black first frame,
 *   no image/hover swap).
 * - Muted, looping, inline playback strictly coordinated by `WaterfallVideoProvider`
 *   (mobile 2 / tablet 3 / desktop 4 concurrent decoders, +-240px mount/unmount with full decoder release).
 * - Falls back gracefully to a local viewport IntersectionObserver when mounted outside a provider.
 */
export function CardCoverVideo({
  productId,
  coverVideoUrl,
  posterUrl,
  order = 0,
  hovered = false,
  className,
  onPlaybackStateChange,
}: CardCoverVideoProps) {
  const coordinator = useWaterfallVideoCoordinator()
  const instanceId = useId()
  const registrationId = `${instanceId}:${productId}`
  const activeVideoKey = `${productId}:${coverVideoUrl}`

  const containerRef = useRef<HTMLDivElement | null>(null)
  const videoElRef = useRef<HTMLVideoElement | null>(null)
  const hoveredRef = useRef(hovered)
  hoveredRef.current = hovered

  const [playbackState, setPlaybackState] = useState<{
    videoKey: string
    shouldMount: boolean
    shouldPlay: boolean
  }>({
    videoKey: activeVideoKey,
    shouldMount: false,
    shouldPlay: false,
  })
  const [playingVideoKey, setPlayingVideoKey] = useState<string | null>(null)
  const [failedVideoKey, setFailedVideoKey] = useState<string | null>(null)

  const failed = failedVideoKey === activeVideoKey
  const shouldMount =
    !failed && playbackState.videoKey === activeVideoKey && playbackState.shouldMount
  const shouldPlay = shouldMount && playbackState.shouldPlay
  const isPlaying = shouldPlay && playingVideoKey === activeVideoKey

  const resolvedPosterUrl = posterUrl || PLACEHOLDER_JEWELRY_IMAGE

  // Notify parent cards (e.g. WaterfallProductCard play indicator) when playback state changes
  useEffect(() => {
    onPlaybackStateChange?.({ isPlaying, failed })
  }, [isPlaying, failed, onPlaybackStateChange])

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
      releaseCoverVideoElement(video)
      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
      return
    }

    video.muted = true
    video.loop = true
    video.playsInline = true

    if (video.getAttribute('src') !== coverVideoUrl) {
      video.setAttribute('src', coverVideoUrl)
    }

    if (shouldPlay) {
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Swallow autoplay AbortError/NotAllowedError silently; poster stays crisp
        })
      }
    } else {
      try {
        video.pause()
      } catch {
        // Ignore
      }
      setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
    }
  }, [shouldMount, shouldPlay, failed, coverVideoUrl, activeVideoKey])

  return (
    <div ref={containerRef} className="relative h-full w-full">
      <video
        key={activeVideoKey}
        ref={bindVideoRef}
        poster={resolvedPosterUrl}
        muted
        loop
        playsInline
        preload="none"
        disablePictureInPicture
        disableRemotePlayback
        aria-hidden="true"
        tabIndex={-1}
        data-cover-video="true"
        data-cover-video-url={coverVideoUrl}
        data-cover-video-mounted={shouldMount ? 'true' : 'false'}
        data-cover-video-playing={isPlaying ? 'true' : 'false'}
        onPlaying={() => {
          setPlayingVideoKey(activeVideoKey)
        }}
        onPause={() => {
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
        }}
        onEmptied={() => {
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
        }}
        onError={() => {
          setPlayingVideoKey((prev) => (prev === activeVideoKey ? null : prev))
          setFailedVideoKey(activeVideoKey)
          releaseCoverVideoElement(videoElRef.current)
        }}
        className={
          className ??
          'pointer-events-none block h-full w-full object-cover backface-hidden'
        }
      />
    </div>
  )
}
