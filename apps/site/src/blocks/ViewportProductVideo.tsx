import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Pause, Play } from 'lucide-react'

export interface ViewportProductVideoProps {
  src: string
  poster: string
  alt: string
  duration?: string
  className?: string
  /** Show solid micro play/pause toggle button (set false when rendered inside an outer <button>) */
  showToggleControl?: boolean
  /** Positioning classes for the micro toggle control */
  controlPositionClass?: string
  /** Compact status badge only (non-interactive span) when outer wrapper is a button */
  showStatusPill?: boolean
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export default function ViewportProductVideo({
  src,
  poster,
  alt,
  duration,
  className = 'w-full h-full object-cover object-center block',
  showToggleControl = false,
  controlPositionClass = 'bottom-2.5 right-2.5',
  showStatusPill = false,
}: ViewportProductVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const userPausedRef = useRef(false)
  const inViewRef = useRef(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
    userPausedRef.current = false
  }, [src])

  const attemptPlay = useCallback((video: HTMLVideoElement | null) => {
    if (!video || userPausedRef.current || prefersReducedMotion()) return
    video.muted = true
    video.playsInline = true
    const playPromise = video.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Autoplay may be blocked by browser policy; poster stays crisp
      })
    }
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video || failed) return

    const onPlay = () => setIsPlaying(true)
    const onPause = () => setIsPlaying(false)
    const onCanPlay = () => {
      if (inViewRef.current) {
        attemptPlay(video)
      }
    }
    const onError = () => {
      setIsPlaying(false)
      setFailed(true)
    }

    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('canplay', onCanPlay)
    video.addEventListener('error', onError)

    let observer: IntersectionObserver | null = null
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0]
          if (!entry) return
          const visible = entry.isIntersecting && entry.intersectionRatio >= 0.15
          inViewRef.current = visible
          if (visible) {
            attemptPlay(video)
          } else {
            try {
              video.pause()
            } catch {
              // Ignore pause errors
            }
          }
        },
        { threshold: [0, 0.15, 0.5], rootMargin: '60px 0px' },
      )
      observer.observe(video)
    } else {
      inViewRef.current = true
      attemptPlay(video)
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        try {
          video.pause()
        } catch {
          // Ignore
        }
      } else if (inViewRef.current) {
        attemptPlay(video)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('canplay', onCanPlay)
      video.removeEventListener('error', onError)
      try {
        video.pause()
      } catch {
        // Ignore
      }
    }
  }, [src, failed, attemptPlay])

  const handleToggle = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      userPausedRef.current = false
      video.muted = true
      video.playsInline = true
      void video.play().catch(() => {})
    } else {
      userPausedRef.current = true
      try {
        video.pause()
      } catch {
        // Ignore
      }
    }
  }

  if (failed) {
    return (
      <img
        src={poster}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={className}
      />
    )
  }

  return (
    <>
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        muted
        loop
        playsInline
        preload="metadata"
        aria-label={alt}
        data-track-id="lp_video_player"
        data-video-first="true"
        data-video-playing={isPlaying ? 'true' : 'false'}
        className={className}
      />

      {showToggleControl && (
        <button
          type="button"
          onClick={handleToggle}
          aria-label={isPlaying ? `Pause video for ${alt}` : `Play video for ${alt}`}
          data-video-toggle="true"
          className={`absolute ${controlPositionClass} z-20 inline-flex items-center gap-1 rounded-full border border-white/20 bg-[#0B0B0B]/85 px-2.5 py-1 text-[10.5px] font-semibold leading-none text-white hover:bg-[#0B0B0B] hover:border-white/50 transition-colors cursor-pointer tabular-nums`}
        >
          {isPlaying ? (
            <Pause className="h-2.5 w-2.5 fill-current shrink-0" aria-hidden="true" />
          ) : (
            <Play className="h-2.5 w-2.5 fill-current shrink-0" aria-hidden="true" />
          )}
          <span>{duration ?? 'Video'}</span>
        </button>
      )}

      {!showToggleControl && showStatusPill && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute ${controlPositionClass} z-10 inline-flex items-center gap-1 rounded-full border border-white/20 bg-[#0B0B0B]/85 px-2.5 py-1 text-[10.5px] font-semibold leading-none text-white tabular-nums`}
        >
          {isPlaying ? (
            <Pause className="h-2.5 w-2.5 fill-current shrink-0" aria-hidden="true" />
          ) : (
            <Play className="h-2.5 w-2.5 fill-current shrink-0" aria-hidden="true" />
          )}
          <span>{duration ?? 'Video'}</span>
        </span>
      )}
    </>
  )
}
