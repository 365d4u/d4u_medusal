import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  clampPanOffset,
  clampZoomScale,
  computeFitDimensions,
  computeFocalZoomTransform,
  DEFAULT_CLICK_ZOOM,
  detectSwipeAxis,
  INLINE_HOVER_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  resolveSwipeDirection,
  stepSlideIndex,
} from '../src/lib/pdp-zoom-math.ts'

describe('Item 135: PDP optical zoom & pan geometry (pdp-zoom-math)', () => {
  it('clampZoomScale enforces [1, 4] bounds, snaps near-1 values cleanly to 1, and handles non-finite inputs', () => {
    assert.equal(MIN_ZOOM, 1)
    assert.equal(MAX_ZOOM, 4)
    assert.equal(DEFAULT_CLICK_ZOOM, 2.5)
    assert.equal(INLINE_HOVER_ZOOM, 2.1)

    assert.equal(clampZoomScale(-2), 1)
    assert.equal(clampZoomScale(0), 1)
    assert.equal(clampZoomScale(0.95), 1)
    assert.equal(clampZoomScale(1), 1)
    assert.equal(clampZoomScale(1.015), 1)
    assert.equal(clampZoomScale(1.02), 1)
    assert.equal(clampZoomScale(1.03), 1.03)
    assert.equal(clampZoomScale(2.5), 2.5)
    assert.equal(clampZoomScale(4), 4)
    assert.equal(clampZoomScale(6.25), 4)
    assert.equal(clampZoomScale(Number.NaN), 1)
    assert.equal(clampZoomScale(Number.POSITIVE_INFINITY), 1)
    assert.equal(clampZoomScale(Number.NEGATIVE_INFINITY), 1)
  })

  it('clampPanOffset never reveals empty void past image edges and snaps to (0, 0) at scale 1', () => {
    // At scale === 1 (or near 1), always snaps cleanly to (0, 0)
    assert.deepEqual(
      clampPanOffset({
        x: 120,
        y: -85,
        scale: 1,
        contentWidth: 800,
        contentHeight: 800,
        containerWidth: 1000,
        containerHeight: 800,
      }),
      { x: 0, y: 0 }
    )
    assert.deepEqual(
      clampPanOffset({
        x: 40,
        y: -40,
        scale: 1.01,
        contentWidth: 800,
        contentHeight: 800,
        containerWidth: 1000,
        containerHeight: 800,
      }),
      { x: 0, y: 0 }
    )

    // At 2.5x: scaled size is 2000x2000 inside 1000x800 -> maxX = 500, maxY = 600
    assert.deepEqual(
      clampPanOffset({
        x: 999,
        y: -999,
        scale: 2.5,
        contentWidth: 800,
        contentHeight: 800,
        containerWidth: 1000,
        containerHeight: 800,
      }),
      { x: 500, y: -600 }
    )

    // When scaled dimension is still narrower than container, pan along that axis clamps to 0
    const narrow = clampPanOffset({
      x: 150,
      y: -150,
      scale: 1.5,
      contentWidth: 400, // 400 * 1.5 = 600 < 1000 -> maxX = 0
      contentHeight: 800, // 800 * 1.5 = 1200 > 800 -> maxY = 200
      containerWidth: 1000,
      containerHeight: 800,
    })
    assert.equal(narrow.x, 0)
    assert.equal(Object.is(narrow.x, -0), false)
    assert.equal(narrow.y, -150)

    // Zero or invalid dimensions fail safely to (0, 0)
    assert.deepEqual(
      clampPanOffset({
        x: 50,
        y: 50,
        scale: 2,
        contentWidth: 0,
        contentHeight: 800,
        containerWidth: 1000,
        containerHeight: 800,
      }),
      { x: 0, y: 0 }
    )
  })

  it('computeFocalZoomTransform keeps an off-center clicked stone anchored and resets cleanly at 1x', () => {
    const containerWidth = 1000
    const containerHeight = 800
    const contentWidth = 800
    const contentHeight = 800

    // Click an off-center stone at (700, 300) => offset (+200, -100) from center
    const focalX = 700
    const focalY = 300
    const zoomed = computeFocalZoomTransform({
      currentScale: 1,
      nextScale: DEFAULT_CLICK_ZOOM,
      currentX: 0,
      currentY: 0,
      focalX,
      focalY,
      containerWidth,
      containerHeight,
      contentWidth,
      contentHeight,
    })

    assert.equal(zoomed.scale, 2.5)
    // Verify image-local point (dx=+200, dy=-100) still renders at (+200, -100) from center
    const renderedOffsetX = 200 * zoomed.scale + zoomed.x
    const renderedOffsetY = -100 * zoomed.scale + zoomed.y
    assert.ok(Math.abs(renderedOffsetX - 200) < 1e-6)
    assert.ok(Math.abs(renderedOffsetY - -100) < 1e-6)

    // Zoom further from 2.5x to 3.5x at the same focal point -> still anchored
    const deeper = computeFocalZoomTransform({
      currentScale: zoomed.scale,
      nextScale: 3.5,
      currentX: zoomed.x,
      currentY: zoomed.y,
      focalX,
      focalY,
      containerWidth,
      containerHeight,
      contentWidth,
      contentHeight,
    })
    assert.equal(deeper.scale, 3.5)
    const deepRenderedX = 200 * deeper.scale + deeper.x
    const deepRenderedY = -100 * deeper.scale + deeper.y
    assert.ok(Math.abs(deepRenderedX - 200) < 1e-6)
    assert.ok(Math.abs(deepRenderedY - -100) < 1e-6)

    // Clicking near far-right edge clamps X cleanly to -maxX (-500) so no void appears,
    // while Y (focalY=20 => offset -380 => raw +570 <= maxY 600) stays precisely anchored
    const edgeZoom = computeFocalZoomTransform({
      currentScale: 1,
      nextScale: 2.5,
      currentX: 0,
      currentY: 0,
      focalX: 980,
      focalY: 20,
      containerWidth,
      containerHeight,
      contentWidth,
      contentHeight,
    })
    assert.equal(edgeZoom.scale, 2.5)
    assert.equal(edgeZoom.x, -500)
    assert.equal(edgeZoom.y, 570)

    // Extreme focal point past top edge clamps Y cleanly to +maxY (+600)
    const clampedCorner = computeFocalZoomTransform({
      currentScale: 1,
      nextScale: 2.5,
      currentX: 0,
      currentY: 0,
      focalX: 980,
      focalY: -50,
      containerWidth,
      containerHeight,
      contentWidth,
      contentHeight,
    })
    assert.equal(clampedCorner.x, -500)
    assert.equal(clampedCorner.y, 600)

    // Zooming back to 1x resets pan cleanly to (0, 0)
    const reset = computeFocalZoomTransform({
      currentScale: deeper.scale,
      nextScale: 1,
      currentX: deeper.x,
      currentY: deeper.y,
      focalX,
      focalY,
      containerWidth,
      containerHeight,
      contentWidth,
      contentHeight,
    })
    assert.deepEqual(reset, { scale: 1, x: 0, y: 0 })
  })

  it('stepSlideIndex wraps smoothly forward/backward and guards single/empty galleries', () => {
    assert.equal(stepSlideIndex(0, 1, 5), 1)
    assert.equal(stepSlideIndex(4, 1, 5), 0)
    assert.equal(stepSlideIndex(0, -1, 5), 4)
    assert.equal(stepSlideIndex(1, -3, 5), 3)
    assert.equal(stepSlideIndex(0, 1, 1), 0)
    assert.equal(stepSlideIndex(0, -1, 1), 0)
    assert.equal(stepSlideIndex(2, 1, 0), 0)
    assert.equal(stepSlideIndex(2, -1, -4), 0)
  })

  it('computeFitDimensions preserves aspect ratio cleanly', () => {
    assert.deepEqual(computeFitDimensions(1600, 1600, 1000, 800), {
      width: 800,
      height: 800,
    })
    assert.deepEqual(computeFitDimensions(1600, 800, 1000, 800), {
      width: 1000,
      height: 500,
    })
    assert.deepEqual(computeFitDimensions(0, 800, 1000, 800), {
      width: 0,
      height: 0,
    })
  })
})

describe('Item 136: Mobile touch swipe axis & velocity math (pdp-zoom-math)', () => {
  it('detectSwipeAxis stays unlocked below threshold, biases toward vertical scroll, and locks horizontal cleanly', () => {
    // Below default 8px lock threshold -> null
    assert.equal(detectSwipeAxis(0, 0), null)
    assert.equal(detectSwipeAxis(5, 5), null) // hypot ~7.07 < 8
    assert.equal(detectSwipeAxis(-7, 3), null) // hypot ~7.62 < 8

    // Custom threshold respected
    assert.equal(detectSwipeAxis(9, 0, 12), null)
    assert.equal(detectSwipeAxis(12, 0, 12), 'horizontal')

    // Clear horizontal movement locks horizontal (|dx| > |dy| * 1.1)
    assert.equal(detectSwipeAxis(-16, 4), 'horizontal')
    assert.equal(detectSwipeAxis(20, -10), 'horizontal')
    assert.equal(detectSwipeAxis(12, 10), 'horizontal') // 12 > 11

    // Diagonal / vertical bias protects natural page scrolling (|dx| <= |dy| * 1.1)
    assert.equal(detectSwipeAxis(11, 10), 'vertical') // 11 === 11 -> vertical
    assert.equal(detectSwipeAxis(12, -140), 'vertical')
    assert.equal(detectSwipeAxis(0, -25), 'vertical')
    assert.equal(detectSwipeAxis(-10, 10), 'vertical')

    // Non-finite inputs fail safely to null
    assert.equal(detectSwipeAxis(Number.NaN, 10), null)
    assert.equal(detectSwipeAxis(20, Number.POSITIVE_INFINITY), null)
  })

  it('resolveSwipeDirection handles distance thresholds, fast flicks, snap-back, and zero/negative elapsedMs safely', () => {
    // Container 390px -> threshold = max(40, min(80, 390 * 0.16 = 62.4)) = 62.4px
    assert.equal(
      resolveSwipeDirection({ dx: -63, elapsedMs: 400, containerWidth: 390 }),
      1
    )
    assert.equal(
      resolveSwipeDirection({ dx: 63, elapsedMs: 400, containerWidth: 390 }),
      -1
    )
    // Below distance threshold and slow -> snaps back (0)
    assert.equal(
      resolveSwipeDirection({ dx: -50, elapsedMs: 500, containerWidth: 390 }),
      0
    )
    assert.equal(
      resolveSwipeDirection({ dx: 50, elapsedMs: 500, containerWidth: 390 }),
      0
    )

    // Wide container (1000px) caps distance threshold at 80px
    assert.equal(
      resolveSwipeDirection({ dx: -80, elapsedMs: 600, containerWidth: 1000 }),
      1
    )
    assert.equal(
      resolveSwipeDirection({ dx: -79, elapsedMs: 600, containerWidth: 1000 }),
      0
    )

    // Narrow container (200px) floors distance threshold at 40px
    assert.equal(
      resolveSwipeDirection({ dx: 40, elapsedMs: 600, containerWidth: 200 }),
      -1
    )
    assert.equal(
      resolveSwipeDirection({ dx: 39, elapsedMs: 600, containerWidth: 200 }),
      0
    )

    // Fast flick: |dx| >= 22 && elapsedMs > 0 && |dx| / elapsedMs >= 0.35
    assert.equal(
      resolveSwipeDirection({ dx: -24, elapsedMs: 60, containerWidth: 390 }), // 0.4 px/ms
      1
    )
    assert.equal(
      resolveSwipeDirection({ dx: 28, elapsedMs: 80, containerWidth: 390 }), // 0.35 px/ms
      -1
    )
    // Too short for fast flick (< 22px)
    assert.equal(
      resolveSwipeDirection({ dx: -21, elapsedMs: 20, containerWidth: 390 }),
      0
    )
    // Too slow for fast flick (< 0.35 px/ms)
    assert.equal(
      resolveSwipeDirection({ dx: -24, elapsedMs: 100, containerWidth: 390 }), // 0.24 px/ms
      0
    )

    // Zero or negative elapsedMs never falsely triggers fast flick, but still honors distance threshold
    assert.equal(
      resolveSwipeDirection({ dx: -25, elapsedMs: 0, containerWidth: 390 }),
      0
    )
    assert.equal(
      resolveSwipeDirection({ dx: -25, elapsedMs: -15, containerWidth: 390 }),
      0
    )
    assert.equal(
      resolveSwipeDirection({ dx: -160, elapsedMs: 0, containerWidth: 390 }),
      1
    )
    assert.equal(
      resolveSwipeDirection({ dx: 0, elapsedMs: 50, containerWidth: 390 }),
      0
    )
    assert.equal(
      resolveSwipeDirection({ dx: Number.NaN, elapsedMs: 50, containerWidth: 390 }),
      0
    )
  })
})

describe('Item 135: PDP gallery & cinema lightbox structural invariants', () => {
  const webRoot = path.resolve(import.meta.dirname, '..')
  const detailSrc = readFileSync(
    path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
    'utf8'
  )
  const lightboxSrc = readFileSync(
    path.join(webRoot, 'src/components/pdp/ProductGalleryLightbox.tsx'),
    'utf8'
  )

  it('replaces legacy white-header Drawer modal with ProductGalleryLightbox and preserves security boundaries', () => {
    assert.equal(
      detailSrc.includes("from '@/components/ui/Drawer'"),
      false,
      'ProductDetailClient must not import legacy Drawer for zoom modal'
    )
    assert.equal(
      detailSrc.includes('<Drawer'),
      false,
      'ProductDetailClient must not render legacy white-header Drawer zoom modal'
    )
    assert.ok(
      detailSrc.includes('<ProductGalleryLightbox'),
      'ProductDetailClient must render ProductGalleryLightbox'
    )

    // Inline desktop loupe guards: pointer: fine + prefers-reduced-motion + rAF
    assert.ok(detailSrc.includes('(hover: hover) and (pointer: fine)'))
    assert.ok(detailSrc.includes('(prefers-reduced-motion: reduce)'))
    assert.ok(detailSrc.includes('requestAnimationFrame'))

    // Strictly zero session probes or raw HTML injection in PDP gallery components
    for (const [label, src] of [
      ['ProductDetailClient.tsx', detailSrc],
      ['ProductGalleryLightbox.tsx', lightboxSrc],
    ] as const) {
      assert.equal(
        src.includes('/account/api/auth/session'),
        false,
        `${label} must never probe /account/api/auth/session`
      )
      assert.equal(
        src.includes('dangerouslySetInnerHTML'),
        false,
        `${label} must never use dangerouslySetInnerHTML`
      )
    }
  })

  it('wires fullscreen obsidian lightbox telemetry, non-passive wheel zoom, and clean video teardown', () => {
    const requiredTokens = [
      'data-pdp-lightbox="true"',
      'data-pdp-zoom-scale=',
      'data-pdp-slide-index=',
      'data-pdp-zoom-in=',
      'data-pdp-zoom-out=',
      'data-pdp-zoom-reset=',
      'data-pdp-lightbox-close=',
      'passive: false',
      'videoEl.pause()',
      "videoEl.removeAttribute('src')",
      'toSafeVideoUrl(',
      'toSafeImageUrl(',
    ]
    for (const token of requiredTokens) {
      assert.ok(
        lightboxSrc.includes(token),
        `ProductGalleryLightbox.tsx must include ${token}`
      )
    }
  })

  it('Item 136: wires touch-pan-y mobile swipe stage, counter telemetry, and video-safe lightbox swipe', () => {
    const requiredDetailTokens = [
      'touch-pan-y',
      'data-pdp-main-stage="true"',
      'data-pdp-main-slide-index=',
      'data-pdp-main-slide-counter="true"',
      'detectSwipeAxis(',
      'resolveSwipeDirection(',
      'onTouchStart=',
      'onTouchMove=',
      'onTouchEnd=',
      'scrollIntoView(',
    ]
    for (const token of requiredDetailTokens) {
      assert.ok(
        detailSrc.includes(token),
        `ProductDetailClient.tsx must include ${token}`
      )
    }

    const requiredLightboxSwipeTokens = [
      'detectSwipeAxis(',
      'resolveSwipeDirection(',
      'onTouchStart={handleTouchStart}',
      'onTouchMove={handleTouchMove}',
      'data-pdp-video-swipe-layer="true"',
    ]
    for (const token of requiredLightboxSwipeTokens) {
      assert.ok(
        lightboxSrc.includes(token),
        `ProductGalleryLightbox.tsx must include ${token}`
      )
    }
  })
})
