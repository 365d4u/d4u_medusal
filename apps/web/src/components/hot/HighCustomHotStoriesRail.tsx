'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { HOT_STORY_VIDEOS, type HotStoryVideoItem } from '@/content/pages/hot'
import {
  HotChevronLeftIcon,
  HotChevronRightIcon,
  HotPlayIcon,
} from './HotIcons'
import { HotStoryPlayer } from './HotStoryPlayer'
import './hot-stories.css'

const EAGER_POSTER_COUNT = 8
const STORY_CARD_VISIBLE_RATIO = 0.1
const STORY_VIDEO_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'img.3654u.top',
  'img.365d4u.com',
])
const STORY_VIDEO_EXT_PATTERN = /\.(mp4|mov|webm|m4v)$/i

interface NavigatorConnectionLike {
  saveData?: boolean
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

function toSafeStoryCardVideoUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.startsWith('//') ||
    !/^https:\/\/[^/\\\s]/i.test(trimmed) ||
    /[\s\\\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.port !== '') return null
  if (!STORY_VIDEO_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return null
  if (parsed.search !== '') return null
  if (!STORY_VIDEO_EXT_PATTERN.test(parsed.pathname)) return null
  parsed.hash = ''
  return parsed.href
}

export function resolveHotStoryCardVideoUrl(
  story: Pick<
    HotStoryVideoItem,
    'videoUrl' | 'previewVideoUrl' | 'preview_video_url' | 'video_url'
  >
): string | null {
  return (
    toSafeStoryCardVideoUrl(story.previewVideoUrl) ??
    toSafeStoryCardVideoUrl(story.preview_video_url) ??
    toSafeStoryCardVideoUrl(story.videoUrl) ??
    toSafeStoryCardVideoUrl(story.video_url)
  )
}

export function shouldMountStoryCardVideo(params: {
  videoUrl: string | null
  isVisible: boolean
  isFailed: boolean
  autoplayAllowed: boolean
}): boolean {
  return Boolean(
    params.videoUrl &&
      params.isVisible &&
      !params.isFailed &&
      params.autoplayAllowed
  )
}

export function shouldPlayStoryCardVideo(params: {
  shouldMount: boolean
  isPlayerOpen: boolean
  isPageHidden: boolean
}): boolean {
  return params.shouldMount && !params.isPlayerOpen && !params.isPageHidden
}

function hasDecodedStoryFrame(video: HTMLVideoElement | null): boolean {
  return Boolean(
    video &&
      video.hasAttribute('src') &&
      video.readyState >= 2 &&
      video.videoWidth > 0
  )
}

function releaseStoryCardVideoElement(video: HTMLVideoElement | null): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // ignore pause errors on detached elements
  }
  if (video.hasAttribute('src')) {
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // ignore load reset errors on detached elements
    }
  }
}

export interface HotStoryCardVideoProps {
  videoId: string
  videoUrl: string
  shouldPlay: boolean
  onError: () => void
}

export function HotStoryCardVideo({
  videoId,
  videoUrl,
  shouldPlay,
  onError,
}: HotStoryCardVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const shouldPlayRef = useRef(shouldPlay)
  shouldPlayRef.current = shouldPlay

  const [isFrameReady, setIsFrameReady] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)

  const markFrameReadyIfDecoded = useCallback(
    (video: HTMLVideoElement | null) => {
      if (!hasDecodedStoryFrame(video)) return
      setIsFrameReady(true)
    },
    []
  )

  const bindVideoRef = useCallback((el: HTMLVideoElement | null) => {
    const prev = videoRef.current
    if (prev && prev !== el) {
      releaseStoryCardVideoElement(prev)
    }
    videoRef.current = el
  }, [])

  useEffect(() => {
    setIsFrameReady(false)
    setIsPlaying(false)
  }, [videoId, videoUrl])

  useEffect(() => {
    return () => {
      releaseStoryCardVideoElement(videoRef.current)
      videoRef.current = null
    }
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    video.defaultMuted = true
    video.muted = true
    video.loop = true
    video.playsInline = true

    if (hasDecodedStoryFrame(video)) {
      setIsFrameReady(true)
    }

    if (shouldPlay) {
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          if (!hasDecodedStoryFrame(videoRef.current)) {
            setIsFrameReady(false)
          }
          setIsPlaying(false)
        })
      }
    } else {
      try {
        video.pause()
      } catch {
        // ignore pause errors
      }
      setIsPlaying(false)
    }
  }, [shouldPlay, videoUrl])

  return (
    <video
      ref={bindVideoRef}
      src={videoUrl}
      muted
      playsInline
      loop
      preload="metadata"
      disablePictureInPicture
      disableRemotePlayback
      draggable={false}
      aria-hidden="true"
      tabIndex={-1}
      data-story-card-video="true"
      data-story-video-ready={isFrameReady ? 'true' : 'false'}
      data-story-video-playing={isPlaying ? 'true' : 'false'}
      className={`hc-story-video${isFrameReady ? ' hc-story-video-ready' : ''}`}
      onLoadedData={(event) => {
        const video = event.currentTarget
        markFrameReadyIfDecoded(video)
        if (shouldPlayRef.current && video.paused) {
          video.play().catch(() => {})
        }
      }}
      onCanPlay={(event) => {
        markFrameReadyIfDecoded(event.currentTarget)
      }}
      onPlaying={(event) => {
        const video = event.currentTarget
        if (!shouldPlayRef.current) {
          try {
            video.pause()
          } catch {
            // ignore
          }
          setIsPlaying(false)
          return
        }
        markFrameReadyIfDecoded(video)
        setIsPlaying(true)
      }}
      onPause={(event) => {
        setIsPlaying(false)
        if (!hasDecodedStoryFrame(event.currentTarget)) {
          setIsFrameReady(false)
        }
      }}
      onEmptied={() => {
        setIsFrameReady(false)
        setIsPlaying(false)
      }}
      onError={(event) => {
        const video = event.currentTarget
        setIsFrameReady(false)
        setIsPlaying(false)
        if (!video.hasAttribute('src') || !video.error) return
        if (video.error.code === 1) return
        releaseStoryCardVideoElement(video)
        onError()
      }}
    />
  )
}

export interface HighCustomHotStoriesRailProps {
  videos?: readonly HotStoryVideoItem[]
  eyebrow?: string
  heading?: string
  headingLevel?: 'h1' | 'h2'
  headerVariant?: 'default' | 'editorial'
  headerAction?: ReactNode
  ariaLabel?: string
  sectionTestId?: string
  onStoryOpenChange?: (open: boolean) => void
}

export function HighCustomHotStoriesRail({
  videos = HOT_STORY_VIDEOS,
  eyebrow,
  heading = 'Trending Now',
  headingLevel = 'h1',
  headerVariant = 'default',
  headerAction,
  ariaLabel = 'Trending custom jewelry videos',
  sectionTestId = 'high-custom-hot-section',
  onStoryOpenChange,
}: HighCustomHotStoriesRailProps = {}) {
  const [seenVideos, setSeenVideos] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [canScrollBack, setCanScrollBack] = useState(false)
  const [canScrollForward, setCanScrollForward] = useState(videos.length > 1)
  const [isDraggingTrack, setIsDraggingTrack] = useState(false)
  const [visibleVideoIds, setVisibleVideoIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [failedVideoKeys, setFailedVideoKeys] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [autoplayAllowed, setAutoplayAllowed] = useState(true)
  const [isPageHidden, setIsPageHidden] = useState(false)

  const resolvedActiveIndex =
    activeIndex !== null && activeIndex >= 0 && activeIndex < videos.length
      ? activeIndex
      : null
  const isPlayerOpen = resolvedActiveIndex !== null

  useEffect(() => {
    onStoryOpenChange?.(isPlayerOpen)
  }, [isPlayerOpen, onStoryOpenChange])

  useEffect(() => {
    return () => onStoryOpenChange?.(false)
  }, [onStoryOpenChange])

  const trackRef = useRef<HTMLDivElement | null>(null)
  const cardElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map())
  const dragRef = useRef<{ x: number; left: number } | null>(null)
  const suppressClickRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined') return

    const motionMql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike })
      .connection

    const syncPreferences = () => {
      const reducedMotion = motionMql ? motionMql.matches : false
      const saveData = conn?.saveData === true
      setAutoplayAllowed(!reducedMotion && !saveData)
      setIsPageHidden(typeof document !== 'undefined' ? document.hidden : false)
    }

    syncPreferences()
    motionMql?.addEventListener?.('change', syncPreferences)
    conn?.addEventListener?.('change', syncPreferences)
    document.addEventListener('visibilitychange', syncPreferences)

    return () => {
      motionMql?.removeEventListener?.('change', syncPreferences)
      conn?.removeEventListener?.('change', syncPreferences)
      document.removeEventListener('visibilitychange', syncPreferences)
    }
  }, [])

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return
    }

    const validVideoIds = new Set<string>()
    for (const story of videos) {
      if (resolveHotStoryCardVideoUrl(story)) {
        validVideoIds.add(story.id)
      }
    }

    setVisibleVideoIds((prev) => {
      let changed = false
      for (const id of prev) {
        if (!validVideoIds.has(id)) {
          changed = true
          break
        }
      }
      if (!changed) return prev
      const next = new Set<string>()
      for (const id of prev) {
        if (validVideoIds.has(id)) next.add(id)
      }
      return next
    })

    if (validVideoIds.size === 0) {
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleVideoIds((prev) => {
          let next: Set<string> | null = null
          for (const entry of entries) {
            const videoId = entry.target.getAttribute('data-video-id')
            if (!videoId || !validVideoIds.has(videoId)) continue
            const isVisible =
              entry.isIntersecting &&
              entry.intersectionRatio >= STORY_CARD_VISIBLE_RATIO
            const wasVisible = prev.has(videoId)
            if (isVisible && !wasVisible) {
              if (!next) next = new Set(prev)
              next.add(videoId)
            } else if (!isVisible && wasVisible) {
              if (!next) next = new Set(prev)
              next.delete(videoId)
            }
          }
          return next ?? prev
        })
      },
      {
        root: null,
        rootMargin: '0px',
        threshold: [0, STORY_CARD_VISIBLE_RATIO],
      }
    )

    for (const id of validVideoIds) {
      const cardEl = cardElementsRef.current.get(id)
      if (cardEl) {
        observer.observe(cardEl)
      }
    }

    return () => {
      observer.disconnect()
    }
  }, [videos])

  const markVideoFailed = useCallback((videoKey: string) => {
    setFailedVideoKeys((prev) => {
      if (prev.has(videoKey)) return prev
      const next = new Set(prev)
      next.add(videoKey)
      return next
    })
  }, [])

  const syncTrackArrows = useCallback(() => {
    const track = trackRef.current
    if (!track) return
    setCanScrollBack(track.scrollLeft >= 2)
    setCanScrollForward(
      track.scrollLeft + track.clientWidth < track.scrollWidth - 2
    )
  }, [])

  useEffect(() => {
    syncTrackArrows()
    window.addEventListener('resize', syncTrackArrows, { passive: true })
    return () => window.removeEventListener('resize', syncTrackArrows)
  }, [syncTrackArrows, videos.length])

  const finishTrackDrag = useCallback(() => {
    const track = trackRef.current
    if (dragRef.current && suppressClickRef.current && track) {
      const first = track.children[0] as HTMLElement | undefined
      const second = track.children[1] as HTMLElement | undefined
      const step =
        first && second ? second.offsetLeft - first.offsetLeft : 220
      const targetLeft =
        step > 0 ? Math.round(track.scrollLeft / step) * step : track.scrollLeft
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      track.scrollTo({
        left: targetLeft,
        behavior: reduced ? 'auto' : 'smooth',
      })
    }
    dragRef.current = null
    setIsDraggingTrack(false)
  }, [])

  useEffect(() => {
    window.addEventListener('pointerup', finishTrackDrag)
    window.addEventListener('pointercancel', finishTrackDrag)
    return () => {
      window.removeEventListener('pointerup', finishTrackDrag)
      window.removeEventListener('pointercancel', finishTrackDrag)
    }
  }, [finishTrackDrag])

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    suppressClickRef.current = false
    if (
      event.pointerType === 'mouse' &&
      event.button === 0 &&
      trackRef.current
    ) {
      dragRef.current = {
        x: event.clientX,
        left: trackRef.current.scrollLeft,
      }
    }
  }

  const handleTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const track = trackRef.current
    if (!drag || !track) return
    if (Math.abs(event.clientX - drag.x) > 6 && !suppressClickRef.current) {
      try {
        track.setPointerCapture(event.pointerId)
      } catch {
        // ignore capture failures
      }
      setIsDraggingTrack(true)
      suppressClickRef.current = true
    }
    if (suppressClickRef.current) {
      track.scrollLeft = drag.left + drag.x - event.clientX
    }
  }

  const scrollStories = useCallback((direction: -1 | 1) => {
    const track = trackRef.current
    if (!track) return
    const first = track.children[0] as HTMLElement | undefined
    const second = track.children[1] as HTMLElement | undefined
    const step = first && second ? second.offsetLeft - first.offsetLeft : 220
    const multiplier =
      window.innerWidth > 1100 ? 3 : window.innerWidth > 850 ? 2 : 1
    const reduced =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    track.scrollBy({
      left: direction * step * multiplier,
      behavior: reduced ? 'auto' : 'smooth',
    })
  }, [])

  const openVideo = useCallback(
    (index: number) => {
      const target = videos[index]
      if (!target) {
        setActiveIndex(null)
        return
      }
      setActiveIndex(index)
      setSeenVideos((prev) => {
        if (prev.has(target.id)) return prev
        const next = new Set(prev)
        next.add(target.id)
        return next
      })
    },
    [videos]
  )

  if (videos.length === 0) {
    return null
  }

  const HeadingTag = headingLevel === 'h2' ? 'h2' : 'h1'
  const headingId =
    headingLevel === 'h2' ? `${sectionTestId}-title` : 'hc-hot-title'
  const isEditorial = headerVariant === 'editorial'
  const headingClassName = isEditorial
    ? 'hc-heading hc-heading-editorial'
    : 'hc-heading'

  return (
    <section
      className="hc-stories-scope"
      aria-labelledby={headingId}
      data-testid={sectionTestId}
      data-track-id="case_gallery"
    >
      <div
        className={
          isEditorial
            ? 'hc-section-line hc-section-line-editorial'
            : 'hc-section-line'
        }
      >
        {eyebrow ? (
          <div className="min-w-0">
            <p className="hc-eyebrow">{eyebrow}</p>
            <HeadingTag id={headingId} className={headingClassName}>
              {heading}
            </HeadingTag>
          </div>
        ) : (
          <HeadingTag id={headingId} className={headingClassName}>
            {heading}
          </HeadingTag>
        )}
        <div className="hc-controls">
          {headerAction}
          <button
            type="button"
            className="hc-circle"
            aria-label="Previous videos"
            disabled={!canScrollBack}
            onClick={() => scrollStories(-1)}
          >
            <HotChevronLeftIcon className="hc-icon-svg" />
          </button>
          <button
            type="button"
            className="hc-circle"
            aria-label="Next videos"
            disabled={!canScrollForward}
            onClick={() => scrollStories(1)}
          >
            <HotChevronRightIcon className="hc-icon-svg" />
          </button>
        </div>
      </div>

      <div
        ref={trackRef}
        className={`hc-track${isDraggingTrack ? ' hc-drag' : ''}`}
        aria-label={ariaLabel}
        data-testid="hot-stories-track"
        onScroll={syncTrackArrows}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
      >
        {videos.map((video, index) => {
          const isSeen = seenVideos.has(video.id)
          const resolvedVideoUrl = resolveHotStoryCardVideoUrl(video)
          const videoKey = resolvedVideoUrl
            ? `${video.id}:${resolvedVideoUrl}`
            : null
          const isVisible = visibleVideoIds.has(video.id)
          const isFailed = Boolean(videoKey && failedVideoKeys.has(videoKey))
          const shouldMountVideo = shouldMountStoryCardVideo({
            videoUrl: resolvedVideoUrl,
            isVisible,
            isFailed,
            autoplayAllowed,
          })
          const shouldPlayVideo = shouldPlayStoryCardVideo({
            shouldMount: shouldMountVideo,
            isPlayerOpen,
            isPageHidden,
          })

          return (
            <button
              key={video.id}
              ref={(el) => {
                if (el) {
                  cardElementsRef.current.set(video.id, el)
                } else {
                  cardElementsRef.current.delete(video.id)
                }
              }}
              type="button"
              className={`hc-story${isSeen ? ' hc-seen' : ''}`}
              aria-label={`Watch ${video.name}`}
              data-testid="hot-story-card"
              data-track-id="case_item"
              data-video-id={video.id}
              data-has-video={resolvedVideoUrl ? 'true' : 'false'}
              onClick={(event) => {
                if (suppressClickRef.current && event.detail !== 0) {
                  suppressClickRef.current = false
                  return
                }
                suppressClickRef.current = false
                openVideo(index)
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={video.posterUrl}
                alt=""
                draggable={false}
                loading={index < EAGER_POSTER_COUNT ? 'eager' : 'lazy'}
                decoding="async"
              />
              {shouldMountVideo && resolvedVideoUrl && videoKey ? (
                <HotStoryCardVideo
                  videoId={video.id}
                  videoUrl={resolvedVideoUrl}
                  shouldPlay={shouldPlayVideo}
                  onError={() => markVideoFailed(videoKey)}
                />
              ) : null}
              <span className="hc-story-text">
                <span className="hc-play-ring" aria-hidden="true">
                  <i>
                    <HotPlayIcon className="hc-icon-svg" />
                  </i>
                </span>
                <span className="hc-story-title">{video.shortTitle}</span>
              </span>
            </button>
          )
        })}
      </div>

      {resolvedActiveIndex !== null ? (
        <HotStoryPlayer
          videos={videos}
          activeIndex={resolvedActiveIndex}
          onSelect={openVideo}
          onClose={() => setActiveIndex(null)}
        />
      ) : null}
    </section>
  )
}
