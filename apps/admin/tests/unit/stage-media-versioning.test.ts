import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  DIRECT_UPLOAD_CACHE_CONTROL,
  ORDER_STAGE_MEDIA_BUCKETS,
  evaluateOrderStageMediaAccess,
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
  detectStageMediaKind,
  formatStageMediaUploadProgress,
  uploadOrderStageMediaDirect,
  type StageMediaUploadProgressEvent,
} from '../../src/lib/stage-media-upload.ts'
import {
  formatUnifiedOrderError,
  isStageMediaConflictError,
  resolveAdminStageMediaGroups,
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

test('proxy-guard strictly allowlists the 4 stage-media routes and rejects extra segments, traversal, and disallowed methods', () => {
  // 1. Positive path + method checks
  const validRoutes: Array<{
    segments: string[]
    expectedPath: string
    allowedMethod: 'POST' | 'PATCH'
    rejectedMethods: string[]
  }> = [
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', 'versions'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/versions`,
      allowedMethod: 'POST',
      rejectedMethods: ['GET', 'PATCH', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', 'presign'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/presign`,
      allowedMethod: 'POST',
      rejectedMethods: ['GET', 'PATCH', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media'],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media`,
      allowedMethod: 'POST',
      rejectedMethods: ['GET', 'PATCH', 'PUT', 'DELETE'],
    },
    {
      segments: ['unified-orders', VALID_ORD_ID, 'stage-media', VALID_MEDIA_ID],
      expectedPath: `/admin/unified-orders/${VALID_ORD_ID}/stage-media/${VALID_MEDIA_ID}`,
      allowedMethod: 'PATCH',
      rejectedMethods: ['GET', 'POST', 'PUT', 'DELETE'],
    },
  ]

  for (const route of validRoutes) {
    const segRes = validateAdminProxySegments(route.segments)
    assert.equal(segRes.ok, true, `Expected ${route.segments.join('/')} to pass segment guard`)
    if (!segRes.ok) continue
    assert.equal(segRes.adminPath, route.expectedPath)

    const okMethod = validateAdminProxyMethod('unified-orders', segRes.adminPath, route.allowedMethod)
    assert.equal(okMethod.ok, true, `Expected ${route.allowedMethod} ${segRes.adminPath} to pass`)

    for (const badMethod of route.rejectedMethods) {
      const badRes = validateAdminProxyMethod('unified-orders', segRes.adminPath, badMethod)
      assert.equal(
        badRes.ok,
        false,
        `Expected ${badMethod} ${segRes.adminPath} to be rejected with 405`
      )
      if (!badRes.ok) {
        assert.equal(badRes.status, 405)
        assert.equal(badRes.allow, route.allowedMethod)
      }
    }
  }

  // 2. Negative segment checks (extra trailing segments, reserved order IDs, invalid IDs, traversal)
  const blockedSegments: string[][] = [
    ['unified-orders', 'stage-media'],
    ['unified-orders', 'stage-media', 'versions'],
    ['unified-orders', 'stage-media', 'presign'],
    ['unified-orders', 'pricing', 'stage-media'],
    ['unified-orders', 'products', 'stage-media', 'presign'],
    ['unified-orders', 'manual-refunds', 'stage-media', VALID_MEDIA_ID],
    ['unified-orders', VALID_ORD_ID, 'stage-media', 'versions', 'extra'],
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

test('stage gates and production 3-step unlock strictly follow backend stage_media_groups without overriding server rules', () => {
  // 1. Order in sketch stage -> only sketch unlocked; cad/wax/casting/finished locked with server messages
  const sketchOrder = makeOrder({ current_stage: 'sketch' })
  const sketchGroups = resolveAdminStageMediaGroups({ ...sketchOrder, stage_media: [] })
  assert.deepEqual(
    sketchGroups.map(g => g.bucket),
    [...ORDER_STAGE_MEDIA_BUCKETS]
  )
  assert.equal(sketchGroups[0].unlocked, true)
  assert.equal(sketchGroups[0].can_create_version, false)
  assert.equal(sketchGroups[1].unlocked, false)
  assert.equal(sketchGroups[1].lock_reason_code, 'STAGE_NOT_REACHED')
  assert.equal(sketchGroups[1].lock_reason_message, '订单尚未进入 3D 设计阶段')
  assert.equal(sketchGroups[2].unlocked, false)
  assert.equal(sketchGroups[2].lock_reason_message, '订单尚未进入生产阶段')
  assert.equal(sketchGroups[3].unlocked, false)
  assert.equal(sketchGroups[4].unlocked, false)

  // 2. Production 3-step chain: wax -> casting -> finished
  const prodOrder = makeOrder({ current_stage: 'production' })
  const prodEmpty = evaluateOrderStageMediaAccess(prodOrder, [], [])
  assert.equal(prodEmpty[2].bucket, 'wax')
  assert.equal(prodEmpty[2].unlocked, true)
  assert.equal(prodEmpty[3].bucket, 'casting')
  assert.equal(prodEmpty[3].unlocked, false)
  assert.equal(prodEmpty[3].lock_reason_code, 'PREVIOUS_PRODUCTION_STEP_REQUIRED')
  assert.equal(prodEmpty[3].lock_reason_message, '请先添加可见的蜡模素材')
  assert.equal(prodEmpty[4].bucket, 'finished')
  assert.equal(prodEmpty[4].unlocked, false)
  assert.equal(prodEmpty[4].lock_reason_code, 'PREVIOUS_PRODUCTION_STEP_REQUIRED')
  assert.equal(prodEmpty[4].lock_reason_message, '请先添加可见的银模素材')

  // Upload visible wax -> casting unlocks, finished still locked
  const afterWax = evaluateOrderStageMediaAccess(
    prodOrder,
    [{ gallery_kind: 'wax', version_no: 1, is_visible: true }],
    []
  )
  assert.equal(afterWax[2].can_create_version, true)
  assert.equal(afterWax[3].unlocked, true)
  assert.equal(afterWax[4].unlocked, false)

  // Upload visible casting -> finished unlocks
  const afterCasting = evaluateOrderStageMediaAccess(
    prodOrder,
    [
      { gallery_kind: 'wax', version_no: 1, is_visible: true },
      { gallery_kind: 'casting', version_no: 1, is_visible: true },
    ],
    []
  )
  assert.equal(afterCasting[3].can_create_version, true)
  assert.equal(afterCasting[4].unlocked, true)

  // Server-provided stage_media_groups is preserved verbatim (never overridden by local stage logic)
  const customBackendGroups: OrderStageMediaGroup[] = [
    {
      bucket: 'finished',
      unlocked: false,
      lock_reason_code: 'PREVIOUS_PRODUCTION_STEP_REQUIRED',
      lock_reason_message: '请先提交银模素材后再提交成品素材',
      latest_version_no: 1,
      can_create_version: false,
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
    ['sketch', 'finished']
  )
  assert.equal(resolved[0].latest_version_no, 2)
  assert.equal(resolved[0].versions[0].revision_note, '收窄戒臂 0.5mm')
  assert.equal(resolved[1].lock_reason_message, '请先提交银模素材后再提交成品素材')

  // Stage labels check
  assert.equal(translateStageMediaBucket('sketch', 'zh-CN'), '平面设计')
  assert.equal(translateStageMediaBucket('cad', 'zh-CN'), '3D 设计')
  assert.equal(translateStageMediaBucket('wax', 'zh-CN'), '蜡模')
  assert.equal(translateStageMediaBucket('casting', 'zh-CN'), '银模')
  assert.equal(translateStageMediaBucket('finished', 'zh-CN'), '成品')

  // Conflict error mapping
  const conflict = new AdminApiError(409, 'Conflict', 'CURRENT_VERSION_EMPTY')
  assert.equal(isStageMediaConflictError(conflict), true)
  assert.match(formatUnifiedOrderError(conflict, 'zh-CN'), /最新版本还没有可见素材/)
})

test('uploadOrderStageMediaDirect preprocesses image to WebP <=2048px, forwards signed headers verbatim, and commits', async () => {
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

  const r2Key = `c365/order-media/stages/sketch/202612/${'b'.repeat(32)}.webp`
  const mediaUrl = `https://img.3654u.top/${r2Key}`
  const signedHeaders: OrderStageMediaPresignResponse['headers'] = {
    'Content-Type': 'image/webp',
    'Cache-Control': DIRECT_UPLOAD_CACHE_CONTROL,
    'If-None-Match': '*',
  }
  const uploadUrl = `https://${TEST_R2_HOST}/media-test/${r2Key}?X-Amz-Signature=deadbeef`

  // Mock image preprocessing runtime: 4000x3000 JPEG -> 2048x1536 WebP (smaller than input)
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
            cb(new Blob([new Uint8Array(64)], { type: 'image/webp' }))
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
      } satisfies OrderStageMediaPresignResponse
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

  // Image resized to <=2048px and converted to WebP
  assert.equal(drawnWidth, 2048)
  assert.equal(drawnHeight, 1536)
  assert.equal(presignCalls.length, 1)
  assert.deepEqual(presignCalls[0], {
    stage_bucket: 'sketch',
    version_no: 2,
    media_type: 'image',
    content_type: 'image/webp',
    byte_size: 64,
    filename: 'customer-ring-photo.webp',
  })

  // Direct PUT carries ALL signed headers verbatim, raw Blob (not FormData), credentials: 'omit'
  assert.equal(putCalls.length, 1)
  assert.equal(putCalls[0].url, uploadUrl)
  assert.equal(putCalls[0].method, 'PUT')
  assert.deepEqual(putCalls[0].headers, signedHeaders)
  assert.equal(putCalls[0].credentials, 'omit')
  assert.equal(putCalls[0].bodySize, 64)
  assert.equal(putCalls[0].isFormData, false)

  // Commit payload matches presign output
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

test('uploadOrderStageMediaDirect compresses video via browser runtime, forwards signed headers verbatim, and rejects GIF/unsupported files', async () => {
  assert.equal(detectStageMediaKind({ name: 'anim.gif', type: 'image/gif' }), null)
  assert.equal(detectStageMediaKind({ name: 'vector.svg', type: 'image/svg+xml' }), null)
  assert.equal(detectStageMediaKind({ name: 'doc.pdf', type: 'application/pdf' }), null)
  assert.equal(detectStageMediaKind({ name: 'wax.mov', type: 'video/quicktime' }), 'video')
  assert.equal(detectStageMediaKind({ name: 'ring.webp', type: 'image/webp' }), 'image')

  const mp4Bytes = makeMinimalFastStartMp4Bytes()
  const r2Key = `c365/order-media/stages/casting/202612/${'c'.repeat(32)}.mp4`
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
  assert.deepEqual(capturedPutHeaders, signedHeaders)
  assert.equal(res.media.media_type, 'video')

  // GIF file is rejected cleanly without touching presign/fetch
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

  // Progress copy contains zero technical/vendor jargon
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

test('StageMediaManager UI enforces solid surfaces, zero technical jargon, and exact backend gate hooks', () => {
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

  // Verify UI strictly relies on backend access fields & exposes required controls
  assert.equal(managerSrc.includes('group.unlocked'), true)
  assert.equal(managerSrc.includes('group.lock_reason_message'), true)
  assert.equal(managerSrc.includes('group.can_create_version'), true)
  assert.equal(managerSrc.includes('stage-new-version-btn-'), true)
  assert.equal(managerSrc.includes('stage-add-media-btn-'), true)
  assert.equal(managerSrc.includes('stage-version-tabs-'), true)
  assert.equal(managerSrc.includes('stage-media-visibility-btn-'), true)
  assert.equal(managerSrc.includes('stage-new-version-dialog'), true)
  assert.equal(detailSrc.includes('<StageMediaManager'), true)
})
