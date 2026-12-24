import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
  derivePublishedKeyPrefix,
  extractSingleR2ContentType,
  validateAdminR2UploadUrl,
  validateClientAdminR2UploadUrl,
  validatePublishedAdminCdnUrl,
} from '../../src/lib/r2-upload-url.ts'
import {
  AdminApiError,
  adminApi,
  mapAdminMediaUploadError,
  putBlobToPresignedR2Url,
  uploadAdminImageDirect,
} from '../../src/lib/api-client.ts'
import { POST as adminUploadPost } from '../../src/app/api/admin-upload/route.ts'
import {
  GET as adminProxyGet,
  POST as adminProxyPost,
  PUT as adminProxyPut,
} from '../../src/app/api/admin/[...path]/route.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const VALID_R2_ACCOUNT = '0123456789abcdef0123456789abcdef'
const VALID_R2_ORIGIN = `https://${VALID_R2_ACCOUNT}.r2.cloudflarestorage.com`
const VALID_VIDEO_PREFIX = '/d4u-media/c365/medusa/pending-video/'
const VALID_IMAGE_URL = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp?X-Amz-Signature=deadbeef`
const VALID_VIDEO_URL = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-video/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000000.mp4?X-Amz-Signature=deadbeef`
const VALID_TICKET = `eyJzY29wZSI6ImFkbWluLXByb2R1Y3QifQ.${'A'.repeat(43)}`
const VALID_VIDEO_RECEIPT = `eyJmaWxlbmFtZSI6InZpZGVvLTEubXA0In0.${'V'.repeat(43)}`
const VALID_CDN_IMAGE_URL = 'https://img.3654u.top/c365/medusa/ring-01J00000000000000000000000.webp'
const VALID_CDN_VIDEO_URL = 'https://img.3654u.top/c365/medusa/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000000.mp4'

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

async function withMockUpstream(
  handler: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>
) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(Buffer.from(c)))
    req.on('end', () => handler(req, Buffer.concat(chunks), res))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as { port: number }
  try {
    await fn(`http://127.0.0.1:${addr.port}`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

async function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>
) {
  const env = process.env as Record<string, string | undefined>
  const saved = new Map<string, string | undefined>()
  for (const key of Object.keys(overrides)) {
    saved.set(key, env[key])
    if (overrides[key] === undefined) delete env[key]
    else env[key] = overrides[key]
  }
  try {
    await fn()
  } finally {
    for (const [key, val] of saved.entries()) {
      if (val === undefined) delete env[key]
      else env[key] = val
    }
  }
}

test('3-layer image preprocessor: Layer 1 WebP 0.82 downscales to 2048px, releases bitmap/canvas, and rewrites filename', async () => {
  const bigJpg = new File([new Uint8Array(8000)], '../My Ring Photo (1).JPEG', {
    type: 'image/jpeg',
  })
  const mock = createMockRuntime({
    width: 4096,
    height: 3072,
    toBlobImpl: type =>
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
    toBlobImpl: type => {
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
    toBlobImpl: type => {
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

test('3-layer image preprocessor (P1-2): resized no-bloat guard keeps original when larger/equal/over-10MiB, GIF passthrough & decode fallback', async () => {
  // P1-2a: Resized 2400x960 indexed PNG (6885 B) whose WebP output bloats to 25112 B -> MUST keep original PNG!
  const indexedPng = new File([new Uint8Array(6885)], 'striped.png', { type: 'image/png' })
  const resizedBloatMock = createMockRuntime({
    width: 2400,
    height: 960,
    toBlobImpl: () => new Blob([new Uint8Array(25112)], { type: 'image/webp' }),
  })
  const keptBloat = await preprocessImageForDirectUpload(indexedPng, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: resizedBloatMock.runtime,
  })
  assert.equal(keptBloat.strategy, 'original_kept')
  assert.equal(keptBloat.blob, indexedPng)
  assert.equal(keptBloat.contentType, 'image/png')
  assert.equal(keptBloat.filename, 'striped.png')
  assert.equal(keptBloat.sizeBytes, 6885)
  assert.equal(keptBloat.width, 2400)
  assert.equal(keptBloat.height, 960)

  // P1-2b: Resized output equal to original size -> MUST keep original
  const equalMock = createMockRuntime({
    width: 3000,
    height: 1500,
    toBlobImpl: () => new Blob([new Uint8Array(6885)], { type: 'image/webp' }),
  })
  const keptEqual = await preprocessImageForDirectUpload(indexedPng, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: equalMock.runtime,
  })
  assert.equal(keptEqual.strategy, 'original_kept')
  assert.equal(keptEqual.blob, indexedPng)

  // P1-2c: Resized output exceeds 10 MiB while valid original is <= 10 MiB -> keeps original instead of failing!
  const over10MbMock = createMockRuntime({
    width: 4000,
    height: 3000,
    toBlobImpl: () => new Blob([new Uint8Array(IMAGE_MAX_BYTES + 1024)], { type: 'image/webp' }),
  })
  const keptSafe = await preprocessImageForDirectUpload(indexedPng, {
    maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
    runtime: over10MbMock.runtime,
  })
  assert.equal(keptSafe.strategy, 'original_kept')
  assert.equal(keptSafe.blob, indexedPng)

  // P1-2d: Original > 10 MiB AND resized output still > 10 MiB -> throws FILE_TOO_LARGE
  const hugeOrig = new File([new Uint8Array(IMAGE_MAX_BYTES + 2048)], 'huge.png', { type: 'image/png' })
  await assert.rejects(
    () =>
      preprocessImageForDirectUpload(hugeOrig, {
        maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
        runtime: over10MbMock.runtime,
      }),
    (err: unknown) => err instanceof ImagePreprocessError && err.code === 'FILE_TOO_LARGE'
  )

  // GIF passthrough skips Canvas and enforces 10 MiB cap
  let canvasTouched = false
  const gif = new File(['GIF89a', new Uint8Array([64, 1, 240, 0])], 'spin.gif', { type: 'image/gif' })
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
  assert.deepEqual([gifRes.width, gifRes.height], [320, 240])

  const bigGif = new File([new Uint8Array(IMAGE_MAX_BYTES + 1)], 'huge.gif', { type: 'image/gif' })
  await assert.rejects(
    () => preprocessImageForDirectUpload(bigGif),
    (err: unknown) => err instanceof ImagePreprocessError && err.code === 'FILE_TOO_LARGE'
  )

  // Canvas exception fallback: valid <=10 MiB original passes through; >10 MiB or SVG throws
  const tinyJpg = new File([new Uint8Array(500)], 'tiny.jpg', { type: 'image/jpeg' })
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
  const original = await preprocessImageForDirectUpload(tinyJpg, {
    runtime: createMockRuntime({ width: 600, height: 900, toBlobImpl: () => null }).runtime,
  })
  assert.deepEqual([original.width, original.height], [600, 900])

  const svgFile = new File(['<svg></svg>'], 'evil.svg', { type: 'image/svg+xml' })
  await assert.rejects(
    () => preprocessImageForDirectUpload(svgFile),
    (err: unknown) => err instanceof ImagePreprocessError && err.code === 'UNSUPPORTED_IMAGE_TYPE'
  )

  assert.equal(buildSafeImageFilename('../../evil\u0000name.png', 'image/webp'), 'evilname.webp')
})

test('P0-1 & P2-3: Admin BFF isolates r2-video-upload & r2-media-upload (POST-only, JSON, 4 KiB cap, strict schema rebuild, 64 KiB response cap, CDN check)', async () => {
  // Proxy-guard exact path checks
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'prepare']).ok, true)
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'complete']).ok, true)
  assert.equal(validateAdminProxySegments(['r2-media-upload']).ok, false)
  assert.equal(validateAdminProxySegments(['r2-media-upload', 'other']).ok, false)
  assert.equal(validateAdminProxySegments(['r2-video-upload']).ok, true)
  assert.equal(validateAdminProxySegments(['r2-video-upload', 'prepare']).ok, false)
  assert.equal(validateAdminProxySegments(['r2-video-upload', 'extra']).ok, false)
  assert.equal(validateAdminProxySegments(['uploads']).ok, false)

  // /api/admin-upload returns 410 DIRECT_UPLOAD_REQUIRED immediately
  const retiredRes = await adminUploadPost()
  assert.equal(retiredRes.status, 410)
  assert.equal(retiredRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(retiredRes.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(((await retiredRes.json()) as { code: string }).code, 'DIRECT_UPLOAD_REQUIRED')

  let upstreamCalls = 0
  let upstreamBytesReceived = 0
  let lastUpstreamBody = ''
  let upstreamResponder: (req: http.IncomingMessage, res: http.ServerResponse) => void = (_req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ url: VALID_VIDEO_URL, headers: { 'content-type': 'video/mp4' }, receipt: VALID_VIDEO_RECEIPT }))
  }

  await withMockUpstream(
    (req, body, res) => {
      upstreamCalls += 1
      upstreamBytesReceived += body.byteLength
      lastUpstreamBody = body.toString('utf8')
      upstreamResponder(req, res)
    },
    async mockUrl => {
      await withEnv(
        {
          NODE_ENV: 'production',
          MEDUSA_BACKEND_URL: mockUrl,
          R2_UPLOAD_ORIGIN: VALID_R2_ORIGIN,
          R2_UPLOAD_PATH_PREFIX: VALID_VIDEO_PREFIX,
          R2_BUCKET: 'd4u-media',
        },
        async () => {
          const authHeaders = {
            Origin: 'http://localhost:3002',
            Cookie: 'd4u_console_iam_sid=iam_sid_unit_test',
          }

          // P0-1: Non-POST on r2-video-upload -> 405, 0 upstream calls
          const vidGet = await adminProxyGet(
            new Request('http://localhost:3002/api/admin/r2-video-upload', { method: 'GET', headers: authHeaders }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(vidGet.status, 405)

          const vidPut = await adminProxyPut(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'PUT',
              headers: { ...authHeaders, 'Content-Type': 'video/mp4' },
              body: new Uint8Array(8192),
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(vidPut.status, 405)

          // P0-1: 8192 B video/mp4 body to POST /api/admin/r2-video-upload -> 415, 0 upstream bytes!
          const vidMp4 = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'video/mp4' },
              body: new Uint8Array(8192),
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(vidMp4.status, 415)

          // P0-1: 4097 B JSON (declared & chunked without Content-Length) -> 413, 0 upstream calls!
          const over4k = JSON.stringify({ action: 'complete', receipt: 'a'.repeat(4070) })
          assert.ok(Buffer.byteLength(over4k) > 4096)
          const vid413Declared = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(over4k)),
              },
              body: over4k,
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(vid413Declared.status, 413)

          let chunksPulled = 0
          const chunkedOver4k = new ReadableStream<Uint8Array>({
            pull(controller) {
              chunksPulled += 1
              if (chunksPulled > 10) {
                controller.close()
                return
              }
              controller.enqueue(new Uint8Array(1024).fill(0x78))
            },
          })
          const vid413Chunked = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: chunkedOver4k,
              // @ts-expect-error duplex needed in Node fetch Request
              duplex: 'half',
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(vid413Chunked.status, 413)
          assert.ok(chunksPulled <= 6, 'Stream must cancel immediately once 4 KiB exceeded')

          // P0-1 & P2-3: Invalid JSON / empty {} / unknown fields rejected at BFF with 0 upstream calls!
          for (const [seg, badBody, expectedStatus] of [
            [['r2-video-upload'], '{}', 400],
            [['r2-video-upload'], JSON.stringify({ action: 'prepare', bytes: 100, extra: 1 }), 400],
            [['r2-video-upload'], JSON.stringify({ action: 'prepare', bytes: 5 }), 400],
            [['r2-video-upload'], JSON.stringify({ action: 'complete', receipt: 'bad' }), 400],
            [['r2-media-upload', 'prepare'], '{}', 400],
            [['r2-media-upload', 'complete'], '{}', 400],
            [['r2-media-upload', 'complete'], JSON.stringify({ upload_ticket: 'bad' }), 403],
          ] as const) {
            const r = await adminProxyPost(
              new Request(`http://localhost:3002/api/admin/${seg.join('/')}`, {
                method: 'POST',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: badBody,
              }),
              { params: Promise.resolve({ path: [...seg] }) }
            )
            assert.equal(r.status, expectedStatus, `Expected ${expectedStatus} for ${seg.join('/')} ${badBody}`)
          }

          assert.equal(upstreamCalls, 0, 'ALL invalid control requests MUST reach 0 upstream calls')
          assert.equal(upstreamBytesReceived, 0, 'ALL invalid control requests MUST send 0 upstream bytes')

          // Valid video prepare -> rebuilds canonical JSON and validates pinned R2 URL
          const validVidPrep = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'prepare', bytes: 4096 }),
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(validVidPrep.status, 200)
          assert.equal(lastUpstreamBody, '{"action":"prepare","bytes":4096}')

          // P2-3: Upstream image prepare returning wrong method ('POST') or mismatched MIME -> 502!
          upstreamResponder = (_req, res) => {
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                upload_url: VALID_IMAGE_URL,
                method: 'POST',
                headers: { 'Content-Type': 'image/webp' },
                upload_ticket: VALID_TICKET,
                expires_in_seconds: 300,
              })
            )
          }
          const badMethodRes = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
          )
          assert.equal(badMethodRes.status, 502)

          upstreamResponder = (_req, res) => {
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                upload_url: VALID_IMAGE_URL,
                method: 'PUT',
                headers: { 'Content-Type': 'image/png' }, // mismatched vs requested image/webp!
                upload_ticket: VALID_TICKET,
                expires_in_seconds: 300,
              })
            )
          }
          const badMimeRes = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
          )
          assert.equal(badMimeRes.status, 502)

          // P2-3: Upstream > 64 KiB response -> 502!
          upstreamResponder = (_req, res) => {
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ pad: 'x'.repeat(70 * 1024) }))
          }
          const hugeUpstreamRes = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
          )
          assert.equal(hugeUpstreamRes.status, 502)

          // P2-3: Upstream complete returning non-CDN URL or pending-media key -> 502!
          upstreamResponder = (_req, res) => {
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                url: 'https://evil.example.com/c365/medusa/ring.webp',
                key: 'c365/medusa/ring.webp',
                content_type: 'image/webp',
                size_bytes: 128,
              })
            )
          }
          const badCdnComplete = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/complete', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ upload_ticket: VALID_TICKET }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'complete'] }) }
          )
          assert.equal(badCdnComplete.status, 502)

          upstreamResponder = (_req, res) => {
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                url: 'https://img.3654u.top/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp',
                key: 'c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp',
                content_type: 'image/webp',
                size_bytes: 128,
              })
            )
          }
          const pendingComplete = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/complete', {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ upload_ticket: VALID_TICKET }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'complete'] }) }
          )
          assert.equal(pendingComplete.status, 502)
        }
      )
    }
  )
})

test('P1-1: Production enforces mandatory R2 origin + prefix pin on BOTH BFF and client (missing either fails closed)', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: undefined,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: undefined,
    },
    async () => {
      // Missing both -> fail closed for image & video
      assert.equal(validateClientAdminR2UploadUrl(VALID_IMAGE_URL, 'image'), null)
      assert.equal(validateClientAdminR2UploadUrl(VALID_VIDEO_URL, 'video'), null)
      // Client overrides ignored in production!
      assert.equal(
        validateClientAdminR2UploadUrl(VALID_IMAGE_URL, 'image', {
          origin: VALID_R2_ORIGIN,
          prefix: VALID_VIDEO_PREFIX,
        }),
        null
      )
    }
  )

  // Missing prefix only -> fail closed
  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: VALID_R2_ORIGIN,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: undefined,
    },
    async () => {
      assert.equal(validateClientAdminR2UploadUrl(VALID_IMAGE_URL, 'image'), null)
      assert.equal(validateClientAdminR2UploadUrl(VALID_VIDEO_URL, 'video'), null)
    }
  )

  // Missing origin only -> fail closed
  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: undefined,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: VALID_VIDEO_PREFIX,
    },
    async () => {
      assert.equal(validateClientAdminR2UploadUrl(VALID_IMAGE_URL, 'image'), null)
      assert.equal(validateClientAdminR2UploadUrl(VALID_VIDEO_URL, 'video'), null)
    }
  )

  // Both pins configured -> accepts matching account/bucket/env, rejects cross-account/bucket/env
  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_R2_UPLOAD_ORIGIN: VALID_R2_ORIGIN,
      NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX: VALID_VIDEO_PREFIX,
    },
    async () => {
      assert.equal(validateClientAdminR2UploadUrl(VALID_IMAGE_URL, 'image'), VALID_IMAGE_URL)
      assert.equal(validateClientAdminR2UploadUrl(VALID_VIDEO_URL, 'video'), VALID_VIDEO_URL)
      assert.equal(
        validateClientAdminR2UploadUrl(VALID_IMAGE_URL.replace(VALID_R2_ACCOUNT, 'fedcba9876543210fedcba9876543210'), 'image'),
        null
      )
      assert.equal(
        validateClientAdminR2UploadUrl(VALID_IMAGE_URL.replace('d4u-media', 'other-bucket'), 'image'),
        null
      )
      assert.equal(
        validateClientAdminR2UploadUrl(VALID_IMAGE_URL.replace('c365', 'test_c365'), 'image'),
        null
      )
    }
  )

  // BFF under NODE_ENV=production WITHOUT R2_UPLOAD_ORIGIN/PREFIX rejects prepare with 502!
  await withMockUpstream(
    (_req, _body, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          upload_url: VALID_IMAGE_URL,
          method: 'PUT',
          headers: { 'Content-Type': 'image/webp' },
          upload_ticket: VALID_TICKET,
          expires_in_seconds: 300,
        })
      )
    },
    async mockUrl => {
      await withEnv(
        {
          NODE_ENV: 'production',
          MEDUSA_BACKEND_URL: mockUrl,
          R2_UPLOAD_ORIGIN: undefined,
          R2_UPLOAD_PATH_PREFIX: undefined,
        },
        async () => {
          const res = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
              method: 'POST',
              headers: {
                Origin: 'http://localhost:3002',
                Cookie: 'd4u_console_iam_sid=iam_sid_unit_test',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
          )
          assert.equal(res.status, 502)
        }
      )
    }
  )

  // Published CDN URL validator
  assert.equal(validatePublishedAdminCdnUrl(VALID_CDN_IMAGE_URL, 'image'), VALID_CDN_IMAGE_URL)
  assert.equal(validatePublishedAdminCdnUrl(VALID_CDN_VIDEO_URL, 'video'), VALID_CDN_VIDEO_URL)
  assert.equal(validatePublishedAdminCdnUrl('https://evil.example.com/c365/medusa/a.webp', 'image'), null)
  assert.equal(validatePublishedAdminCdnUrl('https://img.3654u.top/c365/medusa/pending-media/a.webp', 'image'), null)
  assert.equal(validatePublishedAdminCdnUrl('https://img.3654u.top/c365/medusa/a.mp4', 'image'), null)
  assert.equal(extractSingleR2ContentType({ 'Content-Type': 'image/webp', 'X-Amz-Meta-Foo': 'bar' }, 'image/webp'), 'image/webp')
  assert.equal(validateAdminR2UploadUrl('http://127.0.0.1:9000/d4u-media/c365/medusa/pending-video/video-1.mp4', { kind: 'video' }), null)
})

test('P2-1 & P2-4: uploadAdminImageDirect & putBlobToPresignedR2Url enforce redirect:error, Retry-After, network error wrapping, and zero UI jargon', async () => {
  const pngFile = new File([new Uint8Array(6000)], 'ring.png', { type: 'image/png' })
  const mock = createMockRuntime({
    width: 3000,
    height: 3000,
    toBlobImpl: type =>
      type === 'image/webp' ? new Blob([new Uint8Array(1024)], { type: 'image/webp' }) : null,
  })

  // Happy path
  const result = await uploadAdminImageDirect(pngFile, {
    preprocessOptions: { runtime: mock.runtime },
    fetchImpl: async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url === '/api/admin/r2-media-upload/prepare') {
        assert.equal(headers.get('content-type'), 'application/json')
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
      if (url === '/api/admin/r2-media-upload/complete') {
        assert.deepEqual(JSON.parse(String(init?.body)), { upload_ticket: VALID_TICKET, width: 2048, height: 2048 })
        return new Response(
          JSON.stringify({
            url: VALID_CDN_IMAGE_URL, width: 2047, height: 2046,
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
  assert.equal(result.url, VALID_CDN_IMAGE_URL)
  assert.deepEqual([result.width, result.height], [2047, 2046])

  // P2-4: 429 preserves Retry-After on AdminApiError
  await assert.rejects(
    () =>
      uploadAdminImageDirect(pngFile, {
        preprocessOptions: { runtime: mock.runtime },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down' }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '42' } }
          ),
      }),
    (err: unknown) =>
      err instanceof AdminApiError &&
      err.status === 429 &&
      err.code === 'RATE_LIMITED' &&
      err.retryAfter === '42'
  )

  // P2-1 & P2-4: putBlobToPresignedR2Url sets redirect:'error' and wraps redirect/network TypeError cleanly without leaking URL
  let putAttempts = 0
  await assert.rejects(
    () =>
      putBlobToPresignedR2Url(VALID_VIDEO_URL, new Blob([new Uint8Array(64)]), 'video/mp4', {
        fetchImpl: async (_url, init) => {
          putAttempts += 1
          assert.equal(init?.redirect, 'error')
          assert.equal(init?.credentials, 'omit')
          assert.equal(init?.referrerPolicy, 'no-referrer')
          assert.deepEqual([...new Headers(init?.headers).keys()], ['content-type'])
          throw new TypeError('Failed to fetch: unexpected redirect')
        },
      }),
    (err: unknown) =>
      err instanceof AdminApiError &&
      err.code === 'NETWORK_ERROR' &&
      !err.message.includes('X-Amz-Signature') &&
      !err.message.includes(VALID_R2_ACCOUNT)
  )
  assert.equal(putAttempts, 1, 'Must never resend body after redirect error')

  // UI copy guard: ensure product-editor-sheet.tsx user-visible copy contains zero Cloudflare R2 / 直传 R2 / 预签名 jargon
  const sheetSrc = readFileSync(
    path.resolve(THIS_DIR, '../../src/components/products/product-editor-sheet.tsx'),
    'utf8'
  )
  assert.equal(sheetSrc.includes('Cloudflare R2'), false)
  assert.equal(sheetSrc.includes('直传 R2'), false)
  assert.equal(sheetSrc.includes('R2 视频'), false)
  assert.equal(sheetSrc.includes('R2 商品视频'), false)
  assert.equal(sheetSrc.includes('预签名'), false)
})

test('P2-5: Admin BFF & client error mapping strips raw R2 backend jargon while preserving code and Retry-After', async () => {
  let upstreamResponder: (req: http.IncomingMessage, body: Buffer, res: http.ServerResponse) => void =
    (_req, _body, res) => {
      res.statusCode = 503
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ code: 'MEDIA_UNAVAILABLE', message: 'R2 uploads are currently unavailable.' }))
    }

  await withMockUpstream(
    (req, body, res) => upstreamResponder(req, body, res),
    async mockUrl => {
      await withEnv(
        {
          MEDUSA_BACKEND_URL: mockUrl,
          R2_UPLOAD_ORIGIN: VALID_R2_ORIGIN,
          R2_UPLOAD_PATH_PREFIX: VALID_VIDEO_PREFIX,
        },
        async () => {
          const authHeaders = {
            Origin: 'http://localhost:3002',
            Cookie: 'd4u_console_iam_sid=iam_sid_unit_test',
            'Content-Type': 'application/json',
          }

          // 1) Image prepare 503 with raw "R2 uploads are currently unavailable."
          const img503Res = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
          )
          assert.equal(img503Res.status, 503)
          assert.equal(img503Res.headers.get('cache-control'), 'private, no-store')
          assert.equal(img503Res.headers.get('referrer-policy'), 'no-referrer')
          const img503Body = (await img503Res.json()) as { code?: string; message?: string }
          assert.equal(img503Body.code, 'MEDIA_UNAVAILABLE')
          assert.ok(img503Body.message && !/\bR2\b/i.test(img503Body.message))
          assert.equal(/cloudflare|presigned/i.test(img503Body.message || ''), false)

          // 2) Video complete 502 with raw "R2 video upload could not be confirmed. Please try again."
          upstreamResponder = (_req, _body, res) => {
            res.statusCode = 502
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                code: 'VIDEO_CONFIRM_FAILED',
                message: 'R2 video upload could not be confirmed. Please try again.',
              })
            )
          }
          const vid502Res = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ action: 'complete', receipt: VALID_VIDEO_RECEIPT }),
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(vid502Res.status, 502)
          const vid502Body = (await vid502Res.json()) as { code?: string; message?: string }
          assert.equal(vid502Body.code, 'VIDEO_CONFIRM_FAILED')
          assert.ok(vid502Body.message && !/\bR2\b/i.test(vid502Body.message))

          // 3) 429 preserves code and Retry-After while stripping any R2 text
          upstreamResponder = (_req, _body, res) => {
            res.statusCode = 429
            res.setHeader('Content-Type', 'application/json')
            res.setHeader('Retry-After', '30')
            res.end(JSON.stringify({ code: 'RATE_LIMITED', message: 'Cloudflare R2 rate limit exceeded' }))
          }
          const img429Res = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
          )
          assert.equal(img429Res.status, 429)
          assert.equal(img429Res.headers.get('retry-after'), '30')
          const img429Body = (await img429Res.json()) as { code?: string; message?: string }
          assert.equal(img429Body.code, 'RATE_LIMITED')
          assert.ok(img429Body.message && !/\bR2\b|cloudflare/i.test(img429Body.message))
        }
      )
    }
  )

  // Client mapper never leaks raw R2 errors across stages/locales and surfaces Retry-After countdown
  const sampleErrors = [
    new AdminApiError(503, 'R2 uploads are currently unavailable.', 'R2_UNAVAILABLE'),
    new AdminApiError(502, 'R2 video upload could not be confirmed. Please try again.', 'VIDEO_CONFIRM_FAILED'),
    new AdminApiError(429, 'Too many R2 requests', 'RATE_LIMITED', undefined, undefined, '45'),
    new AdminApiError(0, 'Failed to fetch https://abc.r2.cloudflarestorage.com', 'NETWORK_ERROR'),
    new AdminApiError(502, 'Invalid R2 presigned response', 'INVALID_UPLOAD_RESPONSE'),
    new Error('R2 bucket error'),
  ]
  for (const mediaKind of ['image', 'video'] as const) {
    for (const stage of ['prepare', 'upload', 'complete'] as const) {
      for (const locale of ['zh-CN', 'en'] as const) {
        for (const err of sampleErrors) {
          const msg = mapAdminMediaUploadError(err, { mediaKind, stage, locale })
          assert.ok(msg.length > 0)
          assert.equal(/\bR2\b|cloudflare|presigned|预签名|直传|Canvas|BFF/i.test(msg), false, `Jargon leaked: ${msg}`)
          if (err instanceof AdminApiError && err.status === 429) {
            assert.ok(msg.includes('45'), `Expected 429 Retry-After countdown in "${msg}"`)
          }
        }
      }
    }
  }
})

test('P2-3: Admin complete strictly enforces configured env prefix, URL===key equality, and MIME/extension match', async () => {
  assert.equal(derivePublishedKeyPrefix('/d4u-media/c365/medusa/pending-video/'), 'c365/medusa/')
  assert.equal(derivePublishedKeyPrefix('/d4u-media/test_c365/medusa/pending-media/'), 'test_c365/medusa/')
  assert.equal(derivePublishedKeyPrefix('/bad-prefix/'), null)

  // Unit validation of validatePublishedAdminCdnUrl
  assert.equal(
    validatePublishedAdminCdnUrl(VALID_CDN_IMAGE_URL, 'image', {
      stagingPrefix: VALID_VIDEO_PREFIX,
      expectedKey: 'c365/medusa/ring-01J00000000000000000000000.webp',
      expectedContentType: 'image/webp',
    }),
    VALID_CDN_IMAGE_URL
  )
  // Cross-environment test_c365 rejected under c365 config
  assert.equal(
    validatePublishedAdminCdnUrl('https://img.3654u.top/test_c365/medusa/ring-01J00000000000000000000000.webp', 'image', {
      stagingPrefix: VALID_VIDEO_PREFIX,
      expectedKey: 'test_c365/medusa/ring-01J00000000000000000000000.webp',
      expectedContentType: 'image/webp',
    }),
    null
  )
  assert.equal(
    validatePublishedAdminCdnUrl('https://img.3654u.top/test_c365/medusa/video-1.mp4', 'video', {
      stagingPrefix: VALID_VIDEO_PREFIX,
      expectedContentType: 'video/mp4',
    }),
    null
  )
  // URL path !== /${expectedKey} rejected
  assert.equal(
    validatePublishedAdminCdnUrl(VALID_CDN_IMAGE_URL, 'image', {
      stagingPrefix: VALID_VIDEO_PREFIX,
      expectedKey: 'c365/medusa/different-01J00000000000000000000000.webp',
      expectedContentType: 'image/webp',
    }),
    null
  )
  // Extension vs content_type mismatch rejected
  assert.equal(
    validatePublishedAdminCdnUrl(VALID_CDN_IMAGE_URL, 'image', {
      stagingPrefix: VALID_VIDEO_PREFIX,
      expectedKey: 'c365/medusa/ring-01J00000000000000000000000.webp',
      expectedContentType: 'image/gif',
    }),
    null
  )

  let forwarded = {}
  // BFF complete enforcement
  let completePayload: Record<string, unknown> = {}
  await withMockUpstream(
    (_req, body, res) => {
      forwarded = JSON.parse(body.toString())
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(completePayload))
    },
    async mockUrl => {
      await withEnv(
        {
          MEDUSA_BACKEND_URL: mockUrl,
          R2_UPLOAD_ORIGIN: VALID_R2_ORIGIN,
          R2_UPLOAD_PATH_PREFIX: VALID_VIDEO_PREFIX,
        },
        async () => {
          const authHeaders = {
            Origin: 'http://localhost:3002',
            Cookie: 'd4u_console_iam_sid=iam_sid_unit_test',
            'Content-Type': 'application/json',
          }

          // Cross-env image complete -> 502
          completePayload = {
            url: 'https://img.3654u.top/test_c365/medusa/ring-1.webp',
            key: 'test_c365/medusa/ring-1.webp',
            content_type: 'image/webp',
            size_bytes: 128,
          }
          const crossEnvImg = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/complete', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ upload_ticket: VALID_TICKET }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'complete'] }) }
          )
          assert.equal(crossEnvImg.status, 502)

          // URL !== key image complete -> 502
          completePayload = {
            url: 'https://img.3654u.top/c365/medusa/ring-a.webp',
            key: 'c365/medusa/ring-b.webp',
            content_type: 'image/webp',
            size_bytes: 128,
          }
          const keyMismatchImg = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/complete', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ upload_ticket: VALID_TICKET }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'complete'] }) }
          )
          assert.equal(keyMismatchImg.status, 502)

          // MIME/extension mismatch image complete -> 502
          completePayload = {
            url: 'https://img.3654u.top/c365/medusa/ring-a.webp',
            key: 'c365/medusa/ring-a.webp',
            content_type: 'image/gif',
            size_bytes: 128,
          }
          const extMismatchImg = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/complete', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ upload_ticket: VALID_TICKET }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'complete'] }) }
          )
          assert.equal(extMismatchImg.status, 502)

          // Cross-env video complete -> 502
          completePayload = {
            url: 'https://img.3654u.top/test_c365/medusa/video-1.mp4',
            type: 'video',
          }
          const crossEnvVid = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ action: 'complete', receipt: VALID_VIDEO_RECEIPT }),
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(crossEnvVid.status, 502)

          // Valid matching c365 image & video complete -> 200
          completePayload = {
            url: VALID_CDN_IMAGE_URL,
            key: 'c365/medusa/ring-01J00000000000000000000000.webp',
            content_type: 'image/webp',
            size_bytes: 128,
          }
          const okImg = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-media-upload/complete', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ upload_ticket: VALID_TICKET }),
            }),
            { params: Promise.resolve({ path: ['r2-media-upload', 'complete'] }) }
          )
          assert.equal(okImg.status, 200)

          completePayload = { url: VALID_CDN_VIDEO_URL, type: 'video' }
          const okVid = await adminProxyPost(
            new Request('http://localhost:3002/api/admin/r2-video-upload', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({ action: 'complete', receipt: VALID_VIDEO_RECEIPT }),
            }),
            { params: Promise.resolve({ path: ['r2-video-upload'] }) }
          )
          assert.equal(okVid.status, 200)
          for (const video of [false, true]) {
            const path = video ? ['r2-video-upload'] : ['r2-media-upload', 'complete']
            const ticket = video ? { action: 'complete', receipt: VALID_VIDEO_RECEIPT } : { upload_ticket: VALID_TICKET }
            const result = video ? { url: VALID_CDN_VIDEO_URL, type: 'video' } : {
              url: VALID_CDN_IMAGE_URL, key: 'c365/medusa/ring-01J00000000000000000000000.webp',
              content_type: 'image/webp', size_bytes: 128,
            }
            for (const pair of [{ width: 1, height: 8192 }, { width: 12 }, { width: 0, height: 1 },
              { width: 8193, height: 90 }, { width: '5', height: 2 }, { width: 1.2, height: 3 }]) {
              const expected = pair.height === 8192 ? pair : {}
              completePayload = { ...result, ...pair, secret: 'drop' }
              const response = await adminProxyPost(
                new Request('http://localhost:3002/api/admin/' + path.join('/'), {
                  method: 'POST', headers: authHeaders, body: JSON.stringify({ ...ticket, ...pair }),
                }), { params: Promise.resolve({ path }) }
              )
              assert.deepEqual(forwarded, { ...ticket, ...expected })
              assert.deepEqual(await response.json(), { ...result, ...expected })
            }
          }
        }
      )
    }
  )
})

test('P2-4: Mid-body stream drop after headers returns structured 502 on BFF and NETWORK_ERROR on client', async () => {
  // 1) Raw TCP upstream sends 200 headers with Content-Length: 300, partial body, then destroys socket
  const rawServer = net.createServer(socket => {
    socket.once('data', () => {
      socket.write(
        'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 300\r\n\r\n{"upload_url":"https://partial'
      )
      setTimeout(() => socket.destroy(), 15)
    })
  })
  await new Promise<void>(resolve => rawServer.listen(0, '127.0.0.1', () => resolve()))
  const addr = rawServer.address()
  assert.ok(addr && typeof addr !== 'string')
  const rawBaseUrl = `http://127.0.0.1:${addr.port}`

  try {
    await withEnv(
      {
        MEDUSA_BACKEND_URL: rawBaseUrl,
        R2_UPLOAD_ORIGIN: VALID_R2_ORIGIN,
        R2_UPLOAD_PATH_PREFIX: VALID_VIDEO_PREFIX,
      },
      async () => {
        const res = await adminProxyPost(
          new Request('http://localhost:3002/api/admin/r2-media-upload/prepare', {
            method: 'POST',
            headers: {
              Origin: 'http://localhost:3002',
              Cookie: 'd4u_console_iam_sid=iam_sid_unit_test',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ filename: 'a.webp', content_type: 'image/webp', content_length: 128 }),
          }),
          { params: Promise.resolve({ path: ['r2-media-upload', 'prepare'] }) }
        )
        assert.equal(res.status, 502)
        const body = (await res.json()) as { code?: string; message?: string }
        assert.equal(body.code, 'UPSTREAM_STREAM_INTERRUPTED')
        assert.ok(body.message && !/\bR2\b/i.test(body.message))
      }
    )
  } finally {
    await new Promise<void>(resolve => rawServer.close(() => resolve()))
  }

  // 2) Client: Response whose body stream rejects mid-read -> AdminApiError(NETWORK_ERROR), never bare TypeError
  const pngFile = new File([new Uint8Array(2048)], 'drop.png', { type: 'image/png' })
  const mock = createMockRuntime({
    width: 400,
    height: 400,
    toBlobImpl: type =>
      type === 'image/webp' ? new Blob([new Uint8Array(512)], { type: 'image/webp' }) : null,
  })
  const makeDroppingResponse = () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      text: async () => {
        throw new TypeError('terminated')
      },
    }) as unknown as Response

  await assert.rejects(
    () =>
      uploadAdminImageDirect(pngFile, {
        preprocessOptions: { runtime: mock.runtime },
        fetchImpl: async () => makeDroppingResponse(),
      }),
    (err: unknown) => err instanceof AdminApiError && err.code === 'NETWORK_ERROR'
  )

  // Invalid JSON on 200 -> AdminApiError(502, INVALID_UPLOAD_RESPONSE), never misreported as destination failure
  await assert.rejects(
    () =>
      uploadAdminImageDirect(pngFile, {
        preprocessOptions: { runtime: mock.runtime },
        fetchImpl: async () =>
          new Response('{truncated', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      }),
    (err: unknown) =>
      err instanceof AdminApiError && err.status === 502 && err.code === 'INVALID_UPLOAD_RESPONSE'
  )

  // Aborted during body read -> AdminApiError(UPLOAD_ABORTED)
  const abortCtrl = new AbortController()
  await assert.rejects(
    () =>
      uploadAdminImageDirect(pngFile, {
        preprocessOptions: { runtime: mock.runtime },
        signal: abortCtrl.signal,
        fetchImpl: async () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({ 'Content-Type': 'application/json' }),
            text: async () => {
              abortCtrl.abort()
              throw new TypeError('aborted')
            },
          }) as unknown as Response,
      }),
    (err: unknown) => err instanceof AdminApiError && err.code === 'UPLOAD_ABORTED'
  )

  // Video control plane helper also wraps body-read interruption via global fetch
  const origFetch = globalThis.fetch
  globalThis.fetch = (async () => makeDroppingResponse()) as typeof fetch
  try {
    await assert.rejects(
      () => adminApi.prepareR2VideoUpload(2048),
      (err: unknown) => err instanceof AdminApiError && err.code === 'NETWORK_ERROR'
    )
    globalThis.fetch = (async () =>
      new Response('{invalid', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch
    await assert.rejects(
      () => adminApi.prepareR2VideoUpload(2048),
      (err: unknown) =>
        err instanceof AdminApiError && err.status === 502 && err.code === 'INVALID_UPLOAD_RESPONSE'
    )
  } finally {
    globalThis.fetch = origFetch
  }
})

test('native multipart codec keeps valid pairs only and cannot bypass the proxy guard', async () => {
  const { validateMultipartImageUpload, rebuildMultipartImageResponse } = await import('@/lib/upload-validation')
  assert.equal(validateAdminProxySegments(['uploads'], 'POST').ok, false)
  for (const height of ['8192', '8193', '', '1.2']) {
    const form = new FormData()
    form.append('files', new Blob(['GIF89a', new Uint8Array(10)], { type: 'image/gif' }), 'ok.gif')
    form.set('width', '1')
    if (height) form.set('height', height)
    form.set('secret', 'drop')
    const request = new Response(form)
    const checked = await validateMultipartImageUpload(new Uint8Array(await request.arrayBuffer()), request.headers.get('content-type')!)
    assert.ok(checked.ok)
    const valid = height === '8192'
    assert.deepEqual([...checked.form.keys()], valid ? ['files', 'width', 'height'] : ['files'])
    const file = { id: 'one', url: VALID_CDN_IMAGE_URL }
    assert.deepEqual(rebuildMultipartImageResponse([{ ...file, width: 1, height: Number(height), secret: 'drop' }], 1),
      { files: [{ ...file, ...(valid ? { width: 1, height: 8192 } : {}) }] })
    assert.equal(rebuildMultipartImageResponse([{ ...file, url: 'https://evil.example/test.jpg' }], 1), null)
  }
})

test('original image fallback keeps oriented display dimensions after bitmap cleanup', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  let orientation: string | undefined
  let closed = false
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true,
    value: async (_file: File, options: ImageBitmapOptions) => {
      orientation = options.imageOrientation
      return { width: 720, height: 1280, close: () => { closed = true } }
    },
  })
  try {
    const file = new File([new Uint8Array(400)], 'portrait.jpg', { type: 'image/jpeg' })
    const result = await preprocessImageForDirectUpload(file, {
      runtime: { createCanvas: () => { throw new Error('unavailable') } },
    })
    assert.equal(orientation, 'from-image')
    assert.equal(closed, true)
    assert.deepEqual([result.width, result.height], [720, 1280])
  } finally {
    if (previous) Object.defineProperty(globalThis, 'createImageBitmap', previous)
    else Reflect.deleteProperty(globalThis, 'createImageBitmap')
  }
})
