'use client'

import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react'

type DeferredVideoProps = Omit<ComponentPropsWithoutRef<'video'>, 'src' | 'preload' | 'autoPlay'> & {
  src: string
}

/** Defer native controls and thumbnails even if a browser ignores preload. */
export function DeferredVideo({ src, poster, ...props }: DeferredVideoProps) {
  const ref = useRef<HTMLVideoElement>(null)
  const [near, setNear] = useState(false)

  useEffect(() => {
    const video = ref.current
    if (!video || near) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setNear(true)
    }, { rootMargin: '250px 0px' })
    observer.observe(video)
    return () => observer.disconnect()
  }, [near])

  return (
    <video
      {...props}
      ref={ref}
      preload="none"
      onFocus={() => setNear(true)}
      onPointerDown={() => setNear(true)}
      poster={near ? poster : undefined}
      src={near ? src : undefined}
    />
  )
}
