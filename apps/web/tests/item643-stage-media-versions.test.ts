import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { StoreUnifiedOrderDetail } from '../src/lib/account-api.ts'
import { sanitizePreviewPayloadMedia } from '../src/lib/preview-orders-bff.ts'
import {
  projectUnifiedOrderDisplay,
  resolveSelectedStageMediaVersion,
  sanitizeUnifiedOrderForPreview,
} from '../src/lib/store-unified-orders-ui.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_SRC = path.resolve(THIS_DIR, '../src')

function makeBespokeOrder(
  overrides: Partial<Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'bespoke' }>> = {}
): Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'bespoke' }> {
  return {
    id: 'ORD_STAGE_VER_01',
    order_no: 'CD26DEC0200',
    legacy_order_no: null,
    title: '18K Sapphire Halo Ring',
    preview_url: 'https://img.3654u.top/c365/order-media/stages/sketch/202612/preview.webp',
    status: 'active',
    created_at: '2026-12-20T10:00:00.000Z',
    currency_code: 'usd',
    minor_digits: 2,
    product_total_cents: '150000',
    shipping_fee_cents: '0',
    adjustment_cents: '0',
    grand_total_cents: '150000',
    total_paid_cents: '75000',
    balance_cents: '75000',
    paid_ratio_bps: 5000,
    shipping_carrier: null,
    tracking_number: null,
    shipping_at: null,
    delivered_at: null,
    fulfillment_mode: 'bespoke',
    current_stage: 'production',
    milestones: {
      sketch: '2026-12-20T12:00:00.000Z',
      cad: '2026-12-21T12:00:00.000Z',
      production: '2026-12-22T12:00:00.000Z',
      ready: null,
      shipping: null,
      delivered: null,
    },
    thresholds: null,
    items: [{ title: '18K Sapphire Halo Ring', sku: null, quantity: '1' }],
    payments: [{ kind: 'paid', amount_cents: '75000', occurred_at: '2026-12-20T10:05:00.000Z' }],
    pending_payments: [],
    stage_media: {
      sketch: [{ type: 'image', url: 'https://img.3654u.top/legacy-sketch.jpg' }],
      cad: [],
      production: [],
      finished: [],
    },
    ...overrides,
  }
}

test('storefront prefers 5-bucket stage_media_groups, defaults to latest version, supports switching versions, and hides empty buckets', () => {
  const order = makeBespokeOrder({
    stage_media_groups: [
      {
        bucket: 'sketch',
        // Intentionally unsorted to verify descending normalization
        versions: [
          {
            version_no: 1,
            media: [
              {
                type: 'image',
                url: 'https://img.3654u.top/c365/order-media/stages/sketch/202612/v1.webp',
                version_no: 1,
              },
            ],
          },
          {
            version_no: 2,
            media: [
              {
                type: 'image',
                url: 'https://img.3654u.top/c365/order-media/stages/sketch/202612/v2a.webp',
                version_no: 2,
              },
              {
                type: 'image',
                url: 'https://img.3654u.top/c365/order-media/stages/sketch/202612/v2b.webp',
                version_no: 2,
              },
            ],
          },
        ],
      },
      { bucket: 'cad', versions: [] },
      {
        bucket: 'wax',
        versions: [
          {
            version_no: 1,
            media: [
              {
                type: 'image',
                url: 'https://img.3654u.top/c365/order-media/stages/wax/202612/wax1.webp',
                version_no: 1,
              },
            ],
          },
        ],
      },
      {
        bucket: 'casting',
        versions: [
          {
            version_no: 1,
            media: [
              {
                type: 'video',
                url: 'https://img.3654u.top/c365/order-media/stages/casting/202612/cast1.mp4',
                version_no: 1,
              },
            ],
          },
        ],
      },
      { bucket: 'finished', versions: [] },
    ],
  })

  const display = projectUnifiedOrderDisplay(order, { readOnlyPreview: false })
  assert.equal(display.showStageMedia, true)
  assert.deepEqual(
    display.stageMediaGroups.map((g) => [g.stage, g.label]),
    [
      ['sketch', '2D Design'],
      ['wax', 'Wax Mold'],
      ['casting', 'Silver Mold'],
    ]
  )

  // Sketch defaults to latest version (v2) with 2 images, and can switch to v1
  const sketchGroup = display.stageMediaGroups[0]
  assert.deepEqual(
    sketchGroup.versions.map((v) => v.versionNo),
    [2, 1]
  )
  assert.equal(sketchGroup.media.length, 2)
  assert.equal(
    sketchGroup.media[0].url,
    'https://img.3654u.top/c365/order-media/stages/sketch/202612/v2a.webp'
  )

  const defaultSelected = resolveSelectedStageMediaVersion(sketchGroup, undefined)
  assert.equal(defaultSelected.versionNo, 2)
  assert.equal(defaultSelected.media.length, 2)

  const switchedV1 = resolveSelectedStageMediaVersion(sketchGroup, 1)
  assert.equal(switchedV1.versionNo, 1)
  assert.equal(switchedV1.media.length, 1)
  assert.equal(
    switchedV1.media[0].url,
    'https://img.3654u.top/c365/order-media/stages/sketch/202612/v1.webp'
  )

  // Unknown version falls back to latest (v2)
  assert.equal(resolveSelectedStageMediaVersion(sketchGroup, 99).versionNo, 2)

  // Ensure zero internal staff fields leak onto projected media/versions
  const serialized = JSON.stringify(display.stageMediaGroups)
  assert.equal(/revision_note|created_by|uploaded_by|is_visible/.test(serialized), false)
})

test('storefront falls back cleanly to legacy flat stage_media when stage_media_groups is absent', () => {
  const legacyOrder = makeBespokeOrder({
    stage_media_groups: undefined,
    stage_media: {
      sketch: [{ type: 'image', url: 'https://img.3654u.top/old-sketch.jpg' }],
      cad: [],
      production: [{ type: 'video', url: 'https://img.3654u.top/old-cast.mp4' }],
      finished: [{ type: 'image', url: 'https://img.3654u.top/old-finished.jpg' }],
    },
  })

  const display = projectUnifiedOrderDisplay(legacyOrder, { readOnlyPreview: false })
  assert.equal(display.showStageMedia, true)
  assert.deepEqual(
    display.stageMediaGroups.map((g) => g.stage),
    ['sketch', 'production', 'finished']
  )
  assert.equal(display.stageMediaGroups[0].versions.length, 1)
  assert.equal(display.stageMediaGroups[0].versions[0].versionNo, 1)
})

test('read-only preview sanitizes untrusted URLs and strips internal fields inside stage_media_groups', () => {
  const rawWithLeaks = {
    order: {
      ...makeBespokeOrder(),
      stage_media_groups: [
        {
          bucket: 'sketch',
          versions: [
            {
              version_no: 2,
              revision_note: 'SECRET STAFF NOTE',
              created_by: 'staff_007',
              media: [
                {
                  type: 'image',
                  url: 'https://img.3654u.top/c365/order-media/stages/sketch/202612/good.webp',
                  version_no: 2,
                  uploaded_by: 'staff_007',
                },
                {
                  type: 'image',
                  url: 'https://evil.example/tracker.webp',
                  version_no: 2,
                },
              ],
            },
            {
              version_no: 1,
              media: [
                {
                  type: 'image',
                  url: 'https://evil.example/only-bad.webp',
                  version_no: 1,
                },
              ],
            },
          ],
        },
      ],
    },
  }

  const sanitizedBff = sanitizePreviewPayloadMedia(rawWithLeaks) as {
    order: Extract<StoreUnifiedOrderDetail, { fulfillment_mode: 'bespoke' }>
  }
  const sketchGroupBff = sanitizedBff.order.stage_media_groups?.find((g) => g.bucket === 'sketch')
  assert.ok(sketchGroupBff)
  assert.equal(sketchGroupBff.versions.length, 1)
  assert.equal(sketchGroupBff.versions[0].version_no, 2)
  assert.deepEqual(sketchGroupBff.versions[0].media, [
    {
      type: 'image',
      url: 'https://img.3654u.top/c365/order-media/stages/sketch/202612/good.webp',
      version_no: 2,
    },
  ])
  assert.equal(JSON.stringify(sanitizedBff.order.stage_media_groups).includes('SECRET STAFF NOTE'), false)
  assert.equal(JSON.stringify(sanitizedBff.order.stage_media_groups).includes('staff_007'), false)

  const sanitizedClient = sanitizeUnifiedOrderForPreview(
    rawWithLeaks.order as unknown as StoreUnifiedOrderDetail
  )
  assert.equal(sanitizedClient.fulfillment_mode, 'bespoke')
  if (sanitizedClient.fulfillment_mode === 'bespoke') {
    const sketch = sanitizedClient.stage_media_groups?.find((g) => g.bucket === 'sketch')
    assert.equal(sketch?.versions.length, 1)
    assert.equal(sketch?.versions[0].media.length, 1)
  }
})

test('UnifiedOrderDetailView renders multi-version selector with solid surfaces and zero internal staff fields', () => {
  const src = readFileSync(
    path.join(WEB_SRC, 'components/account/UnifiedOrderDetailView.tsx'),
    'utf8'
  )
  const forbiddenBackdropRe = new RegExp('backdrop' + '-(?:blur|filter)', 'i')
  assert.equal(forbiddenBackdropRe.test(src), false)
  assert.equal(/\bR2\b|预签名|\bpresign\b|\bCanvas\b|mediabunny|\bcroper\b/i.test(src), false)
  assert.equal(/revision_note|created_by|uploaded_by|is_visible/.test(src), false)
  assert.equal(src.includes('unified-media-version-tabs-'), true)
  assert.equal(src.includes('unified-media-version-tab-'), true)
  assert.equal(src.includes('resolveSelectedStageMediaVersion'), true)
  assert.equal(src.includes('aspect-[4/5]'), true)

  const mediaSrc = readFileSync(
    path.join(WEB_SRC, 'components/account/StudioOrderMedia.tsx'),
    'utf8'
  )
  const trackSrc = readFileSync(
    path.join(WEB_SRC, 'components/track/OrderTrackView.tsx'),
    'utf8'
  )
  assert.equal(forbiddenBackdropRe.test(mediaSrc), false)
  assert.equal(forbiddenBackdropRe.test(trackSrc), false)
  assert.equal(mediaSrc.includes('object-contain'), true)
  assert.equal(mediaSrc.includes('object-cover'), false)
  assert.equal(mediaSrc.includes('absolute inset-0'), true)
  assert.equal(mediaSrc.includes('max-h-full max-w-full'), true)
  assert.equal(trackSrc.includes('aspect-[4/5]'), true)
})
