'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Minus,
  Play,
  Plus,
  X,
} from 'lucide-react'
import { ObsidianPlaceholder } from '@/components/storefront/ObsidianPlaceholder'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import {
  PLACEHOLDER_JEWELRY_IMAGE,
  toSafeImageUrl,
  toSafeVideoUrl,
} from '@/lib/media-url'
import {
  clampPanOffset,
  clampZoomScale,
  computeFitDimensions,
  computeFocalZoomTransform,
  DEFAULT_CLICK_ZOOM,
  detectSwipeAxis,
  MAX_ZOOM,
  MIN_ZOOM,
  resolveSwipeDirection,
  stepSlideIndex,
  ZOOM_STEP,
  type SwipeAxis,
  type ZoomTransform,
} from '@/lib/pdp-zoom-math'
import type { ProductMediaItem } from '@/lib/catalog-api'

export interface ProductGalleryLightboxProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  slides: ProductMediaItem[]
  activeIndex: number
  onIndexChange: (index: number) => void
  productTitle: string
}

const ZERO_TRANSFORM: ZoomTransform = { scale: MIN_ZOOM, x: 0, y: 0 }
const CLICK_MOVE_THRESHOLD_PX = 6
const DOUBLE_TAP_WINDOW_MS = 320
const DOUBLE_TAP_DISTANCE_PX = 36

interface LightboxTouchSwipeSession {
  touchId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  startTime: number
  axis: SwipeAxis
  containerWidth: number
  aborted: boolean
}

interface PointerPoint {
  x: number
  y: number
}

interface PinchState {
  startDistance: number
  startMidX: number
  startMidY: number
  startTransform: ZoomTransform
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function LightboxVideoStage({
  src,
  posterUrl,
  alt,
}: {
  src: string
  posterUrl: string | null
  alt: string
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    const videoEl = videoRef.current
    return () => {
      if (!videoEl) return
      try {
        videoEl.pause()
        videoEl.removeAttribute('src')
        videoEl.load()
      } catch {
        // Ignore teardown errors during rapid unmount
      }
    }
  }, [src])

  return (
    <div className="flex h-full w-full items-center justify-center px-4 py-20 sm:px-20">
      <video
        preload="none"
        ref={videoRef}
        key={src}
        src={src}
        poster={posterUrl ?? undefined}
        aria-label={alt}
        controls
        playsInline
        autoPlay
        muted
        loop
        className="max-h-[calc(100dvh-176px)] max-w-[calc(100vw-32px)] sm:max-w-[calc(100vw-160px)] rounded-[12px] bg-black object-contain shadow-2xl"
      />
    </div>
  )
}

export function ProductGalleryLightbox({
  open,
  onOpenChange,
  slides,
  activeIndex,
  onIndexChange,
  productTitle,
}: ProductGalleryLightboxProps) {
  const safeIndex =
    slides.length > 0 ? Math.max(0, Math.min(activeIndex, slides.length - 1)) : 0
  const activeSlide = slides[safeIndex] ?? null
  const isImageSlide = activeSlide?.type === 'image'

  const [transform, setTransform] = useState<ZoomTransform>(ZERO_TRANSFORM)
  const [animateTransform, setAnimateTransform] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [isPinching, setIsPinching] = useState(false)
  const [imageFailedUrl, setImageFailedUrl] = useState<string | null>(null)

  // State-backed ref ensures non-passive wheel listener attaches after Radix Portal mounts
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const videoWrapperRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const filmstripThumbRefs = useRef<Array<HTMLButtonElement | null>>([])

  const transformRef = useRef<ZoomTransform>(ZERO_TRANSFORM)
  const rafRef = useRef<number | null>(null)
  const wheelTimerRef = useRef<number | null>(null)

  const activePointersRef = useRef<Map<number, PointerPoint>>(new Map())
  const dragPointerIdRef = useRef<number | null>(null)
  const dragStartPosRef = useRef<PointerPoint>({ x: 0, y: 0 })
  const dragStartTimeRef = useRef(0)
  const dragStartTransformRef = useRef<ZoomTransform>(ZERO_TRANSFORM)
  const pointerSwipeAxisRef = useRef<SwipeAxis>(null)
  const movedDistanceRef = useRef(0)
  const didDragRef = useRef(false)
  const pinchStateRef = useRef<PinchState | null>(null)
  const hadPinchRef = useRef(false)
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null)
  const touchSwipeRef = useRef<LightboxTouchSwipeSession | null>(null)
  const touchSwipeActiveRef = useRef(false)

  const applyLayerStyle = useCallback((next: ZoomTransform, swipeOffsetX = 0) => {
    const layer = layerRef.current
    if (!layer) return
    const tx = next.x + swipeOffsetX
    layer.style.transform = `translate3d(${tx}px, ${next.y}px, 0) scale(${next.scale})`
    layer.setAttribute('data-pdp-pan-x', next.x.toFixed(1))
    layer.setAttribute('data-pdp-pan-y', next.y.toFixed(1))
  }, [])

  const scheduleLayerStyle = useCallback(
    (next: ZoomTransform, swipeOffsetX = 0) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null
        applyLayerStyle(next, swipeOffsetX)
      })
    },
    [applyLayerStyle]
  )

  const cancelPendingFrame = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const commitTransform = useCallback(
    (next: ZoomTransform, animate: boolean) => {
      cancelPendingFrame()
      transformRef.current = next
      setAnimateTransform(animate && !prefersReducedMotion())
      setTransform(next)
      applyLayerStyle(next, 0)
    },
    [applyLayerStyle, cancelPendingFrame]
  )

  const getGeometry = useCallback(() => {
    if (!stageNode) return null
    const rect = stageNode.getBoundingClientRect()
    const containerWidth = rect.width
    const containerHeight = rect.height
    const imgEl = imgRef.current
    let contentWidth = imgEl?.offsetWidth ?? 0
    let contentHeight = imgEl?.offsetHeight ?? 0

    if (
      (contentWidth <= 0 || contentHeight <= 0) &&
      imgEl &&
      imgEl.naturalWidth > 0 &&
      imgEl.naturalHeight > 0
    ) {
      const fitted = computeFitDimensions(
        imgEl.naturalWidth,
        imgEl.naturalHeight,
        containerWidth,
        containerHeight
      )
      contentWidth = fitted.width
      contentHeight = fitted.height
    }

    if (contentWidth <= 0 || contentHeight <= 0) {
      contentWidth = containerWidth
      contentHeight = containerHeight
    }

    return {
      rect,
      containerWidth,
      containerHeight,
      contentWidth,
      contentHeight,
    }
  }, [stageNode])

  const resetZoom = useCallback(
    (animate = true) => {
      commitTransform(ZERO_TRANSFORM, animate)
    },
    [commitTransform]
  )

  const zoomToAtPoint = useCallback(
    (nextScale: number, focalX: number, focalY: number, animate: boolean) => {
      const geom = getGeometry()
      if (!geom) {
        const clamped = clampZoomScale(nextScale)
        commitTransform({ scale: clamped, x: 0, y: 0 }, animate)
        return
      }
      const cur = transformRef.current
      const next = computeFocalZoomTransform({
        currentScale: cur.scale,
        nextScale,
        currentX: cur.x,
        currentY: cur.y,
        focalX,
        focalY,
        containerWidth: geom.containerWidth,
        containerHeight: geom.containerHeight,
        contentWidth: geom.contentWidth,
        contentHeight: geom.contentHeight,
      })
      commitTransform(next, animate)
    },
    [commitTransform, getGeometry]
  )

  const zoomByStep = useCallback(
    (delta: number) => {
      if (!isImageSlide) return
      const geom = getGeometry()
      const cur = transformRef.current
      const targetScale = clampZoomScale(
        Math.round((cur.scale + delta) * 100) / 100
      )
      if (!geom) {
        commitTransform({ scale: targetScale, x: 0, y: 0 }, true)
        return
      }
      zoomToAtPoint(
        targetScale,
        geom.containerWidth / 2,
        geom.containerHeight / 2,
        true
      )
    },
    [commitTransform, getGeometry, isImageSlide, zoomToAtPoint]
  )

  const goToSlide = useCallback(
    (nextIdx: number) => {
      if (slides.length <= 1) return
      activePointersRef.current.clear()
      dragPointerIdRef.current = null
      pinchStateRef.current = null
      setIsDragging(false)
      setIsPinching(false)
      resetZoom(false)
      onIndexChange(nextIdx)
    },
    [onIndexChange, resetZoom, slides.length]
  )

  const stepSlide = useCallback(
    (delta: number) => {
      if (slides.length <= 1) return
      goToSlide(stepSlideIndex(safeIndex, delta, slides.length))
    },
    [goToSlide, safeIndex, slides.length]
  )

  const applySwipePreviewOffset = useCallback(
    (offsetX: number, containerWidth: number, animateSnapBack: boolean) => {
      const safeWidth = containerWidth > 0 ? containerWidth : 360
      const maxDrag = Math.max(48, safeWidth * 0.35)
      const clamped = Math.max(-maxDrag, Math.min(maxDrag, offsetX))

      if (isImageSlide) {
        if (animateSnapBack) {
          commitTransform(ZERO_TRANSFORM, true)
        } else {
          setAnimateTransform(false)
          scheduleLayerStyle(ZERO_TRANSFORM, clamped)
        }
        return
      }

      const videoWrap = videoWrapperRef.current
      if (!videoWrap) return
      if (animateSnapBack) {
        videoWrap.style.transition = prefersReducedMotion()
          ? 'none'
          : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
        videoWrap.style.transform = 'translate3d(0px, 0, 0)'
      } else {
        videoWrap.style.transition = 'none'
        videoWrap.style.transform = `translate3d(${clamped}px, 0, 0)`
      }
    },
    [commitTransform, isImageSlide, scheduleLayerStyle]
  )

  // Reset zoom and gesture refs whenever lightbox opens or active slide changes
  useEffect(() => {
    activePointersRef.current.clear()
    dragPointerIdRef.current = null
    pinchStateRef.current = null
    hadPinchRef.current = false
    didDragRef.current = false
    pointerSwipeAxisRef.current = null
    touchSwipeRef.current = null
    touchSwipeActiveRef.current = false
    setIsDragging(false)
    setIsPinching(false)
    commitTransform(ZERO_TRANSFORM, false)
    if (videoWrapperRef.current) {
      videoWrapperRef.current.style.transition = 'none'
      videoWrapperRef.current.style.transform = 'translate3d(0px, 0, 0)'
    }
    if (open) {
      const thumbEl = filmstripThumbRefs.current[safeIndex]
      if (thumbEl && typeof thumbEl.scrollIntoView === 'function') {
        try {
          thumbEl.scrollIntoView({
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            inline: 'nearest',
            block: 'nearest',
          })
        } catch {
          // Ignore unsupported scrollIntoView options
        }
      }
    }
  }, [open, safeIndex, commitTransform])

  // Clean up animation frames and timers on unmount
  useEffect(() => {
    return () => {
      cancelPendingFrame()
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current)
      }
    }
  }, [cancelPendingFrame])

  // Re-clamp pan offset cleanly if the viewport resizes while zoomed
  useEffect(() => {
    if (!open || !isImageSlide) return
    const handleResize = () => {
      const cur = transformRef.current
      if (cur.scale <= MIN_ZOOM) return
      const geom = getGeometry()
      if (!geom) return
      const clamped = clampPanOffset({
        x: cur.x,
        y: cur.y,
        scale: cur.scale,
        contentWidth: geom.contentWidth,
        contentHeight: geom.contentHeight,
        containerWidth: geom.containerWidth,
        containerHeight: geom.containerHeight,
      })
      commitTransform({ scale: cur.scale, x: clamped.x, y: clamped.y }, false)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [commitTransform, getGeometry, isImageSlide, open])

  // Non-passive wheel / trackpad zoom listener on stage (prevents background scroll)
  useEffect(() => {
    if (!open || !isImageSlide || !stageNode) return

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault()
      const geom = getGeometry()
      if (!geom) return

      const rawDeltaY =
        event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      const boundedDelta = Math.max(-220, Math.min(220, rawDeltaY))
      const sensitivity = event.ctrlKey ? 0.01 : 0.0026
      const factor = Math.exp(-boundedDelta * sensitivity)
      const cur = transformRef.current
      const nextScale = clampZoomScale(cur.scale * factor)

      const focalX = event.clientX - geom.rect.left
      const focalY = event.clientY - geom.rect.top

      const next = computeFocalZoomTransform({
        currentScale: cur.scale,
        nextScale,
        currentX: cur.x,
        currentY: cur.y,
        focalX,
        focalY,
        containerWidth: geom.containerWidth,
        containerHeight: geom.containerHeight,
        contentWidth: geom.contentWidth,
        contentHeight: geom.contentHeight,
      })

      setAnimateTransform(false)
      transformRef.current = next
      setTransform(next)
      applyLayerStyle(next, 0)

      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current)
      }
      wheelTimerRef.current = window.setTimeout(() => {
        wheelTimerRef.current = null
      }, 120)
    }

    stageNode.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      stageNode.removeEventListener('wheel', handleWheel)
    }
  }, [applyLayerStyle, getGeometry, isImageSlide, open, stageNode])

  // Keyboard shortcuts: Arrows switch slides, +/- zoom, 0 resets zoom (Escape handled by Radix)
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }

      if (event.key === 'ArrowLeft' && slides.length > 1) {
        event.preventDefault()
        stepSlide(-1)
      } else if (event.key === 'ArrowRight' && slides.length > 1) {
        event.preventDefault()
        stepSlide(1)
      } else if (isImageSlide && (event.key === '+' || event.key === '=')) {
        event.preventDefault()
        zoomByStep(ZOOM_STEP)
      } else if (isImageSlide && (event.key === '-' || event.key === '_')) {
        event.preventDefault()
        zoomByStep(-ZOOM_STEP)
      } else if (isImageSlide && event.key === '0') {
        event.preventDefault()
        resetZoom(true)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isImageSlide, open, resetZoom, slides.length, stepSlide, zoomByStep])

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (slides.length <= 1) return
    if (event.touches.length > 1) {
      if (touchSwipeRef.current) {
        touchSwipeRef.current.aborted = true
        applySwipePreviewOffset(0, touchSwipeRef.current.containerWidth, true)
      }
      touchSwipeRef.current = null
      touchSwipeActiveRef.current = false
      return
    }
    if (isImageSlide && transformRef.current.scale > MIN_ZOOM) {
      touchSwipeRef.current = null
      touchSwipeActiveRef.current = false
      return
    }
    const touch = event.touches[0]
    if (!touch) return
    const width =
      stageNode?.getBoundingClientRect().width ??
      event.currentTarget.getBoundingClientRect().width
    touchSwipeRef.current = {
      touchId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      startTime: Date.now(),
      axis: null,
      containerWidth: width > 0 ? width : 360,
      aborted: false,
    }
    touchSwipeActiveRef.current = true
  }

  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const session = touchSwipeRef.current
    if (!session) return
    if (
      event.touches.length > 1 ||
      (isImageSlide && transformRef.current.scale > MIN_ZOOM)
    ) {
      session.aborted = true
      applySwipePreviewOffset(0, session.containerWidth, false)
      touchSwipeRef.current = null
      touchSwipeActiveRef.current = false
      return
    }
    const touch =
      Array.from(event.touches).find((t) => t.identifier === session.touchId) ??
      event.touches[0]
    if (!touch) return

    const dx = touch.clientX - session.startX
    const dy = touch.clientY - session.startY
    session.lastX = touch.clientX
    session.lastY = touch.clientY

    if (session.axis === null) {
      const detected = detectSwipeAxis(dx, dy)
      if (detected !== null) {
        session.axis = detected
      }
    }

    if (session.axis === 'horizontal') {
      applySwipePreviewOffset(dx, session.containerWidth, false)
    }
  }

  const handleTouchFinish = (
    event: React.TouchEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    const session = touchSwipeRef.current
    touchSwipeRef.current = null
    touchSwipeActiveRef.current = false
    if (!session) return

    const touch =
      Array.from(event.changedTouches).find(
        (t) => t.identifier === session.touchId
      ) ?? event.changedTouches[0]
    const finalX = touch ? touch.clientX : session.lastX
    const finalY = touch ? touch.clientY : session.lastY
    const dx = finalX - session.startX
    const dy = finalY - session.startY
    const elapsedMs = Date.now() - session.startTime
    const resolvedAxis = session.axis ?? detectSwipeAxis(dx, dy)

    if (cancelled || session.aborted || resolvedAxis !== 'horizontal') {
      if (session.axis === 'horizontal') {
        applySwipePreviewOffset(0, session.containerWidth, true)
      }
      return
    }

    const direction = resolveSwipeDirection({
      dx,
      elapsedMs,
      containerWidth: session.containerWidth,
    })
    if (direction !== 0) {
      applySwipePreviewOffset(0, session.containerWidth, false)
      stepSlide(direction)
    } else {
      applySwipePreviewOffset(0, session.containerWidth, true)
    }
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return

    // On video slides, only track touch/pen swipe (without capturing mouse or blocking video controls)
    if (!isImageSlide) {
      if (
        slides.length <= 1 ||
        (event.pointerType !== 'touch' && event.pointerType !== 'pen')
      ) {
        return
      }
      activePointersRef.current.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      })
      if (activePointersRef.current.size === 1) {
        touchSwipeActiveRef.current = false
        dragPointerIdRef.current = event.pointerId
        dragStartPosRef.current = { x: event.clientX, y: event.clientY }
        dragStartTimeRef.current = Date.now()
        dragStartTransformRef.current = ZERO_TRANSFORM
        pointerSwipeAxisRef.current = null
        movedDistanceRef.current = 0
        didDragRef.current = false
      } else {
        dragPointerIdRef.current = null
      }
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)
    activePointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    })

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values())
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
      const geom = getGeometry()
      if (dist > 0 && geom) {
        pinchStateRef.current = {
          startDistance: dist,
          startMidX: (pts[0].x + pts[1].x) / 2 - geom.rect.left,
          startMidY: (pts[0].y + pts[1].y) / 2 - geom.rect.top,
          startTransform: { ...transformRef.current },
        }
        hadPinchRef.current = true
        dragPointerIdRef.current = null
        didDragRef.current = false
        setIsDragging(false)
        setIsPinching(true)
        setAnimateTransform(false)
      }
      return
    }

    if (activePointersRef.current.size === 1) {
      hadPinchRef.current = false
      touchSwipeActiveRef.current = false
      dragPointerIdRef.current = event.pointerId
      dragStartPosRef.current = { x: event.clientX, y: event.clientY }
      dragStartTimeRef.current = Date.now()
      dragStartTransformRef.current = { ...transformRef.current }
      pointerSwipeAxisRef.current = null
      movedDistanceRef.current = 0
      didDragRef.current = false
    }
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(event.pointerId)) return

    activePointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    })

    // Two-finger pinch zoom around midpoint (images only)
    if (isImageSlide && activePointersRef.current.size === 2 && pinchStateRef.current) {
      const geom = getGeometry()
      if (!geom) return
      const pts = Array.from(activePointersRef.current.values())
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
      if (dist <= 0) return

      const pinch = pinchStateRef.current
      const curMidX = (pts[0].x + pts[1].x) / 2 - geom.rect.left
      const curMidY = (pts[0].y + pts[1].y) / 2 - geom.rect.top
      const nextScale = clampZoomScale(
        pinch.startTransform.scale * (dist / pinch.startDistance)
      )

      const focalZoom = computeFocalZoomTransform({
        currentScale: pinch.startTransform.scale,
        nextScale,
        currentX: pinch.startTransform.x,
        currentY: pinch.startTransform.y,
        focalX: pinch.startMidX,
        focalY: pinch.startMidY,
        containerWidth: geom.containerWidth,
        containerHeight: geom.containerHeight,
        contentWidth: geom.contentWidth,
        contentHeight: geom.contentHeight,
      })

      const panShiftX = curMidX - pinch.startMidX
      const panShiftY = curMidY - pinch.startMidY
      const clamped = clampPanOffset({
        x: focalZoom.x + panShiftX,
        y: focalZoom.y + panShiftY,
        scale: focalZoom.scale,
        contentWidth: geom.contentWidth,
        contentHeight: geom.contentHeight,
        containerWidth: geom.containerWidth,
        containerHeight: geom.containerHeight,
      })

      const next: ZoomTransform = {
        scale: focalZoom.scale,
        x: clamped.x,
        y: clamped.y,
      }
      transformRef.current = next
      scheduleLayerStyle(next, 0)
      return
    }

    // Single-pointer drag-to-pan (when zoomed) or touch swipe preview (at 1x)
    if (dragPointerIdRef.current !== event.pointerId) return
    const dx = event.clientX - dragStartPosRef.current.x
    const dy = event.clientY - dragStartPosRef.current.y
    const dist = Math.hypot(dx, dy)
    if (dist > movedDistanceRef.current) {
      movedDistanceRef.current = dist
    }

    const start = dragStartTransformRef.current
    if (isImageSlide && start.scale > MIN_ZOOM) {
      if (movedDistanceRef.current > 4 && !didDragRef.current) {
        didDragRef.current = true
        setIsDragging(true)
        setAnimateTransform(false)
      }
      if (didDragRef.current) {
        const geom = getGeometry()
        if (!geom) return
        const clamped = clampPanOffset({
          x: start.x + dx,
          y: start.y + dy,
          scale: start.scale,
          contentWidth: geom.contentWidth,
          contentHeight: geom.contentHeight,
          containerWidth: geom.containerWidth,
          containerHeight: geom.containerHeight,
        })
        const next: ZoomTransform = {
          scale: start.scale,
          x: clamped.x,
          y: clamped.y,
        }
        transformRef.current = next
        scheduleLayerStyle(next, 0)
      }
    } else if (
      !touchSwipeActiveRef.current &&
      (event.pointerType === 'touch' || event.pointerType === 'pen') &&
      slides.length > 1
    ) {
      if (pointerSwipeAxisRef.current === null) {
        const detected = detectSwipeAxis(dx, dy)
        if (detected !== null) {
          pointerSwipeAxisRef.current = detected
        }
      }
      if (pointerSwipeAxisRef.current === 'horizontal') {
        const width =
          stageNode?.getBoundingClientRect().width ??
          event.currentTarget.getBoundingClientRect().width
        applySwipePreviewOffset(dx, width, false)
      }
    }
  }

  const handlePointerEnd = (
    event: React.PointerEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    if (!activePointersRef.current.has(event.pointerId)) return
    activePointersRef.current.delete(event.pointerId)

    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // Ignore release errors
    }

    // Finish pinch gesture cleanly
    if (pinchStateRef.current) {
      if (activePointersRef.current.size < 2) {
        pinchStateRef.current = null
        setIsPinching(false)
        commitTransform({ ...transformRef.current }, false)
      }
      return
    }

    if (dragPointerIdRef.current !== event.pointerId) return
    dragPointerIdRef.current = null

    if (hadPinchRef.current) {
      if (activePointersRef.current.size === 0) {
        hadPinchRef.current = false
      }
      return
    }

    const dx = event.clientX - dragStartPosRef.current.x
    const dy = event.clientY - dragStartPosRef.current.y
    const wasDrag = didDragRef.current
    const moved = movedDistanceRef.current
    const startScale = dragStartTransformRef.current.scale

    didDragRef.current = false
    setIsDragging(false)

    if (cancelled) {
      pointerSwipeAxisRef.current = null
      if (isImageSlide) {
        commitTransform({ ...transformRef.current }, false)
      } else {
        const width =
          stageNode?.getBoundingClientRect().width ??
          event.currentTarget.getBoundingClientRect().width
        applySwipePreviewOffset(0, width, true)
      }
      return
    }

    if (wasDrag) {
      commitTransform({ ...transformRef.current }, false)
      return
    }

    // Clean click / tap without drag (images only)
    if (moved <= CLICK_MOVE_THRESHOLD_PX) {
      if (!isImageSlide) return
      const geom = getGeometry()
      const focalX = geom ? event.clientX - geom.rect.left : 0
      const focalY = geom ? event.clientY - geom.rect.top : 0

      if (event.pointerType === 'touch') {
        const now = Date.now()
        const prev = lastTapRef.current
        if (
          prev &&
          now - prev.time <= DOUBLE_TAP_WINDOW_MS &&
          Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <=
            DOUBLE_TAP_DISTANCE_PX
        ) {
          lastTapRef.current = null
          if (transformRef.current.scale > MIN_ZOOM) {
            resetZoom(true)
          } else {
            zoomToAtPoint(DEFAULT_CLICK_ZOOM, focalX, focalY, true)
          }
        } else {
          lastTapRef.current = { time: now, x: event.clientX, y: event.clientY }
        }
      } else {
        // Desktop mouse / pen single-click toggle: 1x -> 2.5x anchored at clicked stone; >1x -> 1x
        if (transformRef.current.scale > MIN_ZOOM) {
          resetZoom(true)
        } else {
          zoomToAtPoint(DEFAULT_CLICK_ZOOM, focalX, focalY, true)
        }
      }
      return
    }

    // Touch / pen horizontal swipe at 1x switches gallery slides (when not already handled by TouchEvents)
    if (
      !touchSwipeActiveRef.current &&
      startScale <= MIN_ZOOM &&
      (event.pointerType === 'touch' || event.pointerType === 'pen') &&
      slides.length > 1
    ) {
      const width =
        stageNode?.getBoundingClientRect().width ??
        event.currentTarget.getBoundingClientRect().width
      const resolvedAxis = pointerSwipeAxisRef.current ?? detectSwipeAxis(dx, dy)
      pointerSwipeAxisRef.current = null
      if (resolvedAxis === 'horizontal') {
        const direction = resolveSwipeDirection({
          dx,
          elapsedMs: Date.now() - dragStartTimeRef.current,
          containerWidth: width,
        })
        if (direction !== 0) {
          applySwipePreviewOffset(0, width, false)
          stepSlide(direction)
        } else {
          applySwipePreviewOffset(0, width, true)
        }
      } else {
        applySwipePreviewOffset(0, width, true)
      }
    }
  }

  const isZoomed = isImageSlide && transform.scale > 1.05
  const scalePercent = Math.round(transform.scale * 100)
  const canZoomOut = isImageSlide && transform.scale > MIN_ZOOM
  const canZoomIn = isImageSlide && transform.scale < MAX_ZOOM

  const safeImageUrl =
    activeSlide?.type === 'image'
      ? imageFailedUrl === activeSlide.url
        ? PLACEHOLDER_JEWELRY_IMAGE
        : (toSafeImageUrl(activeSlide.url) ?? PLACEHOLDER_JEWELRY_IMAGE)
      : null

  const safeVideoUrl =
    activeSlide?.type === 'video' ? toSafeVideoUrl(activeSlide.url) : null
  const safeVideoPosterUrl =
    activeSlide?.type === 'video' ? toSafeImageUrl(activeSlide.posterUrl) : null

  const stageCursorClass = !isImageSlide
    ? 'cursor-default'
    : isDragging
      ? 'cursor-grabbing'
      : transform.scale > MIN_ZOOM
        ? 'cursor-grab'
        : 'cursor-zoom-in'

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-[#09090b]/96 backdrop-blur-md d4u-overlay-animate" />
        <Dialog.Content
          data-pdp-lightbox="true"
          data-pdp-zoom-scale={isImageSlide ? transform.scale.toFixed(2) : '1.00'}
          data-pdp-slide-index={safeIndex}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
          }}
          className="fixed inset-0 z-[70] flex h-dvh w-screen flex-col overflow-hidden bg-[#09090b]/96 text-white select-none focus:outline-none d4u-overlay-animate"
        >
          <Dialog.Title className="sr-only">
            {productTitle} — High-Resolution Jewelry Inspector
          </Dialog.Title>
          <Dialog.Description className="sr-only">
            Inspect fine jewelry details. Click or scroll to magnify, drag to pan,
            use Left and Right arrow keys to switch views, and press Escape to close.
          </Dialog.Description>

          {/* Top Floating Frosted-Glass HUD */}
          <div className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-8">
            <div className="pointer-events-auto flex min-w-0 items-center gap-2.5 sm:gap-3">
              {slides.length > 0 ? (
                <span className="shrink-0 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[12px] font-medium tracking-[0.06em] text-white/95 tabular-nums backdrop-blur-md">
                  {safeIndex + 1} / {slides.length}
                </span>
              ) : null}
              <p className="m-0 truncate max-w-[140px] sm:max-w-[360px] md:max-w-[520px] text-[13px] sm:text-[14px] font-medium tracking-[0.01em] text-white/85">
                {productTitle}
              </p>
            </div>

            <div className="pointer-events-auto flex shrink-0 items-center gap-2">
              {isImageSlide ? (
                <div
                  role="group"
                  aria-label="Zoom controls"
                  className="inline-flex items-center rounded-full border border-white/15 bg-white/10 p-1 shadow-lg backdrop-blur-md"
                >
                  <button
                    type="button"
                    data-pdp-zoom-out="true"
                    aria-label="Zoom out"
                    disabled={!canZoomOut}
                    onClick={() => zoomByStep(-ZOOM_STEP)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white/95 transition-colors hover:bg-white/15 disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    data-pdp-zoom-reset="true"
                    aria-label={
                      transform.scale > MIN_ZOOM
                        ? `Reset zoom from ${scalePercent}% to 100%`
                        : 'Current magnification 100%'
                    }
                    onClick={() => resetZoom(true)}
                    className="inline-flex h-8 min-w-[54px] items-center justify-center rounded-full px-2.5 text-[12px] font-medium tracking-[0.03em] text-white tabular-nums transition-colors hover:bg-white/15 cursor-pointer"
                  >
                    {scalePercent}%
                  </button>
                  <button
                    type="button"
                    data-pdp-zoom-in="true"
                    aria-label="Zoom in"
                    disabled={!canZoomIn}
                    onClick={() => zoomByStep(ZOOM_STEP)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white/95 transition-colors hover:bg-white/15 disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                </div>
              ) : activeSlide?.type === 'video' ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3.5 py-2 text-[12px] font-medium tracking-[0.04em] text-white/95 backdrop-blur-md">
                  <Film className="h-3.5 w-3.5 text-[#e5c98f]" strokeWidth={1.75} />
                  <span>360° Video</span>
                </span>
              ) : null}

              <Dialog.Close asChild>
                <button
                  type="button"
                  data-pdp-lightbox-close="true"
                  aria-label="Close zoom viewer"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white shadow-lg backdrop-blur-md transition-colors hover:bg-white/20 cursor-pointer"
                >
                  <X className="h-4.5 w-4.5" strokeWidth={1.75} />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {/* Edge-to-Edge Main Optical Stage */}
          <div
            ref={setStageNode}
            data-pdp-lightbox-stage="true"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={(e) => handleTouchFinish(e, false)}
            onTouchCancel={(e) => handleTouchFinish(e, true)}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => handlePointerEnd(e, false)}
            onPointerCancel={(e) => handlePointerEnd(e, true)}
            className={`relative flex flex-1 h-full w-full items-center justify-center overflow-hidden touch-none ${stageCursorClass}`}
          >
            {isImageSlide && safeImageUrl ? (
              <div
                ref={layerRef}
                data-pdp-zoom-layer="true"
                data-pdp-pan-x={transform.x.toFixed(1)}
                data-pdp-pan-y={transform.y.toFixed(1)}
                style={{
                  transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
                  transformOrigin: '50% 50%',
                  transition:
                    animateTransform && !isDragging && !isPinching
                      ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                      : 'none',
                }}
                className="flex items-center justify-center will-change-transform"
              >
                {safeImageUrl === PLACEHOLDER_JEWELRY_IMAGE ? (
                  <ObsidianPlaceholder
                    alt={activeSlide.alt || productTitle}
                    className="pointer-events-none h-[min(70dvh,560px)] w-[min(86vw,560px)] rounded-[4px] shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
                  />
                ) : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    ref={imgRef}
                    src={safeImageUrl}
                    alt={activeSlide.alt || productTitle}
                    draggable={false}
                    loading="lazy"
                    decoding="async"
                    onError={() => {
                      if (activeSlide.url && imageFailedUrl !== activeSlide.url) {
                        setImageFailedUrl(activeSlide.url)
                      }
                    }}
                    className="pointer-events-none block max-h-[calc(100dvh-168px)] max-w-[calc(100vw-24px)] sm:max-w-[calc(100vw-140px)] w-auto h-auto object-contain rounded-[4px] shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
                  />
                )}
              </div>
            ) : activeSlide?.type === 'video' && safeVideoUrl ? (
              <div
                ref={videoWrapperRef}
                data-pdp-video-swipe-layer="true"
                className="flex h-full w-full items-center justify-center will-change-transform"
              >
                <LightboxVideoStage
                  src={safeVideoUrl}
                  posterUrl={safeVideoPosterUrl}
                  alt={activeSlide.alt || productTitle}
                />
              </div>
            ) : null}
          </div>

          {/* Left / Right Edge Gallery Navigation Arrows */}
          {slides.length > 1 ? (
            <>
              <button
                type="button"
                data-pdp-lightbox-prev="true"
                aria-label="Previous media"
                onClick={() => stepSlide(-1)}
                className={`fixed left-3 sm:left-5 top-1/2 z-20 -translate-y-1/2 inline-flex h-11 w-11 sm:h-12 sm:w-12 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur-md transition-all hover:bg-black/75 cursor-pointer ${
                  isDragging || isPinching
                    ? 'opacity-0 pointer-events-none'
                    : isZoomed
                      ? 'opacity-55 hover:opacity-100'
                      : 'opacity-90 hover:opacity-100'
                }`}
              >
                <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                data-pdp-lightbox-next="true"
                aria-label="Next media"
                onClick={() => stepSlide(1)}
                className={`fixed right-3 sm:right-5 top-1/2 z-20 -translate-y-1/2 inline-flex h-11 w-11 sm:h-12 sm:w-12 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur-md transition-all hover:bg-black/75 cursor-pointer ${
                  isDragging || isPinching
                    ? 'opacity-0 pointer-events-none'
                    : isZoomed
                      ? 'opacity-55 hover:opacity-100'
                      : 'opacity-90 hover:opacity-100'
                }`}
              >
                <ChevronRight className="h-5 w-5" strokeWidth={1.75} />
              </button>
            </>
          ) : null}

          {/* Bottom Floating Thumbnail Filmstrip (Auto-hides when zoomed > 1.05x) */}
          {slides.length > 1 ? (
            <div
              data-pdp-lightbox-filmstrip="true"
              data-pdp-filmstrip-hidden={isZoomed ? 'true' : 'false'}
              aria-hidden={isZoomed}
              className={`pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-2 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-4 pt-8 pb-[max(1rem,env(safe-area-inset-bottom))] transition-all duration-200 ${
                isZoomed
                  ? 'opacity-0 translate-y-3'
                  : 'opacity-100 translate-y-0'
              }`}
            >
              {isImageSlide ? (
                <p className="m-0 hidden sm:block text-[11px] font-normal tracking-[0.06em] text-white/55">
                  Click any detail to zoom · Scroll to magnify · Drag to pan
                </p>
              ) : null}
              <div
                role="list"
                aria-label="Lightbox media thumbnails"
                className={`${
                  isZoomed ? 'pointer-events-none' : 'pointer-events-auto'
                } inline-flex max-w-full items-center gap-2 overflow-x-auto rounded-2xl border border-white/12 bg-black/55 p-1.5 backdrop-blur-md no-scrollbar`}
              >
                {slides.map((slide, idx) => {
                  const isSelected = idx === safeIndex
                  return (
                    <button
                      key={`${slide.id}-${idx}`}
                      ref={(el) => {
                        filmstripThumbRefs.current[idx] = el
                      }}
                      type="button"
                      tabIndex={isZoomed ? -1 : 0}
                      aria-label={
                        slide.type === 'video'
                          ? `Play video ${idx + 1} of ${slides.length}`
                          : `Inspect photo ${idx + 1} of ${slides.length}`
                      }
                      aria-pressed={isSelected}
                      onClick={() => goToSlide(idx)}
                      className={`relative h-12 w-12 sm:h-14 sm:w-14 shrink-0 overflow-hidden rounded-[9px] border bg-[#16161a] p-0 transition-all cursor-pointer ${
                        isSelected
                          ? 'border-[#e5c98f] ring-2 ring-[#e5c98f]/85 opacity-100'
                          : 'border-white/10 opacity-55 hover:opacity-95'
                      }`}
                    >
                      {slide.type === 'video' ? (
                        <>
                          <SafeMediaImage
                            src={slide.posterUrl}
                            alt={slide.alt}
                            className="h-full w-full object-cover block"
                          />
                          <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
                            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/65 backdrop-blur-xs">
                              <Play className="h-3 w-3 fill-white translate-x-[0.5px]" />
                            </span>
                          </span>
                        </>
                      ) : (
                        <SafeMediaImage
                          src={slide.url}
                          alt={slide.alt}
                          className="h-full w-full object-cover block"
                        />
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : isImageSlide ? (
            <div
              data-pdp-lightbox-filmstrip="true"
              data-pdp-filmstrip-hidden={isZoomed ? 'true' : 'false'}
              aria-hidden={isZoomed}
              className={`pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] transition-all duration-200 ${
                isZoomed
                  ? 'opacity-0 translate-y-3'
                  : 'opacity-100 translate-y-0'
              }`}
            >
              <p className="m-0 hidden sm:block rounded-full border border-white/10 bg-black/45 px-3.5 py-1.5 text-[11px] tracking-[0.06em] text-white/65 backdrop-blur-md">
                Click any detail to zoom · Scroll to magnify · Drag to pan
              </p>
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
