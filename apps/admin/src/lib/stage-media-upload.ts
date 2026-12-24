import {
  orderStageMediaExtensions,
  orderStageMediaKey,
  orderStageMediaMaxBytes,
  orderStageMediaOrigin,
  type OrderStageMediaBucket,
  type OrderStageMediaCommitRequest,
  type OrderStageMediaPresignRequest,
  type OrderStageMediaPresignResponse,
  type OrderStageMediaResponse,
} from '@d4u/contracts'
import { AdminApiError } from './api-client'
import {
  ADMIN_IMAGE_MAX_EDGE_PX,
  ImagePreprocessError,
  preprocessImageForDirectUpload,
  type PreprocessImageOptions,
} from './browser-image-preprocess'
import {
  VideoPreprocessError,
  buildSafeVideoFilename,
  isSupportedVideoInputFile,
  preprocessVideoForDirectUpload,
  type BrowserVideoPreprocessRuntime,
} from './browser-video-preprocess'
import type { AdminLocale } from './i18n'
import { unifiedOrdersApi } from './unified-orders-api'

export type StageMediaContentType = keyof typeof orderStageMediaExtensions
export type StageMediaKind = 'image' | 'video'

export type StageMediaPresignResult = OrderStageMediaPresignResponse & {
  already_exists?: boolean
}

export type StageMediaUploadProgressEvent =
  | { stage: 'preparing'; mediaType: StageMediaKind; percent?: number }
  | { stage: 'uploading'; mediaType: StageMediaKind }
  | { stage: 'saving'; mediaType: StageMediaKind }

export interface UploadOrderStageMediaOptions {
  orderId: string
  stageBucket: OrderStageMediaBucket
  versionNo: number
  file: File
  isVisible?: boolean
  signal?: AbortSignal
  locale?: AdminLocale
  onProgress?: (event: StageMediaUploadProgressEvent) => void
  /** Injectable collaborators for testing */
  fetchImpl?: typeof fetch
  presign?: (
    orderId: string,
    body: OrderStageMediaPresignRequest,
    signal?: AbortSignal
  ) => Promise<StageMediaPresignResult>
  commit?: (
    orderId: string,
    body: OrderStageMediaCommitRequest,
    signal?: AbortSignal
  ) => Promise<OrderStageMediaResponse>
  imagePreprocessOptions?: PreprocessImageOptions
  videoPreprocessRuntime?: BrowserVideoPreprocessRuntime
}

export interface PreparedStageMediaBlob {
  mediaType: StageMediaKind
  blob: Blob
  contentType: StageMediaContentType
  sizeBytes: number
  filename: string
}

const IMAGE_STAGE_MIME_SET = new Set<StageMediaContentType>([
  'image/jpeg',
  'image/png',
  'image/webp',
])
const VIDEO_STAGE_MIME_SET = new Set<StageMediaContentType>([
  'video/mp4',
  'video/quicktime',
  'video/webm',
])
const UPLOAD_HOST_RE = /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i
const HEADER_CONTROL_RE = /[\r\n\x00-\x1f\x7f]/
const SAFE_STAGE_FILENAME_RE = /^[^/\\\x00-\x1f\x7f]+$/

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function bytesToLowerHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

/**
 * Pure-JS FIPS 180-4 SHA-256 fallback for non-secure HTTP contexts where
 * `crypto.subtle` may be unavailable.
 */
export function sha256HexFallback(input: Uint8Array): string {
  const bitLenHi = Math.floor((input.byteLength * 8) / 0x100000000)
  const bitLenLo = (input.byteLength * 8) >>> 0
  const paddedLen = Math.ceil((input.byteLength + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(input)
  padded[input.byteLength] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, bitLenHi, false)
  view.setUint32(paddedLen - 4, bitLenLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3)
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  const digest = new Uint8Array(32)
  const outView = new DataView(digest.buffer)
  outView.setUint32(0, h0, false)
  outView.setUint32(4, h1, false)
  outView.setUint32(8, h2, false)
  outView.setUint32(12, h3, false)
  outView.setUint32(16, h4, false)
  outView.setUint32(20, h5, false)
  outView.setUint32(24, h6, false)
  outView.setUint32(28, h7, false)
  return bytesToLowerHex(digest)
}

/**
 * Computes the 64-char lowercase hex SHA-256 digest of a Blob using
 * Web Crypto (`crypto.subtle.digest`) with automatic pure-JS fallback.
 */
export async function computeBlobSha256Hex(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer()
  const subtle = globalThis.crypto?.subtle
  if (subtle && typeof subtle.digest === 'function') {
    const hashBuffer = await subtle.digest('SHA-256', buffer)
    return bytesToLowerHex(new Uint8Array(hashBuffer))
  }
  return sha256HexFallback(new Uint8Array(buffer))
}

export const STAGE_MEDIA_FILE_ACCEPT =
  'image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.jpg,.jpeg,.png,.webp,.mp4,.mov,.webm'

export function formatStageMediaUploadProgress(
  event: StageMediaUploadProgressEvent,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (event.stage === 'preparing') {
    if (event.mediaType === 'video') {
      if (typeof event.percent === 'number' && Number.isFinite(event.percent)) {
        const pct = Math.max(0, Math.min(100, Math.round(event.percent)))
        return isEn ? `Optimizing video ${pct}%…` : `正在优化视频 ${pct}%…`
      }
      return isEn ? 'Optimizing video…' : '正在优化视频…'
    }
    return isEn ? 'Optimizing image…' : '正在处理图片…'
  }
  if (event.stage === 'uploading') {
    return isEn ? 'Uploading file…' : '正在上传文件…'
  }
  return isEn ? 'Saving media…' : '正在保存素材…'
}

export function detectStageMediaKind(
  file: Pick<File, 'type' | 'name'>
): StageMediaKind | null {
  const rawType = (file.type || '').trim().toLowerCase()
  const rawName = (file.name || '').trim().toLowerCase()

  if (rawType === 'image/gif' || /\.gif$/i.test(rawName)) return null
  if (rawType === 'image/svg+xml' || /\.svgz?$/i.test(rawName)) return null

  if (rawType.startsWith('image/')) {
    if (rawType === 'image/jpg' || IMAGE_STAGE_MIME_SET.has(rawType as StageMediaContentType)) {
      return 'image'
    }
    // Allow browser-decodable raster formats (e.g. heic/bmp/avif) to convert to WebP
    if (/^image\/(bmp|avif|heic|heif)$/i.test(rawType)) {
      return 'image'
    }
    return null
  }

  if (rawType.startsWith('video/')) {
    return isSupportedVideoInputFile(file) ? 'video' : null
  }

  if (rawType === '') {
    if (/\.(jpe?g|png|webp|bmp|avif|heic|heif)$/i.test(rawName)) return 'image'
    if (/\.(mp4|m4v|mov|webm)$/i.test(rawName)) return 'video'
  }

  return null
}

function normalizeRawVideoContentType(
  file: Pick<File, 'type' | 'name'>
): 'video/mp4' | 'video/quicktime' | 'video/webm' | null {
  const rawType = (file.type || '').trim().toLowerCase()
  if (rawType === 'video/mp4' || rawType === 'video/quicktime' || rawType === 'video/webm') {
    return rawType
  }
  const lowerName = (file.name || '').trim().toLowerCase()
  if (/\.mp4$/i.test(lowerName)) return 'video/mp4'
  if (/\.mov$/i.test(lowerName)) return 'video/quicktime'
  if (/\.webm$/i.test(lowerName)) return 'video/webm'
  return null
}

function sanitizeStageFilename(raw: string, ext: string): string {
  const base = (raw || '').split(/[/\\]/).pop()?.replace(/[\x00-\x1f\x7f]/g, '').trim() || ''
  if (base && base.length <= 255 && SAFE_STAGE_FILENAME_RE.test(base)) {
    return base
  }
  return `stage-media.${ext}`
}

export async function prepareStageMediaForUpload(
  file: File,
  options: {
    signal?: AbortSignal
    locale?: AdminLocale
    onProgress?: (event: StageMediaUploadProgressEvent) => void
    imagePreprocessOptions?: PreprocessImageOptions
    videoPreprocessRuntime?: BrowserVideoPreprocessRuntime
  } = {}
): Promise<PreparedStageMediaBlob> {
  const isEn = options.locale === 'en'
  if (!file || file.size <= 0) {
    throw new AdminApiError(
      400,
      isEn ? 'Selected file is empty.' : '所选文件为空，请重新选择。',
      'EMPTY_FILE'
    )
  }

  const kind = detectStageMediaKind(file)
  if (!kind) {
    throw new AdminApiError(
      400,
      isEn
        ? 'Unsupported file format. Please choose JPG, PNG, WebP images or MP4, MOV, WebM videos.'
        : '不支持的文件格式，请选择 JPG、PNG、WebP 图片或 MP4、MOV、WebM 视频。',
      'UNSUPPORTED_MEDIA_TYPE'
    )
  }

  if (options.signal?.aborted) {
    throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
  }

  if (kind === 'image') {
    options.onProgress?.({ stage: 'preparing', mediaType: 'image' })
    let processed
    try {
      processed = await preprocessImageForDirectUpload(file, {
        ...options.imagePreprocessOptions,
        maxEdgePx: options.imagePreprocessOptions?.maxEdgePx ?? ADMIN_IMAGE_MAX_EDGE_PX,
      })
    } catch (err) {
      if (err instanceof ImagePreprocessError) {
        const msg =
          err.code === 'FILE_TOO_LARGE'
            ? isEn
              ? 'Image exceeds the 15 MB limit. Please resize it and try again.'
              : '图片体积过大，请压缩后再上传。'
            : isEn
              ? 'Unable to process this image. Please choose a valid JPG, PNG, or WebP image.'
              : '无法处理该图片，请选择有效的 JPG、PNG 或 WebP 图片。'
        throw new AdminApiError(400, msg, err.code)
      }
      throw new AdminApiError(
        400,
        isEn ? 'Unable to process this image.' : '图片处理失败，请更换文件后重试。',
        'IMAGE_PROCESS_FAILED'
      )
    }

    if (!IMAGE_STAGE_MIME_SET.has(processed.contentType as StageMediaContentType)) {
      throw new AdminApiError(
        400,
        isEn
          ? 'Unsupported image format. Please choose JPG, PNG, or WebP.'
          : '仅支持 JPG、PNG 或 WebP 格式图片。',
        'UNSUPPORTED_IMAGE_TYPE'
      )
    }

    if (processed.sizeBytes <= 0 || processed.sizeBytes > orderStageMediaMaxBytes.image) {
      throw new AdminApiError(
        400,
        isEn
          ? 'Image must be 15 MB or smaller.'
          : '图片大小不能超过 15 MB。',
        'FILE_TOO_LARGE'
      )
    }

    const ct = processed.contentType as StageMediaContentType
    return {
      mediaType: 'image',
      blob: processed.blob,
      contentType: ct,
      sizeBytes: processed.sizeBytes,
      filename: sanitizeStageFilename(processed.filename, orderStageMediaExtensions[ct]),
    }
  }

  // Video preprocessing: reuse admin browser compression pipeline to output web-friendly MP4
  options.onProgress?.({ stage: 'preparing', mediaType: 'video', percent: 0 })
  try {
    const processed = await preprocessVideoForDirectUpload(file, {
      profile: 'detail',
      signal: options.signal,
      runtime: options.videoPreprocessRuntime,
      onProgress: percent => {
        options.onProgress?.({ stage: 'preparing', mediaType: 'video', percent })
      },
    })
    if (
      !VIDEO_STAGE_MIME_SET.has(processed.contentType) ||
      processed.sizeBytes <= 0 ||
      processed.sizeBytes > orderStageMediaMaxBytes.video
    ) {
      throw new AdminApiError(
        400,
        isEn ? 'Video exceeds the 100 MB limit.' : '视频大小不能超过 100 MB。',
        'FILE_TOO_LARGE'
      )
    }
    return {
      mediaType: 'video',
      blob: processed.blob,
      contentType: processed.contentType,
      sizeBytes: processed.sizeBytes,
      filename: sanitizeStageFilename(
        processed.filename,
        orderStageMediaExtensions[processed.contentType]
      ),
    }
  } catch (err) {
    if (err instanceof AdminApiError) throw err
    if (err instanceof VideoPreprocessError) {
      if (err.code === 'UPLOAD_ABORTED') {
        throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
      }
      // Graceful fallback when browser lacks video transcoding support and original file is already valid <= 100 MiB
      if (err.code === 'BROWSER_UNSUPPORTED') {
        const rawVideoMime = normalizeRawVideoContentType(file)
        if (rawVideoMime && file.size > 0 && file.size <= orderStageMediaMaxBytes.video) {
          const ext = orderStageMediaExtensions[rawVideoMime]
          const safeName =
            rawVideoMime === 'video/mp4'
              ? buildSafeVideoFilename(file.name)
              : sanitizeStageFilename(file.name, ext)
          return {
            mediaType: 'video',
            blob: file,
            contentType: rawVideoMime,
            sizeBytes: file.size,
            filename: safeName,
          }
        }
      }
      const msg =
        err.code === 'FILE_TOO_LARGE'
          ? isEn
            ? 'Video is too large. Please trim or compress it and try again.'
            : '视频体积过大，请适当缩短时长后重试。'
          : err.code === 'UNSUPPORTED_VIDEO_TYPE'
            ? isEn
              ? 'Unsupported video format. Please choose MP4, MOV, or WebM.'
              : '不支持的视频格式，请选择 MP4、MOV 或 WebM 视频。'
            : isEn
              ? 'Unable to process this video. Please verify the file is playable.'
              : '无法处理该视频，请检查视频文件是否完整或更换文件后重试。'
      throw new AdminApiError(400, msg, err.code)
    }
    throw new AdminApiError(
      400,
      isEn ? 'Video processing failed.' : '视频处理失败，请重试。',
      'VIDEO_PROCESS_FAILED'
    )
  }
}

function validateSignedUploadPayload(
  signed: StageMediaPresignResult,
  expectedContentType: StageMediaContentType,
  expectedBucket: OrderStageMediaBucket,
  expectedSha256: string
): {
  uploadUrl: string
  method: 'PUT'
  headers: Record<string, string>
  mediaUrl: string
  objectKey: string
  alreadyExists: boolean
} | null {
  if (!signed || typeof signed !== 'object') return null
  if (signed.method !== 'PUT') return null

  const expectedKey = orderStageMediaKey({
    stage_bucket: expectedBucket,
    content_sha256: expectedSha256,
    content_type: expectedContentType,
  })
  const objectKey = typeof signed.r2_key === 'string' ? signed.r2_key.trim() : ''
  const mediaUrl = typeof signed.media_url === 'string' ? signed.media_url.trim() : ''
  if (objectKey !== expectedKey || mediaUrl !== `${orderStageMediaOrigin}/${objectKey}`) {
    return null
  }

  const alreadyExists = signed.already_exists === true
  if (alreadyExists) {
    return {
      uploadUrl: typeof signed.upload_url === 'string' ? signed.upload_url.trim() : '',
      method: 'PUT',
      headers: {},
      mediaUrl,
      objectKey,
      alreadyExists: true,
    }
  }

  if (typeof signed.upload_url !== 'string' || !signed.upload_url.trim()) return null

  let parsedUrl: URL
  try {
    parsedUrl = new URL(signed.upload_url.trim())
  } catch {
    return null
  }
  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.port ||
    !UPLOAD_HOST_RE.test(parsedUrl.hostname)
  ) {
    return null
  }

  const rawHeaders = signed.headers as Record<string, unknown> | undefined
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return null
  }
  const forwardedHeaders: Record<string, string> = {}
  let hasMatchingContentType = false
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v !== 'string' || !v.trim() || HEADER_CONTROL_RE.test(k) || HEADER_CONTROL_RE.test(v)) {
      return null
    }
    forwardedHeaders[k] = v
    if (k.trim().toLowerCase() === 'content-type' && v.trim().toLowerCase() === expectedContentType) {
      hasMatchingContentType = true
    }
  }
  if (!hasMatchingContentType) return null

  return {
    uploadUrl: parsedUrl.href,
    method: 'PUT',
    headers: forwardedHeaders,
    mediaUrl,
    objectKey,
    alreadyExists: false,
  }
}

/**
 * Browser-only stage media upload pipeline:
 * 1. Preprocess image (WebP <= 2048px, EXIF stripped) or video (Web-friendly MP4) in browser
 * 2. Compute SHA-256 digest of the final preprocessed Blob
 * 3. Request direct upload target via JSON API with `content_sha256`
 * 4. PUT final Blob directly carrying ALL backend-signed headers verbatim (`credentials: 'omit'`);
 *    skip PUT when `already_exists` is true, and treat both 2xx and 412 (object already stored)
 *    as ready to commit
 * 5. Commit verified media record via JSON API
 */
export async function uploadOrderStageMediaDirect(
  options: UploadOrderStageMediaOptions
): Promise<OrderStageMediaResponse> {
  const isEn = options.locale === 'en'
  const fetchImpl = options.fetchImpl ?? fetch
  const presignFn = options.presign ?? unifiedOrdersApi.presignStageMedia
  const commitFn = options.commit ?? unifiedOrdersApi.commitStageMedia

  const prepared = await prepareStageMediaForUpload(options.file, {
    signal: options.signal,
    locale: options.locale,
    onProgress: options.onProgress,
    imagePreprocessOptions: options.imagePreprocessOptions,
    videoPreprocessRuntime: options.videoPreprocessRuntime,
  })

  if (options.signal?.aborted) {
    throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
  }

  const contentSha256 = await computeBlobSha256Hex(prepared.blob)

  if (options.signal?.aborted) {
    throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
  }

  const signedRaw = await presignFn(
    options.orderId,
    {
      stage_bucket: options.stageBucket,
      version_no: options.versionNo,
      media_type: prepared.mediaType,
      content_type: prepared.contentType,
      byte_size: prepared.sizeBytes,
      content_sha256: contentSha256,
      filename: prepared.filename,
    },
    options.signal
  )

  if (options.signal?.aborted) {
    throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
  }

  const verified = validateSignedUploadPayload(
    signedRaw,
    prepared.contentType,
    options.stageBucket,
    contentSha256
  )
  if (!verified) {
    throw new AdminApiError(
      502,
      isEn ? 'Unable to initialize file upload. Please try again.' : '上传初始化失败，请重试。',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  if (!verified.alreadyExists) {
    options.onProgress?.({ stage: 'uploading', mediaType: prepared.mediaType })

    const timeoutMs = prepared.mediaType === 'video' ? 5 * 60 * 1000 : 2 * 60 * 1000
    const putController = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      putController.abort()
    }, timeoutMs)
    const onParentAbort = () => putController.abort()
    options.signal?.addEventListener('abort', onParentAbort, { once: true })

    try {
      const putRes = await fetchImpl(verified.uploadUrl, {
        method: verified.method,
        headers: verified.headers,
        body: prepared.blob,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: putController.signal,
      })
      // Both 2xx and 412 (object with identical SHA-256 already exists under If-None-Match: *)
      // mean the verified object is safely in place and ready for commit.
      if (!putRes.ok && putRes.status !== 412) {
        throw new AdminApiError(
          putRes.status || 502,
          isEn ? 'File upload failed. Please try again.' : '文件上传失败，请重试。',
          'STORAGE_UPLOAD_FAILED'
        )
      }
    } catch (err) {
      if (err instanceof AdminApiError) throw err
      if (timedOut) {
        throw new AdminApiError(
          408,
          isEn ? 'File upload timed out. Please try again.' : '文件上传超时，请重试。',
          'STORAGE_UPLOAD_TIMEOUT'
        )
      }
      if (options.signal?.aborted) {
        throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
      }
      throw new AdminApiError(
        0,
        isEn ? 'Network error during file upload. Please try again.' : '上传过程中网络异常，请重试。',
        'NETWORK_ERROR'
      )
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onParentAbort)
    }
  }

  if (options.signal?.aborted) {
    throw new AdminApiError(0, isEn ? 'Upload canceled.' : '上传已取消。', 'UPLOAD_ABORTED')
  }

  options.onProgress?.({ stage: 'saving', mediaType: prepared.mediaType })

  return commitFn(
    options.orderId,
    {
      stage_bucket: options.stageBucket,
      version_no: options.versionNo,
      media_type: prepared.mediaType,
      media_url: verified.mediaUrl,
      r2_key: verified.objectKey,
      is_visible: options.isVisible ?? true,
    },
    options.signal
  )
}
