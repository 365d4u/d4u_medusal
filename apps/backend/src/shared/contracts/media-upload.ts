// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const IMAGE_UPLOAD_ALLOWED_MIME_TYPES = ['image/webp', 'image/jpeg', 'image/png', 'image/gif'] as const
export const ADMIN_IMAGE_MAX_EDGE_PX = 2048
export const STOREFRONT_IMAGE_MAX_EDGE_PX = 1600
export const IMAGE_WEBP_QUALITY = 0.82
export const IMAGE_JPEG_FALLBACK_QUALITY = 0.85
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const DIRECT_UPLOAD_CACHE_CONTROL = 'public, max-age=31536000, immutable'

export type ImageUploadMimeType = typeof IMAGE_UPLOAD_ALLOWED_MIME_TYPES[number]

export interface DirectImageUploadPrepareRequest {
  filename: string
  content_type: ImageUploadMimeType
  content_length: number
}

export interface DirectImageUploadPrepareResponse {
  upload_url: string
  method: 'PUT'
  headers: { 'Content-Type': string }
  upload_ticket: string
  expires_in_seconds: number
}

export interface DirectImageUploadCompleteRequest {
  upload_ticket: string
}

export interface DirectImageUploadCompleteResponse {
  url: string
  key: string
  content_type: ImageUploadMimeType
  size_bytes: number
}

export function isImageUploadMimeType(value: unknown): value is ImageUploadMimeType {
  return IMAGE_UPLOAD_ALLOWED_MIME_TYPES.some(type => type === value)
}

export function isImageUploadSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= IMAGE_MAX_BYTES
}

// Only the stem is used. The server chooses the extension from the verified output MIME.
export function imageUploadFilenameSlug(filename: unknown): string | null {
  if (typeof filename !== 'string' || filename.length > 255 ||
      /[\/\\\p{Cc}\p{Cs}\p{Cf}]|%(?:2e|2f|5c)/iu.test(filename)) return null
  const name = filename.trim()
  if (!name || name.startsWith('.') || name.endsWith('.')) return null
  const stem = name.replace(/\.[^.]+$/, '')
  return stem.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '') || 'image'
}

export function validateDirectImageUploadPrepare(input: unknown): DirectImageUploadPrepareRequest | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !['filename', 'content_type', 'content_length'].includes(k))) return null
  const { filename, content_type, content_length } = input as Record<string, unknown>
  if (typeof filename !== 'string' || !imageUploadFilenameSlug(filename) ||
      !isImageUploadMimeType(content_type) || !isImageUploadSize(content_length)) return null
  return { filename, content_type, content_length }
}

export function validateDirectImageUploadComplete(input: unknown): DirectImageUploadCompleteRequest | null {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(input, 'upload_ticket')) return null
  const { upload_ticket } = input as Record<string, unknown>
  if (typeof upload_ticket !== 'string' || !/^[\w-]{1,2048}\.[\w-]{43}$/.test(upload_ticket)) return null
  return { upload_ticket }
}
