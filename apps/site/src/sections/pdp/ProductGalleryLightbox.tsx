import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Play, X, ZoomIn, ZoomOut } from 'lucide-react'
import type { ProductMediaItem } from '../../kit/pdp-shared'
import { PLACEHOLDER_JEWELRY_IMAGE } from '../../kit/site-assets'

export interface ProductGalleryLightboxProps {
  open: boolean
  onClose: () => void
  slides: readonly ProductMediaItem[]
  activeIndex: number
  onIndexChange: (nextIndex: number) => void
  productTitle: string
}

/**
 * Fullscreen solid-surface (#0B0B0B) photo & video cinema lightbox.
 * Strictly zero `backdrop-blur`.
 */
export function ProductGalleryLightbox({
  open,
  onClose,
  slides,
  activeIndex,
  onIndexChange,
  productTitle,
}: ProductGalleryLightboxProps) {
  const [zoomed, setZoomed] = useState(false)

  useEffect(() => {
    setZoomed(false)
  }, [activeIndex, open])

  useEffect(() => {
    if (!open) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowRight' && slides.length > 1) {
        event.preventDefault()
        onIndexChange((activeIndex + 1) % slides.length)
      } else if (event.key === 'ArrowLeft' && slides.length > 1) {
        event.preventDefault()
        onIndexChange((activeIndex - 1 + slides.length) % slides.length)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
    }
  }, [open, activeIndex, slides.length, onClose, onIndexChange])

  if (!open || slides.length === 0) return null

  const safeIndex = Math.max(0, Math.min(activeIndex, slides.length - 1))
  const current = slides[safeIndex] ?? slides[0]!

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${productTitle} gallery`}
      data-testid="pdp-gallery-lightbox"
      className="fixed inset-0 z-[70] flex flex-col bg-[#0B0B0B] text-white"
    >
      {/* Top Bar */}
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 px-4 sm:px-6 h-14 bg-[#0B0B0B]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[12.5px] font-semibold tracking-[0.04em] text-white/80 tabular-nums shrink-0">
            {safeIndex + 1} / {slides.length}
          </span>
          <span className="truncate text-[13.5px] font-medium text-white/90">{productTitle}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {current.type === 'image' ? (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              aria-label={zoomed ? 'Reset zoom' : 'Zoom in'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-[#161616] text-white hover:bg-[#242424] cursor-pointer"
            >
              {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close gallery"
            data-testid="pdp-lightbox-close"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-[#161616] text-white hover:bg-[#242424] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Stage */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center p-4 sm:p-8 overflow-auto">
        {current.type === 'video' ? (
          <video
            key={current.url}
            src={current.url}
            poster={current.posterUrl ?? undefined}
            controls
            autoPlay
            playsInline
            data-track-id="product_video"
            className="max-h-full max-w-full rounded-xl bg-black object-contain"
          />
        ) : (
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            aria-label={zoomed ? 'Zoom out image' : 'Zoom in image'}
            className={`border-0 bg-transparent p-0 flex items-center justify-center ${
              zoomed ? 'cursor-zoom-out' : 'cursor-zoom-in'
            }`}
          >
            <img
              src={current.url || PLACEHOLDER_JEWELRY_IMAGE}
              alt={current.alt || productTitle}
              className={`block object-contain transition-transform duration-200 select-none ${
                zoomed
                  ? 'max-h-none w-auto max-w-[160vw] scale-125'
                  : 'max-h-[calc(100dvh-160px)] max-w-full rounded-xl'
              }`}
            />
          </button>
        )}

        {slides.length > 1 ? (
          <>
            <button
              type="button"
              onClick={() => onIndexChange((safeIndex - 1 + slides.length) % slides.length)}
              aria-label="Previous media"
              className="absolute left-3 sm:left-6 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-[#141414] text-white hover:bg-[#262626] cursor-pointer"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => onIndexChange((safeIndex + 1) % slides.length)}
              aria-label="Next media"
              className="absolute right-3 sm:right-6 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-[#141414] text-white hover:bg-[#262626] cursor-pointer"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        ) : null}
      </div>

      {/* Bottom Thumbnail Strip */}
      {slides.length > 1 ? (
        <div className="shrink-0 border-t border-white/10 bg-[#0B0B0B] px-4 py-3">
          <div className="mx-auto flex max-w-3xl items-center justify-center gap-2 overflow-x-auto no-scrollbar">
            {slides.map((slide, idx) => {
              const selected = idx === safeIndex
              const thumb = slide.type === 'video' ? slide.posterUrl : slide.url
              return (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => onIndexChange(idx)}
                  aria-label={`Select slide ${idx + 1}`}
                  aria-pressed={selected}
                  className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border-2 p-0 bg-[#161616] cursor-pointer ${
                    selected ? 'border-white opacity-100' : 'border-transparent opacity-55 hover:opacity-90'
                  }`}
                >
                  <img
                    src={thumb || PLACEHOLDER_JEWELRY_IMAGE}
                    alt=""
                    className="h-full w-full object-cover block"
                  />
                  {slide.type === 'video' ? (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35">
                      <Play className="h-3.5 w-3.5 fill-white text-white" />
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
