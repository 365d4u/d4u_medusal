export const MIN_ZOOM = 1
export const MAX_ZOOM = 4
export const DEFAULT_CLICK_ZOOM = 2.5
export const ZOOM_STEP = 0.5
export const INLINE_HOVER_ZOOM = 2.1

const SNAP_TO_ONE_THRESHOLD = 1.02

export interface PanClampInput {
  x: number
  y: number
  scale: number
  contentWidth: number
  contentHeight: number
  containerWidth: number
  containerHeight: number
}

export interface PanOffset {
  x: number
  y: number
}

export interface FocalZoomInput {
  currentScale: number
  nextScale: number
  currentX: number
  currentY: number
  focalX: number
  focalY: number
  containerWidth: number
  containerHeight: number
  contentWidth: number
  contentHeight: number
}

export interface ZoomTransform {
  scale: number
  x: number
  y: number
}

function normalizeZero(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0
  return value
}

/**
 * Clamps optical magnification scale to [MIN_ZOOM, MAX_ZOOM] and snaps
 * near-1.0 values (<= 1.02) cleanly back to exact 1.
 */
export function clampZoomScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_ZOOM
  if (scale <= SNAP_TO_ONE_THRESHOLD) return MIN_ZOOM
  if (scale >= MAX_ZOOM) return MAX_ZOOM
  return scale
}

/**
 * Clamps horizontal/vertical pan offsets so magnified imagery never exposes
 * empty void past the media edge. At scale === 1, always snaps to (0, 0).
 */
export function clampPanOffset({
  x,
  y,
  scale,
  contentWidth,
  contentHeight,
  containerWidth,
  containerHeight,
}: PanClampInput): PanOffset {
  const safeScale = clampZoomScale(scale)
  if (
    safeScale <= MIN_ZOOM ||
    !Number.isFinite(contentWidth) ||
    !Number.isFinite(contentHeight) ||
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    contentWidth <= 0 ||
    contentHeight <= 0 ||
    containerWidth <= 0 ||
    containerHeight <= 0
  ) {
    return { x: 0, y: 0 }
  }

  const maxX = Math.max(0, (contentWidth * safeScale - containerWidth) / 2)
  const maxY = Math.max(0, (contentHeight * safeScale - containerHeight) / 2)

  const safeX = Number.isFinite(x) ? x : 0
  const safeY = Number.isFinite(y) ? y : 0

  return {
    x: normalizeZero(Math.max(-maxX, Math.min(maxX, safeX))),
    y: normalizeZero(Math.max(-maxY, Math.min(maxY, safeY))),
  }
}

/**
 * Computes the next { scale, x, y } transform so that the exact pixel currently
 * positioned under container-space coordinates (focalX, focalY) stays anchored
 * as zoom changes, while clamping pan offsets within media bounds.
 */
export function computeFocalZoomTransform({
  currentScale,
  nextScale,
  currentX,
  currentY,
  focalX,
  focalY,
  containerWidth,
  containerHeight,
  contentWidth,
  contentHeight,
}: FocalZoomInput): ZoomTransform {
  const safeNextScale = clampZoomScale(nextScale)
  if (safeNextScale <= MIN_ZOOM) {
    return { scale: MIN_ZOOM, x: 0, y: 0 }
  }

  const safeCurrentScale = clampZoomScale(currentScale)
  const safeCurrentX = Number.isFinite(currentX) ? currentX : 0
  const safeCurrentY = Number.isFinite(currentY) ? currentY : 0

  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0
  ) {
    return { scale: safeNextScale, x: 0, y: 0 }
  }

  const centerX = containerWidth / 2
  const centerY = containerHeight / 2
  const safeFocalX = Number.isFinite(focalX) ? focalX : centerX
  const safeFocalY = Number.isFinite(focalY) ? focalY : centerY

  const focalOffsetX = safeFocalX - centerX
  const focalOffsetY = safeFocalY - centerY

  const ratio = safeNextScale / safeCurrentScale
  const rawNextX = focalOffsetX - (focalOffsetX - safeCurrentX) * ratio
  const rawNextY = focalOffsetY - (focalOffsetY - safeCurrentY) * ratio

  const clamped = clampPanOffset({
    x: rawNextX,
    y: rawNextY,
    scale: safeNextScale,
    contentWidth,
    contentHeight,
    containerWidth,
    containerHeight,
  })

  return {
    scale: safeNextScale,
    x: clamped.x,
    y: clamped.y,
  }
}

/**
 * Computes object-contain base fitted dimensions for media with natural size
 * inside an available viewport box.
 */
export function computeFitDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    !Number.isFinite(maxWidth) ||
    !Number.isFinite(maxHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    maxWidth <= 0 ||
    maxHeight <= 0
  ) {
    return { width: 0, height: 0 }
  }
  const ratio = Math.min(maxWidth / naturalWidth, maxHeight / naturalHeight)
  return {
    width: naturalWidth * ratio,
    height: naturalHeight * ratio,
  }
}

/**
 * Clean wrap-around slide index navigation for multi-angle product galleries.
 */
export function stepSlideIndex(
  currentIndex: number,
  delta: number,
  total: number
): number {
  if (!Number.isFinite(total) || total <= 1) return 0
  const safeTotal = Math.floor(total)
  const safeCurrent = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : 0
  const safeDelta = Number.isFinite(delta) ? Math.trunc(delta) : 0
  return (((safeCurrent + safeDelta) % safeTotal) + safeTotal) % safeTotal
}
