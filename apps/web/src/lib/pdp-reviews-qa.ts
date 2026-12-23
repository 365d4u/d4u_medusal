import { sanitizeAccountNextPath } from './account-api.ts'
import type {
  ProductDiscussionComment,
  PublicStoreReview,
} from './catalog-api.ts'
import { hasReviewMojibake } from './customer-says.ts'
import { toSafeImageUrl, toSafeVideoUrl } from './media-url.ts'

export const PDP_INTERACTION_TAB_EVENT = 'd4u:pdp-interaction-tab'
export const DEFAULT_PDP_CURATED_REVIEW_LIMIT = 6

/**
 * Visibility toggle for the Custom PDP "Comments" tab/panel and "Leave a Comment"
 * action pill. Keep `false` to hide them from the UI while preserving all
 * components, types, API clients, and backend endpoints for future re-enablement.
 */
export const SHOW_PDP_COMMENTS: boolean = false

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

export interface SavedFeedbackAttachment {
  type: 'image' | 'video'
  url: string
}

export interface SavedFeedbackDraft {
  version: 1
  kind: 'review' | 'qa'
  accountKey: string
  savedAt: number
  productId?: string
  replyTarget?: { id: string; name: string } | null
  rating?: number
  name: string
  content: string
  attachments: SavedFeedbackAttachment[]
}

const FEEDBACK_DRAFT_STORAGE_PREFIX = 'd4u:feedback-draft:v1'
const FEEDBACK_DRAFT_MAX_AGE_MS = 2 * 60 * 60 * 1000 // 2 hours

/**
 * Extracts a stable, account-scoped identifier from a verified `/account/api/auth/session`
 * payload so saved re-auth drafts are strictly bound to the originating customer account.
 */
export function resolveSessionAccountKey(
  session: {
    authenticated?: boolean
    customer?: {
      id?: string | null
      email?: string | null
    } | null
  } | null
): string | null {
  if (!session?.authenticated || !session.customer) return null
  const id = typeof session.customer.id === 'string' ? session.customer.id.trim() : ''
  if (id) return `id:${id}`
  const email =
    typeof session.customer.email === 'string'
      ? session.customer.email.trim().toLowerCase()
      : ''
  if (email) return `email:${email}`
  return null
}

export function buildFeedbackDraftStorageKey(
  kind: 'review' | 'qa',
  productId?: string
): string {
  if (kind === 'qa') {
    const cleanId = typeof productId === 'string' ? productId.trim() : ''
    return `${FEEDBACK_DRAFT_STORAGE_PREFIX}:qa:${cleanId || 'default'}`
  }
  return `${FEEDBACK_DRAFT_STORAGE_PREFIX}:review`
}

function getBrowserSessionStorage(
  explicit?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (explicit !== undefined) return explicit
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function clearSavedFeedbackDraft(
  kind: 'review' | 'qa',
  productId?: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): void {
  const store = getBrowserSessionStorage(storage)
  if (!store) return
  try {
    store.removeItem(buildFeedbackDraftStorageKey(kind, productId))
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

export function saveFeedbackDraft(
  draft: Omit<SavedFeedbackDraft, 'version' | 'savedAt'> & { savedAt?: number },
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): boolean {
  const store = getBrowserSessionStorage(storage)
  if (!store || !draft.accountKey.trim()) return false
  const hasPayload =
    draft.content.trim().length > 0 ||
    draft.attachments.length > 0 ||
    (draft.kind === 'review' &&
      typeof draft.rating === 'number' &&
      draft.rating !== 5)
  if (!hasPayload) return false

  const payload: SavedFeedbackDraft = {
    version: 1,
    kind: draft.kind,
    accountKey: draft.accountKey.trim(),
    savedAt: typeof draft.savedAt === 'number' ? draft.savedAt : Date.now(),
    ...(draft.productId ? { productId: draft.productId.trim() } : {}),
    ...(draft.replyTarget ? { replyTarget: draft.replyTarget } : {}),
    ...(typeof draft.rating === 'number' ? { rating: draft.rating } : {}),
    name: draft.name.slice(0, 100),
    content: draft.content.slice(0, 5000),
    attachments: draft.attachments.slice(0, draft.kind === 'qa' ? 20 : 5),
  }

  try {
    store.setItem(
      buildFeedbackDraftStorageKey(draft.kind, draft.productId),
      JSON.stringify(payload)
    )
    return true
  } catch {
    return false
  }
}

/**
 * Restores a 401-saved feedback draft strictly for the matching signed-in account.
 * Automatically clears the draft from sessionStorage when expired, malformed, or
 * accessed by a different signed-in account (preventing cross-account draft leakage).
 */
export function readFeedbackDraftForAccount(
  options: {
    kind: 'review' | 'qa'
    productId?: string
    accountKey: string | null | undefined
    nowMs?: number
  },
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): SavedFeedbackDraft | null {
  const store = getBrowserSessionStorage(storage)
  const cleanAccountKey = options.accountKey?.trim() || ''
  if (!store || !cleanAccountKey) return null

  const storageKey = buildFeedbackDraftStorageKey(options.kind, options.productId)
  let raw: string | null = null
  try {
    raw = store.getItem(storageKey)
  } catch {
    return null
  }
  if (!raw) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    clearSavedFeedbackDraft(options.kind, options.productId, store)
    return null
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    clearSavedFeedbackDraft(options.kind, options.productId, store)
    return null
  }

  const rec = parsed as Record<string, unknown>
  const nowMs = options.nowMs ?? Date.now()
  const savedAt = typeof rec.savedAt === 'number' ? rec.savedAt : 0
  const draftAccountKey =
    typeof rec.accountKey === 'string' ? rec.accountKey.trim() : ''

  if (
    rec.version !== 1 ||
    rec.kind !== options.kind ||
    !draftAccountKey ||
    !Number.isFinite(savedAt) ||
    nowMs - savedAt > FEEDBACK_DRAFT_MAX_AGE_MS ||
    savedAt - nowMs > 60_000
  ) {
    clearSavedFeedbackDraft(options.kind, options.productId, store)
    return null
  }

  // Different customer signed in -> purge previous user's draft immediately.
  if (draftAccountKey !== cleanAccountKey) {
    clearSavedFeedbackDraft(options.kind, options.productId, store)
    return null
  }

  const maxAttachments = options.kind === 'qa' ? 20 : 5
  const rawAttachments = Array.isArray(rec.attachments) ? rec.attachments : []
  const attachments: SavedFeedbackAttachment[] = []
  for (const item of rawAttachments) {
    if (attachments.length >= maxAttachments) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const att = item as Record<string, unknown>
    if (att.type === 'image') {
      const safe = toSafeImageUrl(att.url)
      if (safe) attachments.push({ type: 'image', url: safe })
    } else if (att.type === 'video') {
      const safe = toSafeVideoUrl(att.url)
      if (safe) attachments.push({ type: 'video', url: safe })
    }
  }

  let replyTarget: { id: string; name: string } | null = null
  if (
    options.kind === 'qa' &&
    rec.replyTarget &&
    typeof rec.replyTarget === 'object' &&
    !Array.isArray(rec.replyTarget)
  ) {
    const rt = rec.replyTarget as Record<string, unknown>
    const rtId = typeof rt.id === 'string' ? rt.id.trim() : ''
    const rtName = typeof rt.name === 'string' ? rt.name.trim() : ''
    if (rtId && rtName) {
      replyTarget = { id: rtId.slice(0, 120), name: rtName.slice(0, 100) }
    }
  }

  const rating =
    options.kind === 'review' &&
    typeof rec.rating === 'number' &&
    Number.isInteger(rec.rating) &&
    rec.rating >= 1 &&
    rec.rating <= 5
      ? rec.rating
      : undefined

  return {
    version: 1,
    kind: options.kind,
    accountKey: draftAccountKey,
    savedAt,
    ...(options.productId ? { productId: options.productId.trim() } : {}),
    ...(replyTarget ? { replyTarget } : {}),
    ...(rating !== undefined ? { rating } : {}),
    name: typeof rec.name === 'string' ? rec.name.slice(0, 100) : '',
    content: typeof rec.content === 'string' ? rec.content.slice(0, 5000) : '',
    attachments,
  }
}

export type FeedbackReturnIntent =
  | { type: 'review' }
  | { type: 'question' }
  | { type: 'reply'; replyTo: string }

export const FEEDBACK_REPLY_TO_PATTERN = /^[A-Za-z0-9_-]{1,120}$/
const SAFE_PDP_RETURN_PATH_PATTERN = /^\/product\/[A-Za-z0-9._-]{1,160}$/

function formatPathWithParams(pathname: string, params: URLSearchParams): string {
  const qs = params.toString()
  return qs ? `${pathname}?${qs}` : pathname
}

function extractSafeBaseFeedbackParams(
  pathname: string,
  searchParams: URLSearchParams
): URLSearchParams {
  const clean = new URLSearchParams()
  const seen = new Set<string>()
  if (pathname === '/customer-says') {
    for (const [key, value] of searchParams.entries()) {
      if (seen.has(key)) continue
      if (key === 'page' && /^[1-9]\d{0,4}$/.test(value)) {
        seen.add(key)
        clean.set(key, value)
      } else if (key === 'rating' && /^[1-5]$/.test(value)) {
        seen.add(key)
        clean.set(key, value)
      } else if (
        key === 'sort' &&
        (value === 'date_desc' || value === 'rating_desc' || value === 'rating_asc')
      ) {
        seen.add(key)
        clean.set(key, value)
      }
    }
    return clean
  }
  if (SAFE_PDP_RETURN_PATH_PATTERN.test(pathname)) {
    for (const [key, value] of searchParams.entries()) {
      if (seen.has(key)) continue
      if (key === 'discussion_page' && /^[1-9]\d{0,4}$/.test(value)) {
        seen.add(key)
        clean.set(key, value)
      }
    }
  }
  return clean
}

/**
 * Builds the `/account/login?next=...` redirect target for feedback/Q&A flows,
 * preserving allowlisted page filters plus an optional return intent (`open=review`,
 * `open=question`, or `open=reply&replyTo=<id>`). Every returned `next` path is
 * validated through `sanitizeAccountNextPath` (<=256 chars, unique keys, zero open redirects).
 */
export function buildFeedbackLoginHref(
  fallbackPath: string,
  intent?: FeedbackReturnIntent | null,
  currentHrefOverride?: string | null
): string {
  const safeFallback = sanitizeAccountNextPath(fallbackPath, '/customer-says')
  let rawCandidate = safeFallback
  if (typeof currentHrefOverride === 'string') {
    if (currentHrefOverride.startsWith('/') && !currentHrefOverride.startsWith('//')) {
      rawCandidate = currentHrefOverride
    }
  } else if (typeof window !== 'undefined') {
    const winCandidate = `${window.location.pathname}${window.location.search}`
    if (winCandidate.startsWith('/') && !winCandidate.startsWith('//')) {
      rawCandidate = winCandidate
    }
  }

  let pathname = '/customer-says'
  let baseParams = new URLSearchParams()
  const parseBase = (candidate: string): boolean => {
    try {
      const parsed = new URL(candidate, 'https://account.local')
      if (parsed.origin !== 'https://account.local') return false
      if (
        parsed.pathname !== '/customer-says' &&
        !SAFE_PDP_RETURN_PATH_PATTERN.test(parsed.pathname)
      ) {
        return false
      }
      pathname = parsed.pathname
      baseParams = extractSafeBaseFeedbackParams(parsed.pathname, parsed.searchParams)
      return true
    } catch {
      return false
    }
  }

  if (!parseBase(rawCandidate)) {
    parseBase(safeFallback)
  }

  const candidates: string[] = []
  const pushWithIntent = (
    paramsSource: URLSearchParams,
    extra: ReadonlyArray<readonly [string, string]>
  ) => {
    const nextParams = new URLSearchParams(paramsSource.toString())
    for (const [k, v] of extra) {
      nextParams.set(k, v)
    }
    candidates.push(formatPathWithParams(pathname, nextParams))
  }

  if (intent) {
    if (intent.type === 'review') {
      pushWithIntent(baseParams, [['open', 'review']])
      pushWithIntent(new URLSearchParams(), [['open', 'review']])
    } else if (SAFE_PDP_RETURN_PATH_PATTERN.test(pathname)) {
      if (intent.type === 'reply') {
        const cleanReplyTo = intent.replyTo.trim()
        if (FEEDBACK_REPLY_TO_PATTERN.test(cleanReplyTo)) {
          pushWithIntent(baseParams, [
            ['open', 'reply'],
            ['replyTo', cleanReplyTo],
          ])
          pushWithIntent(new URLSearchParams(), [
            ['open', 'reply'],
            ['replyTo', cleanReplyTo],
          ])
        }
        pushWithIntent(baseParams, [['open', 'question']])
        pushWithIntent(new URLSearchParams(), [['open', 'question']])
      } else {
        pushWithIntent(baseParams, [['open', 'question']])
        pushWithIntent(new URLSearchParams(), [['open', 'question']])
      }
    }
  }

  candidates.push(formatPathWithParams(pathname, baseParams))
  candidates.push(pathname)
  candidates.push(safeFallback)

  let resolvedTarget = '/customer-says'
  for (const candidate of candidates) {
    const sanitized = sanitizeAccountNextPath(candidate, '')
    if (sanitized) {
      resolvedTarget = sanitized
      break
    }
  }

  return `/account/login?next=${encodeURIComponent(resolvedTarget)}`
}

/**
 * Parses one-time feedback auto-open query parameters (`open`, `replyTo`) after login return.
 */
export function parseFeedbackReturnIntent(
  search: string | null | undefined,
  scope: 'customer-says' | 'pdp'
): {
  hasIntentParams: boolean
  intent: FeedbackReturnIntent | null
} {
  if (typeof search !== 'string' || !search.trim()) {
    return { hasIntentParams: false, intent: null }
  }
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const hasIntentParams = params.has('open') || params.has('replyTo')
  if (!hasIntentParams) {
    return { hasIntentParams: false, intent: null }
  }

  const openVal = params.get('open')?.trim() ?? ''
  if (scope === 'customer-says') {
    return {
      hasIntentParams: true,
      intent: openVal === 'review' ? { type: 'review' } : null,
    }
  }

  if (openVal === 'review') {
    return { hasIntentParams: true, intent: { type: 'review' } }
  }
  if (openVal === 'question') {
    return { hasIntentParams: true, intent: { type: 'question' } }
  }
  if (openVal === 'reply') {
    const replyTo = params.get('replyTo')?.trim() ?? ''
    if (FEEDBACK_REPLY_TO_PATTERN.test(replyTo)) {
      return { hasIntentParams: true, intent: { type: 'reply', replyTo } }
    }
  }
  return { hasIntentParams: true, intent: null }
}

/**
 * Removes temporary `open` and `replyTo` feedback return-intent parameters from a URL
 * while preserving all other query parameters (`rating`, `sort`, `page`, `discussion_page`)
 * and any hash fragment. Returns `null` when neither parameter is present.
 */
export function stripFeedbackIntentParamsFromUrl(currentHref: string): string | null {
  if (!currentHref) return null
  try {
    const parsed = new URL(currentHref, 'https://account.local')
    if (!parsed.searchParams.has('open') && !parsed.searchParams.has('replyTo')) {
      return null
    }
    parsed.searchParams.delete('open')
    parsed.searchParams.delete('replyTo')
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return null
  }
}

/**
 * Recursively locates a discussion comment or nested reply by ID for auto-opening
 * a Reply modal after login return.
 */
export function findDiscussionCommentById(
  threads: ReadonlyArray<ProductDiscussionComment>,
  targetId: string
): { id: string; name: string } | null {
  const cleanTarget = targetId.trim()
  if (!cleanTarget) return null
  for (const comment of threads) {
    if (comment.id === cleanTarget) {
      return { id: comment.id, name: comment.reviewerName }
    }
    if (comment.children.length > 0) {
      const nested = findDiscussionCommentById(comment.children, cleanTarget)
      if (nested) return nested
    }
  }
  return null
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

const STRICT_GUEST_REVIEW_EMAIL_PATTERN =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/

export function isValidGuestReviewEmail(raw: string): boolean {
  if (typeof raw !== 'string' || /\p{Cc}/u.test(raw)) return false
  const normalized = raw.trim().toLowerCase()
  if (!normalized || normalized.length > 254) return false
  if (!STRICT_GUEST_REVIEW_EMAIL_PATTERN.test(normalized)) return false
  const [local, domain] = normalized.split('@')
  if (!local || !domain || local.length > 64) return false
  if (domain.split('.').some((label) => label.length > 63)) return false
  return true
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

export function validateGuestStoreReviewSubmission(input: {
  rating: number
  name: string
  email: string
  content: string
}): string | null {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    return 'Please select a star rating from 1 to 5.'
  }
  const cleanName = input.name.trim()
  if (!cleanName || cleanName.length > 100 || /[<>\p{Cc}\p{Cs}]/u.test(input.name)) {
    return 'Please enter a valid name (1 to 100 characters).'
  }
  if (!isValidGuestReviewEmail(input.email)) {
    return 'Please enter a valid email address.'
  }
  const cleanContent = input.content.trim()
  if (cleanContent.length < 3 || cleanContent.length > 5000) {
    return 'Please enter your review (3 to 5,000 characters).'
  }
  return null
}

export function formatRetryAfterWaitMessage(
  retryAfter: string | null | undefined,
  kind: 'submission' | 'upload'
): string {
  const parsed =
    typeof retryAfter === 'string' && /^\d+$/.test(retryAfter.trim())
      ? Number.parseInt(retryAfter.trim(), 10)
      : 0
  const prefix =
    kind === 'upload' ? 'Too many uploads right now.' : 'Too many submissions right now.'
  if (Number.isFinite(parsed) && parsed > 0) {
    if (parsed < 60) {
      return `${prefix} Please wait about ${parsed} ${parsed === 1 ? 'second' : 'seconds'} and try again.`
    }
    const minutes = Math.ceil(parsed / 60)
    return `${prefix} Please wait about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} and try again.`
  }
  return `${prefix} Please wait a moment and try again.`
}

/**
 * Maps BFF error codes / HTTP statuses to concise, customer-facing North American English copy.
 * Never echoes raw upstream or internal diagnostic strings to shoppers.
 */
export function mapFeedbackSubmissionError(
  code?: string | null,
  status?: number | null,
  kind: 'qa' | 'review' = 'qa',
  options?: { retryAfter?: string | null; serverMessage?: string | null }
): string {
  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : ''

  if (
    status === 400 &&
    typeof options?.serverMessage === 'string' &&
    options.serverMessage.trim() === 'Please revise your submission and try again.'
  ) {
    return 'Please revise your submission and try again.'
  }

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
        ? 'Please review your name, rating, and comment, then try again.'
        : 'Please check your display name and message, then try again.'
    case 'INVALID_MEDIA':
      return 'One or more attachments could not be accepted. Please remove them and try again.'
    case 'RATE_LIMITED':
      return formatRetryAfterWaitMessage(options?.retryAfter, 'submission')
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
    return formatRetryAfterWaitMessage(options?.retryAfter, 'submission')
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
      ? 'Please review your name, rating, and comment, then try again.'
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
  const retryAfter =
    err && typeof err === 'object' && 'retryAfter' in err
      ? ((err as { retryAfter?: string | null }).retryAfter ?? null)
      : null
  if (status === 401) {
    return 'Your session has expired. Please sign in again to upload media.'
  }
  if (status === 429) {
    return formatRetryAfterWaitMessage(retryAfter, 'upload')
  }
  if (status === 403 || status === 409) {
    return 'Upload expired or interrupted. Please select the file and try again.'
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
