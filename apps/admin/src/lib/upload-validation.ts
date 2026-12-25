import { displayDimensions } from '@d4u/contracts/media-upload'
import { validatePublishedAdminCdnUrl } from './r2-upload-url'

/**
 * Streaming request-size guard & real multipart image MIME + Magic Bytes validator
 * for `/api/admin-upload` (P1-10).
 */

export const MAX_UPLOAD_REQUEST_BYTES = 25 * 1024 * 1024 // 25 MiB total multipart payload
export const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024 // 10 MiB per individual image file

export const ALLOWED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

export type StreamReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; status: number; code: string; message: string }

/**
 * Reads a Web ReadableStream chunk-by-chunk while strictly enforcing `maxBytes`.
 * Cancels the stream immediately as soon as the limit is exceeded so memory is bounded.
 */
export async function readRequestStreamWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number = MAX_UPLOAD_REQUEST_BYTES
): Promise<StreamReadResult> {
  if (!body) {
    return {
      ok: false,
      status: 400,
      code: 'EMPTY_UPLOAD',
      message: '请选择要上传的文件 / Upload body is empty.',
    }
  }

  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return {
          ok: false,
          status: 413,
          code: 'UPLOAD_TOO_LARGE',
          message: `上传请求体超过 ${Math.round(maxBytes / (1024 * 1024))}MB 上限 / Upload payload exceeds size limit.`,
        }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  if (total === 0) {
    return {
      ok: false,
      status: 400,
      code: 'EMPTY_UPLOAD',
      message: '请选择要上传的文件 / Upload body is empty.',
    }
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: out }
}

/**
 * Inspects file header magic bytes to determine the true image MIME type.
 * Returns null if the bytes do not match JPEG, PNG, GIF, or WebP.
 */
export function detectImageMagicMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }

  // GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

export type MultipartImageValidationResult =
  | { ok: true; fileCount: number; form: FormData }
  | { ok: false; status: number; code: string; message: string }

/**
 * Parses a buffered multipart/form-data payload and verifies every uploaded file:
 * - field name must be `files`
 * - non-empty and `<= maxFileBytes`
 * - declared MIME in `ALLOWED_IMAGE_MIME_TYPES`
 * - actual header Magic Bytes match declared MIME type
 */
export async function validateMultipartImageUpload(
  rawBytes: Uint8Array,
  contentType: string,
  options: { maxFileBytes?: number } = {}
): Promise<MultipartImageValidationResult> {
  const maxFileBytes = options.maxFileBytes ?? MAX_UPLOAD_FILE_BYTES
  let formData: FormData
  try {
    const bodyBlob = new Blob([
      rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength) as ArrayBuffer,
    ])
    formData = await new Response(bodyBlob, {
      headers: { 'content-type': contentType },
    }).formData()
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_MULTIPART',
      message: '无法解析上传表单数据 / Invalid multipart form-data payload.',
    }
  }

  const fileEntries: File[] = []
  for (const [key, value] of formData.entries()) {
    if (key !== 'files') continue
    if (typeof value === 'string') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_UPLOAD_FIELD',
        message: '上传字段必须是图片文件 / Upload field must be an image file.',
      }
    }
    fileEntries.push(value)
  }

  if (fileEntries.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'NO_FILES_PROVIDED',
      message: '未检测到要上传的图片文件 / No image files provided in "files".',
    }
  }

  for (const file of fileEntries) {
    if (file.size <= 0) {
      return {
        ok: false,
        status: 400,
        code: 'EMPTY_FILE',
        message: '图片文件为空 / Uploaded image file is empty.',
      }
    }
    if (file.size > maxFileBytes) {
      return {
        ok: false,
        status: 413,
        code: 'FILE_TOO_LARGE',
        message: `单张图片不能超过 ${Math.round(maxFileBytes / (1024 * 1024))}MB / Image file exceeds per-file limit.`,
      }
    }

    const declaredMime = (file.type || '').trim().toLowerCase()
    if (!ALLOWED_IMAGE_MIME_TYPES.has(declaredMime)) {
      return {
        ok: false,
        status: 415,
        code: 'UNSUPPORTED_IMAGE_TYPE',
        message: '仅支持 JPEG、PNG、WebP 或 GIF 图片 / Only JPEG, PNG, WebP, and GIF images are allowed.',
      }
    }

    const headSlice = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    const detectedMime = detectImageMagicMime(headSlice)
    if (!detectedMime || detectedMime !== declaredMime) {
      return {
        ok: false,
        status: 415,
        code: 'IMAGE_CONTENT_MISMATCH',
        message:
          '文件内容与声明的图片格式不匹配，已拒绝上传 / Image magic bytes do not match declared MIME type.',
      }
    }
  }

  const form = new FormData()
  for (const file of fileEntries) form.append('files', file)
  // A single form-level hint cannot describe several different files.
  const dimension = (key: string) => {
    const values = formData.getAll(key)
    const value = values[0]
    return values.length === 1 && typeof value === 'string' && /^\d{1,4}$/.test(value) ? Number(value) : null
  }
  const size = displayDimensions(dimension('width'), dimension('height'))
  if (fileEntries.length === 1 && size) {
    form.set('width', String(size.width))
    form.set('height', String(size.height))
  }
  return { ok: true, fileCount: fileEntries.length, form }
}

export function rebuildMultipartImageResponse(files: unknown, count: number) {
  if (!Array.isArray(files) || files.length !== count) return null
  const result = []
  for (const file of files) {
    const url = validatePublishedAdminCdnUrl(file?.url, 'image', {
      stagingPrefix: process.env.R2_UPLOAD_PATH_PREFIX,
    })
    if (!url || typeof file.id !== 'string' || !file.id.trim()) return null
    result.push({ id: file.id, url, ...displayDimensions(file.width, file.height) })
  }
  return { files: result }
}
