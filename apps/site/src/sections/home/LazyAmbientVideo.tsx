import { useCallback, useEffect, useRef, useState } from 'react'

interface NavigatorConnectionLike {
  saveData?: boolean
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

export interface ViewportMediaPreferences {
  isDesktop: boolean | null
  prefersReducedMotion: boolean
  saveData: boolean
  pageHidden: boolean
}

function readSaveData(): boolean {
  if (typeof navigator === 'undefined') return false
  const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike }).connection
  return conn?.saveData === true
}

export function useViewportMediaPreferences(): ViewportMediaPreferences {
  const [state, setState] = useState<ViewportMediaPreferences>({
    isDesktop: null,
    prefersReducedMotion: false,
    saveData: false,
    pageHidden: false,
  })

  useEffect(() => {
    if (typeof window === 'undefined') return
    const desktopMql =
      typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 768px)') : null
    const motionMql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    const conn = (navigator as Navigator & { connection?: NavigatorConnectionLike }).connection

    const sync = () => {
      setState({
        isDesktop: desktopMql ? desktopMql.matches : window.innerWidth >= 768,
        prefersReducedMotion: motionMql ? motionMql.matches : false,
        saveData: readSaveData(),
        pageHidden: typeof document !== 'undefined' ? document.hidden : false,
      })
    }

    sync()
    desktopMql?.addEventListener?.('change', sync)
    motionMql?.addEventListener?.('change', sync)
    conn?.addEventListener?.('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      desktopMql?.removeEventListener?.('change', sync)
      motionMql?.removeEventListener?.('change', sync)
      conn?.removeEventListener?.('change', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  return state
}

function hasDecodedVideoFrame(video: HTMLVideoElement | null): boolean {
  return Boolean(video && video.hasAttribute('src') && video.readyState >= 2 && video.videoWidth > 0)
}

function releaseVideoSrc(video: HTMLVideoElement | null): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // ignore
  }
  if (video.hasAttribute('src')) {
    video.removeAttribute('src')
    try {
      video.load()
    } catch {
      // ignore
    }
  }
}

export interface LazyAmbientVideoProps {
  src: string | null
  poster?: string
  active?: boolean
  rootMargin?: string
  allowClickToggle?: boolean
  className?: string
  onError?: () => void
  preferences?: ViewportMediaPreferences
}

export function LazyAmbientVideo({
  src,
  poster,
  active = true,
  rootMargin = '250px 0px',
  allowClickToggle = false,
  className,
  onError,
  preferences,
}: LazyAmbientVideoProps) {
  const ownPrefs = useViewportMediaPreferences()
  const prefs = preferences ?? ownPrefs

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [isNearViewport, setIsNearViewport] = useState(false)
  const [userPaused, setUserPaused] = useState(false)
  const [userRequestedPlay, setUserRequestedPlay] = useState(false)
  const [hasFailed, setHasFailed] = useState(false)
  const [readySrc, setReadySrc] = useState<string | null>(null)

  useEffect(() => {
    setHasFailed(false)
    setReadySrc(null)
  }, [src])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsNearViewport(entry.isIntersecting)
        }
      },
      { rootMargin, threshold: 0 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [rootMargin])

  const autoplayAllowed = !prefs.prefersReducedMotion && !prefs.saveData
  const shouldAttachSrc = Boolean(
    src && !hasFailed && active && (userRequestedPlay || (isNearViewport && autoplayAllowed)),
  )
  const shouldPlay =
    shouldAttachSrc && !prefs.pageHidden && !userPaused && (isNearViewport || userRequestedPlay)
  const isFrameReady = Boolean(src && active && !hasFailed && readySrc === src)

  const markFrameReadyIfDecoded = useCallback(
    (video: HTMLVideoElement | null) => {
      if (!src || !hasDecodedVideoFrame(video)) return
      setReadySrc((prev) => (prev === src ? prev : src))
    },
    [src],
  )

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    if (!shouldAttachSrc || !src) {
      if (!active || hasFailed) {
        setReadySrc(null)
        releaseVideoSrc(video)
      } else {
        try {
          video.pause()
        } catch {
          // ignore
        }
        if (!hasDecodedVideoFrame(video)) setReadySrc(null)
      }
      return
    }

    video.muted = true
    video.loop = true
    video.playsInline = true

    if (video.getAttribute('src') !== src) {
      setReadySrc(null)
      video.setAttribute('src', src)
    }

    if (shouldPlay) {
      if (hasDecodedVideoFrame(video)) setReadySrc((prev) => (prev === src ? prev : src))
      const p = video.play()
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          if (!hasDecodedVideoFrame(videoRef.current)) setReadySrc(null)
        })
      }
    } else {
      try {
        video.pause()
      } catch {
        // ignore
      }
    }
  }, [shouldAttachSrc, shouldPlay, src, active, hasFailed])

  useEffect(() => () => releaseVideoSrc(videoRef.current), [])

  return (
    <video
      ref={videoRef}
      poster={shouldAttachSrc ? poster : undefined}
      muted
      loop
      playsInline
      preload="none"
      data-lazy-ambient-video="true"
      data-lazy-video-active={shouldAttachSrc ? 'true' : 'false'}
      data-lazy-video-ready={isFrameReady ? 'true' : 'false'}
      onLoadedData={(e) => markFrameReadyIfDecoded(e.currentTarget)}
      onPlaying={(e) => markFrameReadyIfDecoded(e.currentTarget)}
      onClick={
        allowClickToggle
          ? (e) => {
              const vid = e.currentTarget
              if (!src || hasFailed) return
              if (!vid.hasAttribute('src')) {
                setUserRequestedPlay(true)
                setUserPaused(false)
                vid.setAttribute('src', src)
                vid.play().catch(() => {})
                return
              }
              if (vid.paused) {
                setUserRequestedPlay(true)
                setUserPaused(false)
                vid.play().catch(() => {})
              } else {
                setUserPaused(true)
                vid.pause()
              }
            }
          : undefined
      }
      onError={(e) => {
        const video = e.currentTarget
        setReadySrc(null)
        if (!video.hasAttribute('src') || !video.error || video.error.code === 1) return
        setHasFailed(true)
        releaseVideoSrc(video)
        onError?.()
      }}
      className={`z-[1] transition-opacity duration-200 ease-out ${
        isFrameReady ? 'opacity-100' : 'opacity-0'
      }${className ? ` ${className}` : ''}`}
    />
  )
}
