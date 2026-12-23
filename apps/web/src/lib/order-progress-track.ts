import type { Metadata } from 'next'
import {
  orderProgressFocusStages,
  studioOrderNumber,
  studioStages,
  type OrderProgressFocusStage,
  type OrderProgressTrackOrder,
  type OrderProgressTrackPayload,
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

export const ORDER_PROGRESS_TOKEN_PATTERN = /^pt_[A-Za-z0-9_-]{43}$/
export const ORDER_TRACK_SIGN_IN_HREF = '/account/login?next=/account/products' as const
export const ORDER_TRACK_TITLE = 'Custom Order Progress | 365D4U'
export const ORDER_TRACK_DESCRIPTION =
  'View your bespoke 365D4U jewelry crafting milestones and studio previews.'

const ORDER_TRACK_CDN_PREFIX = 'https://img.3654u.top/'
const ORDER_TRACK_TIMEOUT_MS = 8_000
const ORDER_TRACK_MAX_RESPONSE_BYTES = 256 * 1024

export type OrderTrackGalleryKind = 'sketch' | 'cad' | 'wax' | 'casting'

export const ORDER_TRACK_GALLERY_KINDS: readonly OrderTrackGalleryKind[] = [
  'sketch',
  'cad',
  'wax',
  'casting',
] as const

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

function isTrackGalleryKind(value: unknown): value is OrderTrackGalleryKind {
  return (
    typeof value === 'string' &&
    (ORDER_TRACK_GALLERY_KINDS as readonly string[]).includes(value)
  )
}

function sanitizeTrackImageUrl(raw: unknown): string | null {
  const safe = toSafeImageUrl(raw)
  if (!safe || !safe.startsWith(ORDER_TRACK_CDN_PREFIX)) return null
  return safe
}

function sanitizeTrackVideoUrl(raw: unknown): string | null {
  const safe = toSafeVideoUrl(raw)
  if (!safe || !safe.startsWith(ORDER_TRACK_CDN_PREFIX)) return null
  return safe
}

function sanitizeStageDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) return null
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(trimmed)) {
    return null
  }
  const timestamp = Date.parse(trimmed)
  if (!Number.isFinite(timestamp)) return null
  return trimmed
}

function sanitizeTrackOrder(raw: unknown): OrderProgressTrackOrder | null {
  if (!isPlainRecord(raw)) return null

  const orderNo =
    typeof raw.order_no === 'string' && studioOrderNumber.test(raw.order_no.trim())
      ? raw.order_no.trim()
      : ''

  const title =
    typeof raw.title === 'string' && raw.title.trim().length > 0 && raw.title.trim().length <= 120
      ? raw.title.trim()
      : 'Custom jewelry'

  const status =
    typeof raw.status === 'string' && raw.status.trim().length <= 80
      ? raw.status.trim()
      : ''

  const currentStage = isStudioStage(raw.current_stage) ? raw.current_stage : null

  const stageUpdates: Partial<Record<StudioStage, string>> = {}
  if (isPlainRecord(raw.stage_updates)) {
    for (const stage of studioStages) {
      const cleanDate = sanitizeStageDate(raw.stage_updates[stage])
      if (cleanDate) {
        stageUpdates[stage] = cleanDate
      }
    }
  }

  const previewUrl = sanitizeTrackImageUrl(raw.preview_url)

  const galleriesByKind = new Map<OrderTrackGalleryKind, StudioMedia[]>()
  if (Array.isArray(raw.galleries)) {
    for (const entry of raw.galleries) {
      if (!isPlainRecord(entry) || !isTrackGalleryKind(entry.kind) || !Array.isArray(entry.media)) {
        continue
      }
      const existing = galleriesByKind.get(entry.kind) ?? []
      const seen = new Set(existing.map((item) => item.url))
      for (const mediaItem of entry.media) {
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

  const galleries: OrderProgressTrackOrder['galleries'] = []
  for (const kind of ORDER_TRACK_GALLERY_KINDS) {
    const media = galleriesByKind.get(kind)
    if (media && media.length > 0) {
      galleries.push({ kind, media })
    }
  }

  return {
    order_no: orderNo,
    title,
    status,
    current_stage: currentStage,
    stage_updates: stageUpdates,
    preview_url: previewUrl,
    galleries,
  }
}

/**
 * Strictly validates and whitelists the JSON body from `POST /store/track/resolve`.
 * Drops all non-whitelisted fields so zero PII can ever cross into rendered UI props.
 */
// Temporary compatibility projection for the single-piece view.
type OrderProgressTrackResponse =
  | {status:'not_found'} | {status:'expired'}
  | {status:'active'; order:OrderProgressTrackOrder; focus_stage:OrderProgressFocusStage|null; expires_at:OrderProgressTrackPayload['expires_at']}

export function sanitizeTrackResponse(raw: unknown): OrderProgressTrackResponse | null {
  if (!isPlainRecord(raw) || typeof raw.status !== 'string') return null
  if (raw.status === 'not_found') return { status: 'not_found' }
  if (raw.status === 'expired') return { status: 'expired' }
  if (raw.status === 'active') {
    const expiresAt = sanitizeStageDate(raw.expires_at)
    const first = Array.isArray(raw.items) && isPlainRecord(raw.items[0]) ? raw.items[0] : null
    const order = sanitizeTrackOrder(first ? {
      order_no:first.order_no,title:first.product_title,preview_url:first.thumbnail_url,current_stage:first.current_stage,
      galleries:first.media_groups,stage_updates:Object.fromEntries((Array.isArray(first.timeline)?first.timeline:[])
        .filter(isPlainRecord).filter(step=>isStudioStage(step.stage)).map(step=>[step.stage,step.updated_at])),
    } : raw.order)
    if (!expiresAt || !order) return null
    const focus = first ? first.focus_stage : raw.focus_stage
    const focusStage = isFocusStage(focus) ? focus : null
    return {
      status: 'active',
      focus_stage: focusStage,
      expires_at: expiresAt,
      order,
    }
  }
  return null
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
 * Returns `preview_url` only when it is present and does not duplicate an
 * image already shown in the stage galleries.
 */
export function selectDistinctHeaderPreview(
  order: Pick<OrderProgressTrackOrder, 'preview_url' | 'galleries'>
): string | null {
  if (!order.preview_url) return null
  const galleryUrls = new Set<string>()
  for (const group of order.galleries) {
    for (const item of group.media) {
      galleryUrls.add(item.url)
    }
  }
  return galleryUrls.has(order.preview_url) ? null : order.preview_url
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

  const env = options.env ?? process.env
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
