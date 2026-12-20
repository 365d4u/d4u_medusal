import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  IMAGE_JPEG_FALLBACK_QUALITY,
  IMAGE_MAX_BYTES,
  IMAGE_WEBP_QUALITY,
  ImagePreprocessError,
  STOREFRONT_IMAGE_MAX_EDGE_PX,
  preprocessImageForDirectUpload,
  type BrowserImagePreprocessRuntime,
  type CanvasLike,
} from '../src/lib/browser-image-preprocess.ts'
import { validateR2UploadUrl } from '../src/lib/r2-upload-url.ts'
import {
  handleReviewMediaUpload,
  handleReviewMediaUploadComplete,
  handleReviewMediaUploadPrepare,
  isAllowedR2UploadUrl,
  sanitizeR2ImageUploadHeaders,
  sanitizeR2UploadHeaders,
} from '../src/lib/shop-feedback-bff.ts'
import {
  ReviewMediaUploadError,
  buildDirectImagePutHeaders,
  buildDirectVideoPutHeaders,
  uploadReviewMediaFile,
  validateClientR2UploadUrl,
} from '../src/components/reviews/MediaUploadHelper.ts'

const R2_ORIGIN = 'https://acct123.r2.cloudflarestorage.com'
const VIDEO_PREFIX = '/d4u-media/c365/medusa/pending-video/'
const VALID_IMAGE_UUID = '11111111-2222-4333-8444-555555555555'
const VALID_IMAGE_URL = `${R2_ORIGIN}/d4u-media/c365/medusa/pending-media/store-review-${VALID_IMAGE_UUID}.webp?X-Amz-Signature=sig123`
const VALID_VIDEO_URL = `${R2_ORIGIN}/d4u-media/c365/medusa/pending-video/review-clip-123.mp4?X-Amz-Signature=sig456`
const VALID_TICKET = `eyJzY29wZSI6InN0b3JlLXJldmlldyJ9.${'G'.repeat(43)}`

const PROD_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:19000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item313',
  R2_UPLOAD_ORIGIN: R2_ORIGIN,
  R2_UPLOAD_PATH_PREFIX: VIDEO_PREFIX,
  R2_BUCKET: 'd4u-media',
}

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
          getImageData: () => ({
            data: new Uint8ClampedArray([
              255, 255, 255, 255,
              12, 34, 56, config.hasAlpha ? 0 : 255,
            ]),
          }),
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
      canvasFinalDims: createdCanvas
        ? { width: createdCanvas.width, height: createdCanvas.height }
        : null,
      toBlobCalls,
    }),
  }
}

describe('Item 313 Wave 2: Storefront 3-Layer Image Preprocess, BFF Controls, Strict R2 URL Validation & Zero Relay Fallback', () => {
  it('preprocesses storefront images at 1600px max edge with WebP 0.82, Safari JPEG 0.85 fallback, PNG alpha preservation, GIF passthrough, and no-bloat guard', async () => {
    // Layer 1: 3200x2400 -> 1600x1200 WebP 0.82
    const photo = new File([new Uint8Array(9000)], 'Unboxing Photo.PNG', { type: 'image/png' })
    const webpMock = createMockRuntime({
      width: 3200,
      height: 2400,
      toBlobImpl: (type) =>
        type === 'image/webp' ? new Blob([new Uint8Array(1500)], { type: 'image/webp' }) : null,
    })
    const l1 = await preprocessImageForDirectUpload(photo, {
      maxEdgePx: STOREFRONT_IMAGE_MAX_EDGE_PX,
      runtime: webpMock.runtime,
    })
    assert.equal(l1.strategy, 'webp')
    assert.equal(l1.contentType, 'image/webp')
    assert.equal(l1.filename, 'unboxing-photo.webp')
    assert.equal(l1.width, 1600)
    assert.equal(l1.height, 1200)
    assert.equal(l1.sizeBytes, 1500)
    assert.equal(webpMock.getState().cleanedUp, true)
    assert.deepEqual(webpMock.getState().canvasFinalDims, { width: 0, height: 0 })
    assert.equal(webpMock.getState().toBlobCalls[0]?.quality, IMAGE_WEBP_QUALITY)

    // Layer 2: legacy Safari returning image/png for WebP request on opaque image -> JPEG 0.85
    const opaqueMock = createMockRuntime({
      width: 1200,
      height: 900,
      hasAlpha: false,
      toBlobImpl: (type) => {
        if (type === 'image/webp') return new Blob([new Uint8Array(8000)], { type: 'image/png' })
        if (type === 'image/jpeg') return new Blob([new Uint8Array(1800)], { type: 'image/jpeg' })
        return null
      },
    })
    const l2 = await preprocessImageForDirectUpload(photo, {
      maxEdgePx: STOREFRONT_IMAGE_MAX_EDGE_PX,
      runtime: opaqueMock.runtime,
    })
    assert.equal(l2.strategy, 'jpeg_fallback')
    assert.equal(l2.contentType, 'image/jpeg')
    assert.equal(l2.filename, 'unboxing-photo.jpg')
    assert.equal(opaqueMock.getState().toBlobCalls[1]?.quality, IMAGE_JPEG_FALLBACK_QUALITY)

    // Layer 3: transparent PNG stays PNG
    const alphaMock = createMockRuntime({
      width: 1000,
      height: 1000,
      hasAlpha: true,
      toBlobImpl: (type) => {
        if (type === 'image/webp') return new Blob([new Uint8Array(3000)], { type: 'image/png' })
        if (type === 'image/jpeg') throw new Error('Must not flatten transparent PNG')
        return new Blob([new Uint8Array(3000)], { type: 'image/png' })
      },
    })
    const l3 = await preprocessImageForDirectUpload(photo, {
      maxEdgePx: STOREFRONT_IMAGE_MAX_EDGE_PX,
      runtime: alphaMock.runtime,
    })
    assert.equal(l3.strategy, 'png_alpha_fallback')
    assert.equal(l3.contentType, 'image/png')
    assert.equal(l3.filename, 'unboxing-photo.png')

    // GIF passthrough skips Canvas and enforces 10 MiB limit
    let gifDecoded = false
    const gif = new File([new Uint8Array(1024)], 'sparkle.gif', { type: 'image/gif' })
    const gifRes = await preprocessImageForDirectUpload(gif, {
      runtime: {
        decodeImage: async () => {
          gifDecoded = true
          throw new Error('GIF must bypass Canvas')
        },
      },
    })
    assert.equal(gifDecoded, false)
    assert.equal(gifRes.strategy, 'gif_passthrough')
    assert.equal(gifRes.blob, gif)

    await assert.rejects(
      () =>
        preprocessImageForDirectUpload(
          new File([new Uint8Array(IMAGE_MAX_BYTES + 1)], 'huge.gif', { type: 'image/gif' })
        ),
      (err: unknown) => err instanceof ImagePreprocessError && err.code === 'FILE_TOO_LARGE'
    )

    // No-bloat guard keeps smaller unresized original
    const tiny = new File([new Uint8Array(400)], 'tiny.jpg', { type: 'image/jpeg' })
    const bloatMock = createMockRuntime({
      width: 400,
      height: 300,
      toBlobImpl: () => new Blob([new Uint8Array(800)], { type: 'image/webp' }),
    })
    const kept = await preprocessImageForDirectUpload(tiny, { runtime: bloatMock.runtime })
    assert.equal(kept.strategy, 'original_kept')
    assert.equal(kept.blob, tiny)
    assert.equal(kept.contentType, 'image/jpeg')

    // P1-2: Resized indexed PNG (2400x960, 6885 B) whose 1600px WebP output bloats to 15778 B -> MUST keep original!
    const stripedPng = new File([new Uint8Array(6885)], 'striped.png', { type: 'image/png' })
    const resizedBloatMock = createMockRuntime({
      width: 2400,
      height: 960,
      toBlobImpl: () => new Blob([new Uint8Array(15778)], { type: 'image/webp' }),
    })
    const keptResized = await preprocessImageForDirectUpload(stripedPng, {
      maxEdgePx: STOREFRONT_IMAGE_MAX_EDGE_PX,
      runtime: resizedBloatMock.runtime,
    })
    assert.equal(keptResized.strategy, 'original_kept')
    assert.equal(keptResized.blob, stripedPng)
    assert.equal(keptResized.contentType, 'image/png')
    assert.equal(keptResized.filename, 'striped.png')
    assert.equal(keptResized.sizeBytes, 6885)
    assert.equal(keptResized.width, 2400)
    assert.equal(keptResized.height, 960)

    // P1-2: Resized equal size & resized >10 MiB (while original <=10 MiB) -> keep original; both >10 MiB -> FILE_TOO_LARGE
    const resizedEqualMock = createMockRuntime({
      width: 2400,
      height: 960,
      toBlobImpl: () => new Blob([new Uint8Array(6885)], { type: 'image/webp' }),
    })
    assert.equal(
      (await preprocessImageForDirectUpload(stripedPng, { runtime: resizedEqualMock.runtime })).strategy,
      'original_kept'
    )
    const resizedOver10MbMock = createMockRuntime({
      width: 3200,
      height: 2400,
      toBlobImpl: () => new Blob([new Uint8Array(IMAGE_MAX_BYTES + 1024)], { type: 'image/webp' }),
    })
    assert.equal(
      (await preprocessImageForDirectUpload(stripedPng, { runtime: resizedOver10MbMock.runtime })).strategy,
      'original_kept'
    )
    const hugeOrig = new File([new Uint8Array(IMAGE_MAX_BYTES + 2048)], 'huge.png', { type: 'image/png' })
    await assert.rejects(
      () => preprocessImageForDirectUpload(hugeOrig, { runtime: resizedOver10MbMock.runtime }),
      (err: unknown) => err instanceof ImagePreprocessError && err.code === 'FILE_TOO_LARGE'
    )
  })

  it('strictly validates pending-media vs pending-video R2 URLs and rejects cross-kind, cross-bucket, cross-env, localhost, and traversal', () => {
    const prodConfig = {
      production: true,
      origin: R2_ORIGIN,
      prefix: VIDEO_PREFIX,
      bucket: 'd4u-media',
    }
    assert.equal(validateR2UploadUrl(VALID_IMAGE_URL, { ...prodConfig, kind: 'image' }), VALID_IMAGE_URL)
    assert.equal(validateR2UploadUrl(VALID_VIDEO_URL, { ...prodConfig, kind: 'video' }), VALID_VIDEO_URL)

    // Cross-kind rejected
    assert.equal(validateR2UploadUrl(VALID_VIDEO_URL, { ...prodConfig, kind: 'image' }), null)
    assert.equal(validateR2UploadUrl(VALID_IMAGE_URL, { ...prodConfig, kind: 'video' }), null)

    // Cross-bucket, cross-env, non-UUID image leaf, localhost, traversal, missing pin rejected
    for (const bad of [
      VALID_IMAGE_URL.replace('d4u-media', 'other-bucket'),
      VALID_IMAGE_URL.replace('c365', 'test_c365'),
      VALID_IMAGE_URL.replace(`store-review-${VALID_IMAGE_UUID}.webp`, 'admin-product-11111111-2222-4333-8444-555555555555.webp'),
      VALID_IMAGE_URL.replace(`store-review-${VALID_IMAGE_UUID}.webp`, 'store-review-not-a-uuid.webp'),
      VALID_IMAGE_URL.replace('pending-media/', 'pending-media/../pending-media/'),
      VALID_IMAGE_URL.replace('pending-media/', 'pending-media/%2e%2e/'),
      `https://127.0.0.1/d4u-media/c365/medusa/pending-media/store-review-${VALID_IMAGE_UUID}.webp`,
      `https://localhost/d4u-media/c365/medusa/pending-media/store-review-${VALID_IMAGE_UUID}.webp`,
    ]) {
      assert.equal(validateR2UploadUrl(bad, { ...prodConfig, kind: 'image' }), null, `Expected reject: ${bad}`)
    }
    assert.equal(validateR2UploadUrl(VALID_IMAGE_URL, { production: true, kind: 'image' }), null)
    assert.equal(isAllowedR2UploadUrl(VALID_IMAGE_URL, PROD_ENV, 'image'), VALID_IMAGE_URL)
    assert.equal(validateClientR2UploadUrl(VALID_IMAGE_URL, undefined, undefined, 'image'), VALID_IMAGE_URL)

    // Header sanitizers strictly allow ONLY Content-Type
    assert.deepEqual(
      sanitizeR2ImageUploadHeaders({ 'Content-Type': 'image/webp', 'X-Amz-Date': '20261220T000000Z', 'Cache-Control': 'public' }, 'image/webp'),
      { 'Content-Type': 'image/webp' }
    )
    assert.equal(sanitizeR2ImageUploadHeaders({ 'Content-Type': 'image/png' }, 'image/webp'), null)
    assert.deepEqual(
      sanitizeR2UploadHeaders({ 'Content-Type': 'video/mp4', 'Content-MD5': 'abc', 'X-Amz-Meta-A': '1' }),
      { 'content-type': 'video/mp4' }
    )
    assert.deepEqual([...buildDirectVideoPutHeaders({ 'content-type': 'video/mp4', 'x-amz-date': '1' }).keys()], ['content-type'])
    assert.deepEqual(buildDirectImagePutHeaders({ 'Content-Type': 'image/jpeg', 'X-Amz-Foo': 'bar' }, 'image/jpeg'), { 'Content-Type': 'image/jpeg' })
  })

  it('enforces CSRF, auth, 4 KiB cap, privacy headers, trusted IP forwarding, 429 Retry-After, and 410 retirement on BFF routes', async () => {
    const authHeaders = {
      Origin: 'https://www.365d4u.com',
      'Content-Type': 'application/json',
      Cookie: 'd4u_cust_at=live_customer_token',
      'X-Forwarded-For': '203.0.113.42',
    }

    // Retired /account/api/review-media & /shop/api/review-media return 410 before reading body
    for (const retiredUrl of [
      'https://www.365d4u.com/account/api/review-media',
      'https://www.365d4u.com/shop/api/review-media',
    ]) {
      const req = new Request(retiredUrl, {
        method: 'POST',
        headers: { Origin: 'https://www.365d4u.com', 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(64),
      })
      const r410 = await handleReviewMediaUpload(req, { env: PROD_ENV })
      assert.equal(r410.status, 410)
      assert.equal(req.bodyUsed, false, '410 handler must return before reading request body')
      assert.equal(r410.headers.get('cache-control'), 'no-store')
      assert.equal(r410.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(((await r410.json()) as { code: string }).code, 'DIRECT_UPLOAD_REQUIRED')
    }

    // CSRF rejection (403)
    const csrfRes = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
        method: 'POST',
        headers: { ...authHeaders, Origin: 'https://evil.example' },
        body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 100 }),
      }),
      { env: PROD_ENV }
    )
    assert.equal(csrfRes.status, 403)
    assert.equal(csrfRes.headers.get('cache-control'), 'no-store')
    assert.equal(csrfRes.headers.get('referrer-policy'), 'no-referrer')

    // 4 KiB cap (413)
    const bigRes = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ filename: 'a'.repeat(4500) + '.webp', content_type: 'image/webp', content_length: 100 }),
      }),
      { env: PROD_ENV }
    )
    assert.equal(bigRes.status, 413)
    assert.equal(bigRes.headers.get('cache-control'), 'no-store')

    // Prepare 200: verifies Bearer, publishable key, X-Forwarded-For, single Content-Type, privacy headers
    let capturedUpstreamHeaders: Headers | null = null
    const prepOk = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ filename: 'ring.webp', content_type: 'image/webp', content_length: 2048 }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'http://127.0.0.1:19000/store/review-media-upload/prepare')
          capturedUpstreamHeaders = new Headers(init?.headers)
          return new Response(
            JSON.stringify({
              upload_url: VALID_IMAGE_URL,
              method: 'PUT',
              headers: { 'Content-Type': 'image/webp', 'X-Amz-Extra': 'strip-me' },
              upload_ticket: VALID_TICKET,
              expires_in_seconds: 300,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(prepOk.status, 200)
    assert.equal(prepOk.headers.get('cache-control'), 'no-store')
    assert.equal(prepOk.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(capturedUpstreamHeaders!.get('authorization'), 'Bearer live_customer_token')
    assert.equal(capturedUpstreamHeaders!.get('x-publishable-api-key'), 'pk_test_item313')
    const prepJson = (await prepOk.json()) as Record<string, unknown>
    assert.deepEqual(prepJson.headers, { 'Content-Type': 'image/webp' })

    // Prepare 429 preserves Retry-After + privacy headers
    const prep429 = await handleReviewMediaUploadPrepare(
      new Request('https://www.365d4u.com/account/api/review-media-upload/prepare', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ filename: 'ring.webp', content_type: 'image/webp', content_length: 2048 }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '90' },
          }),
      }
    )
    assert.equal(prep429.status, 429)
    assert.equal(prep429.headers.get('retry-after'), '90')
    assert.equal(prep429.headers.get('cache-control'), 'no-store')
    assert.equal(prep429.headers.get('referrer-policy'), 'no-referrer')

    // Complete 200 & 409 UPLOAD_CONFLICT
    const completeOk = await handleReviewMediaUploadComplete(
      new Request('https://www.365d4u.com/account/api/review-media-upload/complete', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ upload_ticket: VALID_TICKET }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async (url) => {
          assert.equal(String(url), 'http://127.0.0.1:19000/store/review-media-upload/complete')
          return new Response(
            JSON.stringify({
              url: 'https://img.3654u.top/c365/medusa/review-123-01J00000000000000000000000.webp',
              key: 'c365/medusa/review-123-01J00000000000000000000000.webp',
              content_type: 'image/webp',
              size_bytes: 2048,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        },
      }
    )
    assert.equal(completeOk.status, 200)
    assert.equal(completeOk.headers.get('cache-control'), 'no-store')
    assert.equal(completeOk.headers.get('referrer-policy'), 'no-referrer')

    const complete409 = await handleReviewMediaUploadComplete(
      new Request('https://www.365d4u.com/account/api/review-media-upload/complete', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ upload_ticket: VALID_TICKET }),
      }),
      {
        env: PROD_ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'UPLOAD_CONFLICT', message: 'Image missing.' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          }),
      }
    )
    assert.equal(complete409.status, 409)
    assert.equal(((await complete409.json()) as { code: string }).code, 'UPLOAD_CONFLICT')
  })

  it('uploadReviewMediaFile runs direct R2 upload for images & videos with single Content-Type and ZERO server binary fallback on any failure', async () => {
    const mock = createMockRuntime({
      width: 2000,
      height: 1500,
      toBlobImpl: (type) =>
        type === 'image/webp' ? new Blob([new Uint8Array(777)], { type: 'image/webp' }) : null,
    })

    // 1. Image happy path
    const imgCalls: Array<{ url: string; method: string; headers: Headers; init?: RequestInit }> = []
    const imgFile = new File([new Uint8Array(4000)], 'pendant.png', { type: 'image/png' })
    const uploadedImg = await uploadReviewMediaFile(imgFile, {
      preprocessOptions: { runtime: mock.runtime },
      fetchImpl: async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        imgCalls.push({ url, method: (init?.method || 'GET').toUpperCase(), headers, init })

        if (url === '/account/api/review-media-upload/prepare') {
          assert.equal(headers.get('content-type'), 'application/json')
          assert.deepEqual(JSON.parse(String(init?.body)), {
            filename: 'pendant.webp',
            content_type: 'image/webp',
            content_length: 777,
          })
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
        if (url === VALID_IMAGE_URL) {
          assert.equal(init?.method, 'PUT')
          assert.equal(init?.credentials, 'omit')
          assert.equal(init?.redirect, 'error')
          assert.equal(init?.referrerPolicy, 'no-referrer')
          assert.deepEqual([...headers.keys()], ['content-type'])
          assert.equal(headers.get('content-type'), 'image/webp')
          return new Response(null, { status: 200 })
        }
        if (url === '/account/api/review-media-upload/complete') {
          assert.deepEqual(JSON.parse(String(init?.body)), { upload_ticket: VALID_TICKET })
          return new Response(
            JSON.stringify({
              url: 'https://img.3654u.top/c365/medusa/review-pendant-01J00000000000000000000000.webp',
              key: 'c365/medusa/review-pendant-01J00000000000000000000000.webp',
              content_type: 'image/webp',
              size_bytes: 777,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
    })
    assert.deepEqual(uploadedImg, {
      type: 'image',
      url: 'https://img.3654u.top/c365/medusa/review-pendant-01J00000000000000000000000.webp',
    })
    assert.equal(imgCalls.some((c) => c.url.includes('/review-media') && !c.url.includes('/review-media-upload/')), false)

    // 2. Video prepare 503 / 500 MUST throw ReviewMediaUploadError and NEVER fall back to /account/api/review-media!
    const videoFile = new File([new Uint8Array(64)], 'clip.mp4', { type: 'video/mp4' })
    const videoFailUrls: string[] = []
    await assert.rejects(
      () =>
        uploadReviewMediaFile(videoFile, {
          fetchImpl: async (input) => {
            videoFailUrls.push(String(input))
            return new Response(
              JSON.stringify({ code: 'SERVICE_BUSY', message: 'Temporarily unavailable' }),
              { status: 503, headers: { 'Content-Type': 'application/json', 'Retry-After': '15' } }
            )
          },
        }),
      (err: unknown) =>
        err instanceof ReviewMediaUploadError &&
        err.status === 503 &&
        err.code === 'SERVICE_BUSY' &&
        err.retryAfter === '15'
    )
    assert.deepEqual(
      videoFailUrls,
      ['/account/api/review-video-upload'],
      'Video prepare failure MUST NOT fall through to /account/api/review-media'
    )

    // 3. Image prepare 429 / 500 MUST throw ReviewMediaUploadError preserving status/code/retryAfter with ZERO relay fallback
    const imgFailUrls: string[] = []
    await assert.rejects(
      () =>
        uploadReviewMediaFile(imgFile, {
          preprocessOptions: { runtime: mock.runtime },
          fetchImpl: async (input) => {
            imgFailUrls.push(String(input))
            return new Response(
              JSON.stringify({ code: 'RATE_LIMITED', message: 'Too many uploads' }),
              { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '45' } }
            )
          },
        }),
      (err: unknown) =>
        err instanceof ReviewMediaUploadError &&
        err.status === 429 &&
        err.code === 'RATE_LIMITED' &&
        err.retryAfter === '45'
    )
    assert.deepEqual(imgFailUrls, ['/account/api/review-media-upload/prepare'])

    // 4. P2-2: AbortSignal stops upload immediately after PUT and NEVER calls complete
    const abortCtrl = new AbortController()
    const abortedCalls: string[] = []
    await assert.rejects(
      () =>
        uploadReviewMediaFile(imgFile, {
          preprocessOptions: { runtime: mock.runtime },
          signal: abortCtrl.signal,
          fetchImpl: async (input) => {
            const url = String(input)
            abortedCalls.push(url)
            if (url === '/account/api/review-media-upload/prepare') {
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
            if (url === VALID_IMAGE_URL) {
              // Abort while PUT is finishing -> complete MUST NOT fire!
              abortCtrl.abort()
              return new Response(null, { status: 200 })
            }
            throw new Error(`Must never call next stage after abort: ${url}`)
          },
        }),
      (err: unknown) => err instanceof ReviewMediaUploadError && err.code === 'UPLOAD_ABORTED'
    )
    assert.deepEqual(abortedCalls, ['/account/api/review-media-upload/prepare', VALID_IMAGE_URL])

    // 5. P2-4: Non-abort fetch TypeError across image & video stages wraps cleanly in ReviewMediaUploadError without leaking signed URL/ticket
    for (const stage of ['prepare', 'put', 'complete'] as const) {
      await assert.rejects(
        () =>
          uploadReviewMediaFile(imgFile, {
            preprocessOptions: { runtime: mock.runtime },
            fetchImpl: async (input) => {
              const url = String(input)
              if (url === '/account/api/review-media-upload/prepare') {
                if (stage === 'prepare') throw new TypeError('Failed to fetch')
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
              if (url === VALID_IMAGE_URL) {
                if (stage === 'put') throw new TypeError('Failed to fetch')
                return new Response(null, { status: 200 })
              }
              if (stage === 'complete') throw new TypeError('Failed to fetch')
              return new Response('{}', { status: 200 })
            },
          }),
        (err: unknown) =>
          err instanceof ReviewMediaUploadError &&
          err.code === 'NETWORK_ERROR' &&
          !err.message.includes('X-Amz-Signature') &&
          !err.message.includes(VALID_TICKET)
      )
    }

    for (const stage of ['prepare', 'put', 'complete'] as const) {
      await assert.rejects(
        () =>
          uploadReviewMediaFile(videoFile, {
            fetchImpl: async (input, init) => {
              const url = String(input)
              if (url === '/account/api/review-video-upload') {
                const body = JSON.parse(String(init?.body)) as { action: string }
                if (body.action === 'prepare') {
                  if (stage === 'prepare') throw new TypeError('Failed to fetch')
                  return new Response(
                    JSON.stringify({
                      url: VALID_VIDEO_URL,
                      headers: { 'content-type': 'video/mp4' },
                      receipt: 'rcpt_net_err',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                  )
                }
                if (stage === 'complete') throw new TypeError('Failed to fetch')
              }
              if (url === VALID_VIDEO_URL && stage === 'put') {
                throw new TypeError('Failed to fetch')
              }
              return new Response('{}', { status: 200 })
            },
          }),
        (err: unknown) =>
          err instanceof ReviewMediaUploadError &&
          err.code === 'NETWORK_ERROR' &&
          !err.message.includes('X-Amz-Signature') &&
          !err.message.includes('rcpt_net_err')
      )
    }

    // 6. P2-4: Mid-body stream drop after 200 headers -> NETWORK_ERROR (not raw TypeError or destination security failure);
    // invalid 200 JSON -> 502 INVALID_UPSTREAM_RESPONSE; abort during body read -> UPLOAD_ABORTED
    const makeBodyDropResponse = () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        text: async () => {
          throw new TypeError('terminated')
        },
      }) as unknown as Response

    for (const stage of ['prepare', 'complete'] as const) {
      await assert.rejects(
        () =>
          uploadReviewMediaFile(imgFile, {
            preprocessOptions: { runtime: mock.runtime },
            fetchImpl: async (input) => {
              const url = String(input)
              if (url === '/account/api/review-media-upload/prepare') {
                if (stage === 'prepare') return makeBodyDropResponse()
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
              if (url === VALID_IMAGE_URL) return new Response(null, { status: 200 })
              return makeBodyDropResponse()
            },
          }),
        (err: unknown) =>
          err instanceof ReviewMediaUploadError &&
          err.code === 'NETWORK_ERROR' &&
          !err.message.toLowerCase().includes('security verification')
      )
    }

    for (const stage of ['prepare', 'complete'] as const) {
      await assert.rejects(
        () =>
          uploadReviewMediaFile(videoFile, {
            fetchImpl: async (input, init) => {
              const url = String(input)
              if (url === '/account/api/review-video-upload') {
                const body = JSON.parse(String(init?.body)) as { action: string }
                if (body.action === 'prepare') {
                  if (stage === 'prepare') return makeBodyDropResponse()
                  return new Response(
                    JSON.stringify({
                      url: VALID_VIDEO_URL,
                      headers: { 'content-type': 'video/mp4' },
                      receipt: 'rcpt_drop_test',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                  )
                }
                return makeBodyDropResponse()
              }
              return new Response(null, { status: 200 })
            },
          }),
        (err: unknown) =>
          err instanceof ReviewMediaUploadError &&
          err.code === 'NETWORK_ERROR' &&
          !err.message.toLowerCase().includes('security verification')
      )
    }

    // Invalid JSON on 200 prepare -> 502 INVALID_UPSTREAM_RESPONSE (not misreported as destination failure)
    await assert.rejects(
      () =>
        uploadReviewMediaFile(imgFile, {
          preprocessOptions: { runtime: mock.runtime },
          fetchImpl: async () =>
            new Response('{broken-json', { status: 200, headers: { 'Content-Type': 'application/json' } }),
        }),
      (err: unknown) =>
        err instanceof ReviewMediaUploadError &&
        err.status === 502 &&
        err.code === 'INVALID_UPSTREAM_RESPONSE' &&
        !err.message.toLowerCase().includes('security verification')
    )

    // Aborted while reading response body -> UPLOAD_ABORTED
    const bodyAbortCtrl = new AbortController()
    await assert.rejects(
      () =>
        uploadReviewMediaFile(videoFile, {
          signal: bodyAbortCtrl.signal,
          fetchImpl: async () =>
            ({
              ok: true,
              status: 200,
              headers: new Headers({ 'Content-Type': 'application/json' }),
              text: async () => {
                bodyAbortCtrl.abort()
                throw new TypeError('aborted')
              },
            }) as unknown as Response,
        }),
      (err: unknown) => err instanceof ReviewMediaUploadError && err.code === 'UPLOAD_ABORTED'
    )
  })
})
