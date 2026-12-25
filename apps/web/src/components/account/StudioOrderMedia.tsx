'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ChevronLeft,
  ChevronRight,
  Expand,
  ExternalLink,
  Play,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { StudioMedia, StudioOrderDetail } from '@d4u/contracts/studio-order'

const labels = {
  sketch: '2D Design',
  cad: '3D Design',
  wax: 'Wax Mold',
  casting: 'Silver Mold & Casting',
  polish: 'Polishing',
  finished: 'Finished piece',
  additional: 'More photos and videos',
}

type ZoomLevel = 1 | 2 | 3

const ZOOM_STEPS: readonly ZoomLevel[] = [1, 2, 3]

function stepZoom(current: ZoomLevel, direction: 1 | -1): ZoomLevel {
  const idx = ZOOM_STEPS.indexOf(current)
  const nextIdx = Math.min(ZOOM_STEPS.length - 1, Math.max(0, idx + direction))
  return ZOOM_STEPS[nextIdx] ?? 1
}

interface LightboxDialogContentProps {
  items: readonly StudioMedia[]
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  getItemLabel: (index: number) => string
  open: boolean
}

function StudioMediaLightboxContent({
  items,
  activeIndex,
  onActiveIndexChange,
  getItemLabel,
  open,
}: LightboxDialogContentProps) {
  const safeIndex = Math.min(Math.max(0, activeIndex), Math.max(0, items.length - 1))
  const currentItem = items[safeIndex]
  const currentLabel = getItemLabel(safeIndex)
  const hasMultiple = items.length > 1

  const [zoom, setZoom] = useState<ZoomLevel>(1)
  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const pendingFocusRatioRef = useRef<{ x: number; y: number } | null>(null)
  const lastImageToggleAtRef = useRef<number>(0)
  const dragStateRef = useRef<{
    active: boolean
    moved: boolean
    pointerId: number
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
  }>({
    active: false,
    moved: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  })

  // Reset zoom whenever lightbox closes or active item changes
  useEffect(() => {
    setZoom(1)
    setBaseSize(null)
    setDragging(false)
    pendingFocusRatioRef.current = null
    dragStateRef.current.active = false
    dragStateRef.current.moved = false
  }, [open, safeIndex, currentItem?.url])

  // Keep viewport scroll centered around clicked point (or image center) after zooming in
  useEffect(() => {
    if (!open || zoom === 1) return
    const rafId = window.requestAnimationFrame(() => {
      const vp = viewportRef.current
      if (!vp) return
      const ratio = pendingFocusRatioRef.current ?? { x: 0.5, y: 0.5 }
      pendingFocusRatioRef.current = null
      const targetLeft = Math.max(0, vp.scrollWidth * ratio.x - vp.clientWidth / 2)
      const targetTop = Math.max(0, vp.scrollHeight * ratio.y - vp.clientHeight / 2)
      vp.scrollTo({ left: targetLeft, top: targetTop, behavior: 'auto' })
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [open, zoom, baseSize])

  const captureBaseSize = useCallback(() => {
    if (zoom !== 1) return
    const imgEl = imgRef.current
    if (!imgEl) return
    const rect = imgEl.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      setBaseSize({ width: rect.width, height: rect.height })
    }
  }, [zoom])

  const applyZoom = useCallback(
    (nextZoom: ZoomLevel, focusRatio?: { x: number; y: number }) => {
      if (nextZoom > 1) {
        captureBaseSize()
        pendingFocusRatioRef.current = focusRatio ?? { x: 0.5, y: 0.5 }
      } else {
        pendingFocusRatioRef.current = null
      }
      setZoom(nextZoom)
    },
    [captureBaseSize]
  )

  const handleToggleZoom = useCallback(() => {
    applyZoom(zoom === 1 ? 2 : 1)
  }, [applyZoom, zoom])

  const handleZoomIn = useCallback(() => {
    applyZoom(stepZoom(zoom, 1))
  }, [applyZoom, zoom])

  const handleZoomOut = useCallback(() => {
    applyZoom(stepZoom(zoom, -1))
  }, [applyZoom, zoom])

  const goPrev = useCallback(() => {
    if (!hasMultiple) return
    onActiveIndexChange((safeIndex - 1 + items.length) % items.length)
  }, [hasMultiple, items.length, onActiveIndexChange, safeIndex])

  const goNext = useCallback(() => {
    if (!hasMultiple) return
    onActiveIndexChange((safeIndex + 1) % items.length)
  }, [hasMultiple, items.length, onActiveIndexChange, safeIndex])

  // Keyboard shortcuts while lightbox is open
  useEffect(() => {
    if (!open || !currentItem) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft' && hasMultiple) {
        event.preventDefault()
        goPrev()
      } else if (event.key === 'ArrowRight' && hasMultiple) {
        event.preventDefault()
        goNext()
      } else if (currentItem.type === 'image') {
        if (event.key === '+' || event.key === '=') {
          event.preventDefault()
          handleZoomIn()
        } else if (event.key === '-' || event.key === '_') {
          event.preventDefault()
          handleZoomOut()
        } else if (event.key === '0') {
          event.preventDefault()
          applyZoom(1)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, currentItem, hasMultiple, goPrev, goNext, handleZoomIn, handleZoomOut, applyZoom])

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (zoom === 1 || event.pointerType !== 'mouse' || event.button !== 0) return
      const vp = viewportRef.current
      if (!vp) return
      dragStateRef.current = {
        active: true,
        moved: false,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: vp.scrollLeft,
        scrollTop: vp.scrollTop,
      }
      setDragging(true)
      try {
        vp.setPointerCapture(event.pointerId)
      } catch {
        // Ignore if pointer capture is unavailable in headless/synthetic environments
      }
    },
    [zoom]
  )

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragStateRef.current
    if (!state.active) return
    const vp = viewportRef.current
    if (!vp) return
    const dx = event.clientX - state.startX
    const dy = event.clientY - state.startY
    if (!state.moved && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
      state.moved = true
    }
    if (state.moved) {
      vp.scrollLeft = state.scrollLeft - dx
      vp.scrollTop = state.scrollTop - dy
    }
  }, [])

  const finishDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragStateRef.current
    if (!state.active) return
    state.active = false
    setDragging(false)
    const vp = viewportRef.current
    if (vp && state.pointerId >= 0) {
      try {
        if (vp.hasPointerCapture(event.pointerId)) {
          vp.releasePointerCapture(event.pointerId)
        }
      } catch {
        // Ignore
      }
    }
  }, [])

  const handleImageClick = useCallback(
    (event: ReactMouseEvent<HTMLImageElement>) => {
      if (dragStateRef.current.moved) {
        dragStateRef.current.moved = false
        return
      }
      const now = Date.now()
      if (now - lastImageToggleAtRef.current < 350) return
      lastImageToggleAtRef.current = now

      if (zoom === 1) {
        const rect = event.currentTarget.getBoundingClientRect()
        const ratio =
          rect.width > 0 && rect.height > 0
            ? {
                x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
                y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
              }
            : { x: 0.5, y: 0.5 }
        applyZoom(2, ratio)
      } else {
        applyZoom(1)
      }
    },
    [applyZoom, zoom]
  )

  if (!currentItem) return null

  const zoomedImgStyle =
    zoom > 1
      ? baseSize && baseSize.width > 0 && baseSize.height > 0
        ? {
            width: `${Math.round(baseSize.width * zoom)}px`,
            height: `${Math.round(baseSize.height * zoom)}px`,
            maxWidth: 'none',
            maxHeight: 'none',
          }
        : {
            width: `${zoom * 100}%`,
            height: 'auto',
            maxWidth: 'none',
            maxHeight: 'none',
          }
      : undefined

  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[300] bg-[#0B0B0B]" />
      <Dialog.Content
        aria-describedby={undefined}
        data-testid="studio-media-lightbox"
        data-zoom={String(zoom)}
        className="fixed inset-0 z-[301] flex flex-col bg-[#0B0B0B] text-white outline-none"
      >
        {/* Top solid toolbar */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/15 bg-[#0B0B0B] px-3 py-2.5 sm:px-5 sm:py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Dialog.Title className="truncate text-sm font-medium text-white">
              {currentLabel}
            </Dialog.Title>
            {hasMultiple ? (
              <span
                data-testid="studio-lightbox-counter"
                className="shrink-0 text-xs text-white/65 tabular-nums"
              >
                {safeIndex + 1} / {items.length}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {currentItem.type === 'image' ? (
              <>
                <div
                  role="group"
                  aria-label="Zoom controls"
                  className="inline-flex items-center rounded-full border border-white/20 bg-[#1A1A1A] p-0.5"
                >
                  <button
                    type="button"
                    aria-label="Zoom out"
                    data-testid="studio-lightbox-zoom-out"
                    disabled={zoom <= 1}
                    onClick={handleZoomOut}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
                  >
                    <ZoomOut size={15} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={zoom === 1 ? 'Zoom to 200%' : 'Reset zoom to 100%'}
                    data-testid="studio-lightbox-zoom-toggle"
                    onClick={handleToggleZoom}
                    className="min-w-[52px] rounded-full px-2 py-1 text-center text-xs font-semibold text-white tabular-nums transition-colors hover:bg-white/15 cursor-pointer"
                  >
                    {zoom * 100}%
                  </button>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    data-testid="studio-lightbox-zoom-in"
                    disabled={zoom >= 3}
                    onClick={handleZoomIn}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35 cursor-pointer"
                  >
                    <ZoomIn size={15} aria-hidden />
                  </button>
                </div>

                <a
                  href={currentItem.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  data-testid="studio-lightbox-original-link"
                  aria-label="Open original image in new tab"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/25 bg-[#1A1A1A] px-3 text-xs font-medium text-white no-underline transition-colors hover:bg-white hover:text-[#0B0B0B]"
                >
                  <ExternalLink size={13} aria-hidden />
                  <span className="hidden sm:inline">Original</span>
                </a>
              </>
            ) : null}

            <Dialog.Close
              aria-label="Close preview"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 cursor-pointer"
            >
              <X size={18} aria-hidden />
            </Dialog.Close>
          </div>
        </div>

        {/* Main viewport stage */}
        {currentItem.type === 'video' ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-3 sm:p-6">
            <video
              key={currentItem.url}
              className="max-h-full max-w-full object-contain"
              src={currentItem.url}
              controls
              playsInline
              preload="none"
            />
          </div>
        ) : (
          <div
            ref={viewportRef}
            data-testid="studio-lightbox-stage"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            className={
              zoom > 1
                ? `min-h-0 flex-1 overflow-auto overscroll-contain select-none ${
                    dragging ? 'cursor-grabbing' : 'cursor-grab'
                  }`
                : 'flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 sm:p-6'
            }
          >
            {zoom > 1 ? (
              <div className="flex min-h-full min-w-full p-4 sm:p-8">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  ref={imgRef}
                  src={currentItem.url}
                  alt={currentLabel}
                  decoding="async"
                  draggable={false}
                  referrerPolicy="no-referrer"
                  onClick={handleImageClick}
                  style={zoomedImgStyle}
                  className="m-auto block shrink-0 bg-white object-contain"
                />
              </div>
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                ref={imgRef}
                src={currentItem.url}
                alt={currentLabel}
                decoding="async"
                draggable={false}
                referrerPolicy="no-referrer"
                onClick={handleImageClick}
                className="max-h-full max-w-full cursor-zoom-in bg-white object-contain"
              />
            )}
          </div>
        )}

        {/* Bottom navigation bar when gallery has multiple items */}
        {hasMultiple ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/15 bg-[#0B0B0B] px-4 py-2.5 sm:px-6 sm:py-3">
            <button
              type="button"
              onClick={goPrev}
              data-testid="studio-lightbox-prev"
              aria-label="Previous item"
              className="inline-flex items-center gap-1 rounded-full border border-white/25 bg-[#1A1A1A] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white hover:text-[#0B0B0B] cursor-pointer"
            >
              <ChevronLeft size={14} aria-hidden />
              <span>Previous</span>
            </button>

            <span className="text-xs font-medium text-white/75 tabular-nums">
              {safeIndex + 1} / {items.length}
            </span>

            <button
              type="button"
              onClick={goNext}
              data-testid="studio-lightbox-next"
              aria-label="Next item"
              className="inline-flex items-center gap-1 rounded-full border border-white/25 bg-[#1A1A1A] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white hover:text-[#0B0B0B] cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>
        ) : null}
      </Dialog.Content>
    </Dialog.Portal>
  )
}

// Single media trigger + upgraded fullscreen zoomable lightbox.
// Both account and read-only preview load the approved full-resolution media URL directly.
export function StudioMediaPreview({
  item,
  label,
  triggerClassName,
  videoLabel = 'Video',
}: {
  item: StudioMedia
  label: string
  triggerClassName?: string
  videoLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const items = [item]

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        type="button"
        aria-label={'Open ' + label}
        className={
          triggerClassName ??
          'group relative block h-24 w-24 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#F5F4F1] text-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] sm:h-28 sm:w-28'
        }
      >
        {item.type === 'video' ? (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#0B0B0B] text-xs font-medium text-white">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white">
              <Play size={18} aria-hidden />
            </span>
            <span>{videoLabel}</span>
          </span>
        ) : (
          <>
            <span className="absolute inset-0 flex items-center justify-center p-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                decoding="async"
                src={item.url}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                className="h-full w-full max-h-full max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
              />
            </span>
            <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-full bg-[#0B0B0B] p-1 text-white">
              <Expand size={11} aria-hidden />
            </span>
          </>
        )}
      </Dialog.Trigger>
      <StudioMediaLightboxContent
        items={items}
        activeIndex={0}
        onActiveIndexChange={() => {}}
        getItemLabel={() => label}
        open={open}
      />
    </Dialog.Root>
  )
}

export interface StudioStageGalleryProps {
  media: readonly StudioMedia[]
  label: string
  videoLabel?: string
  stageClassName?: string
}

/**
 * High-clarity stage media gallery:
 * - Full-width hero preview stage with `object-contain` (never crops edge annotations)
 * - Direct high-resolution `media_url` rendering
 * - Crisp controls bar (index counter, Prev/Next, Zoom, Open Original)
 * - Horizontal thumbnail selector strip when multiple items exist (supports up to 15+ items without page overflow)
 * - Fullscreen solid-black zoomable lightbox (100% / 200% / 300%, drag/scroll pan, multi-item nav, Open Original)
 */
export function StudioStageGallery({
  media,
  label,
  videoLabel = 'Play video',
  stageClassName,
}: StudioStageGalleryProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([])

  const safeIndex = Math.min(Math.max(0, activeIndex), Math.max(0, media.length - 1))
  const activeItem = media[safeIndex]
  const hasMultiple = media.length > 1

  const selectIndex = useCallback(
    (nextIndex: number) => {
      if (media.length === 0) return
      const bounded = ((nextIndex % media.length) + media.length) % media.length
      setActiveIndex(bounded)
      const thumbEl = thumbRefs.current[bounded]
      if (thumbEl && typeof thumbEl.scrollIntoView === 'function') {
        thumbEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
      }
    },
    [media.length]
  )

  if (!activeItem) return null

  const getItemLabel = (idx: number) => `${label} · ${idx + 1}`
  const activeItemLabel = getItemLabel(safeIndex)

  return (
    <Dialog.Root open={lightboxOpen} onOpenChange={setLightboxOpen}>
      <div
        data-testid="studio-stage-gallery"
        className="mx-auto w-full max-w-[480px] space-y-2.5"
      >
        {/* Large focused main stage (unified portrait proportion across mobile & desktop) */}
        <Dialog.Trigger
          type="button"
          data-testid="studio-stage-hero-trigger"
          aria-label={'Open ' + activeItemLabel}
          className={
            'group relative block w-full overflow-hidden rounded-xl border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:border-[#0B0B0B]/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] ' +
            (activeItem.type === 'video' ? 'cursor-pointer ' : 'cursor-zoom-in ') +
            (stageClassName ?? 'aspect-[4/5] min-h-[340px] sm:min-h-[560px]')
          }
        >
          {activeItem.type === 'video' ? (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#0B0B0B] text-sm font-medium text-white">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-[#0B0B0B] transition-transform duration-200 group-hover:scale-105">
                <Play size={22} className="ml-0.5" aria-hidden />
              </span>
              <span>{videoLabel}</span>
            </span>
          ) : (
            <span className="absolute inset-0 flex items-center justify-center p-1.5 sm:p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={activeItem.url}
                src={activeItem.url}
                alt={activeItemLabel}
                loading={safeIndex === 0 ? 'eager' : 'lazy'}
                decoding="async"
                referrerPolicy="no-referrer"
                data-testid="studio-stage-hero-image"
                className="h-full w-full max-h-full max-w-full object-contain"
              />
            </span>
          )}
        </Dialog.Trigger>

        {/* Minimalist gallery bar: counter + prev/next + Zoom + Original */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1 sm:gap-1.5">
            {hasMultiple ? (
              <>
                <button
                  type="button"
                  onClick={() => selectIndex(safeIndex - 1)}
                  data-testid="studio-stage-prev"
                  aria-label="Previous preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:border-[#0B0B0B] hover:bg-[#F7F6F3] cursor-pointer"
                >
                  <ChevronLeft size={15} aria-hidden />
                </button>
                <span
                  data-testid="studio-stage-counter"
                  className="min-w-[36px] text-center text-xs font-medium text-[#595959] tabular-nums sm:min-w-[44px]"
                >
                  {safeIndex + 1} / {media.length}
                </span>
                <button
                  type="button"
                  onClick={() => selectIndex(safeIndex + 1)}
                  data-testid="studio-stage-next"
                  aria-label="Next preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:border-[#0B0B0B] hover:bg-[#F7F6F3] cursor-pointer"
                >
                  <ChevronRight size={15} aria-hidden />
                </button>
              </>
            ) : (
              <span className="text-xs text-[#696969]">
                {activeItem.type === 'video' ? videoLabel : '1 / 1'}
              </span>
            )}
          </div>

          {activeItem.type === 'image' ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                data-testid="studio-stage-zoom-btn"
                aria-label={'Zoom ' + activeItemLabel}
                className="inline-flex h-8 items-center gap-1 rounded-full bg-[#0B0B0B] px-2.5 text-xs font-medium text-white transition-colors hover:bg-[#262626] cursor-pointer sm:gap-1.5 sm:px-3"
              >
                <Expand size={12} aria-hidden />
                <span>Zoom</span>
              </button>
              <a
                href={activeItem.url}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                data-testid="studio-stage-original-link"
                aria-label={'Open original ' + activeItemLabel}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-[#E5E2DC] bg-white px-2.5 text-xs font-medium text-[#0B0B0B] no-underline transition-colors hover:border-[#0B0B0B] hover:bg-[#F7F6F3] sm:px-3"
              >
                <ExternalLink size={12} aria-hidden />
                <span>Original</span>
              </a>
            </div>
          ) : null}
        </div>

        {/* Crisp horizontal thumbnail strip (shown only when 2+ items; hidden native scrollbar) */}
        {hasMultiple ? (
          <div
            role="group"
            aria-label={label + ' thumbnails'}
            data-testid="studio-stage-thumbs"
            className="flex gap-2 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
          >
            {media.map((item, idx) => {
              const isSelected = idx === safeIndex
              return (
                <button
                  key={`${item.url}-${idx}`}
                  ref={(el) => {
                    thumbRefs.current[idx] = el
                  }}
                  type="button"
                  aria-label={`View ${label} · ${idx + 1}`}
                  aria-pressed={isSelected}
                  data-testid={`studio-stage-thumb-${idx}`}
                  onClick={() => selectIndex(idx)}
                  className={
                    'relative block h-[76px] w-[66px] shrink-0 overflow-hidden rounded-lg bg-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] cursor-pointer sm:h-[96px] sm:w-[84px] ' +
                    (isSelected
                      ? 'border-2 border-[#0B0B0B]'
                      : 'border border-[#E5E2DC] opacity-75 hover:border-[#0B0B0B]/50 hover:opacity-100')
                  }
                >
                  {item.type === 'video' ? (
                    <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[#0B0B0B] text-[10px] font-medium text-white">
                      <Play size={14} aria-hidden />
                      <span>Video</span>
                    </span>
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center p-1">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={item.url}
                        alt=""
                        loading="eager"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-full w-full max-h-full max-w-full object-contain"
                      />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      <StudioMediaLightboxContent
        items={media}
        activeIndex={safeIndex}
        onActiveIndexChange={selectIndex}
        getItemLabel={getItemLabel}
        open={lightboxOpen}
      />
    </Dialog.Root>
  )
}

export function StudioGalleries({ galleries }: Pick<StudioOrderDetail, 'galleries'>) {
  if (!galleries.length) return null
  return (
    <section className="space-y-5 rounded-2xl border border-[#E5E5E5] p-5 sm:p-6">
      <h2 className="text-lg font-semibold">Studio photos &amp; videos</h2>
      {galleries.map(({ kind, media }) => (
        <div key={kind}>
          <h3 className="mb-2 text-sm font-medium">{labels[kind]}</h3>
          <StudioStageGallery media={media} label={labels[kind]} />
        </div>
      ))}
    </section>
  )
}
