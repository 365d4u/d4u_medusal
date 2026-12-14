import type { PublicStoreReview } from './catalog-api.ts'
import { hasReviewMojibake } from './customer-says.ts'

export const PDP_INTERACTION_TAB_EVENT = 'd4u:pdp-interaction-tab'
export const DEFAULT_PDP_CURATED_REVIEW_LIMIT = 6

export type PdpInteractionTab = 'reviews' | 'qa'
export type PdpReviewMediaFilter = 'all' | 'with_media'

export interface StoreReviewSummaryMetrics {
  totalCount: number
  ratedSampleCount: number
  averageRating: number | null
  starCount: number
  withMediaCount: number
}

export interface SessionPrefillResult {
  name: string
  email: string
}

const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function isCleanReview(review: PublicStoreReview): boolean {
  const content = review.content.trim()
  if (!content) return false
  if (hasReviewMojibake(content)) return false
  if (hasReviewMojibake(review.title)) return false
  return true
}

/**
 * Computes honest store-wide review metrics strictly from real fetched reviews.
 * - Never fabricates an average rating when no rated reviews exist in the sample.
 * - Preserves the real `total` returned by `fetchStoreReviews` for store-level counts.
 */
export function computeStoreReviewSummary(
  reviews: PublicStoreReview[],
  total: number
): StoreReviewSummaryMetrics {
  const safeTotal =
    Number.isFinite(total) && total >= 0 ? Math.floor(total) : 0
  const cleanReviews = reviews.filter(isCleanReview)

  let ratingSum = 0
  let ratedSampleCount = 0
  let withMediaCount = 0

  for (const review of cleanReviews) {
    if (review.media.length > 0) {
      withMediaCount += 1
    }
    if (
      typeof review.rating === 'number' &&
      Number.isFinite(review.rating) &&
      review.rating >= 1 &&
      review.rating <= 5
    ) {
      ratingSum += review.rating
      ratedSampleCount += 1
    }
  }

  const averageRating =
    ratedSampleCount > 0
      ? Math.round((ratingSum / ratedSampleCount) * 10) / 10
      : null

  return {
    totalCount: Math.max(safeTotal, cleanReviews.length),
    ratedSampleCount,
    averageRating,
    starCount: averageRating !== null ? Math.round(averageRating) : 0,
    withMediaCount,
  }
}

/**
 * Selects up to `limit` clean, authentic store reviews for PDP display,
 * supporting both `All` and `With Photos & Videos` filters.
 */
export function selectCuratedStoreReviews(
  reviews: PublicStoreReview[],
  filter: PdpReviewMediaFilter,
  limit: number = DEFAULT_PDP_CURATED_REVIEW_LIMIT
): PublicStoreReview[] {
  const clean = reviews.filter(isCleanReview)
  const filtered =
    filter === 'with_media'
      ? clean.filter((review) => review.media.length > 0)
      : clean
  return filtered.slice(0, Math.max(1, limit))
}

/**
 * Resolves the initial active tab on the PDP bottom interaction section:
 * - Defaults to `reviews` (`Customer Reviews`)
 * - Automatically activates `qa` (`Questions & Answers`) when navigating via
 *   Q&A pagination (`discussion_page > 1`) or the `#questions-discussion` anchor.
 */
export function resolveInitialPdpInteractionTab(options: {
  discussionPage?: number
  hash?: string | null
}): PdpInteractionTab {
  if (
    typeof options.discussionPage === 'number' &&
    Number.isFinite(options.discussionPage) &&
    options.discussionPage > 1
  ) {
    return 'qa'
  }
  if (options.hash?.trim().toLowerCase() === '#questions-discussion') {
    return 'qa'
  }
  return 'reviews'
}

export function formatStoreReviewsTabCount(total: number): string | null {
  if (!Number.isFinite(total) || total <= 0) return null
  return Math.floor(total).toLocaleString('en-US')
}

/**
 * Extracts non-sensitive display name and email for prefilling modal inputs
 * when a customer is already signed in. Returns `null` for anonymous guests.
 */
export function resolveSessionPrefill(
  session: {
    authenticated?: boolean
    customer?: {
      first_name?: string | null
      last_name?: string | null
      email?: string | null
    } | null
  } | null
): SessionPrefillResult | null {
  if (!session?.authenticated || !session.customer) return null
  const first = session.customer.first_name?.trim() ?? ''
  const last = session.customer.last_name?.trim() ?? ''
  const name = [first, last].filter(Boolean).join(' ').slice(0, 100)
  const email = session.customer.email?.trim().slice(0, 254) ?? ''
  if (!name && !email) return null
  return { name, email }
}

export function validateQaSubmission(input: {
  name: string
  email: string
  content: string
}): string | null {
  const cleanName = input.name.trim()
  const cleanEmail = input.email.trim()
  const cleanContent = input.content.trim()

  if (!cleanName || cleanName.length > 100) {
    return 'Please enter your name (up to 100 characters).'
  }
  if (!cleanEmail || cleanEmail.length > 254 || !BASIC_EMAIL_PATTERN.test(cleanEmail)) {
    return 'Please enter a valid email address.'
  }
  if (cleanContent.length < 3 || cleanContent.length > 5000) {
    return 'Please enter a message between 3 and 5,000 characters.'
  }
  return null
}

export function validateStoreReviewSubmission(input: {
  rating: number
  name: string
  email: string
  content: string
}): string | null {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    return 'Please select a star rating from 1 to 5.'
  }
  return validateQaSubmission({
    name: input.name,
    email: input.email,
    content: input.content,
  })
}
