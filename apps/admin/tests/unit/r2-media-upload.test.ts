import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADMIN_IMAGE_MAX_EDGE_PX,
  IMAGE_JPEG_FALLBACK_QUALITY,
  IMAGE_MAX_BYTES,
  IMAGE_WEBP_QUALITY,
  ImagePreprocessError,
  buildSafeImageFilename,
  preprocessImageForDirectUpload,
  type BrowserImagePreprocessRuntime,
  type CanvasLike,
} from '../../src/lib/browser-image-preprocess.ts'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  extractSingleR2ContentType,
  validateAdminR2UploadUrl,
} from '../../src/lib/r2-upload-url.ts'
import { AdminApiError, uploadAdminImageDirect } from '../../src/lib/api-client.ts'
import { POST as adminUploadPost } from '../../src/app/api/admin-upload/route.ts'
import {
  GET as adminProxyGet,
  POST as adminProxyPost,
} from '../../src/app/api/admin/[...path]/route.ts'

const VALID_R2_ACCOUNT = '0123456789abcdef0123456789abcdef'
const VALID_R2_ORIGIN = `https://${VALID_R2_ACCOUNT}.r2.cloudflarestorage.com`
const VALID_IMAGE_URL = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp?X-Amz-Signature=deadbeef`
const VALID_VIDEO_URL = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-video/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000000.mp4?X-Amz-Signature=deadbeef`
const VALID_TICKET = `eyJzY29wZSI6ImFkbWluLXByb2R1Y3QifQ.${'A'.repeat(43)}`

function createMockRuntime(config: {
  width: number
  height: number
  hasAlpha?: boolean
  toBlobImpl: (type?: string, quality?: number) => Blob | null
  throwDecode?: boolean
}) {
  let cleanedUp = false
  let createdCanvas: CanvasLike | null = null
  const toBlobCalls: Array<{ type?: string; quality?: number }> = []
  let drawnDims: { width: number; height: number } | null = null

  const runtime: BrowserImagePreprocessRuntime = {
    decodeImage: async () => {
      if (config.throwDecode) throw new Error('Decode failed')
      return {
        width: config.width,
        height: config.height,
        drawSource: {} as CanvasImageSource,
        cleanup: () => {
          cleanedUp = true
        },
      }
    },
    createCanvas: (w, h) => {
      const canvas: CanvasLike = {
        width: w,
        height: h,
        getContext: () => ({
          drawImage: (_img, _dx, _dy, dw, dh) => {
            drawnDims = { width: dw, height: dh }
          },
          getImageData: () => {
            // 2x2 RGBA pixels
            const data = new Uint8ClampedArray([
              255, 255, 255, 255,
              10, 20, 30, config.hasAlpha ? 128 : 255,
              40, 50, 60, 255,
              70, 80, 90, 255,
            ])
            return { data }
          },
        }),
        toBlob: (cb, type, quality) => {
          toBlobCalls.push({ type, quality })
          cb(config.toBlobImpl(type, quality))
        },
      }
      createdCanvas = canvas
      return canvas
    },
  }

  return {
    runtime,
    getState: () => ({
      cleanedUp,
      drawnDims,
      canvasFinalDims: createdCanvas ? { width: createdCanvas.width, height: createdCanvas.height } : null,
      toBlobCalls,
    }),
  }
}

test('3-layer image preprocessor: Layer 1 WebP 0.82 downscales to 2048px, releases bitmap/canvas, and rewrites filename', async () => {
  const bigJpg = new File([new Uint8Array(8000)], '../My Ring Photo (1).JPEG', {
    type: 'image/jpeg',
  })
  const mock = createMockRuntime({
    width: 4096,
    height: 3072,
    toBlobImpl: (type) =>
      type === 'image/webp' ? new Blob([new Uint8Array(1200)], { type: 'image/webp' }) : null,
  })

  const res = await preprocessImageForDirectUpload(bigJpg, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: mock.runtime,
  })

  assert.equal(res.strategy, 'webp')
  assert.equal(res.contentType, 'image/webp')
  assert.equal(res.sizeBytes, 1200)
  assert.equal(res.filename, 'my-ring-photo-1.webp')
  assert.equal(res.width, 2048)
  assert.equal(res.height, 1536)

  const st = mock.getState()
  assert.equal(st.cleanedUp, true, 'ImageBitmap/ObjectURL cleanup must run')
  assert.deepEqual(st.drawnDims, { width: 2048, height: 1536 })
  assert.deepEqual(st.canvasFinalDims, { width: 0, height: 0 }, 'Canvas backing store must be zeroed')
  assert.equal(st.toBlobCalls[0]?.type, 'image/webp')
  assert.equal(st.toBlobCalls[0]?.quality, IMAGE_WEBP_QUALITY)
})

test('3-layer image preprocessor: Layer 2 old Safari silent PNG fallback downgrades opaque PNG to JPEG 0.85', async () => {
  const opaquePng = new File([new Uint8Array(9000)], 'bracelet.png', { type: 'image/png' })
  const mock = createMockRuntime({
    width: 1800,
    height: 1200,
    hasAlpha: false,
    toBlobImpl: (type) => {
      // Simulate iOS <= 15 Safari silently returning PNG when WebP is requested
      if (type === 'image/webp') return new Blob([new Uint8Array(7000)], { type: 'image/png' })
      if (type === 'image/jpeg') return new Blob([new Uint8Array(2100)], { type: 'image/jpeg' })
      return null
    },
  })

  const res = await preprocessImageForDirectUpload(opaquePng, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: mock.runtime,
  })

  assert.equal(res.strategy, 'jpeg_fallback')
  assert.equal(res.contentType, 'image/jpeg')
  assert.equal(res.filename, 'bracelet.jpg')
  assert.equal(res.sizeBytes, 2100)
  assert.equal(res.width, 1800, 'Must never upscale images under maxEdgePx')
  assert.equal(res.height, 1200)
  const calls = mock.getState().toBlobCalls
  assert.equal(calls[1]?.type, 'image/jpeg')
  assert.equal(calls[1]?.quality, IMAGE_JPEG_FALLBACK_QUALITY)
})

test('3-layer image preprocessor: Layer 3 preserves transparency as PNG when WebP unsupported and alpha detected', async () => {
  const alphaPng = new File([new Uint8Array(9500)], 'logo-transparent.png', { type: 'image/png' })
  const mock = createMockRuntime({
    width: 1200,
    height: 1200,
    hasAlpha: true,
    toBlobImpl: (type) => {
      if (type === 'image/webp') return new Blob([new Uint8Array(4200)], { type: 'image/png' })
      if (type === 'image/jpeg') {
        throw new Error('Must NEVER flatten transparent PNG to JPEG')
      }
      return new Blob([new Uint8Array(4200)], { type: 'image/png' })
    },
  })

  const res = await preprocessImageForDirectUpload(alphaPng, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: mock.runtime,
  })

  assert.equal(res.strategy, 'png_alpha_fallback')
  assert.equal(res.contentType, 'image/png')
  assert.equal(res.filename, 'logo-transparent.png')
  assert.equal(res.sizeBytes, 4200)
})

test('3-layer image preprocessor: GIF passthrough skips Canvas, enforces 10 MiB cap, and no-bloat keeps smaller original', async () => {
  let canvasTouched = false
  const gif = new File([new Uint8Array(2048)], 'spin.gif', { type: 'image/gif' })
  const gifRes = await preprocessImageForDirectUpload(gif, {
    runtime: {
      decodeImage: async () => {
        canvasTouched = true
        throw new Error('GIF must never enter Canvas')
      },
    },
  })
  assert.equal(canvasTouched, false)
  assert.equal(gifRes.strategy, 'gif_passthrough')
  assert.equal(gifRes.contentType, 'image/gif')
  assert.equal(gifRes.blob, gif)
  assert.equal(gifRes.filename, 'spin.gif')

  // Oversized GIF rejected cleanly
  const bigGif = new File([new Uint8Array(IMAGE_MAX_BYTES + 1)], 'huge.gif', { type: 'image/gif' })
  await assert.rejects(
    () => preprocessImageForDirectUpload(bigGif),
    (err: unknown) => err instanceof ImagePreprocessError && err.code === 'FILE_TOO_LARGE'
  )

  // No-bloat protection: unresized small JPEG where WebP result is larger keeps original JPEG
  const tinyJpg = new File([new Uint8Array(500)], 'tiny.jpg', { type: 'image/jpeg' })
  const noBloatMock = createMockRuntime({
    width: 600,
    height: 400,
    toBlobImpl: () => new Blob([new Uint8Array(900)], { type: 'image/webp' }),
  })
  const kept = await preprocessImageForDirectUpload(tinyJpg, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: noBloatMock.runtime,
  })
  assert.equal(kept.strategy, 'original_kept')
  assert.equal(kept.blob, tinyJpg)
  assert.equal(kept.contentType, 'image/jpeg')
  assert.equal(kept.filename, 'tiny.jpg')

  // Canvas exception fallback: valid <=10 MiB original passes through; >10 MiB or SVG throws
  const decodeFailMock = createMockRuntime({
    width: 100,
    height: 100,
    throwDecode: true,
    toBlobImpl: () => null,
  })
  const fallbackOk = await preprocessImageForDirectUpload(tinyJpg, {
    runtime: decodeFailMock.runtime,
  })
  assert.equal(fallbackOk.strategy, 'original_kept')
  assert.equal(fallbackOk.blob, tinyJpg)

  const hugeJpg = new File([new Uint8Array(IMAGE_MAX_BYTES + 10)], 'huge.jpg', { type: 'image/jpeg' })
  await assert.rejects(
    () => preprocessImageForDirectUpload(hugeJpg, { runtime: decodeFailMock.runtime }),
    (err: unknown) => err instanceof ImagePreprocessError && err.code === 'FILE_TOO_LARGE'
  )

  const svgFile = new File(['<svg></svg>'], 'evil.svg', { type: 'image/svg+xml' })
  await assert.rejects(
    () => preprocessImageForDirectUpload(svgFile),
    (err: unknown) => err instanceof ImagePreprocessError && err.code === 'UNSUPPORTED_IMAGE_TYPE'
  )

  assert.equal(buildSafeImageFilename('../../evil\u0000name.png', 'image/webp'), 'evilname.webp')
})

test('Admin BFF proxy-guard, 4 KiB JSON cap, /api/admin-upload 410 retirement, and strict R2 URL pinning', async () => {
  // Proxy-guard allowlist for r2-media-upload
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'prepare']).ok, true)
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'complete']).ok, true)
  assert.equal(validateAdminProxySegments(['r2-media-upload']).ok, false)
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'other']).ok, false)
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'prepare', 'extra']).ok, false)
  assert.equal(validateAdminProxySegments(['uploads']).ok, false)

  // /api/admin-upload immediately returns 410 DIRECT_UPLOAD_REQUIRED with Cache-Control: private, no-store
  const retiredRes = await adminUploadPost()
  assert.equal(retiredRes.status, 410)
  assert.equal(retiredRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(retiredRes.headers.get('referrer-policy'), 'no-referrer')
  const retiredJson = (await retiredRes.json()) as { code: string }
  assert.equal(retiredJson.code, 'DIRECT_UPLOAD_REQUIRED')

  // /api/admin/r2-media-upload/prepare enforces POST-only, JSON content-type, and <=4 KiB limit
  const baseHeaders = {
    Origin: 'http://localhost:3002',
    Cookie: 'd4u_console_iam_sid=iam_sid_unit_test',
  }
  const getRes = await adminProxyGet(
    new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
      method: 'GET',
      headers: baseHeaders,
    }),
    { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
  )
  assert.equal(getRes.status, 405)
  assert.equal(getRes.headers.get('cache-control'), 'private, no-store')

  const multipartRes = await adminProxyPost(
    new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'multipart/form-data; boundary=abc' },
      body: '--abc--',
    }),
    { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
  )
  assert.equal(multipartRes.status, 415)

  // Declared Content-Length > 4 KiB -> 413
  const oversizedRes = await adminProxyPost(
    new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/json',
        'Content-Length': '5000',
      },
      body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 100 }),
    }),
    { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
  )
  assert.equal(oversizedRes.status, 413)

  // Streaming body > 4 KiB without Content-Length -> 413
  const bigJson = JSON.stringify({ filename: 'a'.repeat(4200) + '.webp' })
  const streamedOversizedRes = await adminProxyPost(
    new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
      method: 'POST',
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: bigJson,
    }),
    { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
  )
  assert.equal(streamedOversizedRes.status, 413)

  // Strict Admin R2 URL validator
  assert.equal(
    validateAdminR2UploadUrl(VALID_IMAGE_URL, {
      kind: 'image',
      origin: VALID_R2_ORIGIN,
      prefix: '/d4u-media/c365/medusa/pending-media/',
      requirePin: true,
    }),
    VALID_IMAGE_URL
  )
  // Derives pending-media/ from pending-video/ prefix too
  assert.equal(
    validateAdminR2UploadUrl(VALID_IMAGE_URL, {
      kind: 'image',
      origin: VALID_R2_ORIGIN,
      prefix: '/d4u-media/c365/medusa/pending-video/',
      requirePin: true,
    }),
    VALID_IMAGE_URL
  )
  assert.equal(
    validateAdminR2UploadUrl(VALID_VIDEO_URL, {
      kind: 'video',
      origin: VALID_R2_ORIGIN,
      prefix: '/d4u-media/c365/medusa/pending-video/',
      requirePin: true,
    }),
    VALID_VIDEO_URL
  )
  // Reject cross-kind, cross-bucket, cross-env, localhost, traversal, missing pin
  assert.equal(validateAdminR2UploadUrl(VALID_VIDEO_URL, { kind: 'image' }), null)
  assert.equal(validateAdminR2UploadUrl(VALID_IMAGE_URL, { kind: 'video' }), null)
  assert.equal(validateAdminR2UploadUrl('http://127.0.0.1:9000/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp', { kind: 'image' }), null)
  assert.equal(validateAdminR2UploadUrl(VALID_IMAGE_URL.replace('d4u-media', 'other-bucket'), { kind: 'image', origin: VALID_R2_ORIGIN, prefix: '/d4u-media/c365/medusa/pending-media/' }), null)
  assert.equal(validateAdminR2UploadUrl(VALID_IMAGE_URL.replace('c365', 'test_c365'), { kind: 'image', origin: VALID_R2_ORIGIN, prefix: '/d4u-media/c365/medusa/pending-media/' }), null)
  assert.equal(validateAdminR2UploadUrl(VALID_IMAGE_URL.replace('pending-media/', 'pending-media/../pending-media/'), { kind: 'image' }), null)
  assert.equal(validateAdminR2UploadUrl(VALID_IMAGE_URL.replace('pending-media/', 'pending-media/%2e%2e/'), { kind: 'image' }), null)
  assert.equal(validateAdminR2UploadUrl(VALID_IMAGE_URL, { kind: 'image', requirePin: true }), null)

  assert.equal(extractSingleR2ContentType({ 'Content-Type': 'image/webp', 'X-Amz-Meta-Foo': 'bar' }, 'image/webp'), 'image/webp')
  assert.equal(extractSingleR2ContentType({ 'Content-Type': 'image/png' }, 'image/webp'), null)
})

test('uploadAdminImageDirect: sends JSON-only to business API, single Content-Type on R2 PUT, and ZERO binary fallback on failure', async () => {
  const pngFile = new File([new Uint8Array(6000)], 'ring.png', { type: 'image/png' })
  const mock = createMockRuntime({
    width: 3000,
    height: 3000,
    toBlobImpl: (type) =>
      type === 'image/webp' ? new Blob([new Uint8Array(1024)], { type: 'image/webp' }) : null,
  })

  const calls: Array<{ url: string; method: string; headers: Headers; body: unknown; init?: RequestInit }> = []
  const result = await uploadAdminImageDirect(pngFile, {
    preprocessOptions: { runtime: mock.runtime },
    fetchImpl: async (input, init) => {
      const url = String(input)
      const method = (init?.method || 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      calls.push({ url, method, headers, body: init?.body, init })

      if (url === '/api/admin/r2-media-upload/prepare') {
        assert.equal(headers.get('content-type'), 'application/json')
        const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>
        assert.deepEqual(parsed, {
          filename: 'ring.webp',
          content_type: 'image/webp',
          content_length: 1024,
        })
        return new Response(
          JSON.stringify({
            upload_url: VALID_IMAGE_URL,
            method: 'PUT',
            headers: { 'Content-Type': 'image/webp', 'X-Extra-Ignored': 'nope' },
            upload_ticket: VALID_TICKET,
            expires_in_seconds: 300,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      if (url === VALID_IMAGE_URL) {
        assert.equal(method, 'PUT')
        assert.equal(init?.credentials, 'omit')
        assert.equal(init?.redirect, 'error')
        assert.equal(init?.referrerPolicy, 'no-referrer')
        const headerKeys = [...headers.keys()]
        assert.deepEqual(headerKeys, ['content-type'], 'R2 PUT MUST set strictly one Content-Type header')
        assert.equal(headers.get('content-type'), 'image/webp')
        assert.ok(init?.body instanceof Blob)
        assert.equal((init.body as Blob).size, 1024)
        return new Response(null, { status: 200 })
      }

      if (url === '/api/admin/r2-media-upload/complete') {
        assert.equal(headers.get('content-type'), 'application/json')
        assert.deepEqual(JSON.parse(String(init?.body)), { upload_ticket: VALID_TICKET })
        return new Response(
          JSON.stringify({
            url: 'https://img.3654u.top/c365/medusa/ring-01J00000000000000000000000.webp',
            key: 'c365/medusa/ring-01J00000000000000000000000.webp',
            content_type: 'image/webp',
            size_bytes: 1024,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }

      throw new Error(`Unexpected URL called: ${url}`)
    },
  })

  assert.equal(result.url, 'https://img.3654u.top/c365/medusa/ring-01J00000000000000000000000.webp')
  assert.equal(calls.length, 3)
  assert.equal(calls.some(c => c.url.includes('/api/admin-upload') || c.url.includes('/admin/uploads')), false)

  // Failure path: prepare 500 or 429 MUST throw AdminApiError with ZERO fallback to /api/admin-upload
  const failUrls: string[] = []
  await assert.rejects(
    () =>
      uploadAdminImageDirect(pngFile, {
        preprocessOptions: { runtime: mock.runtime },
        fetchImpl: async (input) => {
          failUrls.push(String(input))
          return new Response(
            JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' } }
          )
        },
      }),
    (err: unknown) => err instanceof AdminApiError && err.status === 429 && err.code === 'RATE_LIMITED'
  )
  assert.deepEqual(failUrls, ['/api/admin/r2-media-upload/prepare'])

  // Failure path: R2 PUT 403 MUST throw with ZERO fallback
  const putFailUrls: string[] = []
  await assert.rejects(
    () =>
      uploadAdminImageDirect(pngFile, {
        preprocessOptions: { runtime: mock.runtime },
        fetchImpl: async (input) => {
          const url = String(input)
          putFailUrls.push(url)
          if (url === '/api/admin/r2-media-upload/prepare') {
            return new Response(
              JSON.stringify({
                upload_url: VALID_IMAGE_URL,
                method: 'PUT',
                headers: { 'Content-Type': 'image/webp' },
                upload_ticket: VALID_TICKET,
                expires_in_seconds: 300,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          return new Response(null, { status: 403 })
        },
      }),
    (err: unknown) => err instanceof AdminApiError && err.code === 'STORAGE_UPLOAD_FAILED'
  )
  assert.deepEqual(putFailUrls, ['/api/admin/r2-media-upload/prepare', VALID_IMAGE_URL])
})
