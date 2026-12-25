import {
  ADMIN_IMAGE_MAX_EDGE_PX,
  IMAGE_JPEG_FALLBACK_QUALITY,
  IMAGE_MAX_BYTES,
  IMAGE_UPLOAD_ALLOWED_MIME_TYPES,
  IMAGE_WEBP_QUALITY,
  STOREFRONT_IMAGE_MAX_EDGE_PX,
  imageUploadFilenameSlug,
  isImageUploadMimeType,
  isImageUploadSize,
  type ImageUploadMimeType,
} from '../../../../packages/contracts/src/media-upload.ts'

export {
  ADMIN_IMAGE_MAX_EDGE_PX,
  IMAGE_JPEG_FALLBACK_QUALITY,
  IMAGE_MAX_BYTES,
  IMAGE_UPLOAD_ALLOWED_MIME_TYPES,
  IMAGE_WEBP_QUALITY,
  STOREFRONT_IMAGE_MAX_EDGE_PX,
}

export type ImagePreprocessErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_IMAGE_TYPE'
  | 'IMAGE_PROCESS_FAILED'

export class ImagePreprocessError extends Error {
  readonly code: ImagePreprocessErrorCode

  constructor(code: ImagePreprocessErrorCode, message: string) {
    super(message)
    this.name = 'ImagePreprocessError'
    this.code = code
  }
}

export type ImagePreprocessStrategy =
  | 'gif_passthrough'
  | 'webp'
  | 'jpeg_fallback'
  | 'png_alpha_fallback'
  | 'original_kept'

export interface PreprocessedImageResult {
  blob: Blob
  contentType: ImageUploadMimeType
  filename: string
  sizeBytes: number
  width?: number
  height?: number
  strategy: ImagePreprocessStrategy
}

export interface DecodedImageSource {
  width: number
  height: number
  drawSource: CanvasImageSource
  cleanup: () => void
}

export interface CanvasLikeContext2D {
  drawImage: (
    image: CanvasImageSource,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ) => void
  getImageData?: (
    sx: number,
    sy: number,
    sw: number,
    sh: number
  ) => { data: Uint8ClampedArray }
}

export interface CanvasLike {
  width: number
  height: number
  getContext: (contextId: '2d', options?: Record<string, unknown>) => CanvasLikeContext2D | null
  toBlob: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void
}

export interface BrowserImagePreprocessRuntime {
  decodeImage?: (file: File) => Promise<DecodedImageSource>
  createCanvas?: (width: number, height: number) => CanvasLike
}

export interface PreprocessImageOptions {
  maxEdgePx?: number
  runtime?: BrowserImagePreprocessRuntime
}

const MIME_TO_EXT: Record<ImageUploadMimeType, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
}

export function normalizeAllowedImageMime(
  file: Pick<File, 'type' | 'name'>
): ImageUploadMimeType | null {
  const rawType = (file.type || '').trim().toLowerCase()
  if (rawType === 'image/jpg') return 'image/jpeg'
  if (isImageUploadMimeType(rawType)) return rawType
  if (rawType !== '') return null

  const lowerName = (file.name || '').trim().toLowerCase()
  if (/\.webp$/i.test(lowerName)) return 'image/webp'
  if (/\.jpe?g$/i.test(lowerName)) return 'image/jpeg'
  if (/\.png$/i.test(lowerName)) return 'image/png'
  if (/\.gif$/i.test(lowerName)) return 'image/gif'
  return null
}

function isUnsupportedNonRasterImage(file: Pick<File, 'type' | 'name'>): boolean {
  const rawType = (file.type || '').trim().toLowerCase()
  const lowerName = (file.name || '').trim().toLowerCase()
  if (rawType === 'image/svg+xml' || /\.svgz?$/i.test(lowerName)) return true
  if (rawType !== '' && !rawType.startsWith('image/')) return true
  if (
    rawType === '' &&
    !/\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(lowerName)
  ) {
    return true
  }
  return false
}

/**
 * Produces a safe basename accepted by `@d4u/contracts` (`validateDirectImageUploadPrepare`)
 * with its extension synchronized to the final encoded MIME type.
 */
export function buildSafeImageFilename(
  originalName: string,
  contentType: ImageUploadMimeType
): string {
  const ext = MIME_TO_EXT[contentType]
  const rawBase = (originalName || '').split(/[/\\]/).pop() || ''
  const cleanedBase = rawBase.replace(/[\p{Cc}\p{Cs}\p{Cf}]/gu, '').trim()
  const stemFromContract = imageUploadFilenameSlug(cleanedBase)
  const stem =
    stemFromContract ||
    cleanedBase
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 80)
      .replace(/^-+|-+$/g, '') ||
    'image'
  return `${stem}.${ext}`
}

export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxEdgePx: number
): { width: number; height: number; resized: boolean } {
  const safeW = Math.max(1, Math.round(srcWidth))
  const safeH = Math.max(1, Math.round(srcHeight))
  const longest = Math.max(safeW, safeH)
  if (longest <= maxEdgePx) {
    return { width: safeW, height: safeH, resized: false }
  }
  const scale = maxEdgePx / longest
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
    resized: true,
  }
}

async function decodeImageWithBrowser(file: File): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      })
      let closed = false
      return {
        width: bitmap.width,
        height: bitmap.height,
        drawSource: bitmap,
        cleanup: () => {
          if (!closed) {
            closed = true
            try {
              bitmap.close()
            } catch {
              // ignore close errors
            }
          }
        },
      }
    } catch {
      // Fall through to HTMLImageElement decoding
    }
  }

  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Browser image decoding APIs are unavailable.')
  }

  const objectUrl = URL.createObjectURL(file)
  let revoked = false
  const revoke = () => {
    if (!revoked) {
      revoked = true
      try {
        URL.revokeObjectURL(objectUrl)
      } catch {
        // ignore revoke errors
      }
    }
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.decoding = 'async'
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Failed to decode image via HTMLImageElement.'))
      el.src = objectUrl
    })
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      drawSource: img,
      cleanup: revoke,
    }
  } catch (err) {
    revoke()
    throw err
  }
}

function createBrowserCanvas(width: number, height: number): CanvasLike {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('Browser image processing is unavailable.')
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function encodeCanvasBlob(
  canvas: CanvasLike,
  mimeType: ImageUploadMimeType,
  quality?: number
): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          resolve(blob && blob.size > 0 ? blob : null)
        },
        mimeType,
        quality
      )
    } catch {
      resolve(null)
    }
  })
}

function detectCanvasHasTransparency(
  ctx: CanvasLikeContext2D,
  width: number,
  height: number,
  fallbackIfUnreadable: boolean
): boolean {
  if (typeof ctx.getImageData !== 'function') {
    return fallbackIfUnreadable
  }
  try {
    const { data } = ctx.getImageData(0, 0, width, height)
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true
    }
    return false
  } catch {
    return fallbackIfUnreadable
  }
}

function formatMaxMb(): string {
  return `${Math.round(IMAGE_MAX_BYTES / (1024 * 1024))} MB`
}

/**
 * 3-layer browser-side image preprocessing before direct R2 upload:
 * - GIF passthrough (preserves animation frames, validates 1..10 MiB)
 * - Layer 1: EXIF-oriented proportional resize (no upscaling) + WebP 0.82 with strict `blob.type === 'image/webp'` verification
 * - Layer 2: Old Safari / non-WebP fallback to JPEG 0.85 for opaque images
 * - Layer 3: Alpha-channel detection preserves transparency as PNG
 * - No-bloat guard keeps the original file when already within bounds and smaller/equal
 * - Releases Object URLs, ImageBitmaps, and zeros Canvas dimensions immediately
 * - Never falls back to server relay; invalid or oversized files throw `ImagePreprocessError`
 */
export async function preprocessImageForDirectUpload(
  file: File,
  options: PreprocessImageOptions = {}
): Promise<PreprocessedImageResult> {
  const maxEdgePx = options.maxEdgePx ?? ADMIN_IMAGE_MAX_EDGE_PX

  if (!file || file.size <= 0) {
    throw new ImagePreprocessError('EMPTY_FILE', 'Selected image file is empty.')
  }

  if (isUnsupportedNonRasterImage(file)) {
    throw new ImagePreprocessError(
      'UNSUPPORTED_IMAGE_TYPE',
      'Unsupported image format. Please choose WebP, JPG, PNG, or GIF (max 10 MB).'
    )
  }

  const originalAllowedMime = normalizeAllowedImageMime(file)

  // GIF passthrough before Canvas to preserve animation frames
  if (originalAllowedMime === 'image/gif') {
    if (!isImageUploadSize(file.size)) {
      throw new ImagePreprocessError(
        'FILE_TOO_LARGE',
        `GIF file exceeds the ${formatMaxMb()} limit. Please compress or trim it before uploading.`
      )
    }
    // The logical screen describes the animation, even for partial frames.
    const header = new DataView(await file.slice(0, 10).arrayBuffer())
    const isGif = header.byteLength === 10 && header.getUint32(0) === 0x47494638
    return {
      ...(isGif ? { width: header.getUint16(6, true), height: header.getUint16(8, true) } : {}),
      blob: file,
      contentType: 'image/gif',
      filename: buildSafeImageFilename(file.name, 'image/gif'),
      sizeBytes: file.size,
      strategy: 'gif_passthrough',
    }
  }

  const decodeFn = options.runtime?.decodeImage ?? decodeImageWithBrowser
  const createCanvasFn = options.runtime?.createCanvas ?? createBrowserCanvas

  let originalSize: { width: number; height: number } | undefined
  const fallbackOriginalOrThrow = (reason: string): PreprocessedImageResult => {
    if (originalAllowedMime && isImageUploadSize(file.size)) {
      return {
        blob: file,
        contentType: originalAllowedMime,
        filename: buildSafeImageFilename(file.name, originalAllowedMime),
        sizeBytes: file.size,
        ...originalSize,
        strategy: 'original_kept',
      }
    }
    if (originalAllowedMime && file.size > IMAGE_MAX_BYTES) {
      throw new ImagePreprocessError(
        'FILE_TOO_LARGE',
        `Image exceeds the ${formatMaxMb()} limit and could not be compressed in this browser.`
      )
    }
    throw new ImagePreprocessError('IMAGE_PROCESS_FAILED', reason)
  }

  let decoded: DecodedImageSource | null = null
  let canvas: CanvasLike | null = null

  try {
    decoded = await decodeFn(file)
    if (!decoded.width || !decoded.height || decoded.width <= 0 || decoded.height <= 0) {
      throw new Error('Decoded image has invalid dimensions.')
    }

    const srcWidth = Math.max(1, Math.round(decoded.width))
    const srcHeight = Math.max(1, Math.round(decoded.height))
    originalSize = { width: srcWidth, height: srcHeight }
    const { width: targetWidth, height: targetHeight } = computeScaledDimensions(
      srcWidth,
      srcHeight,
      maxEdgePx
    )

    canvas = createCanvasFn(targetWidth, targetHeight)
    canvas.width = targetWidth
    canvas.height = targetHeight

    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) {
      throw new Error('2D canvas context unavailable.')
    }

    ctx.drawImage(decoded.drawSource, 0, 0, targetWidth, targetHeight)

    // Release ImageBitmap / Object URL immediately after drawing to minimize peak memory
    decoded.cleanup()
    decoded = null

    // Layer 1: WebP at 0.82 quality, verifying actual returned Blob MIME type
    const webpAttempt = await encodeCanvasBlob(canvas, 'image/webp', IMAGE_WEBP_QUALITY)
    let encodedBlob: Blob | null = null
    let encodedMime: ImageUploadMimeType | null = null
    let strategy: ImagePreprocessStrategy = 'webp'

    if (webpAttempt && webpAttempt.type.trim().toLowerCase() === 'image/webp') {
      encodedBlob = webpAttempt
      encodedMime = 'image/webp'
      strategy = 'webp'
    } else {
      // Layer 2 & 3: Browser did not encode WebP (e.g. legacy Safari returning PNG)
      const mayHaveAlpha = originalAllowedMime !== 'image/jpeg'
      const hasAlpha = mayHaveAlpha
        ? detectCanvasHasTransparency(
            ctx,
            targetWidth,
            targetHeight,
            originalAllowedMime === 'image/png'
          )
        : false

      if (hasAlpha) {
        // Layer 3: Preserve alpha channel as PNG
        const pngBlob =
          webpAttempt && webpAttempt.type.trim().toLowerCase() === 'image/png'
            ? webpAttempt
            : await encodeCanvasBlob(canvas, 'image/png')
        if (pngBlob && pngBlob.type.trim().toLowerCase() === 'image/png') {
          encodedBlob = pngBlob
          encodedMime = 'image/png'
          strategy = 'png_alpha_fallback'
        }
      } else {
        // Layer 2: Opaque image falls back to JPEG at 0.85 quality
        const jpegBlob = await encodeCanvasBlob(
          canvas,
          'image/jpeg',
          IMAGE_JPEG_FALLBACK_QUALITY
        )
        if (jpegBlob && jpegBlob.type.trim().toLowerCase() === 'image/jpeg') {
          encodedBlob = jpegBlob
          encodedMime = 'image/jpeg'
          strategy = 'jpeg_fallback'
        }
      }
    }

    if (!encodedBlob || !encodedMime || !isImageUploadMimeType(encodedMime)) {
      return fallbackOriginalOrThrow(
        'Unable to process this image in the browser. Please try a JPG, PNG, WebP, or GIF image under 10 MB.'
      )
    }

    // No-bloat protection (applies whether resized or not):
    // when original is already an allowed MIME <= 10 MiB and encoded output is >= original size,
    // keep the original file directly with its authentic MIME, filename extension, dimensions, and bytes.
    if (
      originalAllowedMime &&
      isImageUploadSize(file.size) &&
      encodedBlob.size >= file.size
    ) {
      return {
        blob: file,
        contentType: originalAllowedMime,
        filename: buildSafeImageFilename(file.name, originalAllowedMime),
        sizeBytes: file.size,
        width: srcWidth,
        height: srcHeight,
        strategy: 'original_kept',
      }
    }

    if (!isImageUploadSize(encodedBlob.size)) {
      throw new ImagePreprocessError(
        'FILE_TOO_LARGE',
        `Processed image still exceeds the ${formatMaxMb()} limit. Please resize or compress your image before uploading.`
      )
    }

    return {
      blob: encodedBlob,
      contentType: encodedMime,
      filename: buildSafeImageFilename(file.name, encodedMime),
      sizeBytes: encodedBlob.size,
      width: targetWidth,
      height: targetHeight,
      strategy,
    }
  } catch (err) {
    if (err instanceof ImagePreprocessError) throw err
    return fallbackOriginalOrThrow(
      'Unable to process this image in the browser. Please choose a valid JPG, PNG, WebP, or GIF image up to 10 MB.'
    )
  } finally {
    if (decoded) {
      decoded.cleanup()
    }
    if (canvas) {
      // Immediately release backing store to prevent iOS Safari 16MP canvas memory exhaustion
      canvas.width = 0
      canvas.height = 0
    }
  }
}
