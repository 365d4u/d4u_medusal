import {
  orderStageMediaExtensions,
  orderStageMediaMaxBytes,
  orderStageMediaOrigin,
  orderStageMediaPrefix,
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
  ) => Promise<OrderStageMediaPresignResponse>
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
  signed: OrderStageMediaPresignResponse,
  expectedContentType: StageMediaContentType,
  expectedBucket: OrderStageMediaBucket
): {
  uploadUrl: string
  method: 'PUT'
  headers: Record<string, string>
  mediaUrl: string
  objectKey: string
} | null {
  if (!signed || typeof signed !== 'object') return null
  if (signed.method !== 'PUT') return null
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

  const objectKey = typeof signed.r2_key === 'string' ? signed.r2_key.trim() : ''
  const mediaUrl = typeof signed.media_url === 'string' ? signed.media_url.trim() : ''
  if (
    !objectKey ||
    !objectKey.startsWith(`${orderStageMediaPrefix}${expectedBucket}/`) ||
    mediaUrl !== `${orderStageMediaOrigin}/${objectKey}`
  ) {
    return null
  }

  return {
    uploadUrl: parsedUrl.href,
    method: 'PUT',
    headers: forwardedHeaders,
    mediaUrl,
    objectKey,
  }
}

/**
 * Browser-only stage media upload pipeline:
 * 1. Preprocess image (WebP <= 2048px, EXIF stripped) or video (Web-friendly MP4) in browser
 * 2. Request direct upload target via JSON API
 * 3. PUT final Blob directly to storage carrying ALL backend-signed headers verbatim (credentials: 'omit')
 * 4. Commit verified media record via JSON API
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

  const signedRaw = await presignFn(
    options.orderId,
    {
      stage_bucket: options.stageBucket,
      version_no: options.versionNo,
      media_type: prepared.mediaType,
      content_type: prepared.contentType,
      byte_size: prepared.sizeBytes,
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
    options.stageBucket
  )
  if (!verified) {
    throw new AdminApiError(
      502,
      isEn ? 'Unable to initialize file upload. Please try again.' : '上传初始化失败，请重试。',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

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
    if (!putRes.ok) {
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
