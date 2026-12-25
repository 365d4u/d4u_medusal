import type { Metadata } from 'next'
import {
  orderProgressFocusStages,
  progressMilestoneLabels,
  isProgressOrderNumber,
  studioStages,
  type OrderProgressConfirmRequest,
  type OrderProgressConfirmResponse,
  type OrderProgressFocusStage,
  type OrderProgressStatus,
  type OrderProgressSummary,
  type OrderProgressTrackItem,
  type OrderProgressTrackOrder,
  type OrderProgressTrackPayload,
  type OrderProgressTrackResponse,
  type ProgressMilestoneLabel,
  type StudioMedia,
  type StudioStage,
} from '../../../../packages/contracts/src/studio-order.ts'
import { readBoundedJson } from './bounded-json.ts'
import { toSafeImageUrl, toSafeVideoUrl } from './media-url.ts'
import {
  DEFAULT_BRAND_OG_IMAGE_ALT,
  DEFAULT_BRAND_OG_IMAGE_URL,
  SITE_NAME,
  SITE_ORIGIN,
} from './seo-metadata.ts'

export {
  orderProgressFocusStages,
  progressMilestoneLabels,
  studioStages,
  type OrderProgressConfirmRequest,
  type OrderProgressConfirmResponse,
  type OrderProgressFocusStage,
  type OrderProgressStatus,
  type OrderProgressSummary,
  type OrderProgressTrackItem,
  type OrderProgressTrackPayload,
  type OrderProgressTrackResponse,
  type ProgressMilestoneLabel,
  type StudioMedia,
  type StudioStage,
}

export const ORDER_PROGRESS_TOKEN_PATTERN = /^pt_[A-Za-z0-9_-]{43}$/
export const ORDER_TRACK_SIGN_IN_HREF = '/account/login?next=/account/products' as const
export const ORDER_TRACK_TITLE = 'Custom Order Progress | 365D4U'
export const ORDER_TRACK_DESCRIPTION =
  'View your bespoke 365D4U jewelry crafting milestones and studio previews.'

export const ORDER_TRACK_MAX_RESPONSE_BYTES = 1024 * 1024 // 1 MiB for up to 20 pieces with media
export const ORDER_TRACK_CONFIRM_MAX_REQUEST_BYTES = 2 * 1024 // 2 KiB matching backend
export const ORDER_TRACK_CONFIRM_MAX_RESPONSE_BYTES = 64 * 1024 // 64 KiB
export const ORDER_TRACK_MAX_ITEMS = 20
const ORDER_TRACK_MAX_AMOUNT_CENTS = 100_000_000
const ORDER_TRACK_CDN_PREFIX = 'https://img.3654u.top/'
const ORDER_TRACK_TIMEOUT_MS = 8_000
const ORDER_TRACK_CONFIRM_TIMEOUT_MS = 10_000

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/
const SAFE_PAYMENT_PATH_PATTERN = /^\/pay\/[A-Za-z0-9._-]{8,160}$/
const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]{2,64}$/
const ORDER_PROGRESS_STATUSES: readonly OrderProgressStatus[] = [
  'pending',
  'confirmed_unpaid',
  'confirmed_no_payment',
  'paid',
] as const

export type OrderTrackGalleryKind = OrderProgressFocusStage

export const ORDER_TRACK_GALLERY_KINDS: readonly OrderTrackGalleryKind[] =
  orderProgressFocusStages

export const ORDER_TRACK_STAGE_LABELS: Readonly<Record<StudioStage, string>> = Object.freeze({
  sketch: 'Sketch',
  cad: '3D Design',
  production: 'Production',
  ready: 'Ready to Ship',
  shipping: 'Shipping',
  delivered: 'Delivered',
})

export const ORDER_TRACK_GALLERY_LABELS: Readonly<Record<OrderTrackGalleryKind, string>> =
  Object.freeze({
    sketch: '2D Design',
    cad: '3D Design',
    wax: 'Wax Mold',
    casting: 'Silver Mold & Casting',
    finished: 'Finished Piece',
  })

/**
 * Static privacy-preserving metadata for `/track/[token]` and `/track/expired`.
 * Never embeds customer order numbers, private studio photos, or bearer tokens
 * in `<title>`, `<meta name="description">`, Open Graph, or Twitter tags.
 */
export const ORDER_TRACK_METADATA: Metadata = {
  title: {
    absolute: ORDER_TRACK_TITLE,
  },
  description: ORDER_TRACK_DESCRIPTION,
  robots: {
    index: false,
    follow: false,
  },
  referrer: 'no-referrer',
  openGraph: {
    title: ORDER_TRACK_TITLE,
    description: ORDER_TRACK_DESCRIPTION,
    url: `${SITE_ORIGIN}/`,
    siteName: SITE_NAME,
    type: 'website',
    images: [
      {
        url: DEFAULT_BRAND_OG_IMAGE_URL,
        alt: DEFAULT_BRAND_OG_IMAGE_ALT,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: ORDER_TRACK_TITLE,
    description: ORDER_TRACK_DESCRIPTION,
    images: [
      {
        url: DEFAULT_BRAND_OG_IMAGE_URL,
        alt: DEFAULT_BRAND_OG_IMAGE_ALT,
      },
    ],
  },
}

export function isValidOrderProgressToken(value: unknown): value is string {
  return typeof value === 'string' && ORDER_PROGRESS_TOKEN_PATTERN.test(value)
}

export function isOrderTrackPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false
  const clean = pathname.split(/[?#]/, 1)[0]?.trim().toLowerCase() ?? ''
  if (!clean) return false
  const normalized = clean.startsWith('/') ? clean : `/${clean}`
  return normalized === '/track' || normalized.startsWith('/track/')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isStudioStage(value: unknown): value is StudioStage {
  return typeof value === 'string' && (studioStages as readonly string[]).includes(value)
}

function isFocusStage(value: unknown): value is OrderProgressFocusStage {
  return (
    typeof value === 'string' &&
    (orderProgressFocusStages as readonly string[]).includes(value)
  )
}

function isProgressMilestoneLabel(value: unknown): value is ProgressMilestoneLabel {
  return (
    typeof value === 'string' &&
    (progressMilestoneLabels as readonly string[]).includes(value)
  )
}

function isOrderProgressStatus(value: unknown): value is OrderProgressStatus {
  return (
    typeof value === 'string' &&
    (ORDER_PROGRESS_STATUSES as readonly string[]).includes(value)
  )
}

function isTrackGalleryKind(value: unknown): value is OrderTrackGalleryKind {
  return (
    typeof value === 'string' &&
    (ORDER_TRACK_GALLERY_KINDS as readonly string[]).includes(value)
  )
}

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value)
}

function sanitizeTrackImageUrl(raw: unknown): string | null {
  const safe = toSafeImageUrl(raw)
  if (!safe || !safe.startsWith(ORDER_TRACK_CDN_PREFIX)) return null
  if (/@|%40|%25/i.test(safe)) return null
  return safe
}

function sanitizeTrackVideoUrl(raw: unknown): string | null {
  const safe = toSafeVideoUrl(raw)
  if (!safe || !safe.startsWith(ORDER_TRACK_CDN_PREFIX)) return null
  if (/@|%40|%25/i.test(safe)) return null
  return safe
}

function sanitizeStageDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) return null
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      trimmed
    )
  ) {
    return null
  }
  const timestamp = Date.parse(trimmed)
  if (!Number.isFinite(timestamp)) return null
  return trimmed
}

export function sanitizeTrackPaymentUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!SAFE_PAYMENT_PATH_PATTERN.test(trimmed)) return null
  if (trimmed.includes('..') || trimmed.includes('//')) return null
  return trimmed
}

function sanitizeMediaGroups(raw: unknown): OrderProgressTrackOrder['galleries'] {
  const galleriesByKind = new Map<OrderTrackGalleryKind, StudioMedia[]>()
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isPlainRecord(entry) || !isTrackGalleryKind(entry.kind) || !Array.isArray(entry.media)) {
        continue
      }
      const existing = galleriesByKind.get(entry.kind) ?? []
      const seen = new Set(existing.map((item) => item.url))
      for (const mediaItem of entry.media) {
        if (existing.length >= 24) break
        if (!isPlainRecord(mediaItem)) continue
        const type = mediaItem.type
        const safeUrl =
          type === 'video'
            ? sanitizeTrackVideoUrl(mediaItem.url)
            : type === 'image'
              ? sanitizeTrackImageUrl(mediaItem.url)
              : null
        if (!safeUrl || seen.has(safeUrl)) continue
        seen.add(safeUrl)
        existing.push({ type: type === 'video' ? 'video' : 'image', url: safeUrl })
      }
      if (existing.length > 0) {
        galleriesByKind.set(entry.kind, existing)
      }
    }
  }

  const groups: OrderProgressTrackOrder['galleries'] = []
  for (const kind of ORDER_TRACK_GALLERY_KINDS) {
    const media = galleriesByKind.get(kind)
    if (media && media.length > 0) {
      groups.push({ kind, media })
    }
  }
  return groups
}

function sanitizeTimeline(
  raw: unknown
): { stage: StudioStage; updated_at: string | null }[] {
  const byStage = new Map<StudioStage, string | null>()
  if (Array.isArray(raw)) {
    for (const step of raw) {
      if (!isPlainRecord(step) || !isStudioStage(step.stage)) continue
      byStage.set(step.stage, sanitizeStageDate(step.updated_at))
    }
  }
  return studioStages.map((stage) => ({
    stage,
    updated_at: byStage.get(stage) ?? null,
  }))
}

export function getTrackItemAmountCents(
  item: Pick<OrderProgressTrackItem, 'amount_cents' | 'next_amount_cents'>
): number {
  return item.amount_cents ?? item.next_amount_cents
}

/**
 * Returns true only when every item in the progress link has a $0 amount
 * (pure progress notification mode). Note that `remaining_amount_cents === 0`
 * alone does NOT mean pure notification, since a paid positive-amount link
 * also has zero remaining balance.
 */
export function isPureNotificationTrack(
  items: readonly Pick<OrderProgressTrackItem, 'amount_cents' | 'next_amount_cents'>[]
): boolean {
  return items.length > 0 && items.every((item) => getTrackItemAmountCents(item) === 0)
}

function shipmentField(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 256 || /[\x00-\x1f\x7f]/.test(raw)) return null
  return raw.trim() || null
}

function sanitizeTrackItem(raw: unknown): OrderProgressTrackItem | null {
  if (!isPlainRecord(raw)) return null
  if (!isSafeId(raw.item_id)) return null
  if (!isOrderProgressStatus(raw.status)) return null

  const hasAmountCents = raw.amount_cents !== undefined
  const hasNextAmountCents = raw.next_amount_cents !== undefined
  if (!hasAmountCents && !hasNextAmountCents) return null

  const rawAmount = hasAmountCents ? raw.amount_cents : raw.next_amount_cents
  if (
    typeof rawAmount !== 'number' ||
    !Number.isSafeInteger(rawAmount) ||
    rawAmount < 0 ||
    rawAmount > ORDER_TRACK_MAX_AMOUNT_CENTS
  ) {
    return null
  }
  if (hasAmountCents && hasNextAmountCents && raw.amount_cents !== raw.next_amount_cents) {
    return null
  }

  const standard = raw.fulfillment_mode === 'standard'
  const orderNo =
    typeof raw.order_no === 'string' && isProgressOrderNumber(raw.order_no.trim(), standard ? 'standard' : 'bespoke')
      ? raw.order_no.trim()
      : ''

  const productTitle =
    typeof raw.product_title === 'string' &&
    raw.product_title.trim().length > 0 &&
    raw.product_title.trim().length <= 120
      ? raw.product_title.trim()
      : standard ? 'Jewelry Order' : 'Custom Jewelry'

  const thumbnailUrl = sanitizeTrackImageUrl(raw.thumbnail_url)
  const currentStage = isStudioStage(raw.current_stage) ? raw.current_stage : null
  const focusStage = isFocusStage(raw.focus_stage) ? raw.focus_stage : null
  const milestoneLabel = isProgressMilestoneLabel(raw.milestone_label)
    ? raw.milestone_label
    : null
  const confirmedAt = sanitizeStageDate(raw.confirmed_at)
  const paidAt = sanitizeStageDate(raw.paid_at)
  const paymentUrl =
    raw.status === 'confirmed_unpaid' ? sanitizeTrackPaymentUrl(raw.payment_url) : null

  return {
    ...(standard && {
      fulfillment_mode: 'standard' as const,
      order_status: raw.order_status === 'shipping' || raw.order_status === 'delivered' || raw.order_status === 'ready'
        ? raw.order_status : 'processing' as const,
      shipping_carrier: shipmentField(raw.shipping_carrier),
      tracking_number: shipmentField(raw.tracking_number),
    }),
    item_id: raw.item_id,
    order_no: orderNo,
    product_title: productTitle,
    thumbnail_url: thumbnailUrl,
    current_stage: !standard || currentStage === 'shipping' || currentStage === 'delivered' ? currentStage : null,
    focus_stage: standard ? 'finished' : focusStage,
    milestone_label: standard ? null : milestoneLabel,
    amount_cents: rawAmount,
    next_amount_cents: rawAmount,
    status: raw.status,
    confirmed_at: confirmedAt,
    paid_at: paidAt,
    payment_url: paymentUrl,
    timeline: standard ? [] : sanitizeTimeline(raw.timeline),
    media_groups: sanitizeMediaGroups(raw.media_groups).filter(group => !standard || group.kind === 'finished'),
  }
}

export function computeTrackSummary(
  items: readonly Pick<OrderProgressTrackItem, 'status' | 'amount_cents' | 'next_amount_cents'>[]
): OrderProgressSummary {
  let pendingCount = 0
  let confirmedUnpaidCount = 0
  let confirmedNoPaymentCount = 0
  let paidCount = 0
  let totalAmountCents = 0
  let remainingAmountCents = 0

  for (const item of items) {
    const amountCents = getTrackItemAmountCents(item)
    totalAmountCents += amountCents
    if (item.status === 'pending') {
      pendingCount += 1
      remainingAmountCents += amountCents
    } else if (item.status === 'confirmed_unpaid') {
      confirmedUnpaidCount += 1
      remainingAmountCents += amountCents
    } else if (item.status === 'confirmed_no_payment') {
      confirmedNoPaymentCount += 1
    } else if (item.status === 'paid') {
      paidCount += 1
    }
  }

  return {
    total_items: items.length,
    pending_count: pendingCount,
    confirmed_unpaid_count: confirmedUnpaidCount,
    confirmed_no_payment_count: confirmedNoPaymentCount,
    paid_count: paidCount,
    total_amount_cents: totalAmountCents,
    remaining_amount_cents: remainingAmountCents,
  }
}

/**
 * Strictly validates and whitelists the JSON body from `POST /store/track/resolve`.
 * Drops all non-whitelisted fields so zero PII can ever cross into rendered UI props.
 */
export function sanitizeTrackResponse(raw: unknown): OrderProgressTrackResponse | null {
  if (!isPlainRecord(raw) || typeof raw.status !== 'string') return null
  if (raw.status === 'not_found') return { status: 'not_found' }
  if (raw.status === 'expired') return { status: 'expired' }
  if (raw.status === 'active') {
    if (!isSafeId(raw.link_id)) return null
    const expiresAt = sanitizeStageDate(raw.expires_at)
    if (!expiresAt) return null
    const currencyCode =
      typeof raw.currency_code === 'string' && /^[a-z]{3}$/i.test(raw.currency_code.trim())
        ? raw.currency_code.trim().toLowerCase()
        : 'usd'

    if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > ORDER_TRACK_MAX_ITEMS) {
      return null
    }

    const items: OrderProgressTrackItem[] = []
    const seenIds = new Set<string>()
    for (const rawItem of raw.items) {
      const sanitized = sanitizeTrackItem(rawItem)
      if (!sanitized || seenIds.has(sanitized.item_id)) {
        return null
      }
      seenIds.add(sanitized.item_id)
      items.push(sanitized)
    }

    return {
      status: 'active',
      link_id: raw.link_id,
      currency_code: currencyCode,
      expires_at: expiresAt,
      summary: computeTrackSummary(items),
      items,
    }
  }
  return null
}

export function sanitizeConfirmRequest(raw: unknown): OrderProgressConfirmRequest | null {
  if (!isPlainRecord(raw)) return null
  const allowedKeys = new Set(['token', 'mode', 'item_ids'])
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) return null
  }
  if (!isValidOrderProgressToken(raw.token)) return null
  if (raw.mode !== 'single' && raw.mode !== 'all') return null

  if (raw.mode === 'single') {
    if (!Array.isArray(raw.item_ids) || raw.item_ids.length !== 1 || !isSafeId(raw.item_ids[0])) {
      return null
    }
    return {
      token: raw.token,
      mode: 'single',
      item_ids: [raw.item_ids[0]],
    }
  }

  if (raw.item_ids !== undefined) {
    if (
      !Array.isArray(raw.item_ids) ||
      raw.item_ids.length > ORDER_TRACK_MAX_ITEMS ||
      !raw.item_ids.every(isSafeId)
    ) {
      return null
    }
    return {
      token: raw.token,
      mode: 'all',
      item_ids: [...raw.item_ids],
    }
  }

  return {
    token: raw.token,
    mode: 'all',
  }
}

export function sanitizeConfirmResponse(raw: unknown): OrderProgressConfirmResponse | null {
  if (!isPlainRecord(raw)) return null
  const status = raw.status
  if (
    status !== 'confirmed_no_payment' &&
    status !== 'confirmed_unpaid' &&
    status !== 'paid'
  ) {
    return null
  }
  if (
    !Array.isArray(raw.item_ids) ||
    raw.item_ids.length > ORDER_TRACK_MAX_ITEMS ||
    !raw.item_ids.every(isSafeId)
  ) {
    return null
  }
  if (
    typeof raw.total_amount_cents !== 'number' ||
    !Number.isSafeInteger(raw.total_amount_cents) ||
    raw.total_amount_cents < 0 ||
    raw.total_amount_cents > ORDER_TRACK_MAX_AMOUNT_CENTS * ORDER_TRACK_MAX_ITEMS
  ) {
    return null
  }
  let paymentUrl: string | null = null
  if (raw.payment_url !== null && raw.payment_url !== undefined) {
    const safeUrl = sanitizeTrackPaymentUrl(raw.payment_url)
    if (!safeUrl) return null
    paymentUrl = safeUrl
  }
  if (status === 'confirmed_unpaid' && !paymentUrl) {
    return null
  }

  return {
    status,
    item_ids: [...raw.item_ids],
    total_amount_cents: raw.total_amount_cents,
    payment_url: paymentUrl,
  }
}

export interface OrderedTrackGallery {
  kind: OrderTrackGalleryKind
  label: string
  media: StudioMedia[]
  isLatestUpdate: boolean
}

/**
 * Orders non-empty stage galleries with the backend's `focus_stage` promoted
 * to the top and flagged `isLatestUpdate: true` whenever that stage has media.
 */
export function orderGalleriesWithFocus(
  galleries: OrderProgressTrackOrder['galleries'],
  focusStage: OrderProgressFocusStage | 'polish' | null
): OrderedTrackGallery[] {
  const nonEmpty = galleries
    .filter((group) => group.media.length > 0)
    .map((group) => ({
      kind: group.kind,
      label: ORDER_TRACK_GALLERY_LABELS[group.kind],
      media: group.media,
      isLatestUpdate: focusStage !== null && group.kind === focusStage,
    }))

  const focused = nonEmpty.filter((group) => group.isLatestUpdate)
  const rest = nonEmpty.filter((group) => !group.isLatestUpdate)
  return [...focused, ...rest]
}

/**
 * Returns `thumbnail_url` / `preview_url` only when it is present and does not
 * duplicate an image already shown in the stage galleries.
 */
export function selectDistinctHeaderPreview(
  order:
    | Pick<OrderProgressTrackOrder, 'preview_url' | 'galleries'>
    | Pick<OrderProgressTrackItem, 'thumbnail_url' | 'media_groups'>
): string | null {
  const previewUrl = 'preview_url' in order ? order.preview_url : order.thumbnail_url
  const galleries = 'galleries' in order ? order.galleries : order.media_groups
  if (!previewUrl) return null
  const galleryUrls = new Set<string>()
  for (const group of galleries) {
    for (const item of group.media) {
      galleryUrls.add(item.url)
    }
  }
  return galleryUrls.has(previewUrl) ? null : previewUrl
}

/**
 * Pure-integer USD currency formatter (`$300.00` or `$0`) without float drift.
 */
export function formatTrackUsd(
  cents: number,
  options: { compactZero?: boolean } = {}
): string {
  const safe = Number.isSafeInteger(cents) && cents >= 0 ? cents : 0
  if (safe === 0 && options.compactZero) return '$0'
  const whole = Math.floor(safe / 100)
  const frac = String(safe % 100).padStart(2, '0')
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `$${grouped}.${frac}`
}

/**
 * Deterministic UTC date formatter shared by SSR and client hydration so
 * rendered milestone dates never cause timezone hydration mismatches.
 */
export function formatTrackMilestoneDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return ''
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(timestamp))
}

export type ActiveOrderProgressTrackData = Extract<
  OrderProgressTrackResponse,
  { status: 'active' }
>

export type ResolveOrderProgressTrackResult =
  | { kind: 'active'; data: ActiveOrderProgressTrackData }
  | { kind: 'expired'; reason: 'invalid_format' | 'expired' | 'not_found' }
  | { kind: 'unavailable' }

export interface ResolveOrderProgressTrackOptions {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
}

function readTrackBackendConfig(env: Record<string, string | undefined>): {
  backendUrl: string
  publishableKey: string
} {
  const backendUrl = (
    env.MEDUSA_BACKEND_URL ||
    env.NEXT_PUBLIC_MEDUSA_BACKEND_URL ||
    'http://localhost:9000'
  )
    .trim()
    .replace(/\/+$/, '')

  const publishableKey = (
    env.MEDUSA_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ||
    ''
  ).trim()

  return { backendUrl, publishableKey }
}

/**
 * Server-side anonymous lookup against `POST /store/track/resolve`.
 * - Pre-validates token format before touching the network.
 * - Never logs the token, never reads or mutates cookies, never forwards auth.
 */
export async function resolveOrderProgressTrack(
  token: string,
  options: ResolveOrderProgressTrackOptions = {}
): Promise<ResolveOrderProgressTrackResult> {
  if (!isValidOrderProgressToken(token)) {
    return { kind: 'expired', reason: 'invalid_format' }
  }

  const { backendUrl, publishableKey } = readTrackBackendConfig(
    options.env ?? process.env
  )

  if (!backendUrl || !publishableKey) {
    return { kind: 'unavailable' }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? ORDER_TRACK_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(`${backendUrl}/store/track/resolve`, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-publishable-api-key': publishableKey,
      },
      body: JSON.stringify({ token }),
    })

    if (response.status === 400 || response.status === 404) {
      await response.body?.cancel().catch(() => {})
      return { kind: 'expired', reason: 'not_found' }
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return { kind: 'unavailable' }
    }

    const raw = await readBoundedJson<unknown>(response, ORDER_TRACK_MAX_RESPONSE_BYTES)
    const parsed = sanitizeTrackResponse(raw)
    if (!parsed) {
      return { kind: 'unavailable' }
    }
    if (parsed.status === 'active') {
      return { kind: 'active', data: parsed }
    }
    return { kind: 'expired', reason: parsed.status }
  } catch {
    return { kind: 'unavailable' }
  } finally {
    clearTimeout(timer)
  }
}

export type ConfirmOrderProgressTrackResult =
  | { status: 200; body: OrderProgressConfirmResponse }
  | {
      status: 400 | 403 | 404 | 409 | 410 | 429 | 502 | 503
      body: { code: string }
      retryAfter?: string
    }

/**
 * Server-side anonymous confirmation proxy against `POST /store/track/confirm`.
 * Never reads or writes cookies, never forwards auth, strictly sanitizes payloads.
 */
export async function confirmOrderProgressTrack(
  payload: OrderProgressConfirmRequest,
  options: ResolveOrderProgressTrackOptions = {}
): Promise<ConfirmOrderProgressTrackResult> {
  const { backendUrl, publishableKey } = readTrackBackendConfig(
    options.env ?? process.env
  )
  if (!backendUrl || !publishableKey) {
    return { status: 503, body: { code: 'PROGRESS_UNAVAILABLE' } }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? ORDER_TRACK_CONFIRM_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(`${backendUrl}/store/track/confirm`, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-publishable-api-key': publishableKey,
      },
      body: JSON.stringify(payload),
    })

    if (response.status === 200) {
      const raw = await readBoundedJson<unknown>(
        response,
        ORDER_TRACK_CONFIRM_MAX_RESPONSE_BYTES
      )
      const sanitized = sanitizeConfirmResponse(raw)
      if (!sanitized) {
        return { status: 502, body: { code: 'PROGRESS_UNAVAILABLE' } }
      }
      return { status: 200, body: sanitized }
    }

    const rawError = await readBoundedJson<unknown>(response, 8 * 1024).catch(() => null)
    const upstreamCode =
      isPlainRecord(rawError) &&
      typeof rawError.code === 'string' &&
      SAFE_ERROR_CODE_PATTERN.test(rawError.code.trim())
        ? rawError.code.trim()
        : null

    if (response.status === 403) {
      return {
        status: 403,
        body: { code: upstreamCode || 'FORBIDDEN' },
      }
    }
    if (response.status === 409) {
      return {
        status: 409,
        body: { code: upstreamCode || 'PAYMENT_PENDING' },
      }
    }
    if (response.status === 410) {
      return {
        status: 410,
        body: { code: upstreamCode || 'EXPIRED' },
      }
    }
    if (response.status === 404) {
      return {
        status: 404,
        body: { code: upstreamCode || 'NOT_FOUND' },
      }
    }
    if (response.status === 400) {
      return {
        status: 400,
        body: { code: upstreamCode || 'INVALID_REQUEST' },
      }
    }
    if (response.status === 429) {
      const rawRetry = response.headers.get('retry-after')?.trim()
      const retryAfter = rawRetry && /^\d{1,5}$/.test(rawRetry) ? rawRetry : undefined
      return {
        status: 429,
        body: { code: upstreamCode || 'RATE_LIMITED' },
        ...(retryAfter ? { retryAfter } : {}),
      }
    }

    return { status: 503, body: { code: upstreamCode || 'PROGRESS_UNAVAILABLE' } }
  } catch {
    return { status: 503, body: { code: 'PROGRESS_UNAVAILABLE' } }
  } finally {
    clearTimeout(timer)
  }
}
