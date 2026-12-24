import type { ImageUploadMimeType } from '../../../../packages/contracts/src/media-upload.ts'
import {
  ADMIN_IMAGE_MAX_EDGE_PX,
  IMAGE_JPEG_FALLBACK_QUALITY,
  IMAGE_WEBP_QUALITY,
  buildSafeImageFilename,
  preprocessImageForDirectUpload,
  type PreprocessedImageResult,
} from './browser-image-preprocess.ts'

export const VIDEO_UPLOAD_MIN_BYTES = 12
export const VIDEO_UPLOAD_MAX_BYTES = 50 * 1024 * 1024 // 50 MiB matching backend r2-video-upload
export const VIDEO_RAW_INPUT_MAX_BYTES = 500 * 1024 * 1024 // 500 MiB raw input safety ceiling before compression

export const VIDEO_DETAIL_MAX_SHORT_EDGE_PX = 1080
export const VIDEO_DETAIL_MAX_LONG_EDGE_PX = 1920
export const VIDEO_DETAIL_MAX_FPS = 30
export const VIDEO_DETAIL_AUDIO_BITRATE = 128_000 // Aligned with CLI large.audio = 128k
export const VIDEO_DETAIL_PASSTHROUGH_MAX_BYTES = 20 * 1024 * 1024 // Aligned with CLI profiles.detail.pass

export const VIDEO_COVER_MAX_SHORT_EDGE_PX = 540
export const VIDEO_COVER_MAX_LONG_EDGE_PX = 960
export const VIDEO_COVER_MAX_FPS = 24
export const VIDEO_COVER_MAX_DURATION_SECONDS = 6
export const VIDEO_COVER_DEFAULT_BITRATE = 540_000 // ~405 KB for 6s clip
export const VIDEO_COVER_MIN_BITRATE = 240_000
export const VIDEO_COVER_SOFT_MAX_BYTES = 620 * 1024 // ~600 KB target ceiling; triggers adaptive retry
export const VIDEO_COVER_RETRY_TARGET_BYTES = 460 * 1024
export const VIDEO_COVER_HARD_MAX_BYTES = 8 * 1024 * 1024 // Aligned with CLI profiles.cover.pass

export type VideoCompressionProfileKey = 'detail' | 'cover'

export interface VideoRetryStep {
  maxShortEdgePx: number
  maxLongEdgePx: number
  maxFrameRate: number
  audioBitrate: number
  bitrateScale: number
}

export interface VideoCompressionProfileSpec {
  key: VideoCompressionProfileKey
  maxShortEdgePx: number
  maxLongEdgePx: number
  maxFrameRate: number
  audioBitrate: number
  mute: boolean
  maxDurationSeconds?: number
  maxOutputBytes: number
  softMaxBytes?: number
  passthroughMaxBytes: number
  retrySteps: readonly VideoRetryStep[]
}

export const VIDEO_COMPRESSION_PROFILES: Record<
  VideoCompressionProfileKey,
  VideoCompressionProfileSpec
> = {
  detail: {
    key: 'detail',
    maxShortEdgePx: VIDEO_DETAIL_MAX_SHORT_EDGE_PX,
    maxLongEdgePx: VIDEO_DETAIL_MAX_LONG_EDGE_PX,
    maxFrameRate: VIDEO_DETAIL_MAX_FPS,
    audioBitrate: VIDEO_DETAIL_AUDIO_BITRATE,
    mute: false,
    maxOutputBytes: VIDEO_UPLOAD_MAX_BYTES,
    passthroughMaxBytes: VIDEO_DETAIL_PASSTHROUGH_MAX_BYTES,
    retrySteps: [
      {
        maxShortEdgePx: 720,
        maxLongEdgePx: 1280,
        maxFrameRate: 30,
        audioBitrate: 96_000,
        bitrateScale: 0.78,
      },
      {
        maxShortEdgePx: 540,
        maxLongEdgePx: 960,
        maxFrameRate: 24,
        audioBitrate: 96_000,
        bitrateScale: 0.65,
      },
    ],
  },
  cover: {
    key: 'cover',
    maxShortEdgePx: VIDEO_COVER_MAX_SHORT_EDGE_PX,
    maxLongEdgePx: VIDEO_COVER_MAX_LONG_EDGE_PX,
    maxFrameRate: VIDEO_COVER_MAX_FPS,
    audioBitrate: 0,
    mute: true,
    maxDurationSeconds: VIDEO_COVER_MAX_DURATION_SECONDS,
    maxOutputBytes: VIDEO_COVER_HARD_MAX_BYTES,
    softMaxBytes: VIDEO_COVER_SOFT_MAX_BYTES,
    passthroughMaxBytes: VIDEO_COVER_SOFT_MAX_BYTES,
    retrySteps: [],
  },
}

export type VideoPreprocessErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_VIDEO_TYPE'
  | 'BROWSER_UNSUPPORTED'
  | 'VIDEO_PROCESS_FAILED'
  | 'UPLOAD_ABORTED'

export class VideoPreprocessError extends Error {
  readonly code: VideoPreprocessErrorCode

  constructor(code: VideoPreprocessErrorCode, message: string) {
    super(message)
    this.name = 'VideoPreprocessError'
    this.code = code
  }
}

export type VideoPreprocessStrategy =
  | 'transcoded'
  | 'transcoded_retry'
  | 'original_kept'

export interface Mp4ContainerInspection {
  valid: boolean
  hasFtyp: boolean
  majorBrand: string | null
  moovOffset: number | null
  mdatOffset: number | null
  isFastStart: boolean
  boxTypes: string[]
}

export interface ProbedVideoMetadata {
  width: number
  height: number
  durationSeconds: number
  frameRate: number | null
  hasAudio: boolean
  videoCodec: string | null
  audioCodec: string | null
  dispose: () => void
  /** Internal handle passed back into runtime transcode/poster methods */
  handle?: unknown
}

export interface TranscodeVideoParams {
  file: File
  probe: ProbedVideoMetadata
  profile: VideoCompressionProfileKey
  width: number
  height: number
  frameRate?: number
  videoBitrate: number
  audioBitrate: number
  mute: boolean
  maxDurationSeconds?: number
  fastStart: true
  stripMetadata: true
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export interface TranscodeVideoOutput {
  bytes: Uint8Array
  width: number
  height: number
  durationSeconds: number
  muted: boolean
}

export interface ExtractPosterParams {
  file: File
  probe: ProbedVideoMetadata
  maxEdgePx: number
  signal?: AbortSignal
}

export interface BrowserVideoPreprocessRuntime {
  isSupported: () => Promise<boolean>
  probeVideo: (file: File, signal?: AbortSignal) => Promise<ProbedVideoMetadata>
  transcodeVideo: (params: TranscodeVideoParams) => Promise<TranscodeVideoOutput>
  extractFirstFrameWebp?: (
    params: ExtractPosterParams
  ) => Promise<PreprocessedImageResult | null>
}

export interface PreprocessedVideoResult {
  blob: Blob
  contentType: 'video/mp4'
  filename: string
  sizeBytes: number
  originalSizeBytes: number
  width: number
  height: number
  durationSeconds: number
  muted: boolean
  fastStart: boolean
  profile: VideoCompressionProfileKey
  strategy: VideoPreprocessStrategy
}

export interface PreprocessVideoOptions {
  profile: VideoCompressionProfileKey
  signal?: AbortSignal
  onProgress?: (percent: number) => void
  runtime?: BrowserVideoPreprocessRuntime
}

export interface PrepareProductVideoBundleOptions {
  slot: 'catalog_cover_video' | 'video'
  deriveCoverVideo?: boolean
  derivePosterImage?: boolean
  signal?: AbortSignal
  onProgress?: (update: {
    phase: 'optimizing_primary' | 'generating_cover' | 'extracting_poster'
    percent: number
  }) => void
  runtime?: BrowserVideoPreprocessRuntime
}

export interface PreparedProductVideoBundle {
  primary: PreprocessedVideoResult
  derivedCoverVideo?: PreprocessedVideoResult
  derivedPosterImage?: PreprocessedImageResult
}

const SUPPORTED_VIDEO_MIME_RE = /^video\/(mp4|quicktime|x-m4v|webm)$/i
const SUPPORTED_VIDEO_EXT_RE = /\.(mp4|m4v|mov|webm)$/i
const NON_VIDEO_MIME_PREFIX_RE = /^(image|text|audio|font|application)\//i
const MP4_MAJOR_BRAND_RE = /^(isom|iso2|iso5|iso6|mp41|mp42|avc1|M4V |M4VH|M4VP)$/

export function isSupportedVideoInputFile(
  file: Pick<File, 'name' | 'type'>
): boolean {
  const rawType = (file.type || '').trim().toLowerCase()
  const rawName = (file.name || '').trim().toLowerCase()

  if (rawType !== '') {
    if (NON_VIDEO_MIME_PREFIX_RE.test(rawType)) return false
    if (SUPPORTED_VIDEO_MIME_RE.test(rawType)) return true
    // Some browsers emit generic video/* or empty MIME for .mov/.m4v
    if (rawType.startsWith('video/') && SUPPORTED_VIDEO_EXT_RE.test(rawName)) {
      return true
    }
    return false
  }

  return SUPPORTED_VIDEO_EXT_RE.test(rawName)
}

export function buildSafeVideoFilename(
  originalName: string,
  suffix?: 'cover'
): string {
  const rawBase = (originalName || '').split(/[/\\]/).pop() || ''
  const cleaned = rawBase.replace(/[\p{Cc}\p{Cs}\p{Cf}]/gu, '').trim()
  const stem =
    cleaned
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 72)
      .replace(/^-+|-+$/g, '') || 'video'
  return suffix ? `${stem}-${suffix}.mp4` : `${stem}.mp4`
}

function toEvenDimension(value: number): number {
  const rounded = Math.floor(value / 2) * 2
  return Math.max(2, rounded)
}

/**
 * Scales video dimensions proportionally without upscaling, enforcing:
 * - short edge <= maxShortEdgePx (aligned with CLI `trunc(min(edge, side)/2)*2`)
 * - long edge <= maxLongEdgePx (keeps hardware H.264 encoder within safe level bounds)
 * - both width & height strictly positive even integers (H.264 yuv420p requirement)
 */
export function computeScaledVideoDimensions(
  srcWidth: number,
  srcHeight: number,
  maxShortEdgePx: number,
  maxLongEdgePx: number
): { width: number; height: number; resized: boolean } {
  const safeW = Math.max(2, Math.round(srcWidth))
  const safeH = Math.max(2, Math.round(srcHeight))
  const shortSide = Math.min(safeW, safeH)
  const longSide = Math.max(safeW, safeH)

  const scale = Math.min(
    1,
    maxShortEdgePx / shortSide,
    maxLongEdgePx / longSide
  )

  const width = toEvenDimension(safeW * scale)
  const height = toEvenDimension(safeH * scale)
  return {
    width,
    height,
    resized: width < safeW || height < safeH,
  }
}

/**
 * Computes CRF-24-aligned adaptive bitrate for detail video or lightweight
 * ~300-600 KB target bitrate for 6-second muted dynamic cover clips.
 */
export function computeTargetVideoBitrate(
  profile: VideoCompressionProfileKey,
  width: number,
  height: number,
  frameRate: number | null,
  clipDurationSeconds?: number,
  bitrateScale = 1
): number {
  if (profile === 'cover') {
    const duration =
      typeof clipDurationSeconds === 'number' &&
      Number.isFinite(clipDurationSeconds) &&
      clipDurationSeconds > 0
        ? Math.min(clipDurationSeconds, VIDEO_COVER_MAX_DURATION_SECONDS)
        : VIDEO_COVER_MAX_DURATION_SECONDS
    // Target ~405-480 KB for a 6s clip, scaling proportionally within safe visual floor/ceiling
    const budgetBitrate = Math.round(((450 * 1024 * 8) / Math.max(duration, 2)) * bitrateScale)
    return Math.max(
      VIDEO_COVER_MIN_BITRATE,
      Math.min(VIDEO_COVER_DEFAULT_BITRATE, budgetBitrate)
    )
  }

  // Detail profile: perceptual pixel-area scaling aligned with CLI CRF 24
  // 1920x1080 (~2.07M px) -> ~2.6 Mbps; 1280x720 (~0.92M px) -> ~1.15 Mbps; 960x540 -> ~750 kbps
  const pixels = Math.max(2, width) * Math.max(2, height)
  const fpsFactor =
    typeof frameRate === 'number' && Number.isFinite(frameRate) && frameRate > 0 && frameRate < 25
      ? Math.max(0.8, frameRate / 30)
      : 1
  const raw = Math.round(pixels * 1.25 * fpsFactor * bitrateScale)
  return Math.max(650_000, Math.min(2_800_000, raw))
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0
  )
}

/**
 * Pure ISO BMFF top-level box inspector verifying valid MP4 `ftyp` header
 * and faststart box ordering (`moov` strictly before `mdat`).
 */
export function inspectMp4Container(bytes: Uint8Array): Mp4ContainerInspection {
  if (!bytes || bytes.byteLength < 12) {
    return {
      valid: false,
      hasFtyp: false,
      majorBrand: null,
      moovOffset: null,
      mdatOffset: null,
      isFastStart: false,
      boxTypes: [],
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const boxTypes: string[] = []
  let offset = 0
  let hasFtyp = false
  let majorBrand: string | null = null
  let moovOffset: number | null = null
  let mdatOffset: number | null = null
  let valid = true

  while (offset + 8 <= bytes.byteLength && boxTypes.length < 256) {
    const size32 = view.getUint32(offset, false)
    const type = readAscii4(bytes, offset + 4)
    let headerSize = 8
    let boxSize = size32

    if (size32 === 1) {
      if (offset + 16 > bytes.byteLength) {
        valid = false
        break
      }
      headerSize = 16
      const hi = view.getUint32(offset + 8, false)
      const lo = view.getUint32(offset + 12, false)
      boxSize = hi * 4294967296 + lo
    } else if (size32 === 0) {
      boxSize = bytes.byteLength - offset
    }

    if (!Number.isSafeInteger(boxSize) || boxSize < headerSize || offset + boxSize > bytes.byteLength) {
      valid = false
      break
    }

    if (boxTypes.length === 0 && type === 'ftyp') {
      hasFtyp = true
      if (boxSize >= headerSize + 4) {
        majorBrand = readAscii4(bytes, offset + headerSize)
      }
    }
    if (type === 'moov' && moovOffset === null) {
      moovOffset = offset
    }
    if (type === 'mdat' && mdatOffset === null) {
      mdatOffset = offset
    }

    boxTypes.push(type)
    offset += boxSize
  }

  if (offset !== bytes.byteLength) {
    valid = false
  }

  const isFastStart =
    valid &&
    hasFtyp &&
    moovOffset !== null &&
    mdatOffset !== null &&
    moovOffset < mdatOffset

  return {
    valid: valid && hasFtyp,
    hasFtyp,
    majorBrand,
    moovOffset,
    mdatOffset,
    isFastStart,
    boxTypes,
  }
}

async function readFileHeaderInspection(file: Blob): Promise<Mp4ContainerInspection> {
  try {
    // Only read full file bytes for inspection when small enough to consider passthrough
    if (file.size > VIDEO_DETAIL_PASSTHROUGH_MAX_BYTES) {
      const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
      const hasFtyp = head.byteLength >= 12 && readAscii4(head, 4) === 'ftyp'
      const majorBrand = hasFtyp ? readAscii4(head, 8) : null
      return {
        valid: hasFtyp,
        hasFtyp,
        majorBrand,
        moovOffset: null,
        mdatOffset: null,
        isFastStart: false,
        boxTypes: hasFtyp ? ['ftyp'] : [],
      }
    }
    const buf = new Uint8Array(await file.arrayBuffer())
    return inspectMp4Container(buf)
  } catch {
    return {
      valid: false,
      hasFtyp: false,
      majorBrand: null,
      moovOffset: null,
      mdatOffset: null,
      isFastStart: false,
      boxTypes: [],
    }
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
  }
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (err instanceof VideoPreprocessError && err.code === 'UPLOAD_ABORTED') return true
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'ConversionCanceledError') return true
  }
  return false
}

function zeroCanvas(canvas: HTMLCanvasElement | OffscreenCanvas | null | undefined): void {
  if (!canvas) return
  try {
    canvas.width = 0
    canvas.height = 0
  } catch {
    // ignore cleanup errors
  }
}

async function encodeAnyCanvasToPosterResult(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  originalName: string
): Promise<PreprocessedImageResult | null> {
  const width = canvas.width
  const height = canvas.height
  if (!width || !height) return null

  const encode = async (
    mimeType: ImageUploadMimeType,
    quality?: number
  ): Promise<Blob | null> => {
    try {
      if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
        const blob = await canvas.convertToBlob({ type: mimeType, quality })
        return blob && blob.size > 0 ? blob : null
      }
      if ('toBlob' in canvas && typeof canvas.toBlob === 'function') {
        return await new Promise<Blob | null>(resolve => {
          canvas.toBlob(
            b => resolve(b && b.size > 0 ? b : null),
            mimeType,
            quality
          )
        })
      }
      return null
    } catch {
      return null
    }
  }

  const webp = await encode('image/webp', IMAGE_WEBP_QUALITY)
  if (webp && webp.type.trim().toLowerCase() === 'image/webp') {
    return {
      blob: webp,
      contentType: 'image/webp',
      filename: buildSafeImageFilename(originalName, 'image/webp'),
      sizeBytes: webp.size,
      width,
      height,
      strategy: 'webp',
    }
  }

  const jpeg = await encode('image/jpeg', IMAGE_JPEG_FALLBACK_QUALITY)
  if (jpeg && jpeg.type.trim().toLowerCase() === 'image/jpeg') {
    return {
      blob: jpeg,
      contentType: 'image/jpeg',
      filename: buildSafeImageFilename(originalName, 'image/jpeg'),
      sizeBytes: jpeg.size,
      width,
      height,
      strategy: 'jpeg_fallback',
    }
  }

  return null
}

async function extractPosterViaHtmlVideoFallback(
  file: File,
  maxEdgePx: number,
  signal?: AbortSignal
): Promise<PreprocessedImageResult | null> {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null
  }
  throwIfAborted(signal)

  const objectUrl = URL.createObjectURL(file)
  let videoEl: HTMLVideoElement | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    videoEl = document.createElement('video')
    videoEl.muted = true
    videoEl.playsInline = true
    videoEl.preload = 'auto'
    videoEl.src = objectUrl

    await new Promise<void>((resolve, reject) => {
      const el = videoEl!
      const cleanupListeners = () => {
        el.onloadeddata = null
        el.onerror = null
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        cleanupListeners()
        reject(new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      el.onloadeddata = () => {
        cleanupListeners()
        resolve()
      }
      el.onerror = () => {
        cleanupListeners()
        reject(new Error('Video frame load failed'))
      }
    })

    throwIfAborted(signal)
    const rawW = videoEl.videoWidth
    const rawH = videoEl.videoHeight
    if (!rawW || !rawH) return null

    const longest = Math.max(rawW, rawH)
    const scale = longest > maxEdgePx ? maxEdgePx / longest : 1
    const targetW = Math.max(1, Math.round(rawW * scale))
    const targetH = Math.max(1, Math.round(rawH * scale))

    canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(videoEl, 0, 0, targetW, targetH)

    const result = await encodeAnyCanvasToPosterResult(canvas, file.name)
    if (!result) return null
    const posterFile = new File([result.blob], result.filename, { type: result.contentType })
    return await preprocessImageForDirectUpload(posterFile, { maxEdgePx })
  } catch (err) {
    if (isAbortLikeError(err, signal)) {
      throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
    }
    return null
  } finally {
    if (videoEl) {
      try {
        videoEl.pause()
        videoEl.removeAttribute('src')
        videoEl.load()
      } catch {
        // ignore element cleanup errors
      }
    }
    zeroCanvas(canvas)
    try {
      URL.revokeObjectURL(objectUrl)
    } catch {
      // ignore revoke errors
    }
  }
}

type MediabunnyModule = typeof import('mediabunny')

let mediabunnyPromise: Promise<MediabunnyModule> | null = null

async function loadMediabunny(): Promise<MediabunnyModule> {
  if (!mediabunnyPromise) {
    mediabunnyPromise = import('mediabunny').catch(err => {
      mediabunnyPromise = null
      throw err
    })
  }
  return mediabunnyPromise
}

interface MediabunnyProbeHandle {
  mb: MediabunnyModule
  input: InstanceType<MediabunnyModule['Input']>
  videoTrack: NonNullable<
    Awaited<ReturnType<InstanceType<MediabunnyModule['Input']>['getPrimaryVideoTrack']>>
  >
}

export function createBrowserVideoPreprocessRuntime(): BrowserVideoPreprocessRuntime {
  return {
    async isSupported(): Promise<boolean> {
      if (
        typeof globalThis === 'undefined' ||
        typeof globalThis.VideoEncoder === 'undefined' ||
        typeof globalThis.VideoDecoder === 'undefined'
      ) {
        return false
      }
      try {
        const mb = await loadMediabunny()
        return await mb.canEncodeVideo('avc', {
          width: 960,
          height: 540,
          bitrate: 540_000,
        })
      } catch {
        return false
      }
    },

    async probeVideo(file: File, signal?: AbortSignal): Promise<ProbedVideoMetadata> {
      throwIfAborted(signal)
      const mb = await loadMediabunny()
      const input = new mb.Input({
        source: new mb.BlobSource(file),
        formats: [mb.MP4, mb.QTFF, mb.WEBM],
      })

      let disposed = false
      const dispose = () => {
        if (disposed) return
        disposed = true
        try {
          input.dispose()
        } catch {
          // ignore dispose errors
        }
      }

      try {
        const videoTrack = await input.getPrimaryVideoTrack()
        throwIfAborted(signal)
        if (!videoTrack) {
          throw new VideoPreprocessError(
            'VIDEO_PROCESS_FAILED',
            'No video track found in selected file.'
          )
        }
        const canDecode = await videoTrack.canDecode()
        if (!canDecode) {
          throw new VideoPreprocessError(
            'VIDEO_PROCESS_FAILED',
            'Unable to decode video stream.'
          )
        }

        const audioTrack = await input.getPrimaryAudioTrack()
        const durationSeconds = await input.computeDuration()
        let frameRate: number | null = null
        try {
          const stats = await videoTrack.computePacketStats(120)
          if (
            stats &&
            typeof stats.averagePacketRate === 'number' &&
            Number.isFinite(stats.averagePacketRate) &&
            stats.averagePacketRate > 0
          ) {
            frameRate = Math.round(stats.averagePacketRate * 100) / 100
          }
        } catch {
          frameRate = null
        }

        const width = Math.max(2, Math.round(videoTrack.displayWidth || videoTrack.codedWidth || 0))
        const height = Math.max(2, Math.round(videoTrack.displayHeight || videoTrack.codedHeight || 0))
        if (!width || !height) {
          throw new VideoPreprocessError(
            'VIDEO_PROCESS_FAILED',
            'Invalid video dimensions.'
          )
        }

        const handle: MediabunnyProbeHandle = { mb, input, videoTrack }
        return {
          width,
          height,
          durationSeconds:
            typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
              ? durationSeconds
              : 0,
          frameRate,
          hasAudio: Boolean(audioTrack),
          videoCodec: videoTrack.codec ?? null,
          audioCodec: audioTrack?.codec ?? null,
          dispose,
          handle,
        }
      } catch (err) {
        dispose()
        if (isAbortLikeError(err, signal)) {
          throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
        }
        if (err instanceof VideoPreprocessError) throw err
        throw new VideoPreprocessError(
          'VIDEO_PROCESS_FAILED',
          err instanceof Error ? err.message : 'Unable to inspect video file.'
        )
      }
    },

    async transcodeVideo(params: TranscodeVideoParams): Promise<TranscodeVideoOutput> {
      throwIfAborted(params.signal)
      const mb = await loadMediabunny()
      // Create a fresh Input per conversion pass so retries/cover derivations never collide on stream state
      const input = new mb.Input({
        source: new mb.BlobSource(params.file),
        formats: [mb.MP4, mb.QTFF, mb.WEBM],
      })
      const target = new mb.BufferTarget()
      const output = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target,
      })

      let conversion: Awaited<ReturnType<MediabunnyModule['Conversion']['init']>> | null = null
      const onAbort = () => {
        if (conversion) {
          void conversion.cancel().catch(() => undefined)
        }
      }
      params.signal?.addEventListener('abort', onAbort, { once: true })

      try {
        const shouldTrim =
          typeof params.maxDurationSeconds === 'number' &&
          Number.isFinite(params.maxDurationSeconds) &&
          params.maxDurationSeconds > 0 &&
          (params.probe.durationSeconds <= 0 ||
            params.probe.durationSeconds > params.maxDurationSeconds)

        let audioOption:
          | { discard: true }
          | { codec: 'aac'; bitrate: number }
          | Record<string, never>

        if (params.mute || !params.probe.hasAudio) {
          audioOption = { discard: true }
        } else {
          const canEncodeAac = await mb.canEncodeAudio('aac', {
            bitrate: params.audioBitrate,
          })
          if (canEncodeAac) {
            audioOption = {
              codec: 'aac',
              bitrate: params.audioBitrate,
            }
          } else if (params.probe.audioCodec === 'aac') {
            // Preserve existing AAC stream via copy when browser lacks AAC encoding
            audioOption = {}
          } else {
            // Avoid failing the whole video if source audio codec cannot be transcoded in this browser
            audioOption = { discard: true }
          }
        }

        const effectiveFrameRate =
          typeof params.frameRate === 'number' &&
          params.frameRate > 0 &&
          (!params.probe.frameRate || params.probe.frameRate > params.frameRate + 0.5)
            ? params.frameRate
            : undefined

        conversion = await mb.Conversion.init({
          input,
          output,
          tracks: 'primary',
          tags: {},
          ...(shouldTrim
            ? { trim: { start: 0, end: params.maxDurationSeconds } }
            : {}),
          video: {
            codec: 'avc',
            width: params.width,
            height: params.height,
            fit: 'contain',
            ...(effectiveFrameRate ? { frameRate: effectiveFrameRate } : {}),
            bitrate: params.videoBitrate,
            forceTranscode: true,
          },
          audio: audioOption,
          showWarnings: false,
        })

        throwIfAborted(params.signal)

        if (!conversion.isValid) {
          throw new VideoPreprocessError(
            'VIDEO_PROCESS_FAILED',
            'Unable to configure video compression.'
          )
        }

        conversion.onProgress = progress => {
          if (typeof progress === 'number' && Number.isFinite(progress)) {
            params.onProgress?.(Math.max(0, Math.min(1, progress)))
          }
        }

        await conversion.execute()
        throwIfAborted(params.signal)

        if (!target.buffer || target.buffer.byteLength < VIDEO_UPLOAD_MIN_BYTES) {
          throw new VideoPreprocessError(
            'VIDEO_PROCESS_FAILED',
            'Compressed video output is empty.'
          )
        }

        const outBytes = new Uint8Array(target.buffer)
        const outDuration = shouldTrim
          ? Math.min(
              params.maxDurationSeconds!,
              params.probe.durationSeconds || params.maxDurationSeconds!
            )
          : params.probe.durationSeconds

        return {
          bytes: outBytes,
          width: params.width,
          height: params.height,
          durationSeconds: outDuration,
          muted: Boolean(params.mute || !params.probe.hasAudio || 'discard' in audioOption),
        }
      } catch (err) {
        if (isAbortLikeError(err, params.signal)) {
          throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
        }
        if (err instanceof VideoPreprocessError) throw err
        throw new VideoPreprocessError(
          'VIDEO_PROCESS_FAILED',
          err instanceof Error ? err.message : 'Video compression failed.'
        )
      } finally {
        params.signal?.removeEventListener('abort', onAbort)
        try {
          input.dispose()
        } catch {
          // ignore dispose errors
        }
      }
    },

    async extractFirstFrameWebp(
      params: ExtractPosterParams
    ): Promise<PreprocessedImageResult | null> {
      throwIfAborted(params.signal)
      const handle = params.probe.handle as MediabunnyProbeHandle | undefined
      if (handle?.mb && handle.videoTrack) {
        let drawnCanvas: HTMLCanvasElement | OffscreenCanvas | null = null
        try {
          const longest = Math.max(params.probe.width, params.probe.height)
          const scale = longest > params.maxEdgePx ? params.maxEdgePx / longest : 1
          const targetW = Math.max(1, Math.round(params.probe.width * scale))
          const targetH = Math.max(1, Math.round(params.probe.height * scale))
          const sink = new handle.mb.CanvasSink(handle.videoTrack, {
            width: targetW,
            height: targetH,
            fit: 'contain',
          })
          // Prefer a tiny offset (0.1s) when duration >= 0.5s to avoid black leading fade frames
          const sampleTime =
            params.probe.durationSeconds >= 0.5 ? 0.1 : 0
          const wrapped =
            (await sink.getCanvas(sampleTime)) ?? (await sink.getCanvas(0))
          throwIfAborted(params.signal)
          if (wrapped?.canvas) {
            drawnCanvas = wrapped.canvas
            const encoded = await encodeAnyCanvasToPosterResult(
              wrapped.canvas,
              params.file.name
            )
            if (encoded) return encoded
          }
        } catch (err) {
          if (isAbortLikeError(err, params.signal)) {
            throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
          }
        } finally {
          zeroCanvas(drawnCanvas)
        }
      }
      return extractPosterViaHtmlVideoFallback(
        params.file,
        params.maxEdgePx,
        params.signal
      )
    },
  }
}

function validateRawVideoFile(file: File): void {
  if (!file || !Number.isSafeInteger(file.size) || file.size < VIDEO_UPLOAD_MIN_BYTES) {
    throw new VideoPreprocessError('EMPTY_FILE', 'Selected video file is empty or corrupted.')
  }
  if (!isSupportedVideoInputFile(file)) {
    throw new VideoPreprocessError(
      'UNSUPPORTED_VIDEO_TYPE',
      'Unsupported video format.'
    )
  }
  if (file.size > VIDEO_RAW_INPUT_MAX_BYTES) {
    throw new VideoPreprocessError(
      'FILE_TOO_LARGE',
      'Selected video file is too large.'
    )
  }
}

function isSourceCompliantForOriginalPassthrough(
  profile: VideoCompressionProfileSpec,
  probe: ProbedVideoMetadata,
  sourceContainer: Mp4ContainerInspection,
  fileSize: number
): boolean {
  if (!sourceContainer.isFastStart) return false
  if (sourceContainer.majorBrand && !MP4_MAJOR_BRAND_RE.test(sourceContainer.majorBrand)) {
    return false
  }
  if (probe.videoCodec && probe.videoCodec.toLowerCase() !== 'avc') return false
  if (fileSize > profile.passthroughMaxBytes) return false

  const shortSide = Math.min(probe.width, probe.height)
  const longSide = Math.max(probe.width, probe.height)
  if (shortSide > profile.maxShortEdgePx || longSide > profile.maxLongEdgePx) {
    return false
  }

  if (profile.mute && probe.hasAudio) return false
  if (
    typeof profile.maxDurationSeconds === 'number' &&
    probe.durationSeconds > profile.maxDurationSeconds + 0.15
  ) {
    return false
  }

  return true
}

async function compressWithProbedSource(
  file: File,
  probe: ProbedVideoMetadata,
  profileKey: VideoCompressionProfileKey,
  runtime: BrowserVideoPreprocessRuntime,
  signal?: AbortSignal,
  onProgress?: (percent: number) => void
): Promise<PreprocessedVideoResult> {
  const profile = VIDEO_COMPRESSION_PROFILES[profileKey]
  throwIfAborted(signal)

  const clipDuration =
    typeof profile.maxDurationSeconds === 'number' && probe.durationSeconds > 0
      ? Math.min(probe.durationSeconds, profile.maxDurationSeconds)
      : probe.durationSeconds

  const scaled = computeScaledVideoDimensions(
    probe.width,
    probe.height,
    profile.maxShortEdgePx,
    profile.maxLongEdgePx
  )

  const initialBitrate = computeTargetVideoBitrate(
    profileKey,
    scaled.width,
    scaled.height,
    probe.frameRate,
    clipDuration
  )

  let lastPercent = 0
  const emitProgress = (rawPercent: number) => {
    const clamped = Math.max(lastPercent, Math.min(99, Math.round(rawPercent)))
    lastPercent = clamped
    onProgress?.(clamped)
  }

  let bestOutput = await runtime.transcodeVideo({
    file,
    probe,
    profile: profileKey,
    width: scaled.width,
    height: scaled.height,
    frameRate: profile.maxFrameRate,
    videoBitrate: initialBitrate,
    audioBitrate: profile.audioBitrate,
    mute: profile.mute,
    maxDurationSeconds: profile.maxDurationSeconds,
    fastStart: true,
    stripMetadata: true,
    signal,
    onProgress: fraction => emitProgress(fraction * 92),
  })
  throwIfAborted(signal)

  let strategy: VideoPreprocessStrategy = 'transcoded'

  // Cover profile soft-cap retry: keep 6s muted clips comfortably within ~300-600 KB
  if (
    profileKey === 'cover' &&
    typeof profile.softMaxBytes === 'number' &&
    bestOutput.bytes.byteLength > profile.softMaxBytes
  ) {
    const durationForCalc = Math.max(
      1.5,
      bestOutput.durationSeconds || clipDuration || VIDEO_COVER_MAX_DURATION_SECONDS
    )
    const retryBitrate = Math.max(
      VIDEO_COVER_MIN_BITRATE,
      Math.min(
        Math.floor(initialBitrate * 0.78),
        Math.floor((VIDEO_COVER_RETRY_TARGET_BYTES * 8) / durationForCalc)
      )
    )
    const retryOutput = await runtime.transcodeVideo({
      file,
      probe,
      profile: 'cover',
      width: scaled.width,
      height: scaled.height,
      frameRate: Math.min(profile.maxFrameRate, 20),
      videoBitrate: retryBitrate,
      audioBitrate: 0,
      mute: true,
      maxDurationSeconds: profile.maxDurationSeconds,
      fastStart: true,
      stripMetadata: true,
      signal,
      onProgress: fraction => emitProgress(92 + fraction * 7),
    })
    throwIfAborted(signal)
    if (retryOutput.bytes.byteLength < bestOutput.bytes.byteLength) {
      bestOutput = retryOutput
      strategy = 'transcoded_retry'
    }
  }

  // Detail profile overflow retry: step down through 720p -> 540p if > 50 MiB
  if (
    profileKey === 'detail' &&
    bestOutput.bytes.byteLength > profile.maxOutputBytes
  ) {
    for (const step of profile.retrySteps) {
      throwIfAborted(signal)
      const stepDims = computeScaledVideoDimensions(
        probe.width,
        probe.height,
        step.maxShortEdgePx,
        step.maxLongEdgePx
      )
      const stepBitrate = computeTargetVideoBitrate(
        'detail',
        stepDims.width,
        stepDims.height,
        step.maxFrameRate,
        clipDuration,
        step.bitrateScale
      )
      const retryOutput = await runtime.transcodeVideo({
        file,
        probe,
        profile: 'detail',
        width: stepDims.width,
        height: stepDims.height,
        frameRate: step.maxFrameRate,
        videoBitrate: stepBitrate,
        audioBitrate: step.audioBitrate,
        mute: false,
        fastStart: true,
        stripMetadata: true,
        signal,
        onProgress: fraction => emitProgress(92 + fraction * 7),
      })
      if (retryOutput.bytes.byteLength < bestOutput.bytes.byteLength) {
        bestOutput = retryOutput
        strategy = 'transcoded_retry'
      }
      if (bestOutput.bytes.byteLength <= profile.maxOutputBytes) {
        break
      }
    }
  }

  const outputInspection = inspectMp4Container(bestOutput.bytes)
  if (!outputInspection.valid || !outputInspection.isFastStart) {
    throw new VideoPreprocessError(
      'VIDEO_PROCESS_FAILED',
      'Processed video failed container verification.'
    )
  }

  // No-bloat guard: if source is ALREADY compliant faststart H.264 MP4 and smaller/equal, keep original
  if (bestOutput.bytes.byteLength >= file.size) {
    const sourceContainer = await readFileHeaderInspection(file)
    if (isSourceCompliantForOriginalPassthrough(profile, probe, sourceContainer, file.size)) {
      onProgress?.(100)
      return {
        blob: file,
        contentType: 'video/mp4',
        filename: buildSafeVideoFilename(file.name, profileKey === 'cover' ? 'cover' : undefined),
        sizeBytes: file.size,
        originalSizeBytes: file.size,
        width: probe.width,
        height: probe.height,
        durationSeconds: probe.durationSeconds,
        muted: !probe.hasAudio,
        fastStart: true,
        profile: profileKey,
        strategy: 'original_kept',
      }
    }
  }

  if (bestOutput.bytes.byteLength > profile.maxOutputBytes) {
    throw new VideoPreprocessError(
      'FILE_TOO_LARGE',
      'Compressed video still exceeds maximum allowed size.'
    )
  }

  onProgress?.(100)
  const copyBytes = new Uint8Array(bestOutput.bytes)
  const outputBlob = new Blob([copyBytes], { type: 'video/mp4' })
  return {
    blob: outputBlob,
    contentType: 'video/mp4',
    filename: buildSafeVideoFilename(file.name, profileKey === 'cover' ? 'cover' : undefined),
    sizeBytes: outputBlob.size,
    originalSizeBytes: file.size,
    width: bestOutput.width,
    height: bestOutput.height,
    durationSeconds: bestOutput.durationSeconds,
    muted: bestOutput.muted,
    fastStart: true,
    profile: profileKey,
    strategy,
  }
}

/**
 * Pure browser-side video compression (single-thread / no cross-origin isolation headers required).
 * Produces an H.264 MP4 with moov placed before mdat (faststart) aligned with CLI specs.
 */
export async function preprocessVideoForDirectUpload(
  file: File,
  options: PreprocessVideoOptions
): Promise<PreprocessedVideoResult> {
  validateRawVideoFile(file)
  throwIfAborted(options.signal)

  const runtime = options.runtime ?? createBrowserVideoPreprocessRuntime()
  const supported = await runtime.isSupported()
  throwIfAborted(options.signal)

  if (!supported) {
    throw new VideoPreprocessError(
      'BROWSER_UNSUPPORTED',
      'Browser video optimization is not supported.'
    )
  }

  let probe: ProbedVideoMetadata | null = null
  try {
    probe = await runtime.probeVideo(file, options.signal)
    return await compressWithProbedSource(
      file,
      probe,
      options.profile,
      runtime,
      options.signal,
      options.onProgress
    )
  } catch (err) {
    if (isAbortLikeError(err, options.signal)) {
      throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
    }
    if (err instanceof VideoPreprocessError) throw err
    throw new VideoPreprocessError(
      'VIDEO_PROCESS_FAILED',
      err instanceof Error ? err.message : 'Video compression failed.'
    )
  } finally {
    probe?.dispose()
  }
}

/**
 * Prepares a product video upload bundle in a single browser pass:
 * - For `catalog_cover_video`: outputs a 6s muted 540p faststart MP4 (~300-600 KB).
 * - For `video` (detail): outputs a <=1080p H.264 + AAC faststart MP4, and optionally
 *   auto-derives a lightweight 6s muted `catalog_cover_video` + first-frame WebP poster image.
 */
export async function prepareProductVideoBundle(
  file: File,
  options: PrepareProductVideoBundleOptions
): Promise<PreparedProductVideoBundle> {
  validateRawVideoFile(file)
  throwIfAborted(options.signal)

  const runtime = options.runtime ?? createBrowserVideoPreprocessRuntime()
  const supported = await runtime.isSupported()
  throwIfAborted(options.signal)

  if (!supported) {
    throw new VideoPreprocessError(
      'BROWSER_UNSUPPORTED',
      'Browser video optimization is not supported.'
    )
  }

  const primaryProfile: VideoCompressionProfileKey =
    options.slot === 'catalog_cover_video' ? 'cover' : 'detail'
  const shouldDeriveCover =
    options.slot === 'video' && Boolean(options.deriveCoverVideo)
  const shouldDerivePoster =
    options.slot === 'video' && Boolean(options.derivePosterImage)

  let probe: ProbedVideoMetadata | null = null
  try {
    probe = await runtime.probeVideo(file, options.signal)
    throwIfAborted(options.signal)

    const primaryWeight = shouldDeriveCover ? 0.72 : shouldDerivePoster ? 0.92 : 1
    const coverWeight = shouldDeriveCover ? (shouldDerivePoster ? 0.22 : 0.28) : 0

    const primary = await compressWithProbedSource(
      file,
      probe,
      primaryProfile,
      runtime,
      options.signal,
      pct => {
        options.onProgress?.({
          phase: 'optimizing_primary',
          percent: Math.min(99, Math.round(pct * primaryWeight)),
        })
      }
    )
    throwIfAborted(options.signal)

    let derivedCoverVideo: PreprocessedVideoResult | undefined
    if (shouldDeriveCover) {
      const basePct = Math.round(primaryWeight * 100)
      derivedCoverVideo = await compressWithProbedSource(
        file,
        probe,
        'cover',
        runtime,
        options.signal,
        pct => {
          options.onProgress?.({
            phase: 'generating_cover',
            percent: Math.min(99, basePct + Math.round(pct * coverWeight)),
          })
        }
      )
      throwIfAborted(options.signal)
    }

    let derivedPosterImage: PreprocessedImageResult | undefined
    if (shouldDerivePoster && typeof runtime.extractFirstFrameWebp === 'function') {
      options.onProgress?.({
        phase: 'extracting_poster',
        percent: 96,
      })
      try {
        const poster = await runtime.extractFirstFrameWebp({
          file,
          probe,
          maxEdgePx: ADMIN_IMAGE_MAX_EDGE_PX,
          signal: options.signal,
        })
        if (poster) {
          derivedPosterImage = poster
        }
      } catch (err) {
        if (isAbortLikeError(err, options.signal)) {
          throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
        }
        // Poster extraction is best-effort; never fail the primary video upload
      }
    }

    options.onProgress?.({
      phase: shouldDerivePoster
        ? 'extracting_poster'
        : shouldDeriveCover
          ? 'generating_cover'
          : 'optimizing_primary',
      percent: 100,
    })

    return {
      primary,
      ...(derivedCoverVideo ? { derivedCoverVideo } : {}),
      ...(derivedPosterImage ? { derivedPosterImage } : {}),
    }
  } catch (err) {
    if (isAbortLikeError(err, options.signal)) {
      throw new VideoPreprocessError('UPLOAD_ABORTED', 'Upload canceled.')
    }
    if (err instanceof VideoPreprocessError) throw err
    throw new VideoPreprocessError(
      'VIDEO_PROCESS_FAILED',
      err instanceof Error ? err.message : 'Video compression failed.'
    )
  } finally {
    probe?.dispose()
  }
}
