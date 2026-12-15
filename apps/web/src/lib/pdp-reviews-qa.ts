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

export type FeedbackAuthState =
  | 'idle'
  | 'loading'
  | 'authenticated'
  | 'unauthenticated'
  | 'error'

export interface FeedbackSubmissionReceipt {
  status: 'pending' | 'approved'
  requiresApproval: boolean
  title: string
  notice: string
}

/**
 * Builds the `/account/login?next=...` redirect target for feedback/Q&A auth gates,
 * preserving the shopper's current pathname and query string safely.
 */
export function buildFeedbackLoginHref(fallbackPath: string): string {
  const safeFallback =
    fallbackPath.startsWith('/') && !fallbackPath.startsWith('//')
      ? fallbackPath
      : '/customer-says'
  let target = safeFallback
  if (typeof window !== 'undefined') {
    const candidate = `${window.location.pathname}${window.location.search}`
    if (candidate.startsWith('/') && !candidate.startsWith('//')) {
      target = candidate
    }
  }
  return `/account/login?next=${encodeURIComponent(target)}`
}

/**
 * Resolves honest moderation feedback from a successful feedback BFF response.
 * Treats any submission as pending moderation unless the server explicitly confirms
 * `status === 'approved'` AND `requires_approval === false`.
 */
export function resolveFeedbackSubmissionReceipt(
  body: {
    status?: unknown
    requires_approval?: unknown
  } | null | undefined,
  kind: 'review' | 'question' | 'reply'
): FeedbackSubmissionReceipt {
  const isApproved =
    body?.status === 'approved' && body?.requires_approval === false

  if (!isApproved) {
    if (kind === 'review') {
      return {
        status: 'pending',
        requiresApproval: true,
        title: 'Submitted for review',
        notice:
          'Thank you! Your review has been received and will appear once approved by our team.',
      }
    }
    if (kind === 'reply') {
      return {
        status: 'pending',
        requiresApproval: true,
        title: 'Reply submitted',
        notice:
          'Thank you! Your reply is pending moderation and will appear once approved.',
      }
    }
    return {
      status: 'pending',
      requiresApproval: true,
      title: 'Question submitted',
      notice:
        'Thank you! Your question is pending moderation and will appear once approved.',
    }
  }

  if (kind === 'review') {
    return {
      status: 'approved',
      requiresApproval: false,
      title: 'Review published',
      notice: 'Thank you! Your 365D4U store review has been published.',
    }
  }
  if (kind === 'reply') {
    return {
      status: 'approved',
      requiresApproval: false,
      title: 'Reply posted',
      notice: 'Thank you! Your reply has been published.',
    }
  }
  return {
    status: 'approved',
    requiresApproval: false,
    title: 'Question posted',
    notice: 'Thank you! Your question has been published.',
  }
}

export interface PendingPdpInteractionIntent {
  tab: PdpInteractionTab
  shouldScroll: boolean
}

const PENDING_INTENT_WINDOW_KEY = '__d4uPendingPdpInteractionIntent'
let fallbackPendingIntent: PendingPdpInteractionIntent | null = null

/**
 * Exact email validation contract matching `apps/web/src/lib/shop-feedback-bff.ts`.
 */
export const FEEDBACK_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

const EMBEDDED_EMAIL_PATTERN =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

const EMBEDDED_IPV4_PATTERN =
  /(?<![0-9])(?<![0-9]\.)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![0-9])(?!\.[0-9])/g

const STRICT_IPV4_WHOLE_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/

const IPV6_HEX_GROUP_PATTERN = /^[0-9A-Fa-f]{1,4}$/
const IPV6_CANDIDATE_TOKEN_PATTERN = /[A-Za-z0-9_.-]*:[A-Za-z0-9_.:-]+/g
const IPV6_LABEL_PREFIX_PATTERN = /^([A-Za-z_][A-Za-z0-9_-]*:)(.+)$/
const IPV6_DOT_PREFIX_PATTERN = /^([A-Za-z0-9_-]+\.)(.+)$/
const IPV6_FILE_EXT_SUFFIX_PATTERN = /^(.+?)(\.[A-Za-z]{2,5})$/

const STRICT_NUMERIC_RATING_PATTERN = /^\d+(?:\.\d+)?$/

/**
 * Pure TypeScript strict RFC 4291 IPv6 validator (uncompressed 8-group,
 * `::` compressed, and IPv4-mapped IPv6). Rejects bare `::` and timestamps like `10:30:00`.
 */
export function isStrictIpv6Address(raw: string): boolean {
  if (!raw || !raw.includes(':')) return false
  if (!/^[0-9A-Fa-f:.]+$/.test(raw)) return false

  let working = raw
  let ipv4Groups = 0
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':')
    if (lastColon < 0) return false
    const tail = working.slice(lastColon + 1)
    if (!STRICT_IPV4_WHOLE_PATTERN.test(tail)) return false
    working =
      lastColon > 0 && working[lastColon - 1] === ':'
        ? working.slice(0, lastColon + 1)
        : working.slice(0, lastColon)
    ipv4Groups = 2
  }

  const doubleColonParts = working.split('::')
  if (doubleColonParts.length > 2) return false

  if (doubleColonParts.length === 1) {
    const groups = working.split(':')
    return (
      groups.length === 8 - ipv4Groups &&
      groups.every((group) => IPV6_HEX_GROUP_PATTERN.test(group))
    )
  }

  const [leftRaw, rightRaw] = doubleColonParts
  const leftGroups = leftRaw === '' ? [] : leftRaw.split(':')
  const rightGroups = rightRaw === '' ? [] : rightRaw.split(':')
  if (!leftGroups.every((group) => IPV6_HEX_GROUP_PATTERN.test(group))) return false
  if (!rightGroups.every((group) => IPV6_HEX_GROUP_PATTERN.test(group))) return false
  const totalGroups = leftGroups.length + rightGroups.length + ipv4Groups
  return totalGroups >= 1 && totalGroups <= 7
}

function redactIpv6CandidateToken(token: string): string {
  // Peel trailing sentence dots (e.g. `::ffff:192.0.2.10.`) or file extension (e.g. `2001:db8::71.jpg`)
  let core = token
  let suffix = ''

  const trailingDotsMatch = core.match(/(\.+)$/)
  if (trailingDotsMatch) {
    suffix = trailingDotsMatch[1]
    core = core.slice(0, -suffix.length)
  } else {
    const extMatch = core.match(IPV6_FILE_EXT_SUFFIX_PATTERN)
    if (extMatch) {
      const maybeCore = extMatch[1]
      const maybeExt = extMatch[2]
      const extLabelMatch = maybeCore.match(IPV6_LABEL_PREFIX_PATTERN)
      const extDotMatch = maybeCore.match(IPV6_DOT_PREFIX_PATTERN)
      if (
        isStrictIpv6Address(maybeCore) ||
        (extLabelMatch && isStrictIpv6Address(extLabelMatch[2])) ||
        (extDotMatch && isStrictIpv6Address(extDotMatch[2]))
      ) {
        core = maybeCore
        suffix = maybeExt
      }
    }
  }

  if (isStrictIpv6Address(core)) {
    return `[redacted]${suffix}`
  }

  const labelMatch = core.match(IPV6_LABEL_PREFIX_PATTERN)
  if (labelMatch && isStrictIpv6Address(labelMatch[2])) {
    return `${labelMatch[1]}[redacted]${suffix}`
  }

  const dotMatch = core.match(IPV6_DOT_PREFIX_PATTERN)
  if (dotMatch && isStrictIpv6Address(dotMatch[2])) {
    return `${dotMatch[1]}[redacted]${suffix}`
  }

  return token
}

/**
 * Redacts embedded email addresses and IPv4/IPv6 addresses from public strings
 * before they can enter serialized DTOs, SSR HTML, or RSC payloads.
 */
export function redactPublicContactInfo(text: string): string {
  if (!text) return ''
  return text
    .replace(EMBEDDED_EMAIL_PATTERN, '[redacted]')
    .replace(IPV6_CANDIDATE_TOKEN_PATTERN, redactIpv6CandidateToken)
    .replace(EMBEDDED_IPV4_PATTERN, '[redacted]')
}

/**
 * Sanitizes a public author/reviewer display name. If the supplied name was
 * actually an email or IP (leaving only `[redacted]` / punctuation), replaces it
 * with an honest anonymous label.
 */
export function sanitizePublicDisplayName(
  raw: string | null | undefined,
  fallback: string
): string {
  if (!raw) return fallback
  const redacted = redactPublicContactInfo(raw).trim()
  if (!redacted) return fallback
  const remainder = redacted
    .replace(/\[redacted\]/gi, '')
    .replace(/[\s()[\]{}<>:;,.-]/g, '')
  if (!remainder) return fallback
  return redacted
}

/**
 * Returns true if a URL string (either raw or percent-decoded) appears to
 * embed an email address, IPv4 literal, or IPv6 literal.
 */
export function hasEmbeddedContactInUrl(url: string): boolean {
  if (!url) return false
  if (redactPublicContactInfo(url) !== url) return true
  let decoded = url
  try {
    decoded = decodeURIComponent(url)
  } catch {
    return false
  }
  return decoded !== url && redactPublicContactInfo(decoded) !== decoded
}

/**
 * Strictly parses a review rating from upstream payloads.
 * Accepts ONLY finite numbers (1..5) or strict numeric strings (`/^\d+(?:\.\d+)?$/`).
 * Rejects booleans (`true`), arrays (`[5]`), objects, empty strings, and out-of-range values.
 */
export function parseStrictReviewRating(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 1 || raw > 5) return null
    return Math.round(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!STRICT_NUMERIC_RATING_PATTERN.test(trimmed)) return null
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5) return null
    return Math.round(parsed)
  }
  return null
}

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
 * - Rejects non-numeric ratings (`true`, `[5]`, etc.) via `parseStrictReviewRating`.
 * - Preserves both `ratedSampleCount` and `totalCount` so the UI always cites its denominator.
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
    const validRating = parseStrictReviewRating(review.rating)
    if (validRating !== null) {
      ratingSum += validRating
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
 * - Honors a pending anchor intent recorded during Suspense streaming
 * - Automatically activates `qa` (`Questions & Answers`) when navigating via
 *   Q&A pagination (`discussion_page > 1`) or the `#questions-discussion` anchor
 * - Defaults to `reviews` (`Customer Reviews`)
 */
export function resolveInitialPdpInteractionTab(options: {
  discussionPage?: number
  hash?: string | null
  pendingTab?: PdpInteractionTab | null
}): PdpInteractionTab {
  if (options.pendingTab === 'qa' || options.pendingTab === 'reviews') {
    return options.pendingTab
  }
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

export function setPendingPdpInteractionIntent(
  intent: PendingPdpInteractionIntent
): void {
  fallbackPendingIntent = intent
  if (typeof window !== 'undefined') {
    ;(window as unknown as Record<string, unknown>)[PENDING_INTENT_WINDOW_KEY] =
      intent
  }
}

export function peekPendingPdpInteractionIntent(): PendingPdpInteractionIntent | null {
  if (typeof window !== 'undefined') {
    const val = (window as unknown as Record<string, unknown>)[
      PENDING_INTENT_WINDOW_KEY
    ]
    if (
      val &&
      typeof val === 'object' &&
      ((val as PendingPdpInteractionIntent).tab === 'qa' ||
        (val as PendingPdpInteractionIntent).tab === 'reviews')
    ) {
      return val as PendingPdpInteractionIntent
    }
  }
  return fallbackPendingIntent
}

export function consumePendingPdpInteractionIntent(): PendingPdpInteractionIntent | null {
  const intent = peekPendingPdpInteractionIntent()
  clearPendingPdpInteractionIntent()
  return intent
}

export function clearPendingPdpInteractionIntent(): void {
  fallbackPendingIntent = null
  if (typeof window !== 'undefined') {
    delete (window as unknown as Record<string, unknown>)[
      PENDING_INTENT_WINDOW_KEY
    ]
  }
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

export function isValidFeedbackEmail(raw: string): boolean {
  const normalized = raw.trim().toLowerCase()
  if (normalized.length < 5 || normalized.length > 254) return false
  return FEEDBACK_EMAIL_PATTERN.test(normalized)
}

export function validateQaSubmission(input: {
  name?: string
  content: string
  requireName?: boolean
}): string | null {
  const cleanName = typeof input.name === 'string' ? input.name.trim() : ''
  const cleanContent = input.content.trim()

  if (input.requireName && !cleanName) {
    return 'Please enter a display name (up to 100 characters).'
  }
  if (cleanName.length > 100) {
    return 'Display name must be 100 characters or fewer.'
  }
  if (cleanContent.length < 3 || cleanContent.length > 5000) {
    return 'Please enter a message between 3 and 5,000 characters.'
  }
  return null
}

export function validateStoreReviewSubmission(input: {
  rating: number
  name?: string
  content: string
  requireName?: boolean
}): string | null {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    return 'Please select a star rating from 1 to 5.'
  }
  return validateQaSubmission({
    name: input.name,
    content: input.content,
    requireName: input.requireName,
  })
}

/**
 * Maps BFF error codes / HTTP statuses to concise, customer-facing North American English copy.
 * Never echoes raw upstream or internal diagnostic strings to shoppers.
 */
export function mapFeedbackSubmissionError(
  code?: string | null,
  status?: number | null,
  kind: 'qa' | 'review' = 'qa'
): string {
  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : ''

  switch (normalizedCode) {
    case 'AUTH_REQUIRED':
    case 'SESSION_REVOKED':
    case 'UNAUTHORIZED':
    case 'TOKEN_EXPIRED':
      return 'Your session has expired. Please sign in again to submit.'
    case 'INVALID_EMAIL':
      return 'Please enter a valid email address.'
    case 'INVALID_INPUT':
      return kind === 'review'
        ? 'Please review your display name, rating, and comment, then try again.'
        : 'Please check your display name and message, then try again.'
    case 'INVALID_MEDIA':
      return 'One or more attachments could not be accepted. Please remove them and try again.'
    case 'RATE_LIMITED':
      return 'Too many submissions right now. Please wait a moment and try again.'
    case 'FORBIDDEN_ORIGIN':
    case 'CSRF_FAILED':
    case 'INVALID_CONTENT_TYPE':
      return 'Your session could not be verified. Please refresh the page and try again.'
    case 'PAYLOAD_TOO_LARGE':
      return 'Your message or attachments are too large. Please shorten your note and try again.'
    case 'UPSTREAM_TIMEOUT':
      return 'The request timed out. Please try again in a moment.'
    case 'INVALID_UPSTREAM_RESPONSE':
    case 'UPSTREAM_ERROR':
    case 'UPSTREAM_UNAVAILABLE':
      return kind === 'review'
        ? 'We could not submit your review right now. Please try again shortly.'
        : 'We could not post your message right now. Please try again shortly.'
    default:
      break
  }

  if (status === 401) {
    return 'Your session has expired. Please sign in again to submit.'
  }
  if (status === 429) {
    return 'Too many submissions right now. Please wait a moment and try again.'
  }
  if (status === 403) {
    return 'Your session could not be verified. Please refresh the page and try again.'
  }
  if (status === 413) {
    return 'Your message or attachments are too large. Please shorten your note and try again.'
  }
  if (status === 504) {
    return 'The request timed out. Please try again in a moment.'
  }
  if (status === 400 || status === 422) {
    return kind === 'review'
      ? 'Please review your display name, rating, and comment, then try again.'
      : 'Please check your display name and message, then try again.'
  }

  return kind === 'review'
    ? 'We could not submit your review right now. Please try again shortly.'
    : 'We could not post your message right now. Please try again shortly.'
}

/**
 * Maps client-side upload helper errors into safe customer-facing copy without
 * exposing raw network, storage, or upstream diagnostic messages.
 */
export function mapMediaUploadError(err: unknown): string {
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : null
  if (status === 401) {
    return 'Your session has expired. Please sign in again to upload media.'
  }
  if (status === 429) {
    return 'Too many uploads right now. Please wait a moment and try again.'
  }
  const msg = err instanceof Error ? err.message : ''
  if (/file is empty/i.test(msg)) {
    return 'File is empty.'
  }
  if (/exceeds the 10 mb limit|exceeds.*10\s*mb|too large/i.test(msg)) {
    return 'File exceeds the 10 MB size limit.'
  }
  if (/unsupported file format/i.test(msg)) {
    return 'Unsupported format (use JPG, PNG, WebP, GIF, or MP4).'
  }
  return 'Could not upload right now. Please try again.'
}

/**
 * Formats the PDP top-right Q&A anchor label from the real discussion total:
 * - `0` (or non-positive / invalid) -> `'Ask a Question'`
 * - `1` -> `'1 Question'`
 * - `n >= 2` -> `'${n} Questions'`
 */
export function formatPdpQuestionAnchorLabel(count: number): string {
  if (!Number.isFinite(count) || count <= 0) {
    return 'Ask a Question'
  }
  const normalized = Math.floor(count)
  if (normalized <= 0) {
    return 'Ask a Question'
  }
  return normalized === 1 ? '1 Question' : `${normalized} Questions`
}
