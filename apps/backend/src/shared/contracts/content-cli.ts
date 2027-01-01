// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractErrorCode, ContractValidationError } from './errors'

export type ContentDomain = 'reviews' | 'daily'
export const reviewStatuses = ['pending', 'approved', 'spam', 'trash'] as const
export type ReviewStatus = typeof reviewStatuses[number]
export const REVIEW_SOURCE_PLATFORMS = [
  'instagram', 'whatsapp', 'imessage', 'facebook', 'tiktok', 'trustpilot', 'google', 'email',
] as const
export type ReviewSourcePlatform = typeof REVIEW_SOURCE_PLATFORMS[number]
const platformLabels: Record<ReviewSourcePlatform, string> = {
  instagram: 'from Instagram', whatsapp: 'from WhatsApp', imessage: 'from iMessage', facebook: 'from Facebook',
  tiktok: 'from TikTok', trustpilot: 'from Trustpilot', google: 'from Google', email: 'from Email',
}
export const reviewSourceLabel = (platform: ReviewSourcePlatform) => platformLabels[platform]

export function reviewSourcePlatform(value: unknown): ReviewSourcePlatform | undefined {
  if (value === undefined) return
  if (typeof value !== 'string') invalid('source_platform')
  const key = value.trim().toLowerCase()
  if (!key) return
  const platform = REVIEW_SOURCE_PLATFORMS.find(item => item === key)
  if (!platform) invalid('source_platform')
  return platform
}

export interface ReviewManifest {
  source_platform?: ReviewSourcePlatform
  id?: string
  source_id?: string
  reviewer_name: string
  rating: number
  content: string
  title?: string
  review_date?: string
  reviewer_email?: string
  store_reply?: string
  helpful_count?: number
  media?: string[]
}
export interface ReviewSummary {
  id: string
  source_id: string | null
  source_platform?: ReviewSourcePlatform
  reviewer_name: string
  rating: number
  title: string
  content_preview: string
  status: ReviewStatus
  review_date: string
  media_count: number
  has_video: boolean
  revision: number
}
export interface DailySummary {
  source_id: string
  record_id: string
  product_code: string
  completed_at: string | null
  status: 'draft' | 'draft_changes' | 'published'
  media_count: number
  has_video: boolean
  anchor_id: string
  public_url: string
}
export interface DailyManifest {
  source_id: string
  product_code: string
  completed_at: string
  media: string[]
}

function invalid(field: string): never {
  throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, 'Invalid or unexpected field: ' + field)
}

function strict(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('object')
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(key)
}

function text(value: unknown, key: string, min: number, max: number): asserts value is string {
  if (typeof value !== 'string' || value.length > max || value.trim().length < min ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || (key !== 'content' && /[\t\r\n]/.test(value))) invalid(key)
}

export function contentId(value: unknown): string {
  text(value, 'id', 1, 128)
  if (!/^[a-zA-Z0-9._:-]+$/.test(value)) invalid('id')
  return value
}

export function contentIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 30) invalid('ids (1–30)')
  return [...new Set(value.map(contentId))]
}

function iso(value: unknown, key: string, dateOnly = false) {
  text(value, key, 10, 48)
  const date = value.slice(0, 10)
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) invalid(key)
  if (dateOnly && value === date) return
  if (!/^T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value.slice(10))
      || !Number.isFinite(Date.parse(value))) invalid(key)
}

export const isContentVideo = (value: string) => /\.(mp4|mov)$/i.test(value)

export const optimizedReviewUrl = (value: string) =>
  /^https:\/\/img\.3654u\.top\/c365\/review-media-opt\/([a-f0-9]{2})\/\1[a-f0-9]{62}\.(?:webp|mp4)$/.test(value)

// No credentials, query strings, escaped separators, pending uploads or private paths.
export function contentMediaUrl(value: string) {
  if (optimizedReviewUrl(value)) return true
  return /^https:\/\/(?:img\.3654u\.top\/(?:test_)?c365\/medusa|img\.365d4u\.com)\/(?:[\w.-]+\/)*[\w.-]+\.(?:jpe?g|webp|gif|png|mp4)$/i.test(value)
    && !/\/(?:\.{1,2}|pending-(?:media|video)|medusa-private)\//i.test(value)
}

// Check all user-controlled public identifiers, including pre-uploaded filenames.
// A server-generated UUID and publication ID are not customer phone numbers.
const phone = /(?:^|[^a-z0-9])\+?\d(?:[ .-]?\d){9,}(?![a-z0-9])/i
const generatedMedia = /\/(?:daily(?:-video)?|review)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[0-9A-HJKMNP-TV-Z]{26}\.\w+$/

function media(value: unknown, local: boolean, min: number, max: number): asserts value is string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid('media')
  for (const file of value) {
    text(file, 'media', 1, 2048)
    if (contentMediaUrl(file)) continue
    if (!local || file !== file.trim() || /[:?#]|^[/\\]|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(file)
        || !/\.(?:jpe?g|png|webp|gif|mp4|mov)$/i.test(file)) invalid('media URL or relative file')
  }
}

export function validateReviewManifest(input: unknown, local = true): ReviewManifest {
  strict(input, ['id','source_id','source_platform','reviewer_name','rating','content','title','review_date','reviewer_email','store_reply','helpful_count','media'])
  if (input.id !== undefined) contentId(input.id)
  if (input.source_id !== undefined) contentId(input.source_id)
  text(input.reviewer_name, 'reviewer_name', 1, 100)
  text(input.content, 'content', 3, 5000)
  if (!Number.isInteger(input.rating) || Number(input.rating) < 1 || Number(input.rating) > 5) invalid('rating')
  if (input.title !== undefined) text(input.title, 'title', 0, 200)
  if (input.review_date !== undefined) iso(input.review_date, 'review_date', true)
  if (input.store_reply !== undefined) text(input.store_reply, 'store_reply', 0, 5000)
  if (input.reviewer_email !== undefined) {
    text(input.reviewer_email, 'reviewer_email', 3, 254)
    if (!/^[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(input.reviewer_email)
        || input.reviewer_email.indexOf('@') > 64) invalid('reviewer_email')
  }
  if (input.helpful_count !== undefined && (!Number.isSafeInteger(input.helpful_count) || Number(input.helpful_count) < 0))
    invalid('helpful_count')
  if (input.media !== undefined) media(input.media, local, 0, 10)
  const { source_platform, ...fields } = input
  const platform = reviewSourcePlatform(source_platform)
  return { ...fields, ...(platform && { source_platform: platform }) } as unknown as ReviewManifest
}

export function validateDailyManifest(input: unknown, local = true): DailyManifest {
  strict(input, ['source_id','product_code','completed_at','media'])
  text(input.source_id, 'source_id', 2, 80)
  text(input.product_code, 'product_code', 1, 120)
  // The source slug is public too, as part of record_id.
  if (!/^[a-zA-Z0-9._-]{2,80}$/.test(input.source_id) || phone.test(input.source_id)) invalid('source_id')
  if (!/^[A-Za-z0-9_#./+ -]+$/.test(input.product_code) || !/[A-Za-z0-9]/.test(input.product_code)
      || input.product_code !== input.product_code.trim() || phone.test(input.product_code)) invalid('product_code')
  iso(input.completed_at, 'completed_at')
  const time = Date.parse(String(input.completed_at))
  if (time < Date.UTC(2000, 0) || time > Date.UTC(2100, 0)) invalid('completed_at')
  media(input.media, local, 1, 20)
  for (const file of input.media) {
    if (contentMediaUrl(file) && phone.test(file.replace(generatedMedia, ''))) invalid('media URL')
  }
  return input as unknown as DailyManifest
}

export function confirmedContentIds(input: unknown, moderate = false) {
  strict(input, moderate ? ['ids','confirm','status'] : ['ids','confirm'])
  if (input.confirm !== true) invalid('confirm (explicit true required)')
  if (moderate && !reviewStatuses.includes(input.status as ReviewStatus)) invalid('status')
  return { ids: contentIds(input.ids), status: input.status as ReviewStatus }
}
