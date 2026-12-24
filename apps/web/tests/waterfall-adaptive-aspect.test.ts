import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mapLandingSummaryToWaterfallCard } from '../src/lib/landing-preview-client.ts'
import { projectProductCard } from '../src/lib/storefront-api.ts'
import {
  buildWaterfallAspectKey,
  clampWaterfallAspectRatio,
  computeWaterfallAspectRatio,
  computeWaterfallMetaHeightPx,
  createWaterfallAspectCache,
  getWaterfallDensityGapPx,
  MAX_WATERFALL_ASPECT_RATIO,
  MIN_WATERFALL_ASPECT_RATIO,
  needsWaterfallAspectProbe,
  resolveProductCardStyle,
  resolveWaterfallActiveMediaTarget,
  shouldAcceptRuntimeWaterfallAspectRatio,
  type WaterfallLayoutItem,
} from '../src/lib/waterfall-layout.ts'
import {
  appendVirtualMasonryLayout,
  computeVirtualMasonryLayout,
  computeWaterfallScrollAnchorDelta,
  createWaterfallAspectBatcher,
  queryVisibleVirtualIndices,
  reflowVirtualMasonryLayout,
  type VirtualMasonryLayout,
} from '../src/lib/waterfall-virtualizer.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')

function assertZeroOverlapAndExactHeight(layout: VirtualMasonryLayout): void {
  const { gapPx, metaHeightPx, colCount } = layout.metrics
  assert.equal(layout.columnBuckets.length, colCount)

  let totalBucketItems = 0
  for (let c = 0; c < colCount; c += 1) {
    const bucket = layout.columnBuckets[c]
    totalBucketItems += bucket.length
    for (let i = 0; i < bucket.length; i += 1) {
      const rect = bucket[i]
      assert.equal(rect.column, c)
      assert.equal(rect.mediaHeightPx, Math.max(1, Math.round(layout.colWidth / rect.aspect.ratio)))
      assert.equal(rect.heightPx, rect.mediaHeightPx + metaHeightPx)
      assert.equal(rect.bottomPx, rect.topPx + rect.heightPx)
      if (i === 0) {
        assert.equal(rect.topPx, 0)
      } else {
        assert.equal(
          rect.topPx,
          bucket[i - 1].bottomPx + gapPx,
          `Overlap or gap mismatch in col ${c} item ${i}`
        )
        assert.ok(rect.topPx > bucket[i - 1].bottomPx)
      }
    }
    const expectedColHeight = bucket.length > 0 ? bucket[bucket.length - 1].bottomPx : 0
    assert.equal(layout.columnHeights[c], expectedColHeight)
  }

  assert.equal(totalBucketItems, layout.rects.length)
  assert.equal(
    layout.totalHeightPx,
    layout.columnHeights.length > 0 ? Math.max(...layout.columnHeights) : 0
  )
}

describe('Waterfall adaptive aspect ratio resolution & media priority isolation', () => {
  it('resolves 9:16 cover_video_url (720x1280) without being locked to 1:1 by 1080x1080 poster image', () => {
    const coverUrl = 'https://img.365d4u.com/c365/fresh/drop-001-cover.mp4'
    const detailUrl = 'https://img.365d4u.com/c365/fresh/drop-001-detail.mp4'
    const posterUrl = 'https://img.365d4u.com/c365/fresh/drop-001-1080x1080.jpg'

    const product: WaterfallLayoutItem = {
      id: 'prod_fresh_001',
      image: posterUrl,
      cover_video_url: coverUrl,
      video_url: detailUrl,
      video_width: null,
      video_height: null,
    }

    const target = resolveWaterfallActiveMediaTarget(product)
    assert.equal(target.kind, 'cover_video')
    assert.equal(target.url, coverUrl)
    assert.equal(target.aspectKey, buildWaterfallAspectKey(product.id, coverUrl))
    assert.equal(target.hasKnownServerDimensions, false)

    // Initial SSR / pre-metadata state falls back smoothly to 1:1 and requests probing
    assert.deepEqual(computeWaterfallAspectRatio(product), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })
    assert.equal(needsWaterfallAspectProbe(product), true)

    // A 1080x1080 poster measurement keyed by poster URL MUST NOT resolve or lock the video card
    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(product.id, posterUrl), 1080 / 1080],
    ])
    assert.deepEqual(computeWaterfallAspectRatio(product, measured), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })
    assert.equal(needsWaterfallAspectProbe(product, measured), true)

    // When cover_video loadedmetadata reports 720x1280, ratio resolves cleanly to 9:16 (0.5625)
    measured.set(buildWaterfallAspectKey(product.id, coverUrl), 720 / 1280)
    const resolved = computeWaterfallAspectRatio(product, measured)
    assert.equal(resolved.ratio, 0.5625)
    assert.equal(resolved.cssAspectRatio, '0.5625')
    assert.equal(needsWaterfallAspectProbe(product, measured), false)
  })

  it('adapts detail video_url (1080x1920) without cover_video_url and without server dimensions to 9:16', () => {
    const detailUrl = 'https://img.3654u.top/c365/detail-reel.mp4'
    const posterUrl = 'https://img.3654u.top/c365/detail-poster-1080x1080.jpg'

    const product: WaterfallLayoutItem = {
      id: 'prod_detail_only',
      image: posterUrl,
      cover_video_url: null,
      video_url: detailUrl,
      video_width: null,
      video_height: null,
    }

    assert.equal(resolveWaterfallActiveMediaTarget(product).kind, 'video')
    assert.equal(needsWaterfallAspectProbe(product), true)
    assert.deepEqual(computeWaterfallAspectRatio(product), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })

    // Poster measurement cannot interfere with detail video slot
    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(product.id, posterUrl), 1],
    ])
    assert.equal(needsWaterfallAspectProbe(product, measured), true)

    // Detail video loadedmetadata (1080x1920) updates to 9:16 (0.5625)
    measured.set(buildWaterfallAspectKey(product.id, detailUrl), 1080 / 1920)
    const resolved = computeWaterfallAspectRatio(product, measured)
    assert.equal(resolved.ratio, 0.5625)
    assert.equal(resolved.cssAspectRatio, '0.5625')
    assert.equal(needsWaterfallAspectProbe(product, measured), false)
  })

  it('preserves existing server-dimensioned 9:16 videos, future cover_video dims, and 1:1 / 4:5 pure image cards', () => {
    // Existing legacy video card with server 1080x1920 dimensions -> immediate SSR 9:16, no probe needed
    const legacyPortrait: WaterfallLayoutItem = {
      id: 'prod_old_portrait',
      image: 'https://img.3654u.top/c365/old.jpg',
      cover_video_url: null,
      video_url: 'https://img.3654u.top/c365/old.mp4',
      video_width: 1080,
      video_height: 1920,
    }
    assert.deepEqual(computeWaterfallAspectRatio(legacyPortrait), {
      ratio: 1080 / 1920,
      cssAspectRatio: '1080 / 1920',
    })
    assert.equal(needsWaterfallAspectProbe(legacyPortrait), false)

    // Future backend / landing preview card with cover_video_width/height -> immediate SSR ratio, no probe needed
    const serverSizedCover: WaterfallLayoutItem = {
      id: 'prod_cover_sized',
      image: 'https://img.365d4u.com/c365/sized.jpg',
      cover_video_url: 'https://img.365d4u.com/c365/sized.mp4',
      cover_video_width: 720,
      cover_video_height: 1280,
      video_url: 'https://img.365d4u.com/c365/other.mp4',
      video_width: 1080,
      video_height: 1080,
    }
    const sizedTarget = resolveWaterfallActiveMediaTarget(serverSizedCover)
    assert.equal(sizedTarget.hasKnownServerDimensions, true)
    assert.equal(sizedTarget.usesFallbackVideoDimensions, undefined)
    assert.deepEqual(computeWaterfallAspectRatio(serverSizedCover), {
      ratio: 720 / 1280,
      cssAspectRatio: '720 / 1280',
    })
    assert.equal(needsWaterfallAspectProbe(serverSizedCover), false)
    assert.equal(
      shouldAcceptRuntimeWaterfallAspectRatio(
        serverSizedCover,
        serverSizedCover.cover_video_url!,
        1
      ),
      null
    )

    // Item 631: Ready-to-Ship cover_video_url without cover_video_width/height falls back to server video_width/height (1080x1920)
    // for zero-jump SSR 9:16 layout, suppresses sub-threshold encoding rounding noise (406x720 = 0.25% diff),
    // and still self-corrects if an actual cover video diverges materially (e.g. 720x720 1:1).
    const rtsCoverUrl = 'https://img.3654u.top/c365/medusa/money-baguette-cover.mp4'
    const rtsCoverCard: WaterfallLayoutItem = {
      id: 'prod_01MA8MJF31Z8ZKRSHJECX24MGZ',
      image: 'https://img.3654u.top/c365/medusa/rts-poster-money.webp',
      cover_video_url: rtsCoverUrl,
      cover_video_width: null,
      cover_video_height: null,
      video_url: 'https://img.3654u.top/c365/r2/money-detail.mp4',
      video_width: 1080,
      video_height: 1920,
    }
    const rtsTarget = resolveWaterfallActiveMediaTarget(rtsCoverCard)
    assert.equal(rtsTarget.kind, 'cover_video')
    assert.equal(rtsTarget.hasKnownServerDimensions, true)
    assert.equal(rtsTarget.usesFallbackVideoDimensions, true)
    assert.deepEqual(computeWaterfallAspectRatio(rtsCoverCard), {
      ratio: 1080 / 1920,
      cssAspectRatio: '1080 / 1920',
    })
    assert.equal(needsWaterfallAspectProbe(rtsCoverCard), false)
    // 406x720 cover video (0.5639 vs 0.5625 -> 0.25% diff) must NOT trigger reflow
    assert.equal(
      shouldAcceptRuntimeWaterfallAspectRatio(rtsCoverCard, rtsCoverUrl, 406 / 720),
      null
    )
    // Material divergence (e.g. 720x720 square cover video vs 1080x1920 detail video) safely self-corrects
    const selfCorrected = shouldAcceptRuntimeWaterfallAspectRatio(
      rtsCoverCard,
      rtsCoverUrl,
      720 / 720
    )
    assert.deepEqual(selfCorrected, {
      aspectKey: buildWaterfallAspectKey(rtsCoverCard.id, rtsCoverUrl),
      clampedRatio: 1,
    })
    const correctedCache = createWaterfallAspectCache(10)
    correctedCache.set(selfCorrected!.aspectKey, selfCorrected!.clampedRatio)
    const seededMap = new Map<string, number>()
    assert.equal(correctedCache.seedInto([rtsCoverCard], seededMap), 1)
    assert.deepEqual(computeWaterfallAspectRatio(rtsCoverCard, seededMap), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })

    // Pure image 4:5 card (no video) probes onLoad and adapts cleanly to 0.8
    const purePortraitImgUrl = 'https://img.365d4u.com/c365/ring-4x5.jpg'
    const purePortraitImg: WaterfallLayoutItem = {
      id: 'prod_img_4x5',
      image: purePortraitImgUrl,
      cover_video_url: null,
      video_url: null,
    }
    assert.equal(resolveWaterfallActiveMediaTarget(purePortraitImg).kind, 'image')
    assert.equal(needsWaterfallAspectProbe(purePortraitImg), true)
    assert.deepEqual(computeWaterfallAspectRatio(purePortraitImg), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })
    const imgMeasured = new Map<string, number>([
      [buildWaterfallAspectKey(purePortraitImg.id, purePortraitImgUrl), 800 / 1000],
    ])
    assert.deepEqual(computeWaterfallAspectRatio(purePortraitImg, imgMeasured), {
      ratio: 0.8,
      cssAspectRatio: '0.8',
    })
    assert.equal(needsWaterfallAspectProbe(purePortraitImg, imgMeasured), false)

    // Pure image 1:1 card stays 1:1
    const pureSquareImgUrl = 'https://img.365d4u.com/c365/ring-1x1.jpg'
    const pureSquareImg: WaterfallLayoutItem = {
      id: 'prod_img_1x1',
      image: pureSquareImgUrl,
      cover_video_url: null,
      video_url: null,
    }
    const squareMeasured = new Map<string, number>([
      [buildWaterfallAspectKey(pureSquareImg.id, pureSquareImgUrl), 1080 / 1080],
    ])
    assert.deepEqual(computeWaterfallAspectRatio(pureSquareImg, squareMeasured), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })

    // Pure image with server image_width/image_height resolves immediately without probing
    const serverSizedImage: WaterfallLayoutItem = {
      id: 'prod_img_server_4x5',
      image: 'https://img.365d4u.com/c365/ring-server-4x5.jpg',
      image_width: 800,
      image_height: 1000,
      cover_video_url: null,
      video_url: null,
    }
    assert.deepEqual(computeWaterfallAspectRatio(serverSizedImage), {
      ratio: 0.8,
      cssAspectRatio: '800 / 1000',
    })
    assert.equal(needsWaterfallAspectProbe(serverSizedImage), false)
  })

  it('safely clamps extreme ratios (100x1000 and 2000x500) to [0.5, 1.8] while preserving standard ratios', () => {
    assert.equal(clampWaterfallAspectRatio(100 / 1000).ratio, MIN_WATERFALL_ASPECT_RATIO)
    assert.equal(clampWaterfallAspectRatio(100 / 1000).cssAspectRatio, '0.5')
    assert.equal(clampWaterfallAspectRatio(2000 / 500).ratio, MAX_WATERFALL_ASPECT_RATIO)
    assert.equal(clampWaterfallAspectRatio(2000 / 500).cssAspectRatio, '1.8')

    // Standard ratios stay exact
    assert.equal(clampWaterfallAspectRatio(9 / 16).ratio, 0.5625)
    assert.equal(clampWaterfallAspectRatio(4 / 5).ratio, 0.8)
    assert.equal(clampWaterfallAspectRatio(1).ratio, 1)
    assert.equal(clampWaterfallAspectRatio(4 / 3).ratio, 4 / 3)
    assert.equal(clampWaterfallAspectRatio(16 / 9).ratio, 16 / 9)

    const extremeTallUrl = 'https://img.365d4u.com/c365/extreme-tall.mp4'
    const extremeWideUrl = 'https://img.365d4u.com/c365/extreme-wide.mp4'
    const tallCard: WaterfallLayoutItem = {
      id: 'prod_tall',
      cover_video_url: extremeTallUrl,
    }
    const wideCard: WaterfallLayoutItem = {
      id: 'prod_wide',
      cover_video_url: extremeWideUrl,
    }
    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(tallCard.id, extremeTallUrl), 100 / 1000],
      [buildWaterfallAspectKey(wideCard.id, extremeWideUrl), 2000 / 500],
    ])
    assert.deepEqual(computeWaterfallAspectRatio(tallCard, measured), {
      ratio: 0.5,
      cssAspectRatio: '0.5',
    })
    assert.deepEqual(computeWaterfallAspectRatio(wideCard, measured), {
      ratio: 1.8,
      cssAspectRatio: '1.8',
    })
  })
})

describe('Virtual waterfall reflow, zero overlap, scroll anchor, batching & LRU cache', () => {
  function buildMixedCatalog(): WaterfallLayoutItem[] {
    const items: WaterfallLayoutItem[] = []
    for (let i = 0; i < 24; i += 1) {
      const kind = i % 4
      if (kind === 0) {
        // Fresh Drop style: 720x1280 cover video without server dims + 1080x1080 poster
        items.push({
          id: `fresh_${i}`,
          image: `https://img.365d4u.com/c365/fresh_${i}_1080x1080.jpg`,
          cover_video_url: `https://img.365d4u.com/c365/fresh_${i}_720x1280.mp4`,
          video_url: `https://img.365d4u.com/c365/fresh_${i}_detail.mp4`,
          video_width: null,
          video_height: null,
        })
      } else if (kind === 1) {
        // Existing legacy 9:16 video with server dims
        items.push({
          id: `legacy_${i}`,
          image: `https://img.3654u.top/c365/legacy_${i}.jpg`,
          cover_video_url: null,
          video_url: `https://img.3654u.top/c365/legacy_${i}.mp4`,
          video_width: 1080,
          video_height: 1920,
        })
      } else if (kind === 2) {
        // Detail video without server dims
        items.push({
          id: `detail_${i}`,
          image: `https://img.3654u.top/c365/detail_${i}.jpg`,
          cover_video_url: null,
          video_url: `https://img.3654u.top/c365/detail_${i}.mp4`,
          video_width: null,
          video_height: null,
        })
      } else {
        // Pure photo card
        items.push({
          id: `photo_${i}`,
          image: `https://img.365d4u.com/c365/photo_${i}.jpg`,
          cover_video_url: null,
          video_url: null,
        })
      }
    }
    return items
  }

  it('reflows virtual masonry with zero overlap, exact container totalHeightPx, and prefix React.memo identity preservation', () => {
    const items = buildMixedCatalog()

    for (const metrics of [
      { containerWidth: 358, colCount: 2, gapPx: 14, metaHeightPx: 74 },
      { containerWidth: 720, colCount: 3, gapPx: 16, metaHeightPx: 78 },
      { containerWidth: 1120, colCount: 4, gapPx: 20, metaHeightPx: 78 },
    ]) {
      const initial = computeVirtualMasonryLayout(items, metrics)
      assertZeroOverlapAndExactHeight(initial)

      // No-op reflow (e.g. 1:1 photo reporting 1.0) returns exact previous layout reference
      const noopMeasured = new Map<string, number>([
        [buildWaterfallAspectKey('photo_3', items[3].image!), 1],
      ])
      const afterNoop = reflowVirtualMasonryLayout(initial, items, noopMeasured)
      assert.strictEqual(afterNoop, initial)

      // Resolve fresh_4 (index 4) and detail_6 (index 6) to 9:16, plus photo_7 to 4:5
      const measured = new Map<string, number>([
        [buildWaterfallAspectKey('fresh_4', items[4].cover_video_url!), 720 / 1280],
        [buildWaterfallAspectKey('detail_6', items[6].video_url!), 1080 / 1920],
        [buildWaterfallAspectKey('photo_7', items[7].image!), 4 / 5],
      ])
      const reflowed = reflowVirtualMasonryLayout(initial, items, measured)
      assertZeroOverlapAndExactHeight(reflowed)

      // Prefix 0..3 (before earliest changed index 4) MUST preserve exact object identity!
      for (let i = 0; i < 4; i += 1) {
        assert.strictEqual(reflowed.rects[i], initial.rects[i])
      }

      // Updated cards have exact 9:16 / 4:5 media heights
      const expected916Height = Math.round(reflowed.colWidth / 0.5625)
      const expected45Height = Math.round(reflowed.colWidth / 0.8)
      assert.equal(reflowed.rects[4].aspect.ratio, 0.5625)
      assert.equal(reflowed.rects[4].mediaHeightPx, expected916Height)
      assert.equal(reflowed.rects[6].aspect.ratio, 0.5625)
      assert.equal(reflowed.rects[6].mediaHeightPx, expected916Height)
      assert.equal(reflowed.rects[7].aspect.ratio, 0.8)
      assert.equal(reflowed.rects[7].mediaHeightPx, expected45Height)

      // Total height grew accurately and matches full fresh recomputation identically
      assert.ok(reflowed.totalHeightPx > initial.totalHeightPx)
      const fullFresh = computeVirtualMasonryLayout(items, metrics, measured)
      assert.deepEqual(reflowed, fullFresh)

      // Visible query remains exact after reflow
      const visible = queryVisibleVirtualIndices(reflowed, 0, 900, {
        abovePx: 200,
        belowPx: 200,
      })
      const bruteForce = reflowed.rects
        .filter((r) => r.bottomPx >= -200 && r.topPx <= 1100)
        .map((r) => r.index)
      assert.deepEqual(visible, bruteForce)
    }
  })

  it('computes accurate scroll anchor compensation ONLY when cards strictly above viewport change height', () => {
    const items = buildMixedCatalog()
    const metrics = { containerWidth: 1120, colCount: 4, gapPx: 20, metaHeightPx: 78 }
    const initial = computeVirtualMasonryLayout(items, metrics)

    // 1. At top of grid (viewportTopPx <= 0): never jumps scroll even when Row 1 grows
    const row1Measured = new Map<string, number>([
      [buildWaterfallAspectKey('fresh_0', items[0].cover_video_url!), 720 / 1280],
    ])
    const afterRow1 = reflowVirtualMasonryLayout(initial, items, row1Measured)
    assert.equal(computeWaterfallScrollAnchorDelta(initial, afterRow1, 0, 900), 0)
    assert.equal(computeWaterfallScrollAnchorDelta(initial, afterRow1, -120, 780), 0)

    // 2. When user is scrolled down to y=900 and only a card BELOW viewport changes -> delta is 0
    const bottomItem = items[20]
    const bottomMeasured = new Map<string, number>([
      [buildWaterfallAspectKey(bottomItem.id, bottomItem.cover_video_url!), 720 / 1280],
    ])
    const afterBottom = reflowVirtualMasonryLayout(initial, items, bottomMeasured)
    assert.equal(computeWaterfallScrollAnchorDelta(initial, afterBottom, 900, 1800), 0)

    // 3. When user is scrolled down so all Row 1 cards are strictly above viewport,
    // and Row 1 expands from 1:1 to 9:16 -> positive delta keeps visible anchor card pinned
    const allRow1Cards = [items[0], items[2]] // both initially 1:1 in Row 1
    const aboveMeasured = new Map<string, number>([
      [buildWaterfallAspectKey(allRow1Cards[0].id, allRow1Cards[0].cover_video_url!), 720 / 1280],
      [buildWaterfallAspectKey(allRow1Cards[1].id, allRow1Cards[1].video_url!), 1080 / 1920],
    ])
    const afterAbove = reflowVirtualMasonryLayout(initial, items, aboveMeasured)
    const scrollTop = 900
    const scrollBottom = 1800
    const deltaY = computeWaterfallScrollAnchorDelta(
      initial,
      afterAbove,
      scrollTop,
      scrollBottom
    )
    assert.ok(deltaY > 0, `Expected positive scroll anchor delta, got ${deltaY}`)
  })

  it('coalesces burst aspect updates into a single reflow and supports bounded LRU caching across pagination/re-entry', () => {
    const flushedBatches: Array<Map<string, number>> = []
    let scheduledTimer: (() => void) | null = null
    let scheduledFrame: (() => void) | null = null

    const batcher = createWaterfallAspectBatcher(
      (batch) => {
        flushedBatches.push(new Map(batch))
      },
      {
        windowMs: 48,
        scheduleTimeout: (cb) => {
          scheduledTimer = cb
          return 1 as unknown as ReturnType<typeof setTimeout>
        },
        cancelTimeout: () => {
          scheduledTimer = null
        },
        scheduleFrame: (cb) => {
          scheduledFrame = cb
          return 1
        },
        cancelFrame: () => {
          scheduledFrame = null
        },
      }
    )

    // Burst of 4 cards resolving back-to-back within the 48ms window
    batcher.enqueue('p1:https://img.365d4u.com/1.mp4', 0.5625)
    batcher.enqueue('p2:https://img.365d4u.com/2.mp4', 0.5625)
    batcher.enqueue('p3:https://img.365d4u.com/3.mp4', 0.8)
    batcher.enqueue('p4:https://img.365d4u.com/4.mp4', 0.5625)
    assert.equal(batcher.pendingCount, 4)
    assert.equal(flushedBatches.length, 0)

    // Fire timer -> schedules rAF -> fire rAF -> exactly ONE batched flush
    assert.ok(scheduledTimer)
    ;(scheduledTimer as () => void)()
    assert.equal(flushedBatches.length, 0)
    assert.ok(scheduledFrame)
    ;(scheduledFrame as () => void)()

    assert.equal(flushedBatches.length, 1)
    assert.equal(flushedBatches[0].size, 4)
    assert.equal(batcher.pendingCount, 0)

    // Cancel discards queued updates cleanly
    batcher.enqueue('p5:https://img.365d4u.com/5.mp4', 0.5625)
    batcher.cancel()
    assert.equal(batcher.pendingCount, 0)

    // Bounded LRU cache eviction & pagination seed
    const cache = createWaterfallAspectCache(3)
    cache.set('a:https://img.365d4u.com/a.mp4', 0.5625)
    cache.set('b:https://img.365d4u.com/b.mp4', 0.8)
    cache.set('c:https://img.365d4u.com/c.mp4', 100 / 1000) // clamped to 0.5
    assert.equal(cache.get('c:https://img.365d4u.com/c.mp4'), 0.5)
    // Touch 'a' so 'b' becomes least-recently-used
    assert.equal(cache.get('a:https://img.365d4u.com/a.mp4'), 0.5625)
    cache.set('d:https://img.365d4u.com/d.mp4', 2000 / 500) // clamped to 1.8; evicts 'b'
    assert.equal(cache.size, 3)
    assert.equal(cache.has('b:https://img.365d4u.com/b.mp4'), false)
    assert.equal(cache.get('d:https://img.365d4u.com/d.mp4'), 1.8)

    // Seeding into a new page / revisited grid hits cache immediately with zero second reflow
    const page1: WaterfallLayoutItem[] = [
      { id: 'a', cover_video_url: 'https://img.365d4u.com/a.mp4' },
    ]
    const page2: WaterfallLayoutItem[] = [
      { id: 'd', cover_video_url: 'https://img.365d4u.com/d.mp4' },
    ]
    const activeMeasured = new Map<string, number>()
    assert.equal(cache.seedInto(page1, activeMeasured), 1)
    const layout1 = computeVirtualMasonryLayout(
      page1,
      { containerWidth: 800, colCount: 2, gapPx: 20, metaHeightPx: 78 },
      activeMeasured
    )
    assert.equal(layout1.rects[0].aspect.ratio, 0.5625)
    assert.equal(needsWaterfallAspectProbe(page1[0], activeMeasured), false)

    assert.equal(cache.seedInto(page2, activeMeasured), 1)
    const layout2 = appendVirtualMasonryLayout(layout1, page2, activeMeasured)
    assert.equal(layout2.rects[1].aspect.ratio, 1.8)
    assertZeroOverlapAndExactHeight(layout2)
  })
})

describe('Landing preview compatibility, DTO projection & component hydration/probing contracts', () => {
  it('preserves cover_video and image dimensions in projectProductCard and mapLandingSummaryToWaterfallCard', () => {
    const projected = projectProductCard({
      id: 'prod_future_dims',
      handle: 'future-dims-piece',
      title: 'Future Dims Piece',
      thumbnail: 'https://img.365d4u.com/c365/future.jpg',
      image_width: 1080,
      image_height: 1080,
      cover_video_url: 'https://img.365d4u.com/c365/future.mp4',
      cover_video_width: 720,
      cover_video_height: 1280,
      from_price: '299.00',
      requires_quote: false,
    })
    assert.ok(projected)
    assert.equal(projected.cover_video_width, 720)
    assert.equal(projected.cover_video_height, 1280)
    assert.equal(projected.image_width, 1080)
    assert.equal(projected.image_height, 1080)
    assert.deepEqual(computeWaterfallAspectRatio(projected), {
      ratio: 720 / 1280,
      cssAspectRatio: '720 / 1280',
    })

    // Landing preview summary with server cover_video dimensions uses them directly
    const landingSized = mapLandingSummaryToWaterfallCard({
      id: 'prod_land_1',
      handle: 'land-ring-1',
      title: 'Landing Ring 1',
      subtitle: null,
      href: '/product/land-ring-1',
      image: 'https://img.365d4u.com/c365/land-1.webp',
      image_width: 800,
      image_height: 1000,
      hover_image: null,
      cover_video_url: 'https://img.365d4u.com/c365/land-1.mp4',
      cover_video_width: 720,
      cover_video_height: 960,
      detail_video_url: null,
      detail_video_width: null,
      detail_video_height: null,
      media: [],
      categories: [],
      tags: [],
      collections: [],
      currency_code: 'USD',
      price_cents: 19900,
      compare_at_price_cents: null,
      has_from_prefix: false,
      in_stock: true,
      is_ready_to_ship: true,
      requires_quote: false,
      custom_pricing: null,
      availability_status: 'available',
      unavailable_reason: null,
    })
    assert.deepEqual(computeWaterfallAspectRatio(landingSized), {
      ratio: 720 / 960,
      cssAspectRatio: '720 / 960',
    })
    assert.equal(needsWaterfallAspectProbe(landingSized), false)

    // Landing preview summary WITHOUT cover_video dimensions probes dynamically
    const landingUnsized = mapLandingSummaryToWaterfallCard({
      id: 'prod_land_2',
      handle: 'land-ring-2',
      title: 'Landing Ring 2',
      subtitle: null,
      href: '/product/land-ring-2',
      image: 'https://img.365d4u.com/c365/land-2.webp',
      image_width: 1080,
      image_height: 1080,
      hover_image: null,
      cover_video_url: 'https://img.365d4u.com/c365/land-2.mp4',
      cover_video_width: null,
      cover_video_height: null,
      detail_video_url: null,
      detail_video_width: null,
      detail_video_height: null,
      media: [],
      categories: [],
      tags: [],
      collections: [],
      currency_code: 'USD',
      price_cents: 24900,
      compare_at_price_cents: null,
      has_from_prefix: false,
      in_stock: true,
      is_ready_to_ship: true,
      requires_quote: false,
      custom_pricing: null,
      availability_status: 'available',
      unavailable_reason: null,
    })
    assert.deepEqual(computeWaterfallAspectRatio(landingUnsized), {
      ratio: 1,
      cssAspectRatio: '1 / 1',
    })
    assert.equal(needsWaterfallAspectProbe(landingUnsized), true)
  })

  it('enforces SSR hydration safety, strict video-vs-poster isolation, metadata-only probing, and zero backdrop-blur in UI components', () => {
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')

    const coverVideoSrc = stripComments(
      readFileSync(
        path.join(WEB_ROOT, 'src/components/storefront/CardCoverVideo.tsx'),
        'utf8'
      )
    )
    const waterfallCardSrc = stripComments(
      readFileSync(
        path.join(WEB_ROOT, 'src/components/catalog/WaterfallProductCard.tsx'),
        'utf8'
      )
    )
    const waterfallGridSrc = stripComments(
      readFileSync(
        path.join(WEB_ROOT, 'src/components/catalog/CategoryWaterfallGrid.tsx'),
        'utf8'
      )
    )

    // Zero backdrop-blur across all touched components (365D4U solid monochrome redline)
    for (const [name, src] of [
      ['CardCoverVideo.tsx', coverVideoSrc],
      ['WaterfallProductCard.tsx', waterfallCardSrc],
      ['CategoryWaterfallGrid.tsx', waterfallGridSrc],
    ] as const) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `Unexpected backdrop-blur/filter in ${name}`
      )
    }

    // CardCoverVideo: metadata preload gated on probeAspectRatio && shouldMount, reports via onLoadedMetadata only
    assert.ok(coverVideoSrc.includes('probeAspectRatio'))
    assert.ok(coverVideoSrc.includes("shouldPreloadMetadata ? 'metadata' : 'none'"))
    assert.ok(coverVideoSrc.includes('onLoadedMetadata='))
    assert.ok(coverVideoSrc.includes('video.videoWidth'))
    assert.ok(coverVideoSrc.includes('video.videoHeight'))

    // WaterfallProductCard: image onLoad aspect reporting strictly gated on !hasVideo (`needsImageAspectProbe`)
    assert.ok(waterfallCardSrc.includes('!hasVideo && !hasAnyProductVideo && allowNaturalAspectProbe'))
    assert.ok(waterfallCardSrc.includes('needsImageAspectProbe'))
    assert.ok(waterfallCardSrc.includes('onLoadedMetadata='))
    assert.ok(waterfallCardSrc.includes('probeAspectRatio={needsCoverAspectProbe}'))

    // CategoryWaterfallGrid: SSR flat grid uses deterministic computeWaterfallAspectRatio without client cache,
    // while client hydration seeds cache inside useIsomorphicLayoutEffect and reflows with scroll anchor compensation
    assert.ok(waterfallGridSrc.includes('aspect={computeWaterfallAspectRatio(product, resolvedCardStyle.aspect_ratio)}'))
    assert.ok(waterfallGridSrc.includes('sharedWaterfallAspectCache.seedInto'))
    assert.ok(waterfallGridSrc.includes('target.url !== mediaUrl'))
    assert.ok(waterfallGridSrc.includes('reflowVirtualMasonryLayout'))
    assert.ok(waterfallGridSrc.includes('computeWaterfallScrollAnchorDelta'))
    assert.ok(waterfallGridSrc.includes('window.scrollBy(0, delta)'))
  })

  it('cooperates cleanly with Item 548 card_style, density, columns, computeWaterfallMetaHeightPx, and fixed aspect overrides', () => {
    const coverUrl = 'https://img.365d4u.com/c365/item548-cover-9x16.mp4'
    const item: WaterfallLayoutItem = {
      id: 'prod_548_coexist',
      image: 'https://img.365d4u.com/c365/item548-poster-1x1.jpg',
      cover_video_url: coverUrl,
    }
    const measured = new Map<string, number>([
      [buildWaterfallAspectKey(item.id, coverUrl), 720 / 1280],
    ])

    // Fixed aspect presets (1:1 / 4:5 / 3:4) disable probing and lock ratio even when measuredRatios has 9:16
    for (const [override, expectedRatio] of [
      ['1:1', 1],
      ['4:5', 0.8],
      ['3:4', 0.75],
    ] as const) {
      assert.equal(needsWaterfallAspectProbe(item, undefined, override), false)
      assert.equal(computeWaterfallAspectRatio(item, override, measured).ratio, expectedRatio)
    }

    // Natural preset with Item 548 hairline cardStyle + airy density + 3-col desktop reflows with exact computeWaterfallMetaHeightPx
    const hairlineStyle = resolveProductCardStyle({
      preset: 'atelier_default',
      aspect_ratio: 'natural',
      surface: 'hairline',
      title_lines: 2,
    })
    const metaHeightPx = computeWaterfallMetaHeightPx(hairlineStyle, 1280)
    const gapPx = getWaterfallDensityGapPx('airy', 1280)
    const initial = computeVirtualMasonryLayout([item], {
      containerWidth: 1000,
      colCount: 3,
      gapPx,
      metaHeightPx,
      aspectOverride: hairlineStyle.aspect_ratio,
    })
    const reflowed = reflowVirtualMasonryLayout(initial, [item], measured)
    assertZeroOverlapAndExactHeight(reflowed)
    assert.equal(reflowed.metrics.metaHeightPx, metaHeightPx)
    assert.equal(reflowed.metrics.gapPx, gapPx)
    assert.equal(reflowed.metrics.aspectOverride, 'natural')
    assert.equal(reflowed.rects[0].aspect.ratio, 0.5625)
    assert.equal(reflowed.rects[0].metaHeightPx, metaHeightPx)
  })
})
