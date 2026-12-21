import type { VerifiedReviewItem } from './storefront-api.ts'

export const REVIEW_SOURCE_PLATFORM_LABELS = {
  instagram: 'from Instagram',
  whatsapp: 'from WhatsApp',
  imessage: 'from iMessage',
  facebook: 'from Facebook',
  tiktok: 'from TikTok',
  trustpilot: 'from Trustpilot',
  google: 'from Google',
  email: 'from Email',
} as const

export type ReviewSourcePlatform = keyof typeof REVIEW_SOURCE_PLATFORM_LABELS

/**
 * Strictly normalizes an optional review `source_platform` value against the
 * controlled public platform whitelist (trim + lowercase).
 * Any missing, empty, `website`, prototype-key, or unrecognized value returns `null`.
 */
export function normalizeReviewSourcePlatform(
  raw: unknown
): ReviewSourcePlatform | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return null
  if (
    Object.prototype.hasOwnProperty.call(
      REVIEW_SOURCE_PLATFORM_LABELS,
      normalized
    )
  ) {
    return normalized as ReviewSourcePlatform
  }
  return null
}

/**
 * Resolves a whitelisted `source_platform` value into its exact Style A copy
 * (e.g. `from Instagram`), or `null` when absent / unrecognized.
 */
export function formatReviewSourcePlatformLabel(raw: unknown): string | null {
  const platform = normalizeReviewSourcePlatform(raw)
  return platform ? REVIEW_SOURCE_PLATFORM_LABELS[platform] : null
}

/**
 * Formats the Style A inline review metadata string:
 * - Both date & whitelisted platform: `{date} · from {Platform}`
 * - Only date: `{date}` (zero extra separator)
 * - Only whitelisted platform: `from {Platform}`
 * - Neither: `''`
 */
export function formatReviewMetaLine(
  dateLabel: string | null | undefined,
  sourcePlatform: unknown
): string {
  const cleanDate = typeof dateLabel === 'string' ? dateLabel.trim() : ''
  const sourceLabel = formatReviewSourcePlatformLabel(sourcePlatform)
  if (cleanDate && sourceLabel) {
    return `${cleanDate} · ${sourceLabel}`
  }
  return cleanDate || sourceLabel || ''
}

export function hasReviewMojibake(text: string | null | undefined): boolean {
  if (!text) return false
  return /\?{3,}/.test(text) || text.includes('\uFFFD')
}

export function formatRelativeReviewDate(
  raw: string | null,
  nowMs: number = Date.now()
): string {
  if (!raw) return ''
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
  const parsed = Date.parse(normalized)
  if (!Number.isFinite(parsed)) return ''
  const diffDays = Math.max(
    1,
    Math.ceil(Math.abs(nowMs - parsed) / (1000 * 60 * 60 * 24))
  )
  if (diffDays === 1) return '1 day ago'
  if (diffDays < 30) return `${diffDays} days ago`
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30)
    return `${months} ${months === 1 ? 'month' : 'months'} ago`
  }
  const years = Math.floor(diffDays / 365)
  return `${years} ${years === 1 ? 'year' : 'years'} ago`
}

export interface ReviewRatingDisplay {
  hasStars: boolean
  filledCount: number
  badgeText: 'VERIFIED CLIENT'
}

/**
 * Truthful C-side review rating projection:
 * - Renders 1..5 stars ONLY when a real rating exists
 * - Never fabricates 5 stars when rating is null or invalid
 */
export function resolveReviewRatingDisplay(
  rating: number | null
): ReviewRatingDisplay {
  if (
    typeof rating === 'number' &&
    Number.isFinite(rating) &&
    rating >= 1 &&
    rating <= 5
  ) {
    return {
      hasStars: true,
      filledCount: Math.round(rating),
      badgeText: 'VERIFIED CLIENT',
    }
  }
  return {
    hasStars: false,
    filledCount: 0,
    badgeText: 'VERIFIED CLIENT',
  }
}

export function resolveReviewMediaKind(
  review: Pick<VerifiedReviewItem, 'mediaType' | 'mediaUrl'>
): 'image' | 'video' | 'none' {
  if (
    (review.mediaType === 'image' || review.mediaType === 'video') &&
    review.mediaUrl.trim().length > 0
  ) {
    return review.mediaType
  }
  return 'none'
}

export function resolveReviewDisplayTitle(
  title: string | null,
  reviewerName: string
): string | null {
  const cleanTitle = title?.trim() ?? ''
  if (!cleanTitle) return null
  if (cleanTitle.toLowerCase() === reviewerName.trim().toLowerCase()) {
    return null
  }
  return cleanTitle
}

export function filterDisplayableReviews(
  reviews: VerifiedReviewItem[]
): VerifiedReviewItem[] {
  return reviews.filter(
    (review) =>
      review.content.trim().length > 0 &&
      !hasReviewMojibake(review.content) &&
      !hasReviewMojibake(review.title)
  )
}
