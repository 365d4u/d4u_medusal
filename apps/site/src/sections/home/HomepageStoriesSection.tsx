import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX, X } from 'lucide-react'
import { openFloatingContactWidget } from '../../kit/floating-contact-bus'
import type { HotStoryVideoItem } from '../../kit/homepage-api'

export interface HomepageStoriesSectionProps {
  videos: readonly HotStoryVideoItem[]
}

export function StoryPlayerModal({
  videos,
  activeIndex,
  onSelect,
  onClose,
}: {
  videos: readonly HotStoryVideoItem[]
  activeIndex: number
  onSelect: (index: number) => void
  onClose: () => void
}) {
  const current = videos[activeIndex] ?? null
  const [muted, setMuted] = useState(true)
  const [paused, setPaused] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowRight' && activeIndex < videos.length - 1) {
        onSelect(activeIndex + 1)
      } else if (e.key === 'ArrowLeft' && activeIndex > 0) {
        onSelect(activeIndex - 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [activeIndex, videos.length, onClose, onSelect])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    el.muted = muted
  }, [muted])

  useEffect(() => {
    const el = videoRef.current
    if (!el || !current?.videoUrl) return
    if (paused) el.pause()
    else el.play().catch(() => {})
  }, [paused, current?.videoUrl])

  if (!current) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Story: ${current.name}`}
      data-testid="hot-story-player"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-6 d4u-overlay-animate"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="relative flex w-full max-w-[400px] aspect-[9/16] max-h-[88dvh] flex-col overflow-hidden rounded-[20px] bg-[#111111] shadow-2xl">
        <img
          src={current.posterUrl}
          alt={current.name}
          className="absolute inset-0 h-full w-full object-cover"
        />
        {current.videoUrl ? (
          <video
            ref={videoRef}
            key={current.id}
            src={current.videoUrl}
            poster={current.posterUrl}
            autoPlay
            playsInline
            muted={muted}
            onEnded={() => {
              if (activeIndex < videos.length - 1) onSelect(activeIndex + 1)
              else onClose()
            }}
            className="relative z-[1] h-full w-full object-cover"
          />
        ) : null}

        {/* Top bar */}
        <div className="relative z-[2] flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 to-transparent px-4 pt-4 pb-8 text-white">
          <span className="truncate text-[14px] font-semibold">{current.name}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {current.videoUrl ? (
              <>
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? 'Unmute video' : 'Mute video'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black cursor-pointer"
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => setPaused((p) => !p)}
                  aria-label={paused ? 'Play video' : 'Pause video'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black cursor-pointer"
                >
                  {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close story player"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Bottom CTA */}
        <div className="relative z-[2] mt-auto flex items-center justify-between gap-3 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pt-10 pb-4 text-white">
          <div className="min-w-0">
            <span className="block text-[11px] uppercase tracking-[0.12em] text-white/75">
              {current.category}
            </span>
            <span className="block truncate text-[14px] font-semibold">{current.shortTitle}</span>
          </div>
          <a
            href="/contact"
            onClick={(e) => {
              if (openFloatingContactWidget({ source: 'hot_story_player' })) {
                e.preventDefault()
                onClose()
              }
            }}
            data-track-id="get_price_cta"
            className="inline-flex shrink-0 items-center justify-center rounded-full bg-white px-4 py-2 text-[12.5px] font-semibold text-[#0B0B0B] no-underline hover:bg-[#F7F6F3] transition-colors"
          >
            Request Quote
          </a>
        </div>

        {activeIndex > 0 ? (
          <button
            type="button"
            onClick={() => onSelect(activeIndex - 1)}
            aria-label="Previous story"
            className="absolute left-2.5 top-1/2 -translate-y-1/2 z-[3] inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black cursor-pointer"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        ) : null}
        {activeIndex < videos.length - 1 ? (
          <button
            type="button"
            onClick={() => onSelect(activeIndex + 1)}
            aria-label="Next story"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 z-[3] inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black cursor-pointer"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}

export default function HomepageStoriesSection({ videos }: HomepageStoriesSectionProps) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [seenIds, setSeenIds] = useState<ReadonlySet<string>>(() => new Set())
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(videos.length > 1)

  const syncArrows = useCallback(() => {
    const track = trackRef.current
    if (!track) return
    setCanPrev(track.scrollLeft >= 2)
    setCanNext(track.scrollLeft + track.clientWidth < track.scrollWidth - 2)
  }, [])

  useEffect(() => {
    syncArrows()
    window.addEventListener('resize', syncArrows, { passive: true })
    return () => window.removeEventListener('resize', syncArrows)
  }, [syncArrows, videos.length])

  if (videos.length === 0) return null

  const scrollTrack = (dir: -1 | 1) => {
    const track = trackRef.current
    if (!track) return
    const first = track.children[0] as HTMLElement | undefined
    const step = first ? first.offsetWidth + 14 : 220
    const count = window.innerWidth > 1100 ? 3 : window.innerWidth > 850 ? 2 : 1
    track.scrollBy({ left: dir * step * count, behavior: 'smooth' })
  }

  const openStory = (idx: number) => {
    const item = videos[idx]
    if (!item) return
    setActiveIndex(idx)
    setSeenIds((prev) => {
      if (prev.has(item.id)) return prev
      const next = new Set(prev)
      next.add(item.id)
      return next
    })
  }

  return (
    <section
      aria-labelledby="homepage-stories-section-title"
      data-home-stories-section="true"
      data-home-unified-section="hot-stories"
      data-testid="homepage-stories-section"
      data-track-id="case_gallery"
      className="w-full bg-white overflow-x-clip py-10 sm:py-14"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <div className="flex items-end justify-between gap-4 mb-6">
          <div className="min-w-0">
            <p className="m-0 mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#737373] leading-none">
              CUSTOM STORIES
            </p>
            <h2
              id="homepage-stories-section-title"
              className="m-0 text-[26px] sm:text-[32px] font-semibold tracking-[-0.02em] text-[#111111] leading-[1.12]"
            >
              Trending Now
            </h2>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <a
              href="/product-category/high-custom"
              data-editorial-view-all="hot-stories"
              className="mr-1.5 inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#111111] no-underline hover:text-[#525252] transition-colors whitespace-nowrap"
            >
              <span>View All</span>
              <span aria-hidden="true">→</span>
            </a>
            <button
              type="button"
              aria-label="Previous stories"
              disabled={!canPrev}
              onClick={() => scrollTrack(-1)}
              className="hidden sm:grid place-items-center h-9 w-9 rounded-full border border-[#dddddd] bg-white text-[#111111] hover:border-[#111111] disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={2} />
            </button>
            <button
              type="button"
              aria-label="Next stories"
              disabled={!canNext}
              onClick={() => scrollTrack(1)}
              className="hidden sm:grid place-items-center h-9 w-9 rounded-full border border-[#dddddd] bg-white text-[#111111] hover:border-[#111111] disabled:opacity-35 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
        </div>

        <div
          ref={trackRef}
          onScroll={syncArrows}
          aria-label="Trending custom jewelry stories"
          data-testid="hot-stories-track"
          className="flex gap-3.5 overflow-x-auto no-scrollbar snap-x snap-mandatory overscroll-x-contain"
        >
          {videos.map((video, index) => {
            const isSeen = seenIds.has(video.id)
            return (
              <button
                key={video.id}
                type="button"
                aria-label={`Watch ${video.name}`}
                data-testid="hot-story-card"
                data-track-id="case_item"
                data-video-id={video.id}
                onClick={() => openStory(index)}
                className="group relative isolate shrink-0 snap-start w-[44vw] min-w-[152px] max-w-[196px] sm:w-[190px] lg:w-[204px] aspect-[2/3] overflow-hidden rounded-[17px] border-0 p-0 bg-[#161616] text-left text-white cursor-pointer"
              >
                <img
                  src={video.posterUrl}
                  alt=""
                  draggable={false}
                  loading={index < 6 ? 'eager' : 'lazy'}
                  decoding="async"
                  className="absolute inset-0 h-full w-full object-cover object-center transition-transform duration-500 ease-out group-hover:scale-105"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-[1] bg-gradient-to-t from-black/75 via-transparent to-black/25"
                />
                <span className="absolute inset-x-3 bottom-3.5 z-[2] flex items-center gap-2 text-[14px] font-bold leading-tight tracking-[-0.02em]">
                  <span
                    aria-hidden="true"
                    className={`grid shrink-0 rounded-full p-[2px] ${
                      isSeen
                        ? 'bg-white/45'
                        : 'bg-[linear-gradient(38deg,#ffcb44_5%,#ff5c36_30%,#fc1976_61%,#9736db_90%)]'
                    }`}
                  >
                    <span className="grid h-[26px] w-[26px] place-items-center rounded-full border-[1.4px] border-white bg-[#151515]">
                      <Play className="h-3 w-3 fill-white text-white translate-x-[0.5px]" />
                    </span>
                  </span>
                  <span className="min-w-0 line-clamp-2">{video.shortTitle}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {activeIndex !== null ? (
        <StoryPlayerModal
          videos={videos}
          activeIndex={activeIndex}
          onSelect={openStory}
          onClose={() => setActiveIndex(null)}
        />
      ) : null}
    </section>
  )
}
