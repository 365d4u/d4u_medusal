import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  appendVirtualMasonryLayout,
  computeVirtualMasonryLayout,
  getWaterfallGapPx,
  getWaterfallMetaHeightPx,
  queryVisibleVirtualIndices,
  reconcileRecycledSlots,
  type RecycledSlot,
} from '../src/lib/waterfall-virtualizer.ts'
import type { WaterfallLayoutItem } from '../src/lib/waterfall-layout.ts'

function buildSyntheticCatalog(count: number, startIndex = 0): WaterfallLayoutItem[] {
  const items: WaterfallLayoutItem[] = []
  for (let i = startIndex; i < startIndex + count; i += 1) {
    const mod = i % 3
    if (mod === 0) {
      // 9:16 portrait video
      items.push({
        id: `prod_${i}`,
        video_url: `https://img.3654u.top/c365/reel_${i}.mp4`,
        video_width: 1080,
        video_height: 1920,
      })
    } else if (mod === 1) {
      // 1:1 square video
      items.push({
        id: `prod_${i}`,
        video_url: `https://img.3654u.top/c365/sq_${i}.mp4`,
        video_width: 1080,
        video_height: 1080,
      })
    } else {
      // Photo-only 1:1 card
      items.push({
        id: `prod_${i}`,
        video_url: null,
        video_width: null,
        video_height: null,
      })
    }
  }
  return items
}

describe('Item 131: Deterministic virtual masonry geometry & append stability', () => {
  it('computes exact pixel coordinates across 2/3/4 columns with monotonic buckets', () => {
    assert.equal(getWaterfallGapPx(390), 14)
    assert.equal(getWaterfallGapPx(768), 16)
    assert.equal(getWaterfallGapPx(1440), 20)
    assert.equal(getWaterfallMetaHeightPx(390), 74)
    assert.equal(getWaterfallMetaHeightPx(1440), 78)

    const items = buildSyntheticCatalog(24)

    for (const cfg of [
      { containerWidth: 358, colCount: 2, gapPx: 14, metaHeightPx: 74 },
      { containerWidth: 720, colCount: 3, gapPx: 16, metaHeightPx: 78 },
      { containerWidth: 932, colCount: 4, gapPx: 20, metaHeightPx: 78 },
    ]) {
      const layout = computeVirtualMasonryLayout(items, cfg)
      const expectedColWidth =
        (cfg.containerWidth - cfg.gapPx * (cfg.colCount - 1)) / cfg.colCount

      assert.equal(layout.colWidth, expectedColWidth)
      assert.equal(layout.rects.length, items.length)
      assert.equal(layout.columnBuckets.length, cfg.colCount)

      // Row 1 maps 1:1 to columns 0..colCount-1 at topPx === 0
      for (let c = 0; c < cfg.colCount; c += 1) {
        const rect = layout.rects[c]
        assert.equal(rect.index, c)
        assert.equal(rect.column, c)
        assert.equal(rect.topPx, 0)
        assert.equal(rect.leftPx, c * (expectedColWidth + cfg.gapPx))
        assert.equal(rect.widthPx, expectedColWidth)
        assert.equal(rect.metaHeightPx, cfg.metaHeightPx)
        assert.equal(rect.heightPx, rect.mediaHeightPx + cfg.metaHeightPx)
        assert.equal(rect.bottomPx, rect.topPx + rect.heightPx)
      }

      // Per-column buckets are strictly monotonically increasing with exact gapPx spacing
      for (let c = 0; c < cfg.colCount; c += 1) {
        const bucket = layout.columnBuckets[c]
        assert.ok(bucket.length > 0)
        for (let i = 1; i < bucket.length; i += 1) {
          assert.equal(bucket[i].topPx, bucket[i - 1].bottomPx + cfg.gapPx)
          assert.ok(bucket[i].bottomPx > bucket[i - 1].bottomPx)
        }
        assert.equal(
          layout.columnHeights[c],
          bucket[bucket.length - 1].bottomPx
        )
      }

      assert.equal(layout.totalHeightPx, Math.max(...layout.columnHeights))
    }
  })

  it('appends new pages incrementally without mutating or reshuffling any previously positioned rect', () => {
    const metrics = {
      containerWidth: 932,
      colCount: 4,
      gapPx: 20,
      metaHeightPx: 78,
    }
    const page1 = buildSyntheticCatalog(24, 0)
    const page2 = buildSyntheticCatalog(24, 24)
    const page3 = buildSyntheticCatalog(24, 48)

    const layout1 = computeVirtualMasonryLayout(page1, metrics)
    const page1Snapshot = layout1.rects.map((r) => ({ ...r }))
    const page1Refs = layout1.rects.slice()

    const layout2 = appendVirtualMasonryLayout(layout1, page2)
    const layout3 = appendVirtualMasonryLayout(layout2, page3)
    const fullLayout = computeVirtualMasonryLayout(
      [...page1, ...page2, ...page3],
      metrics
    )

    // Existing rects keep exact same coordinates AND exact same object identity (React.memo stability)
    for (let i = 0; i < page1.length; i += 1) {
      assert.strictEqual(layout2.rects[i], page1Refs[i])
      assert.strictEqual(layout3.rects[i], page1Refs[i])
      assert.deepEqual(layout3.rects[i], page1Snapshot[i])
    }

    // Incremental append matches full layout calculation identically
    assert.equal(layout3.rects.length, 72)
    assert.equal(layout3.totalHeightPx, fullLayout.totalHeightPx)
    assert.deepEqual(layout3.columnHeights, fullLayout.columnHeights)
    assert.deepEqual(layout3.rects, fullLayout.rects)
  })
})

describe('Item 131: O(log N) per-column visible window query', () => {
  it('matches linear brute-force scan identically across 600 items at top, middle, and bottom offsets', () => {
    const items = buildSyntheticCatalog(600)
    const layout = computeVirtualMasonryLayout(items, {
      containerWidth: 932,
      colCount: 4,
      gapPx: 20,
      metaHeightPx: 78,
    })

    const overscan = { abovePx: 700, belowPx: 900 }
    const viewportHeight = 900
    const sampleScrollTops = [
      -200,
      0,
      450,
      2500,
      Math.floor(layout.totalHeightPx * 0.25),
      Math.floor(layout.totalHeightPx * 0.5),
      Math.floor(layout.totalHeightPx * 0.75),
      Math.max(0, layout.totalHeightPx - viewportHeight),
      layout.totalHeightPx + 5000,
    ]

    for (const scrollTop of sampleScrollTops) {
      const viewportBottom = scrollTop + viewportHeight
      const fastResult = queryVisibleVirtualIndices(
        layout,
        scrollTop,
        viewportBottom,
        overscan
      )

      const rangeStart = scrollTop - overscan.abovePx
      const rangeEnd = viewportBottom + overscan.belowPx
      const bruteForce = layout.rects
        .filter((r) => r.bottomPx >= rangeStart && r.topPx <= rangeEnd)
        .map((r) => r.index)

      assert.deepEqual(
        fastResult,
        bruteForce,
        `Mismatch at scrollTop=${scrollTop}`
      )
    }

    // Sanity check: even with 600 items loaded, visible window stays tightly bounded
    const midVisible = queryVisibleVirtualIndices(
      layout,
      Math.floor(layout.totalHeightPx * 0.5),
      Math.floor(layout.totalHeightPx * 0.5) + viewportHeight,
      overscan
    )
    assert.ok(midVisible.length >= 16 && midVisible.length <= 40, `Expected 16..40 visible items, got ${midVisible.length}`)
  })
})

describe('Item 131: True fixed-slot DOM recycling pool allocator', () => {
  it('retains still-visible slots stickily, reuses freed slotIds, bounds pool size across 500-item sweep, and parks idle tail slots cleanly', () => {
    const items = buildSyntheticCatalog(500)
    const layout = computeVirtualMasonryLayout(items, {
      containerWidth: 932,
      colCount: 4,
      gapPx: 20,
      metaHeightPx: 78,
    })

    const overscan = { abovePx: 700, belowPx: 900 }
    const viewportHeight = 900

    // Initial render at y = 0
    const initialVisible = queryVisibleVirtualIndices(
      layout,
      0,
      viewportHeight,
      overscan
    )
    let slots: RecycledSlot[] = reconcileRecycledSlots([], initialVisible)
    assert.equal(slots.length, initialVisible.length)
    assert.equal(slots[0].slotId, 0)
    const initialSlot0Item = slots[0].itemIndex
    assert.equal(initialSlot0Item, 0)

    // Small scroll delta with identical visible set returns the EXACT same array reference (0 React re-renders!)
    const sameSlots = reconcileRecycledSlots(slots, initialVisible)
    assert.strictEqual(sameSlots, slots)

    // Step forward through the entire 500-item catalog in 300px increments
    let maxPoolSize = slots.length
    let observedSlot0Reuse = false

    for (let y = 300; y <= layout.totalHeightPx; y += 300) {
      const prevSlots = slots
      const prevByItem = new Map<number, number>()
      for (const s of prevSlots) {
        if (s.itemIndex !== null) prevByItem.set(s.itemIndex, s.slotId)
      }

      const visible = queryVisibleVirtualIndices(
        layout,
        y,
        y + viewportHeight,
        overscan
      )
      const visibleSet = new Set(visible)
      slots = reconcileRecycledSlots(prevSlots, visible)

      if (slots.length > maxPoolSize) {
        maxPoolSize = slots.length
      }

      // 1. Every visible item is assigned to exactly one slot (no duplicates, no misses)
      const assignedItems = slots
        .map((s) => s.itemIndex)
        .filter((idx): idx is number => idx !== null)
      assert.equal(assignedItems.length, visible.length)
      assert.equal(new Set(assignedItems).size, visible.length)
      for (const idx of assignedItems) {
        assert.ok(visibleSet.has(idx))
      }

      // 2. Sticky retention: every item that stayed visible MUST keep its exact prior slotId
      for (const s of slots) {
        if (s.itemIndex !== null && prevByItem.has(s.itemIndex)) {
          assert.equal(
            s.slotId,
            prevByItem.get(s.itemIndex),
            `Item ${s.itemIndex} moved slots unexpectedly at y=${y}`
          )
        }
      }

      // 3. Slot IDs remain unique and stable (never destroyed)
      const slotIds = slots.map((s) => s.slotId)
      assert.equal(new Set(slotIds).size, slots.length)

      // 4. Track true reuse of slot 0 for a new itemIndex
      const slot0 = slots.find((s) => s.slotId === 0)
      assert.ok(slot0, 'slotId 0 must remain permanently in the pool')
      if (slot0.itemIndex !== null && slot0.itemIndex !== initialSlot0Item) {
        observedSlot0Reuse = true
      }
    }

    assert.ok(
      observedSlot0Reuse,
      'Expected slotId 0 to be recycled to a new product during deep scroll'
    )
    assert.ok(
      maxPoolSize <= 40,
      `Expected bounded pool size <= 40 across 500 items, got ${maxPoolSize}`
    )

    // Near bottom of catalog, excess slots are parked cleanly with itemIndex: null (no destruction)
    const bottomVisible = queryVisibleVirtualIndices(
      layout,
      layout.totalHeightPx - 200,
      layout.totalHeightPx + 700,
      overscan
    )
    const parkedSlots = reconcileRecycledSlots(slots, bottomVisible)
    assert.equal(parkedSlots.length, slots.length)
    const nullCount = parkedSlots.filter((s) => s.itemIndex === null).length
    assert.ok(
      nullCount > 0,
      'Expected unused slots near catalog tail to be cleanly parked with itemIndex: null'
    )

    // Scrolling all the way back to y = 0 reuses parked/freed slots without growing pool size
    const backToTopSlots = reconcileRecycledSlots(parkedSlots, initialVisible)
    assert.equal(backToTopSlots.length, parkedSlots.length)
    const topAssigned = new Set(
      backToTopSlots
        .map((s) => s.itemIndex)
        .filter((idx): idx is number => idx !== null)
    )
    for (const idx of initialVisible) {
      assert.ok(topAssigned.has(idx))
    }
  })
})
