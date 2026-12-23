'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { HOT_STORIES, HOT_VIDEOS_BY_ID } from '@/content/pages/hot'
import {
  HotChevronLeftIcon,
  HotChevronRightIcon,
  HotPlayIcon,
} from './HotIcons'
import { HotStoryPlayer } from './HotStoryPlayer'

export interface HighCustomHotStoriesRailProps {
  onStoryOpenChange?: (open: boolean) => void
}

export function HighCustomHotStoriesRail({
  onStoryOpenChange,
}: HighCustomHotStoriesRailProps = {}) {
  const [seenStories, setSeenStories] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [activeStory, setActiveStory] = useState<{
    storyIndex: number
    slideIndex: number
  } | null>(null)
  const [canScrollBack, setCanScrollBack] = useState(false)
  const [canScrollForward, setCanScrollForward] = useState(true)
  const [isDraggingTrack, setIsDraggingTrack] = useState(false)

  useEffect(() => {
    onStoryOpenChange?.(activeStory !== null)
  }, [activeStory, onStoryOpenChange])

  useEffect(() => {
    return () => onStoryOpenChange?.(false)
  }, [onStoryOpenChange])

  const trackRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ x: number; left: number } | null>(null)
  const suppressClickRef = useRef(false)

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
  }, [syncTrackArrows])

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
    const multiplier = window.innerWidth > 850 ? 2 : 1
    const reduced =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    track.scrollBy({
      left: direction * step * multiplier,
      behavior: reduced ? 'auto' : 'smooth',
    })
  }, [])

  const openStory = useCallback((storyIndex: number, slideIndex = 0) => {
    const target = HOT_STORIES[storyIndex]
    if (!target) {
      setActiveStory(null)
      return
    }
    setActiveStory({ storyIndex, slideIndex })
    setSeenStories((prev) => {
      if (prev.has(target.id)) return prev
      const next = new Set(prev)
      next.add(target.id)
      return next
    })
  }, [])

  return (
    <section
      aria-labelledby="hc-hot-title"
      data-testid="high-custom-hot-section"
    >
      <div className="hc-section-line">
        <h1 id="hc-hot-title" className="hc-heading">
          Hot
        </h1>
        <div className="hc-controls">
          <button
            type="button"
            className="hc-circle"
            aria-label="Previous stories"
            disabled={!canScrollBack}
            onClick={() => scrollStories(-1)}
          >
            <HotChevronLeftIcon className="hc-icon-svg" />
          </button>
          <button
            type="button"
            className="hc-circle"
            aria-label="Next stories"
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
        aria-label="Hot custom jewelry stories"
        data-testid="hot-stories-track"
        onScroll={syncTrackArrows}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
      >
        {HOT_STORIES.map((story, storyIndex) => {
          const coverItem = HOT_VIDEOS_BY_ID[story.slides[0] ?? '']
          const isSeen = seenStories.has(story.id)
          return (
            <button
              key={story.id}
              type="button"
              className={`hc-story${isSeen ? ' hc-seen' : ''}`}
              aria-label={`Watch ${story.title}`}
              data-testid="hot-story-card"
              onClick={(event) => {
                if (suppressClickRef.current && event.detail !== 0) {
                  suppressClickRef.current = false
                  return
                }
                suppressClickRef.current = false
                openStory(storyIndex, 0)
              }}
            >
              {coverItem ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={coverItem.posterUrl} alt="" draggable={false} />
              ) : null}
              <span className="hc-bars" aria-hidden="true">
                {story.slides.map((slideId, idx) => (
                  <i key={`${story.id}-${slideId}-${idx}`}>
                    <span style={{ transform: `scaleX(${idx === 0 ? 1 : 0})` }} />
                  </i>
                ))}
              </span>
              <span className="hc-story-text">
                <span className="hc-play-ring" aria-hidden="true">
                  <i>
                    <HotPlayIcon className="hc-icon-svg" />
                  </i>
                </span>
                {story.title}
              </span>
            </button>
          )
        })}
      </div>

      {activeStory ? (
        <HotStoryPlayer
          stories={HOT_STORIES}
          byId={HOT_VIDEOS_BY_ID}
          storyIndex={activeStory.storyIndex}
          slideIndex={activeStory.slideIndex}
          onSelect={(storyIndex, slideIndex) => openStory(storyIndex, slideIndex)}
          onClose={() => setActiveStory(null)}
        />
      ) : null}
    </section>
  )
}
