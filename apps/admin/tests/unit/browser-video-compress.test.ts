import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  VIDEO_COMPRESSION_PROFILES,
  VIDEO_COVER_MAX_DURATION_SECONDS,
  VIDEO_COVER_SOFT_MAX_BYTES,
  VIDEO_DETAIL_AUDIO_BITRATE,
  VIDEO_DETAIL_MAX_SHORT_EDGE_PX,
  VIDEO_RAW_INPUT_MAX_BYTES,
  VIDEO_UPLOAD_MAX_BYTES,
  VideoPreprocessError,
  buildSafeVideoFilename,
  computeScaledVideoDimensions,
  computeTargetVideoBitrate,
  inspectMp4Container,
  isSupportedVideoInputFile,
  prepareProductVideoBundle,
  preprocessVideoForDirectUpload,
  type BrowserVideoPreprocessRuntime,
  type TranscodeVideoParams,
} from '../../src/lib/browser-video-preprocess.ts'
import {
  AdminApiError,
  formatAdminVideoUploadProgress,
  mapAdminMediaUploadError,
  uploadAdminVideoDirect,
  type AdminVideoUploadProgressEvent,
} from '../../src/lib/api-client.ts'
import { validateVideoFileForBrowserPreprocess } from '../../src/lib/phase2-domains.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

const VALID_R2_ORIGIN = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com'
const VALID_VIDEO_PREFIX = '/d4u-media/c365/medusa/pending-video/'
const VALID_VIDEO_URL_1 = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-video/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000001.mp4?X-Amz-Signature=sig1`
const VALID_VIDEO_URL_2 = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-video/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000002.mp4?X-Amz-Signature=sig2`
const VALID_IMAGE_URL = `${VALID_R2_ORIGIN}/d4u-media/c365/medusa/pending-media/admin-product-11111111-2222-4333-8444-555555555555.webp?X-Amz-Signature=sig3`
const VALID_CDN_DETAIL_VIDEO =
  'https://img.3654u.top/c365/medusa/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000001.mp4'
const VALID_CDN_COVER_VIDEO =
  'https://img.3654u.top/c365/medusa/video-11111111-2222-4333-8444-555555555555-01J00000000000000000000002.mp4'
const VALID_CDN_POSTER_IMAGE =
  'https://img.3654u.top/c365/medusa/ring-poster-01J00000000000000000000003.webp'
const VALID_IMAGE_TICKET = `eyJzY29wZSI6ImFkbWluLXByb2R1Y3QifQ.${'A'.repeat(43)}`
const VALID_VIDEO_RECEIPT_1 = `eyJmaWxlbmFtZSI6InZpZGVvLTEubXA0In0.${'V'.repeat(43)}`
const VALID_VIDEO_RECEIPT_2 = `eyJmaWxlbmFtZSI6InZpZGVvLTIubXA0In0.${'C'.repeat(43)}`

function makeBox(type: string, payloadBytes: number, majorBrand?: string): Uint8Array {
  const totalSize = 8 + payloadBytes
  const buf = new Uint8Array(totalSize)
  const view = new DataView(buf.buffer)
  view.setUint32(0, totalSize, false)
  for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i)
  if (majorBrand) {
    for (let i = 0; i < 4; i++) buf[8 + i] = majorBrand.charCodeAt(i)
  }
  return buf
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const arr of arrays) {
    out.set(arr, offset)
    offset += arr.byteLength
  }
  return out
}

function makeSyntheticMp4(options: {
  fastStart: boolean
  mdatPayloadBytes: number
  brand?: string
}): Uint8Array {
  const ftyp = makeBox('ftyp', 12, options.brand ?? 'isom')
  const moov = makeBox('moov', 64)
  const mdat = makeBox('mdat', options.mdatPayloadBytes)
  return options.fastStart ? concatBytes(ftyp, moov, mdat) : concatBytes(ftyp, mdat, moov)
}

function createFakeFile(bytes: Uint8Array, name: string, type: string): File {
  return new File([new Uint8Array(bytes)], name, { type })
}

test('MP4 container inspector accurately validates ftyp, faststart (moov before mdat), extended 64-bit boxes, and rejects non-faststart/corrupted payloads', () => {
  const fastStartMp4 = makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: 512 })
  const fastResult = inspectMp4Container(fastStartMp4)
  assert.equal(fastResult.valid, true)
  assert.equal(fastResult.hasFtyp, true)
  assert.equal(fastResult.majorBrand, 'isom')
  assert.equal(fastResult.isFastStart, true)
  assert.ok(fastResult.moovOffset !== null && fastResult.mdatOffset !== null)
  assert.ok(fastResult.moovOffset < fastResult.mdatOffset)
  assert.deepEqual(fastResult.boxTypes, ['ftyp', 'moov', 'mdat'])

  const trailingMoovMp4 = makeSyntheticMp4({ fastStart: false, mdatPayloadBytes: 512 })
  const slowResult = inspectMp4Container(trailingMoovMp4)
  assert.equal(slowResult.valid, true)
  assert.equal(slowResult.hasFtyp, true)
  assert.equal(slowResult.isFastStart, false)
  assert.deepEqual(slowResult.boxTypes, ['ftyp', 'mdat', 'moov'])

  // 64-bit extended box header (size32 === 1)
  const ftyp = makeBox('ftyp', 12, 'mp42')
  const moov = makeBox('moov', 24)
  const mdatExt = new Uint8Array(16 + 32)
  const extView = new DataView(mdatExt.buffer)
  extView.setUint32(0, 1, false)
  mdatExt[4] = 'm'.charCodeAt(0)
  mdatExt[5] = 'd'.charCodeAt(0)
  mdatExt[6] = 'a'.charCodeAt(0)
  mdatExt[7] = 't'.charCodeAt(0)
  extView.setUint32(8, 0, false)
  extView.setUint32(12, 48, false)
  const extInspection = inspectMp4Container(concatBytes(ftyp, moov, mdatExt))
  assert.equal(extInspection.valid, true)
  assert.equal(extInspection.isFastStart, true)
  assert.equal(extInspection.majorBrand, 'mp42')

  // Corrupted / non-MP4 bytes
  const garbage = inspectMp4Container(new TextEncoder().encode('not-a-valid-mp4-container'))
  assert.equal(garbage.valid, false)
  assert.equal(garbage.isFastStart, false)
})

test('Video scaling and bitrate specs align with CLI 1080p/CRF24 detail and 6s muted ~300-600KB cover standards', () => {
  // Profile specs alignment
  assert.equal(VIDEO_COMPRESSION_PROFILES.detail.maxShortEdgePx, VIDEO_DETAIL_MAX_SHORT_EDGE_PX)
  assert.equal(VIDEO_COMPRESSION_PROFILES.detail.audioBitrate, VIDEO_DETAIL_AUDIO_BITRATE)
  assert.equal(VIDEO_COMPRESSION_PROFILES.detail.mute, false)
  assert.equal(VIDEO_COMPRESSION_PROFILES.detail.maxOutputBytes, VIDEO_UPLOAD_MAX_BYTES)

  assert.equal(VIDEO_COMPRESSION_PROFILES.cover.mute, true)
  assert.equal(VIDEO_COMPRESSION_PROFILES.cover.audioBitrate, 0)
  assert.equal(
    VIDEO_COMPRESSION_PROFILES.cover.maxDurationSeconds,
    VIDEO_COVER_MAX_DURATION_SECONDS
  )
  assert.ok(VIDEO_COMPRESSION_PROFILES.cover.maxShortEdgePx <= 720)

  // 4K landscape -> 1920x1080 (even)
  assert.deepEqual(computeScaledVideoDimensions(3840, 2160, 1080, 1920), {
    width: 1920,
    height: 1080,
    resized: true,
  })
  // 4K portrait -> 1080x1920 (even)
  assert.deepEqual(computeScaledVideoDimensions(2160, 3840, 1080, 1920), {
    width: 1080,
    height: 1920,
    resized: true,
  })
  // 1080p -> 540p cover
  assert.deepEqual(computeScaledVideoDimensions(1920, 1080, 540, 960), {
    width: 960,
    height: 540,
    resized: true,
  })
  // Square 1080x1080 -> 540x540 cover
  assert.deepEqual(computeScaledVideoDimensions(1080, 1080, 540, 960), {
    width: 540,
    height: 540,
    resized: true,
  })
  // Never upscale small clips; clamp odd dimensions to even
  assert.deepEqual(computeScaledVideoDimensions(640, 480, 1080, 1920), {
    width: 640,
    height: 480,
    resized: false,
  })
  const oddScaled = computeScaledVideoDimensions(853, 481, 1080, 1920)
  assert.equal(oddScaled.width % 2, 0)
  assert.equal(oddScaled.height % 2, 0)

  // Target bitrates
  const detail1080Bitrate = computeTargetVideoBitrate('detail', 1920, 1080, 30)
  assert.ok(detail1080Bitrate >= 2_000_000 && detail1080Bitrate <= 2_800_000)

  const cover6sBitrate = computeTargetVideoBitrate('cover', 960, 540, 24, 6)
  const expectedCoverBytes = (cover6sBitrate * 6) / 8
  assert.ok(
    expectedCoverBytes >= 280 * 1024 && expectedCoverBytes <= 600 * 1024,
    `Expected 6s cover bitrate to target 300-600 KB, got ~${Math.round(expectedCoverBytes / 1024)} KB`
  )

  assert.equal(buildSafeVideoFilename('../My Ring Clip (1).MOV'), 'my-ring-clip-1.mp4')
  assert.equal(buildSafeVideoFilename('ring.mov', 'cover'), 'ring-cover.mp4')
})

test('Non-video files are strictly rejected before touching video compression runtime', async () => {
  let runtimeTouched = false
  const guardRuntime: BrowserVideoPreprocessRuntime = {
    isSupported: async () => {
      runtimeTouched = true
      return true
    },
    probeVideo: async () => {
      runtimeTouched = true
      throw new Error('Must never probe non-video file')
    },
    transcodeVideo: async () => {
      runtimeTouched = true
      throw new Error('Must never transcode non-video file')
    },
  }

  const nonVideos = [
    createFakeFile(new Uint8Array(512), 'ring.jpg', 'image/jpeg'),
    createFakeFile(new Uint8Array(512), 'ring.png', 'image/png'),
    createFakeFile(new Uint8Array(512), 'ring.webp', 'image/webp'),
    createFakeFile(new Uint8Array(512), 'ring.gif', 'image/gif'),
    createFakeFile(new Uint8Array(512), 'vector.svg', 'image/svg+xml'),
    createFakeFile(new Uint8Array(512), 'sheet.pdf', 'application/pdf'),
    createFakeFile(new Uint8Array(512), 'spoofed.mp4', 'image/jpeg'),
  ]

  for (const file of nonVideos) {
    assert.equal(isSupportedVideoInputFile(file), false, `Expected ${file.name} (${file.type}) rejected`)
    assert.ok(validateVideoFileForBrowserPreprocess(file, 'zh-CN'))
    assert.ok(validateVideoFileForBrowserPreprocess(file, 'en'))
    await assert.rejects(
      () => preprocessVideoForDirectUpload(file, { profile: 'detail', runtime: guardRuntime }),
      (err: unknown) =>
        err instanceof VideoPreprocessError && err.code === 'UNSUPPORTED_VIDEO_TYPE'
    )
    await assert.rejects(
      () => prepareProductVideoBundle(file, { slot: 'video', runtime: guardRuntime }),
      (err: unknown) =>
        err instanceof VideoPreprocessError && err.code === 'UNSUPPORTED_VIDEO_TYPE'
    )
  }

  assert.equal(runtimeTouched, false, 'Video runtime must never be touched for non-video inputs')
})

test('Detail compression pipeline enforces faststart, retries on >50MiB overflow, and cover profile retries when >620KB', async () => {
  // 1) Detail profile: non-faststart output rejected cleanly
  let disposeCount = 0
  const sourceMov = createFakeFile(new Uint8Array(8_000_000), 'iphone-4k.mov', 'video/quicktime')
  await assert.rejects(
    () =>
      preprocessVideoForDirectUpload(sourceMov, {
        profile: 'detail',
        runtime: {
          isSupported: async () => true,
          probeVideo: async () => ({
            width: 3840,
            height: 2160,
            durationSeconds: 15,
            frameRate: 60,
            hasAudio: true,
            videoCodec: 'hevc',
            audioCodec: 'aac',
            dispose: () => {
              disposeCount += 1
            },
          }),
          transcodeVideo: async () => ({
            bytes: makeSyntheticMp4({ fastStart: false, mdatPayloadBytes: 2048 }),
            width: 1920,
            height: 1080,
            durationSeconds: 15,
            muted: false,
          }),
        },
      }),
    (err: unknown) => err instanceof VideoPreprocessError && err.code === 'VIDEO_PROCESS_FAILED'
  )
  assert.equal(disposeCount, 1, 'Probe resources must be disposed after container verification failure')

  // 2) Cover profile: first pass >620 KB triggers lower-bitrate retry to land within ~300-600 KB
  const coverCalls: TranscodeVideoParams[] = []
  let coverDisposeCount = 0
  const coverResult = await preprocessVideoForDirectUpload(sourceMov, {
    profile: 'cover',
    runtime: {
      isSupported: async () => true,
      probeVideo: async () => ({
        width: 1920,
        height: 1080,
        durationSeconds: 18,
        frameRate: 30,
        hasAudio: true,
        videoCodec: 'avc',
        audioCodec: 'aac',
        dispose: () => {
          coverDisposeCount += 1
        },
      }),
      transcodeVideo: async params => {
        coverCalls.push(params)
        params.onProgress?.(0.5)
        params.onProgress?.(1)
        const payloadBytes = coverCalls.length === 1 ? VIDEO_COVER_SOFT_MAX_BYTES + 120 * 1024 : 420 * 1024
        return {
          bytes: makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: payloadBytes }),
          width: params.width,
          height: params.height,
          durationSeconds: 6,
          muted: params.mute,
        }
      },
    },
  })

  assert.equal(coverCalls.length, 2, 'Cover clip exceeding soft cap must run adaptive retry pass')
  assert.equal(coverCalls[0].mute, true)
  assert.equal(coverCalls[0].maxDurationSeconds, 6)
  assert.equal(coverCalls[0].fastStart, true)
  assert.equal(coverCalls[0].stripMetadata, true)
  assert.equal(coverCalls[0].width, 960)
  assert.equal(coverCalls[0].height, 540)
  assert.ok(coverCalls[1].videoBitrate < coverCalls[0].videoBitrate)
  assert.equal(coverResult.strategy, 'transcoded_retry')
  assert.equal(coverResult.muted, true)
  assert.equal(coverResult.fastStart, true)
  assert.ok(coverResult.sizeBytes <= VIDEO_COVER_SOFT_MAX_BYTES)
  assert.equal(coverDisposeCount, 1)

  // 3) Detail no-bloat guard: keeps already-faststart small H.264 MP4 when transcoded result is larger,
  //    but NEVER keeps non-faststart MP4 even if smaller!
  const smallFastStartBytes = makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: 120_000 })
  const smallFastStartFile = createFakeFile(smallFastStartBytes, 'already-good.mp4', 'video/mp4')
  const keptOrig = await preprocessVideoForDirectUpload(smallFastStartFile, {
    profile: 'detail',
    runtime: {
      isSupported: async () => true,
      probeVideo: async () => ({
        width: 1280,
        height: 720,
        durationSeconds: 8,
        frameRate: 30,
        hasAudio: true,
        videoCodec: 'avc',
        audioCodec: 'aac',
        dispose: () => {},
      }),
      transcodeVideo: async params => ({
        bytes: makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: 220_000 }),
        width: params.width,
        height: params.height,
        durationSeconds: 8,
        muted: false,
      }),
    },
  })
  assert.equal(keptOrig.strategy, 'original_kept')
  assert.equal(keptOrig.blob, smallFastStartFile)

  const smallSlowBytes = makeSyntheticMp4({ fastStart: false, mdatPayloadBytes: 120_000 })
  const smallSlowFile = createFakeFile(smallSlowBytes, 'moov-at-end.mp4', 'video/mp4')
  const transcodedSlow = await preprocessVideoForDirectUpload(smallSlowFile, {
    profile: 'detail',
    runtime: {
      isSupported: async () => true,
      probeVideo: async () => ({
        width: 1280,
        height: 720,
        durationSeconds: 8,
        frameRate: 30,
        hasAudio: true,
        videoCodec: 'avc',
        audioCodec: 'aac',
        dispose: () => {},
      }),
      transcodeVideo: async params => ({
        bytes: makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: 180_000 }),
        width: params.width,
        height: params.height,
        durationSeconds: 8,
        muted: false,
      }),
    },
  })
  assert.equal(transcodedSlow.strategy, 'transcoded', 'Non-faststart source must never bypass faststart rewrite')
  assert.equal(transcodedSlow.fastStart, true)
})

test('Product detail video upload auto-derives 6s muted dynamic cover + first-frame WebP poster via direct R2 PUT (zero server media bandwidth)', async () => {
  const sourceFile = createFakeFile(new Uint8Array(6_000_000), 'necklace-showcase.mov', 'video/quicktime')
  const transcodeProfiles: Array<{ profile: string; mute: boolean; maxDur?: number; width: number; height: number }> = []
  let posterExtracted = false
  let probeDisposed = 0

  const mockRuntime: BrowserVideoPreprocessRuntime = {
    isSupported: async () => true,
    probeVideo: async () => ({
      width: 2160,
      height: 3840,
      durationSeconds: 14,
      frameRate: 60,
      hasAudio: true,
      videoCodec: 'hevc',
      audioCodec: 'aac',
      dispose: () => {
        probeDisposed += 1
      },
    }),
    transcodeVideo: async params => {
      transcodeProfiles.push({
        profile: params.profile,
        mute: params.mute,
        maxDur: params.maxDurationSeconds,
        width: params.width,
        height: params.height,
      })
      params.onProgress?.(0.5)
      params.onProgress?.(1)
      const payloadLen = params.profile === 'cover' ? 380 * 1024 : 2_100_000
      return {
        bytes: makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: payloadLen }),
        width: params.width,
        height: params.height,
        durationSeconds: params.profile === 'cover' ? 6 : 14,
        muted: params.mute,
      }
    },
    extractFirstFrameWebp: async () => {
      posterExtracted = true
      const webpBlob = new Blob([new Uint8Array(18_400)], { type: 'image/webp' })
      return {
        blob: webpBlob,
        contentType: 'image/webp',
        filename: 'necklace-showcase.webp',
        sizeBytes: webpBlob.size,
        width: 1080,
        height: 1920,
        strategy: 'webp',
      }
    },
  }

  let videoPrepareCount = 0
  const fetchedEndpoints: Array<{ url: string; method: string; contentType: string | null }> = []
  const putSizes: number[] = []
  const progressEvents: AdminVideoUploadProgressEvent[] = []

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString()
    const method = (init?.method || 'GET').toUpperCase()
    const headers = new Headers(init?.headers)
    fetchedEndpoints.push({ url, method, contentType: headers.get('content-type') })

    if (url.endsWith('/api/admin/r2-video-upload') && method === 'POST') {
      assert.equal(headers.get('content-type'), 'application/json')
      const body = JSON.parse(String(init?.body || '{}')) as { action: string; bytes?: number; receipt?: string }
      if (body.action === 'prepare') {
        videoPrepareCount += 1
        return new Response(
          JSON.stringify({
            url: videoPrepareCount === 1 ? VALID_VIDEO_URL_1 : VALID_VIDEO_URL_2,
            headers: { 'content-type': 'video/mp4' },
            receipt: videoPrepareCount === 1 ? VALID_VIDEO_RECEIPT_1 : VALID_VIDEO_RECEIPT_2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (body.action === 'complete') {
        const detail = body.receipt === VALID_VIDEO_RECEIPT_1
        assert.deepEqual(body, { action: 'complete', receipt: body.receipt,
          width: detail ? 1080 : 540, height: detail ? 1920 : 960 })
        return new Response(
          JSON.stringify({
            url: body.receipt === VALID_VIDEO_RECEIPT_1 ? VALID_CDN_DETAIL_VIDEO : VALID_CDN_COVER_VIDEO,
            type: 'video',
            ...(detail ? { width: 900, height: 1600 } : { width: 320 }),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
    }

    if (url.endsWith('/api/admin/r2-media-upload/prepare') && method === 'POST') {
      assert.equal(headers.get('content-type'), 'application/json')
      const body = JSON.parse(String(init?.body || '{}')) as { content_type: string; content_length: number }
      assert.equal(body.content_type, 'image/webp')
      return new Response(
        JSON.stringify({
          upload_url: VALID_IMAGE_URL,
          method: 'PUT',
          headers: { 'Content-Type': 'image/webp' },
          upload_ticket: VALID_IMAGE_TICKET,
          expires_in_seconds: 300,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    if (url.endsWith('/api/admin/r2-media-upload/complete') && method === 'POST') {
      assert.deepEqual(JSON.parse(String(init?.body)), { upload_ticket: VALID_IMAGE_TICKET, width: 1080, height: 1920 })
      return new Response(
        JSON.stringify({
          url: VALID_CDN_POSTER_IMAGE,
          key: 'c365/medusa/ring-poster-01J00000000000000000000003.webp',
          content_type: 'image/webp',
          size_bytes: 18_400,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    if (url.startsWith(VALID_R2_ORIGIN) && method === 'PUT') {
      assert.equal(init?.credentials, 'omit')
      assert.equal(init?.redirect, 'error')
      assert.equal(init?.referrerPolicy, 'no-referrer')
      const blob = init?.body as Blob
      putSizes.push(blob.size)
      return new Response(null, { status: 200 })
    }

    throw new Error(`Unexpected fetch call: ${method} ${url}`)
  }

  const uploaded = await uploadAdminVideoDirect(sourceFile, {
    slot: 'video',
    deriveCoverVideo: true,
    derivePosterImage: true,
    preprocessRuntime: mockRuntime,
    fetchImpl: mockFetch,
    r2UrlOverrides: {
      origin: VALID_R2_ORIGIN,
      prefix: VALID_VIDEO_PREFIX,
    },
    onProgress: ev => progressEvents.push(ev),
  })

  assert.equal(probeDisposed, 1, 'Single probe session must be disposed cleanly')
  assert.equal(posterExtracted, true)
  assert.deepEqual(transcodeProfiles, [
    { profile: 'detail', mute: false, maxDur: undefined, width: 1080, height: 1920 },
    { profile: 'cover', mute: true, maxDur: 6, width: 540, height: 960 },
  ])
  assert.equal(uploaded.url, VALID_CDN_DETAIL_VIDEO)
  assert.deepEqual([uploaded.width, uploaded.height], [900, 1600])
  assert.deepEqual(uploaded.coverVideo, { url: VALID_CDN_COVER_VIDEO, width: 540, height: 960 })
  assert.deepEqual(uploaded.posterImage, { url: VALID_CDN_POSTER_IMAGE, width: 1080, height: 1920 })
  assert.equal(uploaded.coverVideoUrl, VALID_CDN_COVER_VIDEO)
  assert.notEqual(uploaded.url, uploaded.coverVideoUrl)
  assert.equal(uploaded.posterImageUrl, VALID_CDN_POSTER_IMAGE)
  assert.equal(putSizes.length, 3, 'All 3 binaries (detail MP4, cover MP4, poster WebP) must go direct PUT to R2')
  assert.ok(putSizes[1] <= VIDEO_COVER_SOFT_MAX_BYTES, 'Derived cover clip must stay lightweight')
  assert.ok(
    fetchedEndpoints
      .filter(e => e.url.includes('/api/admin/'))
      .every(e => e.contentType === 'application/json'),
    'Admin BFF must receive strictly JSON control-plane requests, never media binary'
  )
  assert.ok(progressEvents.some(e => e.stage === 'optimizing_primary'))
  assert.ok(progressEvents.some(e => e.stage === 'generating_cover'))
  assert.ok(progressEvents.some(e => e.stage === 'extracting_poster'))
  assert.ok(progressEvents.some(e => e.stage === 'uploading_primary'))
  assert.ok(progressEvents.some(e => e.stage === 'uploading_cover'))
  assert.ok(progressEvents.some(e => e.stage === 'uploading_poster'))

  // Direct cover-slot upload does NOT derive an extra cover video or poster
  const coverOnlyTranscodes: string[] = []
  const coverBundle = await prepareProductVideoBundle(sourceFile, {
    slot: 'catalog_cover_video',
    deriveCoverVideo: true,
    derivePosterImage: true,
    runtime: {
      ...mockRuntime,
      transcodeVideo: async params => {
        coverOnlyTranscodes.push(params.profile)
        return {
          bytes: makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: 360 * 1024 }),
          width: params.width,
          height: params.height,
          durationSeconds: 6,
          muted: true,
        }
      },
    },
  })
  assert.deepEqual(coverOnlyTranscodes, ['cover'])
  assert.equal(coverBundle.derivedCoverVideo, undefined)
  assert.equal(coverBundle.derivedPosterImage, undefined)
})

test('Cancellation, unsupported browser, and oversized input reliably dispose resources and return clean error codes', async () => {
  const sampleFile = createFakeFile(new Uint8Array(4096), 'clip.mp4', 'video/mp4')

  // 1) Mid-transcode abort -> UPLOAD_ABORTED and probe.dispose() called
  let disposedOnAbort = 0
  const abortCtrl = new AbortController()
  await assert.rejects(
    () =>
      preprocessVideoForDirectUpload(sampleFile, {
        profile: 'detail',
        signal: abortCtrl.signal,
        runtime: {
          isSupported: async () => true,
          probeVideo: async () => ({
            width: 1920,
            height: 1080,
            durationSeconds: 10,
            frameRate: 30,
            hasAudio: true,
            videoCodec: 'avc',
            audioCodec: 'aac',
            dispose: () => {
              disposedOnAbort += 1
            },
          }),
          transcodeVideo: async params => {
            abortCtrl.abort()
            if (params.signal?.aborted) {
              const err = new Error('Canceled')
              err.name = 'ConversionCanceledError'
              throw err
            }
            return {
              bytes: makeSyntheticMp4({ fastStart: true, mdatPayloadBytes: 512 }),
              width: 1920,
              height: 1080,
              durationSeconds: 10,
              muted: false,
            }
          },
        },
      }),
    (err: unknown) => err instanceof VideoPreprocessError && err.code === 'UPLOAD_ABORTED'
  )
  assert.equal(disposedOnAbort, 1)

  // 2) Unsupported browser -> BROWSER_UNSUPPORTED
  await assert.rejects(
    () =>
      preprocessVideoForDirectUpload(sampleFile, {
        profile: 'detail',
        runtime: {
          isSupported: async () => false,
          probeVideo: async () => {
            throw new Error('Should not probe when unsupported')
          },
          transcodeVideo: async () => {
            throw new Error('Should not transcode when unsupported')
          },
        },
      }),
    (err: unknown) => err instanceof VideoPreprocessError && err.code === 'BROWSER_UNSUPPORTED'
  )

  // 3) Empty file and oversized (>500 MiB) raw file rejected immediately
  const emptyFile = createFakeFile(new Uint8Array(0), 'empty.mp4', 'video/mp4')
  await assert.rejects(
    () => preprocessVideoForDirectUpload(emptyFile, { profile: 'detail' }),
    (err: unknown) => err instanceof VideoPreprocessError && err.code === 'EMPTY_FILE'
  )

  const hugeMockFile = {
    name: 'huge-raw.mov',
    type: 'video/quicktime',
    size: VIDEO_RAW_INPUT_MAX_BYTES + 1024,
  } as unknown as File
  assert.ok(validateVideoFileForBrowserPreprocess(hugeMockFile, 'zh-CN'))
  await assert.rejects(
    () => preprocessVideoForDirectUpload(hugeMockFile, { profile: 'detail' }),
    (err: unknown) => err instanceof VideoPreprocessError && err.code === 'FILE_TOO_LARGE'
  )
})

test('Zero technical jargon across all progress/error copy, zero backdrop-blur, zero COOP/COEP/SharedArrayBuffer, and lazy mediabunny import', () => {
  const FORBIDDEN_UI_JARGON =
    /FFmpeg|WASM|WebCodecs|Cloudflare|\bR2\b|presigned|预签名|Canvas|faststart|直传|BFF/i

  const progressSamples: AdminVideoUploadProgressEvent[] = [
    { stage: 'optimizing_primary', percent: 45 },
    { stage: 'generating_cover', percent: 82 },
    { stage: 'extracting_poster', percent: 96 },
    { stage: 'uploading_primary' },
    { stage: 'uploading_cover' },
    { stage: 'uploading_poster' },
    { stage: 'finalizing' },
  ]
  for (const locale of ['zh-CN', 'en'] as const) {
    for (const ev of progressSamples) {
      const label = formatAdminVideoUploadProgress(ev, locale)
      assert.ok(label.length > 0)
      assert.equal(FORBIDDEN_UI_JARGON.test(label), false, `Forbidden jargon in progress label: ${label}`)
    }
  }
  assert.equal(
    formatAdminVideoUploadProgress({ stage: 'optimizing_primary', percent: 45 }, 'zh-CN'),
    '正在优化视频 45%…'
  )
  assert.equal(
    formatAdminVideoUploadProgress({ stage: 'uploading_primary' }, 'zh-CN'),
    '正在上传…'
  )

  const errorCodes = [
    'UPLOAD_ABORTED',
    'EMPTY_FILE',
    'FILE_TOO_LARGE',
    'UNSUPPORTED_VIDEO_TYPE',
    'BROWSER_UNSUPPORTED',
    'VIDEO_PROCESS_FAILED',
    'INVALID_UPLOAD_RESPONSE',
    'NETWORK_ERROR',
    'RATE_LIMITED',
  ]
  for (const locale of ['zh-CN', 'en'] as const) {
    for (const code of errorCodes) {
      const msg = mapAdminMediaUploadError(
        new AdminApiError(400, 'raw internal FFmpeg WASM WebCodecs R2 faststart Canvas', code),
        { mediaKind: 'video', stage: 'preprocess', locale }
      )
      assert.ok(msg.length > 0)
      assert.equal(FORBIDDEN_UI_JARGON.test(msg), false, `Forbidden jargon in error copy (${code}): ${msg}`)
    }
  }

  const sheetSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/components/products/product-editor-sheet.tsx'),
    'utf8'
  )
  assert.equal(/backdrop-blur|backdrop-filter/i.test(sheetSrc), false, 'Zero backdrop-blur/filter allowed')
  assert.equal(
    /FFmpeg|WASM|WebCodecs|Cloudflare R2|预签名|Canvas|faststart|直传/i.test(sheetSrc),
    false,
    'product-editor-sheet.tsx must not contain forbidden technical copy'
  )

  const nextConfigSrc = readFileSync(path.join(ADMIN_ROOT, 'next.config.ts'), 'utf8')
  assert.equal(
    /Cross-Origin-Opener-Policy|Cross-Origin-Embedder-Policy/i.test(nextConfigSrc),
    false,
    'Must NEVER set COOP/COEP headers that break cross-origin images or IAM login'
  )

  const videoPreprocessSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/lib/browser-video-preprocess.ts'),
    'utf8'
  )
  assert.equal(
    /SharedArrayBuffer/.test(videoPreprocessSrc),
    false,
    'Must NEVER depend on SharedArrayBuffer'
  )
  assert.equal(
    /^import\s+[^type].*['"]mediabunny['"]/m.test(videoPreprocessSrc),
    false,
    'mediabunny must be lazily imported via dynamic import() to keep first-load bundle clean'
  )
})
