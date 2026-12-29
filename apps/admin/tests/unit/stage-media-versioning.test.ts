import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  DIRECT_UPLOAD_CACHE_CONTROL,
  MAX_STAGE_MEDIA_PER_VERSION,
  ORDER_STAGE_MEDIA_BUCKETS,
  orderStageMediaKey,
  type OrderStageMediaCommitRequest,
  type OrderStageMediaGroup,
  type OrderStageMediaPresignRequest,
  type OrderStageMediaPresignResponse,
  type OrderStageMediaResponse,
  type UnifiedOrder,
} from '@d4u/contracts'
import { AdminApiError } from '../../src/lib/api-client.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import type { BrowserImagePreprocessRuntime } from '../../src/lib/browser-image-preprocess.ts'
import type { BrowserVideoPreprocessRuntime } from '../../src/lib/browser-video-preprocess.ts'
import {
  computeBlobSha256Hex,
  detectStageMediaKind,
  formatStageMediaUploadProgress,
  sha256HexFallback,
  uploadOrderStageMediaDirect,
  type StageMediaUploadProgressEvent,
} from '../../src/lib/stage-media-upload.ts'
import {
  computeStageVersionCapacity,
  formatUnifiedOrderError,
  isStageMediaConflictError,
  resolveAdminStageMediaGroups,
  resolveStageVersionVisibility,
  translateStageMediaBucket,
} from '../../src/lib/unified-orders-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

const VALID_ORD_ID = 'ORD_0123456789ABCDEF0123456789ABCDEF'
const VALID_MEDIA_ID = 'OSM_ABCDEF0123456789ABCDEF0123456789'
const TEST_R2_HOST = `${'a'.repeat(32)}.r2.cloudflarestorage.com`

function makeMinimalFastStartMp4Bytes(): Uint8Array {
  // Valid ISO BMFF boxes: ftyp (16 bytes) + moov (8 bytes) + mdat (12 bytes) = 36 bytes
  const bytes = new Uint8Array(36)
  const view = new DataView(bytes.buffer)
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < 4; i += 1) bytes[offset + i] = tag.charCodeAt(i)
  }
  view.setUint32(0, 16, false)
  writeTag(4, 'ftyp')
  writeTag(8, 'isom')
  view.setUint32(12, 0x200, false)

  view.setUint32(16, 8, false)
  writeTag(20, 'moov')

  view.setUint32(24, 12, false)
  writeTag(28, 'mdat')
  view.setUint32(32, 0xdeadbeef, false)
  return bytes
}

function makeOrder(overrides: Partial<UnifiedOrder> = {}): UnifiedOrder {
  return {
    id: VALID_ORD_ID,
    order_no: 'CD26DEC0100',
    legacy_order_no: null,
    customer_no: 'CUS10001',
    medusa_order_id: null,
    origin: 'website_admin',
    fulfillment_mode: 'bespoke',
    title: '18K Custom Diamond Ring',
    status: 'active',
    preview_url: null,
    currency_code: 'usd',
    minor_digits: 2,
    product_total_cents: '120000',
    shipping_fee_cents: '0',
    adjustment_cents: '0',
    grand_total_cents: '120000',
    total_paid_cents: '60000',
    paid_ratio_bps: 5000,
    current_stage: 'sketch',
    is_test: false,
    version: 1,
    created_at: '2026-12-24T08:00:00.000Z',
    updated_at: '2026-12-24T08:00:00.000Z',
    threshold_policy_code: 'policy_b_default',
    threshold_policy_snapshot_json: null,
    custom_stage_thresholds_json: null,
    spec_json: null,
    sketch_at: '2026-12-24T08:00:00.000Z',
    cad_at: null,
    production_at: null,
    ready_at: null,
    shipping_at: null,
    delivered_at: null,
    shipping_carrier: null,
    tracking_number: null,
    tracking_url: null,
    ...overrides,
  }
}

test('proxy-guard strictly allowlists the 5 stage-media routes and rejects extra segments, traversal, and disallowed methods', () => {
  const validRoutes: Array<{
    segments: string[]
    expectedPath: string
    allowedMethod: 'POST' | 'PATCH'
    allowHeader: string
    allowDelete?: boolean
    rejectedMethods: string[]
  }> = [
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', 'versions'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/versions`,
      allowedMethod: 'POST',
      allowHeader: 'POST',
      rejectedMethods: ['GET', 'PATCH', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', 'versions', 'visibility'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/versions/visibility`,
      allowedMethod: 'PATCH',
      allowHeader: 'PATCH',
      rejectedMethods: ['GET', 'POST', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', 'presign'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/presign`,
      allowedMethod: 'POST',
      allowHeader: 'POST',
      rejectedMethods: ['GET', 'PATCH', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media`,
      allowedMethod: 'POST',
      allowHeader: 'POST',
      rejectedMethods: ['GET', 'PATCH', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', VALID_MEDIA_ID],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/${VALID_MEDIA_ID}`,
      allowedMethod: 'PATCH',
      allowHeader: 'PATCH, DELETE',
      allowDelete: true,
      rejectedMethods: ['GET', 'POST', 'PUT'],
    },
  ]

  for (const route of validRoutes) {
    const segRes = validateAdminProxySegments(route.segments)
    assert.equal(segRes.ok, true, `Expected ${route.segments.join('/')} to pass segment guard`)
    if (!segRes.ok) continue
    assert.equal(segRes.adminPath, route.expectedPath)

    const okMethod = validateAdminProxyMethod('unified-orders', segRes.adminPath, route.allowedMethod)
    assert.equal(okMethod.ok, true, `Expected ${route.allowedMethod} ${segRes.adminPath} to pass`)

    if (route.allowDelete) {
      assert.ok(validateAdminProxyMethod('unified-orders', segRes.adminPath, 'DELETE').ok)
    }
    for (const badMethod of route.rejectedMethods) {
      const badRes = validateAdminProxyMethod('unified-orders', segRes.adminPath, badMethod)
      assert.equal(
        badRes.ok,
        false,
        `Expected ${badMethod} ${segRes.adminPath} to be rejected with 405`
      )
      if (!badRes.ok) {
        assert.equal(badRes.status, 405)
        assert.equal(badRes.allow, route.allowHeader)
      }
    }
  }

  const blockedSegments: string[][] = [
    ['unified-orders', 'stage-media'],
    ['unified-orders', 'stage-media', 'versions'],
    ['unified-orders', 'stage-media', 'versions', 'visibility'],
    ['unified-orders', 'stage-media', 'presign'],
    ['unified-orders', 'pricing', 'stage-media'],
    ['unified-orders', 'pricing', 'stage-media', 'versions', 'visibility'],
    ['unified-orders', 'products', 'stage-media', 'presign'],
    ['unified-orders', 'manual-refunds', 'stage-media', VALID_MEDIA_ID],
    ['unified-orders', VALID_ORD_ID, 'stage-media', 'versions', 'extra'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', 'versions', 'visibility', 'extra'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', 'presign', 'extra'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', VALID_MEDIA_ID, 'extra'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', '..'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', '%2e%2e'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', '-invalid-leading-dash'],
    ['unified-orders', VALID_ORD_ID, 'stage-media', `${VALID_MEDIA_ID}?foo=bar`],
    ['unified-orders', VALID_ORD_ID, 'stage-media', `${VALID_MEDIA_ID}#hash`],
    ['unified-orders', '-bad-order-id', 'stage-media'],
  ]

  for (const segs of blockedSegments) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be blocked`)
  }
})

test('SHA-256 helpers (WebCrypto and pure-JS fallback) match standard SHA-256 across empty, short, and multi-block inputs', async () => {
  const samples = [
    new Uint8Array(0),
    new TextEncoder().encode('abc'),
    new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    Uint8Array.from({ length: 2048 }, (_, i) => (i * 31 + 17) & 0xff),
  ]

  for (const bytes of samples) {
    const expected = createHash('sha256').update(bytes).digest('hex')
    assert.equal(sha256HexFallback(bytes), expected)
    assert.equal(await computeBlobSha256Hex(new Blob([bytes])), expected)
  }
})

test('standard Flow orders recover missing stages from finished-only groups and flat media', () => {
  const order = makeOrder({ origin: 'legacy_flow', fulfillment_mode: 'standard', current_stage: 'production' })
  const finished = resolveAdminStageMediaGroups(order).find(g => g.bucket === 'finished')!
  const sketch: OrderStageMediaResponse['media'] = {
    id: VALID_MEDIA_ID, gallery_kind: 'sketch', media_type: 'image', media_role: 'orig',
    media_url: 'https://img.3654u.top/sketch.webp', crop_index: null, sort_order: 0,
    captured_at: null, snapshot_at: order.updated_at, version_no: 2, stage_version_id: 'OSV_2',
    uploaded_by: 'staff-1', is_visible: true,
  }
  const groups = resolveAdminStageMediaGroups({
    ...order, stage_media_groups: [finished], stage_media: [sketch],
  })
  assert.deepEqual(groups.map(g => g.bucket), [...ORDER_STAGE_MEDIA_BUCKETS])
  assert.ok(groups.every(g => g.unlocked && !g.lock_reason_code && !g.lock_reason_message))
  assert.deepEqual(groups[4], finished)
  assert.deepEqual(groups[0].versions.map(v => v.version_no), [2, 1])
  assert.deepEqual(groups[0].versions[0].media, [sketch])
  assert.equal(groups[0].latest_version_no, 2)
  assert.deepEqual(groups.map(g => g.can_create_version), [true, false, false, false, false])
  assert.equal(groups[1].versions[0].version_no, 1)

  const stale = {
    ...groups[0],
    unlocked: false,
    lock_reason_code: 'PREVIOUS_PRODUCTION_STEP_REQUIRED' as const,
    lock_reason_message: 'Legacy lock',
    can_create_version: false,
  }
  const restored = resolveAdminStageMediaGroups({ ...order, stage_media_groups: [stale] })
  assert.deepEqual(restored[0], groups[0])
  const hidden = { ...sketch, is_visible: false }
  const versions = [{ ...stale.versions[0], media: [hidden] }, stale.versions[1]]
  const result = resolveAdminStageMediaGroups({
    ...order, stage_media_groups: [{ ...stale, versions, media_count: 0 }], stage_media: [sketch],
  })
  assert.deepEqual(result[0].versions, versions)
  assert.equal(result[0].unlocked, true)
  assert.equal(result[0].can_create_version, false)
})

test('stale cancellation locks are discarded for every standard order status', () => {
  const order = makeOrder({ origin: 'legacy_flow', fulfillment_mode: 'standard', current_stage: 'shipping' })
  const unlocked = resolveAdminStageMediaGroups(order)
  const locked = unlocked.map(group => ({
    ...group, unlocked: false, lock_reason_code: 'STAGE_NOT_REACHED' as const, lock_reason_message: '订单已取消',
  }))
  for (const status of ['active', 'shipping', 'shipped', 'completed', 'delivered', 'cancelled', 'canceled']) {
    const groups = resolveAdminStageMediaGroups({ ...order, status, stage_media_groups: locked })
    assert.deepEqual(groups, unlocked)
    assert.ok(groups.every(g => g.unlocked && !g.lock_reason_code && !g.lock_reason_message))
    assert.ok(groups.every(g => !g.can_create_version))
  }
})

test('both modes support all media buckets independently of progress', () => {
  for (const current_stage of [null, 'sketch', 'cad', 'production', 'ready', 'shipping', 'delivered'] as const) {
    const order = makeOrder({ current_stage })
    const groups = resolveAdminStageMediaGroups({ ...order, stage_media: [] })
    assert.deepEqual(groups.map(g => g.bucket), [...ORDER_STAGE_MEDIA_BUCKETS])
    assert.ok(groups.every(g => g.unlocked && !g.lock_reason_code && !g.lock_reason_message))
    assert.ok(groups.every(g => !g.can_create_version && g.max_items_per_version === (g.bucket === 'finished' ? 15 : MAX_STAGE_MEDIA_PER_VERSION)))
    const standard = resolveAdminStageMediaGroups({ ...order, fulfillment_mode: 'standard', stage_media_groups: groups })
    assert.deepEqual(standard.map(g => g.bucket), [...ORDER_STAGE_MEDIA_BUCKETS])
  }
})

test('legacy bespoke locks are ignored while version history and capacity are preserved', () => {
  const prodOrder = makeOrder({ current_stage: 'sketch', status: 'cancelled' })
  const customBackendGroups: OrderStageMediaGroup[] = [
    {
      bucket: 'finished',
      unlocked: false,
      lock_reason_code: 'PREVIOUS_PRODUCTION_STEP_REQUIRED',
      lock_reason_message: '请先提交银模素材后再提交成品素材',
      latest_version_no: 1,
      can_create_version: false,
      max_items_per_version: 15,
      media_count: 0,
      versions: [],
    },
    {
      bucket: 'sketch',
      unlocked: true,
      lock_reason_code: null,
      lock_reason_message: null,
      latest_version_no: 2,
      can_create_version: true,
      max_items_per_version: 9,
      media_count: 2,
      versions: [
        {
          id: 'OSV_2',
          stage_bucket: 'sketch',
          version_no: 2,
          revision_note: '收窄戒臂 0.5mm',
          created_by: 'staff-1',
          created_at: '2026-12-24T09:00:00.000Z',
          media: [],
        },
        {
          id: null,
          stage_bucket: 'sketch',
          version_no: 1,
          revision_note: null,
          created_by: null,
          created_at: null,
          media: [],
        },
      ],
    },
  ]
  const resolved = resolveAdminStageMediaGroups({
    ...prodOrder,
    stage_media_groups: customBackendGroups,
  })
  assert.deepEqual(
    resolved.map(g => g.bucket),
    [...ORDER_STAGE_MEDIA_BUCKETS]
  )
  assert.equal(resolved[0].latest_version_no, 2)
  assert.equal(resolved[0].versions[0].revision_note, '收窄戒臂 0.5mm')
  assert.equal(resolved[4].unlocked, true)
  assert.equal(resolved[4].lock_reason_message, null)
  assert.equal(resolved[4].can_create_version, false)

  for (const mode of ['bespoke', 'standard'] as const) {
    const finished = resolveAdminStageMediaGroups(makeOrder({ fulfillment_mode: mode })).find(g => g.bucket === 'finished')!
    const capacity = (used: number) => computeStageVersionCapacity(used, finished.max_items_per_version)
    assert.equal(capacity(0).remainingSlots, 15)
    assert.equal(capacity(9).remainingSlots, 6)
    assert.equal(capacity(14).countLabel, '14 / 15')
    assert.equal(capacity(14).remainingSlots, 1)
    assert.equal(capacity(15).isFull, true)
    assert.equal(capacity(15).countLabel, '15 / 15')
    assert.equal(capacity(16).remainingSlots, 0)
  }

  // Non-finished stages retain the nine-item cap, including hidden registrations.
  const cap0 = computeStageVersionCapacity(0)
  assert.deepEqual(cap0, {
    usedCount: 0,
    maxItems: 9,
    remainingSlots: 9,
    isFull: false,
    countLabel: '0 / 9',
  })
  const cap7 = computeStageVersionCapacity(7, 9)
  assert.deepEqual(cap7, {
    usedCount: 7,
    maxItems: 9,
    remainingSlots: 2,
    isFull: false,
    countLabel: '7 / 9',
  })
  const cap9 = computeStageVersionCapacity(9, 9)
  assert.deepEqual(cap9, {
    usedCount: 9,
    maxItems: 9,
    remainingSlots: 0,
    isFull: true,
    countLabel: '9 / 9',
  })
  const capLegacy12 = computeStageVersionCapacity(12, 9)
  assert.equal(capLegacy12.isFull, true)
  assert.equal(capLegacy12.remainingSlots, 0)
  assert.equal(capLegacy12.countLabel, '12 / 9')

  // 5. Stage labels & 409 VERSION_MEDIA_LIMIT_REACHED error mapping
  assert.equal(translateStageMediaBucket('sketch', 'zh-CN'), '平面设计')
  assert.equal(translateStageMediaBucket('cad', 'zh-CN'), '3D 设计')
  assert.equal(translateStageMediaBucket('wax', 'zh-CN'), '蜡模')
  assert.equal(translateStageMediaBucket('casting', 'zh-CN'), '银模')
  assert.equal(translateStageMediaBucket('finished', 'zh-CN'), '成品')

  const emptyConflict = new AdminApiError(409, 'Conflict', 'CURRENT_VERSION_EMPTY')
  assert.equal(isStageMediaConflictError(emptyConflict), true)
  assert.match(formatUnifiedOrderError(emptyConflict, 'zh-CN'), /最新版本还没有可见素材/)

  const limitConflict = new AdminApiError(409, 'Conflict', 'VERSION_MEDIA_LIMIT_REACHED')
  assert.equal(isStageMediaConflictError(limitConflict), true)
  assert.match(formatUnifiedOrderError(limitConflict, 'zh-CN'), /已达素材上限.*新建版本/)
  for (const limit of [9, 15]) {
    const error = new AdminApiError(409, 'Conflict', 'VERSION_MEDIA_LIMIT_REACHED', undefined, { max_items_per_version: limit })
    assert.match(formatUnifiedOrderError(error, 'zh-CN'), new RegExp(`${limit} 个素材上限.*新建版本`))
    assert.match(formatUnifiedOrderError(error, 'en'), new RegExp(`${limit}-item limit.*new version`, 'i'))
  }
})

test('uploadOrderStageMediaDirect computes final Blob SHA-256, passes content_sha256, forwards signed headers verbatim, and commits', async () => {
  const presignCalls: OrderStageMediaPresignRequest[] = []
  const commitCalls: OrderStageMediaCommitRequest[] = []
  const putCalls: Array<{
    url: string
    method?: string
    headers?: Record<string, string>
    credentials?: RequestCredentials
    bodySize: number
    isFormData: boolean
  }> = []
  const progressEvents: StageMediaUploadProgressEvent[] = []

  const encodedBytes = Uint8Array.from({ length: 64 }, (_, i) => i + 1)
  const expectedSha256 = createHash('sha256').update(encodedBytes).digest('hex')
  const r2Key = orderStageMediaKey({
    stage_bucket: 'sketch',
    content_sha256: expectedSha256,
    content_type: 'image/webp',
  })
  assert.equal(r2Key, `c365/order-media/sketch/${expectedSha256.slice(0, 2)}/${expectedSha256}.webp`)
  const mediaUrl = `https://img.3654u.top/${r2Key}`
  const signedHeaders: OrderStageMediaPresignResponse['headers'] = {
    'Content-Type': 'image/webp',
    'Cache-Control': DIRECT_UPLOAD_CACHE_CONTROL,
    'If-None-Match': '*',
  }
  const uploadUrl = `https://${TEST_R2_HOST}/media-test/${r2Key}?X-Amz-Signature=deadbeef`

  // Mock image preprocessing runtime: 4000x3000 JPEG -> 2048x1536 WebP
  let drawnWidth = 0
  let drawnHeight = 0
  const imageRuntime: BrowserImagePreprocessRuntime = {
    decodeImage: async () => ({
      width: 4000,
      height: 3000,
      drawSource: {} as CanvasImageSource,
      cleanup: () => undefined,
    }),
    createCanvas: (w, h) => {
      drawnWidth = w
      drawnHeight = h
      return {
        width: w,
        height: h,
        getContext: () => ({
          drawImage: () => undefined,
        }),
        toBlob: (cb, type) => {
          if (type === 'image/webp') {
            cb(new Blob([encodedBytes], { type: 'image/webp' }))
          } else {
            cb(null)
          }
        },
      }
    },
  }

  const rawPhoto = new File([new Uint8Array(256)], 'Customer Ring Photo.JPG', {
    type: 'image/jpeg',
  })

  const committedMedia: OrderStageMediaResponse['media'] = {
    id: VALID_MEDIA_ID,
    gallery_kind: 'sketch',
    media_type: 'image',
    media_role: 'orig',
    media_url: mediaUrl,
    crop_index: null,
    sort_order: 0,
    captured_at: null,
    snapshot_at: '2026-12-24T10:00:00.000Z',
    version_no: 2,
    stage_version_id: 'OSV_2',
    is_visible: true,
    uploaded_by: 'staff-1',
  }

  const result = await uploadOrderStageMediaDirect({
    orderId: VALID_ORD_ID,
    stageBucket: 'sketch',
    versionNo: 2,
    file: rawPhoto,
    locale: 'zh-CN',
    onProgress: ev => progressEvents.push(ev),
    imagePreprocessOptions: { runtime: imageRuntime },
    presign: async (_id, body) => {
      presignCalls.push(body)
      return {
        method: 'PUT',
        upload_url: uploadUrl,
        expires_in_seconds: 300,
        headers: signedHeaders,
        media_url: mediaUrl,
        r2_key: r2Key,
      }
    },
    fetchImpl: async (input, init) => {
      const body = init?.body
      putCalls.push({
        url: String(input),
        method: init?.method,
        headers: init?.headers as Record<string, string>,
        credentials: init?.credentials,
        bodySize: body instanceof Blob ? body.size : -1,
        isFormData: typeof FormData !== 'undefined' && body instanceof FormData,
      })
      return new Response(null, { status: 200 })
    },
    commit: async (_id, body) => {
      commitCalls.push(body)
      return { media: committedMedia }
    },
  })

  assert.equal(drawnWidth, 2048)
  assert.equal(drawnHeight, 1536)
  assert.equal(presignCalls.length, 1)
  assert.deepEqual(presignCalls[0], {
    stage_bucket: 'sketch',
    version_no: 2,
    media_type: 'image',
    content_type: 'image/webp',
    byte_size: 64,
    content_sha256: expectedSha256,
    filename: 'customer-ring-photo.webp',
  })

  assert.equal(putCalls.length, 1)
  assert.equal(putCalls[0].url, uploadUrl)
  assert.equal(putCalls[0].method, 'PUT')
  assert.deepEqual(putCalls[0].headers, signedHeaders)
  assert.equal(putCalls[0].credentials, 'omit')
  assert.equal(putCalls[0].bodySize, 64)
  assert.equal(putCalls[0].isFormData, false)

  assert.equal(commitCalls.length, 1)
  assert.deepEqual(commitCalls[0], {
    stage_bucket: 'sketch',
    version_no: 2,
    media_type: 'image',
    media_url: mediaUrl,
    r2_key: r2Key,
    is_visible: true,
  })
  assert.equal(result.media.id, VALID_MEDIA_ID)
  assert.deepEqual(
    progressEvents.map(e => e.stage),
    ['preparing', 'uploading', 'saving']
  )
})

test('uploadOrderStageMediaDirect treats PUT 412 as safe reuse and commits, skips PUT on already_exists, and blocks commit on other PUT errors', async () => {
  const encodedBytes = Uint8Array.from({ length: 48 }, (_, i) => 0x50 + i)
  const sha = createHash('sha256').update(encodedBytes).digest('hex')
  const r2Key = orderStageMediaKey({
    stage_bucket: 'wax',
    content_sha256: sha,
    content_type: 'image/webp',
  })
  const mediaUrl = `https://img.3654u.top/${r2Key}`
  const uploadUrl = `https://${TEST_R2_HOST}/media-test/${r2Key}?X-Amz-Signature=412reuse`
  const signedHeaders: OrderStageMediaPresignResponse['headers'] = {
    'Content-Type': 'image/webp',
    'Cache-Control': DIRECT_UPLOAD_CACHE_CONTROL,
    'If-None-Match': '*',
  }

  const imageRuntime: BrowserImagePreprocessRuntime = {
    decodeImage: async () => ({
      width: 800,
      height: 800,
      drawSource: {} as CanvasImageSource,
      cleanup: () => undefined,
    }),
    createCanvas: (w, h) => ({
      width: w,
      height: h,
      getContext: () => ({ drawImage: () => undefined }),
      toBlob: (cb, type) => {
        cb(type === 'image/webp' ? new Blob([encodedBytes], { type: 'image/webp' }) : null)
      },
    }),
  }

  const rawFile = new File([new Uint8Array(200)], 'wax-mold.jpg', { type: 'image/jpeg' })

  // 1) PUT returns 412 Precondition Failed -> still calls commit with exact media_url & r2_key
  const commitCalls412: OrderStageMediaCommitRequest[] = []
  let putAttemptCount = 0
  const reused = await uploadOrderStageMediaDirect({
    orderId: VALID_ORD_ID,
    stageBucket: 'wax',
    versionNo: 1,
    file: rawFile,
    imagePreprocessOptions: { runtime: imageRuntime },
    presign: async () => ({
      method: 'PUT',
      upload_url: uploadUrl,
      expires_in_seconds: 300,
      headers: signedHeaders,
      media_url: mediaUrl,
      r2_key: r2Key,
    }),
    fetchImpl: async () => {
      putAttemptCount += 1
      return new Response(null, { status: 412 })
    },
    commit: async (_id, body) => {
      commitCalls412.push(body)
      return {
        media: {
          id: 'OSM_REUSED_412',
          gallery_kind: body.stage_bucket,
          media_type: body.media_type,
          media_role: 'orig',
          media_url: body.media_url,
          crop_index: null,
          sort_order: 0,
          captured_at: null,
          snapshot_at: '2026-12-24T10:10:00.000Z',
          version_no: body.version_no,
          stage_version_id: 'OSV_WAX_1',
          is_visible: body.is_visible,
          uploaded_by: 'staff-1',
        },
      }
    },
  })
  assert.equal(putAttemptCount, 1)
  assert.equal(commitCalls412.length, 1)
  assert.equal(commitCalls412[0].r2_key, r2Key)
  assert.equal(commitCalls412[0].media_url, mediaUrl)
  assert.equal(reused.media.id, 'OSM_REUSED_412')

  // 2) presign returns already_exists: true -> skips PUT completely and still calls commit
  let skippedPutCalled = false
  let skippedCommitCalled = false
  await uploadOrderStageMediaDirect({
    orderId: VALID_ORD_ID,
    stageBucket: 'wax',
    versionNo: 1,
    file: rawFile,
    imagePreprocessOptions: { runtime: imageRuntime },
    presign: async () => ({
      method: 'PUT',
      upload_url: uploadUrl,
      expires_in_seconds: 300,
      headers: signedHeaders,
      media_url: mediaUrl,
      r2_key: r2Key,
      already_exists: true,
    }),
    fetchImpl: async () => {
      skippedPutCalled = true
      return new Response(null, { status: 200 })
    },
    commit: async (_id, body) => {
      skippedCommitCalled = true
      return {
        media: {
          id: 'OSM_ALREADY_EXISTS',
          gallery_kind: body.stage_bucket,
          media_type: body.media_type,
          media_role: 'orig',
          media_url: body.media_url,
          crop_index: null,
          sort_order: 1,
          captured_at: null,
          snapshot_at: '2026-12-24T10:11:00.000Z',
          version_no: body.version_no,
          stage_version_id: 'OSV_WAX_1',
          is_visible: body.is_visible,
          uploaded_by: 'staff-1',
        },
      }
    },
  })
  assert.equal(skippedPutCalled, false)
  assert.equal(skippedCommitCalled, true)

  // 3) PUT returns 403 -> rejects and NEVER calls commit
  let failedCommitCalled = false
  await assert.rejects(
    uploadOrderStageMediaDirect({
      orderId: VALID_ORD_ID,
      stageBucket: 'wax',
      versionNo: 1,
      file: rawFile,
      imagePreprocessOptions: { runtime: imageRuntime },
      presign: async () => ({
        method: 'PUT',
        upload_url: uploadUrl,
        expires_in_seconds: 300,
        headers: signedHeaders,
        media_url: mediaUrl,
        r2_key: r2Key,
      }),
      fetchImpl: async () => new Response(null, { status: 403 }),
      commit: async () => {
        failedCommitCalled = true
        throw new Error('commit must not be called on 403 PUT')
      },
    }),
    err => err instanceof AdminApiError && err.code === 'STORAGE_UPLOAD_FAILED'
  )
  assert.equal(failedCommitCalled, false)
})

test('uploadOrderStageMediaDirect compresses video, passes SHA-256, forwards signed headers verbatim, and rejects GIF/unsupported files', async () => {
  assert.equal(detectStageMediaKind({ name: 'anim.gif', type: 'image/gif' }), null)
  assert.equal(detectStageMediaKind({ name: 'vector.svg', type: 'image/svg+xml' }), null)
  assert.equal(detectStageMediaKind({ name: 'doc.pdf', type: 'application/pdf' }), null)
  assert.equal(detectStageMediaKind({ name: 'wax.mov', type: 'video/quicktime' }), 'video')
  assert.equal(detectStageMediaKind({ name: 'ring.webp', type: 'image/webp' }), 'image')

  const mp4Bytes = makeMinimalFastStartMp4Bytes()
  const expectedVideoSha = createHash('sha256').update(mp4Bytes).digest('hex')
  const r2Key = orderStageMediaKey({
    stage_bucket: 'casting',
    content_sha256: expectedVideoSha,
    content_type: 'video/mp4',
  })
  const mediaUrl = `https://img.3654u.top/${r2Key}`
  const uploadUrl = `https://${TEST_R2_HOST}/media-test/${r2Key}?X-Amz-Signature=1234`
  const signedHeaders: OrderStageMediaPresignResponse['headers'] = {
    'Content-Type': 'video/mp4',
    'Cache-Control': DIRECT_UPLOAD_CACHE_CONTROL,
    'If-None-Match': '*',
  }

  let capturedPutHeaders: Record<string, string> | undefined
  let capturedPresign: OrderStageMediaPresignRequest | undefined

  const videoRuntime: BrowserVideoPreprocessRuntime = {
    isSupported: async () => true,
    probeVideo: async () => ({
      width: 1920,
      height: 1080,
      durationSeconds: 8,
      frameRate: 30,
      hasAudio: true,
      videoCodec: 'hevc',
      audioCodec: 'aac',
      dispose: () => undefined,
    }),
    transcodeVideo: async params => {
      params.onProgress?.(0.5)
      params.onProgress?.(1)
      return {
        bytes: mp4Bytes,
        width: 1920,
        height: 1080,
        durationSeconds: 8,
        muted: false,
      }
    },
  }

  const rawVideo = new File([new Uint8Array(1024)], 'Casting Preview.MOV', {
    type: 'video/quicktime',
  })

  const res = await uploadOrderStageMediaDirect({
    orderId: VALID_ORD_ID,
    stageBucket: 'casting',
    versionNo: 1,
    file: rawVideo,
    videoPreprocessRuntime: videoRuntime,
    presign: async (_id, body) => {
      capturedPresign = body
      return {
        method: 'PUT',
        upload_url: uploadUrl,
        expires_in_seconds: 300,
        headers: signedHeaders,
        media_url: mediaUrl,
        r2_key: r2Key,
      }
    },
    fetchImpl: async (_url, init) => {
      capturedPutHeaders = init?.headers as Record<string, string>
      return new Response(null, { status: 200 })
    },
    commit: async (_id, body) => ({
      media: {
        id: 'OSM_VIDEO_1',
        gallery_kind: body.stage_bucket,
        media_type: body.media_type,
        media_role: 'video',
        media_url: body.media_url,
        crop_index: null,
        sort_order: 0,
        captured_at: null,
        snapshot_at: '2026-12-24T10:05:00.000Z',
        version_no: body.version_no,
        stage_version_id: 'OSV_1',
        is_visible: body.is_visible,
        uploaded_by: 'staff-1',
      },
    }),
  })

  assert.equal(capturedPresign?.media_type, 'video')
  assert.equal(capturedPresign?.content_type, 'video/mp4')
  assert.equal(capturedPresign?.byte_size, mp4Bytes.byteLength)
  assert.equal(capturedPresign?.content_sha256, expectedVideoSha)
  assert.deepEqual(capturedPutHeaders, signedHeaders)
  assert.equal(res.media.media_type, 'video')

  await assert.rejects(
    uploadOrderStageMediaDirect({
      orderId: VALID_ORD_ID,
      stageBucket: 'sketch',
      versionNo: 1,
      file: new File([new Uint8Array(64)], 'sparkle.gif', { type: 'image/gif' }),
      presign: async () => {
        throw new Error('should not be called')
      },
    }),
    err => err instanceof AdminApiError && err.code === 'UNSUPPORTED_MEDIA_TYPE'
  )

  const samples = [
    formatStageMediaUploadProgress({ stage: 'preparing', mediaType: 'image' }, 'zh-CN'),
    formatStageMediaUploadProgress({ stage: 'preparing', mediaType: 'video', percent: 45 }, 'zh-CN'),
    formatStageMediaUploadProgress({ stage: 'uploading', mediaType: 'video' }, 'zh-CN'),
    formatStageMediaUploadProgress({ stage: 'saving', mediaType: 'image' }, 'zh-CN'),
  ]
  for (const label of samples) {
    assert.equal(/\bR2\b|预签名|presign|Canvas|mediabunny|croper/i.test(label), false)
  }
})

test('StageMediaManager UI enforces solid surfaces, zero technical jargon, always-visible stage controls, and stage-specific cap UI', () => {
  const managerSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/stage-media-manager.tsx'),
    'utf8'
  )
  const detailSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  const forbiddenBackdropRe = new RegExp('backdrop' + '-(?:blur|filter)', 'i')

  for (const [name, src] of [
    ['stage-media-manager.tsx', managerSrc],
    ['unified-order-detail-sheet.tsx', detailSrc],
  ] as const) {
    assert.equal(
      forbiddenBackdropRe.test(src),
      false,
      `${name} must use solid surfaces without translucent blur utilities`
    )
    assert.equal(
      /\bR2\b|预签名|\bpresign\b|\bCanvas\b|mediabunny|\bcroper\b/i.test(src),
      false,
      `${name} must not expose technical or vendor jargon`
    )
    assert.equal(
      /统一订单|统一产品订单|\(CD\)|CD 订单|现货|平面草图|3D 建模|正式发货|物流发货/.test(src),
      false,
      `${name} must not contain retired stage labels or internal copy`
    )
  }

  assert.equal(managerSrc.includes('group.unlocked'), false)
  assert.equal(managerSrc.includes('stage-locked-badge-'), false)
  assert.equal(managerSrc.includes('stage-media-delete-btn-'), true)
  assert.equal(managerSrc.includes('group.lock_reason_message'), false)
  assert.equal(managerSrc.includes('group.can_create_version'), true)
  assert.equal(managerSrc.includes('stage-new-version-btn-'), true)
  assert.equal(managerSrc.includes('stage-add-media-btn-'), true)
  assert.equal(managerSrc.includes('stage-version-tabs-'), true)
  assert.equal(managerSrc.includes('stage-version-capacity-'), true)
  assert.equal(managerSrc.includes('stage-version-limit-notice-'), true)
  assert.equal(managerSrc.includes('computeStageVersionCapacity'), true)
  assert.equal(managerSrc.includes('capacity.isFull'), true)
  assert.equal(managerSrc.includes('files.length > capacity.remainingSlots'), true)
  assert.equal(managerSrc.includes('capacity.countLabel'), true)
  assert.equal(managerSrc.includes('multiple'), true)
  assert.equal(managerSrc.includes('stage-media-visibility-btn-'), true)
  assert.equal(managerSrc.includes('stage-version-show-all-btn-'), true)
  assert.equal(managerSrc.includes('stage-version-hide-all-btn-'), true)
  assert.equal(managerSrc.includes('resolveStageVersionVisibility'), true)
  assert.equal(managerSrc.includes('updateStageMediaVersionVisibility'), true)
  assert.equal(managerSrc.includes("t('全部公开', 'Show all')"), true)
  assert.equal(managerSrc.includes("t('全部隐藏', 'Hide all')"), true)
  assert.equal(managerSrc.includes('stage-new-version-dialog'), true)
  assert.equal(detailSrc.includes('<StageMediaManager'), true)

  // Stage media thumbnails must render full uncropped images via object-contain inside definite absolute inset-0 boxes
  assert.equal(managerSrc.includes('object-contain'), true)
  assert.equal(managerSrc.includes('object-cover'), false)
  assert.equal(managerSrc.includes('absolute inset-0'), true)
  assert.equal(managerSrc.includes('max-h-full max-w-full'), true)
  assert.equal(detailSrc.includes('max-h-[70vh] w-auto max-w-full object-contain'), true)
  assert.equal(detailSrc.includes('max-h-[70vh] w-full object-contain'), true)

  const orderProgressSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/order-progress/page.tsx'),
    'utf8'
  )
  assert.equal(forbiddenBackdropRe.test(orderProgressSrc), false)
  assert.equal(orderProgressSrc.includes('object-contain'), true)
  assert.equal(orderProgressSrc.includes('object-cover'), false)
})

test('resolveStageVersionVisibility classifies empty, all_visible, all_hidden, and mixed versions for bulk toolbar buttons', () => {
  assert.deepEqual(resolveStageVersionVisibility([]), {
    state: 'empty',
    totalCount: 0,
    visibleCount: 0,
    hiddenCount: 0,
    showShowAll: false,
    showHideAll: false,
  })

  assert.deepEqual(
    resolveStageVersionVisibility([{ is_visible: true }, { is_visible: true }, { is_visible: true }]),
    {
      state: 'all_visible',
      totalCount: 3,
      visibleCount: 3,
      hiddenCount: 0,
      showShowAll: false,
      showHideAll: true,
    }
  )

  assert.deepEqual(resolveStageVersionVisibility([{ is_visible: false }, { is_visible: false }]), {
    state: 'all_hidden',
    totalCount: 2,
    visibleCount: 0,
    hiddenCount: 2,
    showShowAll: true,
    showHideAll: false,
  })

  assert.deepEqual(
    resolveStageVersionVisibility([
      { is_visible: true },
      { is_visible: false },
      { is_visible: true },
    ]),
    {
      state: 'mixed',
      totalCount: 3,
      visibleCount: 2,
      hiddenCount: 1,
      showShowAll: true,
      showHideAll: true,
    }
  )
})
