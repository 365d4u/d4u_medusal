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
  INLINE_HOVER_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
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
})
