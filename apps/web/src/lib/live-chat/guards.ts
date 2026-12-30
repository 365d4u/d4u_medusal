import {
  liveChatChannel,
  liveChatImageMime,
  liveChatKey,
  liveChatMaxBytes,
  liveChatMaxEditChars,
  liveChatMaxVideoBytes,
  liveChatVideoMime,
} from '@d4u/contracts/live-chat'
import { isLiveChatFeatureEnabled } from './feature-flag'
import type {
  AggregatedReactionPill,
  ChatReaction,
  ChatReactionRequest,
  ChatReactionResponse,
  ChatReplyTo,
  ChatStreamEvent,
  ClientChatMessage,
  LiveChatChannel,
  LiveChatEditRecallConfig,
  LiveChatMimeType,
  LiveChatPendingUpload,
  LiveChatProductContext,
  OmniChatMessage,
} from './types'

const PAYMENT_AND_ISOLATED_PREFIXES = [
  '/checkout',
  '/pay',
  '/payit',
  '/account/checkout-resume',
  '/account/preview-orders',
  '/preview',
] as const

const LIVE_CHAT_AUTH_HINT_KEY = 'd4u_live_chat_auth_hint_v1'
const LIVE_CHAT_ELIGIBILITY_HINT_KEY = 'd4u_live_chat_eligible_hint_v1'
const LIVE_CHAT_PRODUCT_CACHE_KEY = 'd4u_live_chat_product_ctx_v1'
const MAX_CACHED_PRODUCTS = 24

const TECHNICAL_JARGON_PATTERN =
  /\b(?:R2|SSE|Webhook|Redis|CRM|Token|BFF|Outbox|Sync)\b/i

export function normalizeLiveChatPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const collapsed = (
    withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  ).replace(/\/{2,}/g, '/')
  if (collapsed === '/') return '/'
  return collapsed.replace(/\/+$/, '') || '/'
}

function matchesPrefix(normalized: string, prefix: string): boolean {
  return normalized === prefix || normalized.startsWith(`${prefix}/`)
}

/**
 * Strictly detects checkout, invoice payment, self-serve deposit payment,
 * and preview/isolated routes where Live Chat must NEVER render mobile fixed
 * bottom widgets or auto-open desktop drawers over payment actions:
 * - `/checkout` and `/checkout/*`
 * - `/pay/[token]`, `/pay/deposit/[handle]`, and `/pay/*`
 * - `/payit/[id]/[token]` and `/payit/*`
 * - `/account/checkout-resume`, `/account/preview-orders*`, `/preview*`
 */
export function isLiveChatPaymentRoute(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  const candidates = [
    normalizeLiveChatPathname(pathname),
    normalizeLiveChatPathname(browserPathname),
  ].filter(Boolean)

  if (candidates.length === 0) return false
  return candidates.some((path) =>
    PAYMENT_AND_ISOLATED_PREFIXES.some((prefix) => matchesPrefix(path, prefix))
  )
}

export function isAccountProtectedLiveChatPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeLiveChatPathname(pathname)
  if (!normalized) return false
  if (
    matchesPrefix(normalized, '/account/messages/notice') ||
    matchesPrefix(normalized, '/account/login') ||
    matchesPrefix(normalized, '/account/reset-password') ||
    matchesPrefix(normalized, '/account/checkout-resume') ||
    matchesPrefix(normalized, '/account/preview-orders')
  ) {
    return false
  }
  return matchesPrefix(normalized, '/account')
}

export function isLiveChatFullScreenMessagesRoute(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  const candidates = [
    normalizeLiveChatPathname(pathname),
    normalizeLiveChatPathname(browserPathname),
  ].filter(Boolean)
  return candidates.some(
    (path) =>
      matchesPrefix(path, '/account/messages') ||
      matchesPrefix(path, '/account/chat-history')
  )
}

/**
 * Determines whether the desktop bottom-right Live Chat floating launcher
 * should render on private `/account/*` pages (`/account`, `/account/orders`,
 * `/account/orders/[id]`, `/account/addresses`, `/account/wishlist`, `/account/profile`, etc.).
 *
 * Strictly returns `false` when:
 * - `NEXT_PUBLIC_LIVE_CHAT_ENABLED !== 'true'`
 * - On payment/checkout/preview/isolated routes (`/checkout`, `/pay/*`, `/payit/*`,
 *   `/account/checkout-resume`, `/account/preview-orders`, `/preview/*`)
 * - On full-screen chat routes (`/account/messages`, `/account/chat-history`) to prevent
 *   duplicate launchers or stacked drawers
 * - On auth/login routes (`/account/login`, `/account/reset-password`)
 * - On non-account routes (handled by storefront FloatingContactWidget layout rules)
 */
export function shouldShowDesktopAccountLiveChatLauncher(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined,
  options?: { featureEnabled?: boolean }
): boolean {
  const enabled =
    options?.featureEnabled !== undefined
      ? options.featureEnabled
      : isLiveChatFeatureEnabled()
  if (!enabled) return false
  if (isLiveChatPaymentRoute(pathname, browserPathname)) return false
  if (isLiveChatFullScreenMessagesRoute(pathname, browserPathname)) return false

  const routerNorm = normalizeLiveChatPathname(pathname)
  const browserNorm = normalizeLiveChatPathname(browserPathname)
  const candidates = [routerNorm, browserNorm].filter(
    (p) => Boolean(p) && p !== '/_not-found'
  )
  if (candidates.length === 0) return false
  if (
    candidates.some(
      (p) =>
        matchesPrefix(p, '/account/login') ||
        matchesPrefix(p, '/account/reset-password')
    )
  ) {
    return false
  }
  return candidates.every((p) => isAccountProtectedLiveChatPath(p))
}

export function isTrackOrIsolatedNoAuthProbePath(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  if (isLiveChatPaymentRoute(pathname, browserPathname)) return true
  const candidates = [
    normalizeLiveChatPathname(pathname),
    normalizeLiveChatPathname(browserPathname),
  ].filter(Boolean)
  return candidates.some(
    (path) =>
      matchesPrefix(path, '/track') ||
      matchesPrefix(path, '/tracking') ||
      matchesPrefix(path, '/account/messages/notice') ||
      matchesPrefix(path, '/account/login')
  )
}

export interface LiveChatAutoProbeDecision {
  action: 'skip' | 'mark_guest' | 'mark_order_required' | 'probe'
  probeKey: string | null
}

/**
 * Pure single-probe gate for `LiveChatProvider`:
 * - Guarantees zero probes on isolated/payment routes and for guests with no auth hint.
 * - Guarantees zero probes when authenticated customer is known to have `live_chat_eligible === false`.
 * - Guarantees at most ONE auto-probe per `(sessionVersion, normalizedPathname)` even when
 *   `/account/api/chat-session` returns `401` (`guest`) or `403` (`forbidden` / `order_required`).
 * - Never re-probes when the current session is already `enabled`, `disabled`, `order_required`, `forbidden`, or `unavailable`.
 */
export function evaluateLiveChatAutoProbe(input: {
  pathname: string | null | undefined
  browserPathname?: string | null | undefined
  sessionVersion: number
  hasAuthHint: boolean
  eligibilityHint?: boolean | null
  availability: import('./types').LiveChatAvailability
  lastProbedKey: string | null
}): LiveChatAutoProbeDecision {
  if (isTrackOrIsolatedNoAuthProbePath(input.pathname, input.browserPathname)) {
    return { action: 'skip', probeKey: null }
  }

  const normalizedPath = normalizeLiveChatPathname(input.pathname)
  const shouldProbe =
    isAccountProtectedLiveChatPath(normalizedPath) || input.hasAuthHint

  if (!shouldProbe) {
    return {
      action: input.availability === 'idle' ? 'mark_guest' : 'skip',
      probeKey: null,
    }
  }

  if (input.eligibilityHint === false) {
    return {
      action:
        input.availability === 'order_required' ? 'skip' : 'mark_order_required',
      probeKey: null,
    }
  }

  if (
    input.availability === 'enabled' ||
    input.availability === 'disabled' ||
    input.availability === 'order_required' ||
    input.availability === 'forbidden' ||
    input.availability === 'unavailable' ||
    input.availability === 'loading'
  ) {
    return { action: 'skip', probeKey: null }
  }

  const probeKey = `${input.sessionVersion}:${normalizedPath}`
  if (input.lastProbedKey === probeKey) {
    return { action: 'skip', probeKey }
  }

  return { action: 'probe', probeKey }
}

/**
 * Sanitizes external or relative URLs for safe rendering in links and images.
 * Strictly blocks `javascript:`, `data:`, `vbscript:`, protocol-relative `//`,
 * embedded credentials, backslashes, and control characters.
 */
export function sanitizeLiveChatUrl(
  rawUrl: string | null | undefined,
  options?: { allowBlob?: boolean; allowLoopbackHttp?: boolean }
): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) return null
  if (/[\u0000-\u001f\u007f\\]/u.test(trimmed)) return null

  if (options?.allowBlob && trimmed.startsWith('blob:')) {
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'blob:' ? trimmed : null
    } catch {
      return null
    }
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return null
    try {
      const parsed = new URL(trimmed, 'https://storefront.local')
      if (parsed.origin !== 'https://storefront.local') return null
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    } catch {
      return null
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.username || parsed.password) return null
  if (parsed.protocol === 'https:') {
    return parsed.toString()
  }
  if (
    options?.allowLoopbackHttp &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  ) {
    return parsed.toString()
  }

  return null
}

/**
 * Validates and cleans product/order context attached to a Live Chat inquiry.
 */
export function sanitizeProductContext(
  raw: LiveChatProductContext | null | undefined
): LiveChatProductContext | null {
  if (!raw || typeof raw !== 'object') return null

  const productId =
    typeof raw.productId === 'string' && liveChatKey.safeParse(raw.productId.trim()).success
      ? raw.productId.trim()
      : undefined
  const orderId =
    typeof raw.orderId === 'string' && liveChatKey.safeParse(raw.orderId.trim()).success
      ? raw.orderId.trim()
      : undefined
  const handle =
    typeof raw.handle === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(raw.handle.trim())
      ? raw.handle.trim()
      : undefined
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim().replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 160)
      : undefined
  const priceLabel =
    typeof raw.priceLabel === 'string' && raw.priceLabel.trim()
      ? raw.priceLabel.trim().replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 48)
      : undefined
  const imageUrl = sanitizeLiveChatUrl(raw.imageUrl) ?? undefined
  const href =
    sanitizeLiveChatUrl(raw.href) ??
    (handle ? `/product/${encodeURIComponent(handle)}` : undefined)

  if (!productId && !orderId && !title && !handle) return null

  return {
    ...(productId ? { productId } : {}),
    ...(orderId ? { orderId } : {}),
    ...(handle ? { handle } : {}),
    ...(title ? { title } : {}),
    ...(priceLabel ? { priceLabel } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(href ? { href } : {}),
  }
}

export function buildApiMessageContext(
  ctx: LiveChatProductContext | null | undefined
): { orderId?: string; productId?: string } | null {
  const safe = sanitizeProductContext(ctx)
  if (!safe) return null
  const out: { orderId?: string; productId?: string } = {}
  if (safe.productId) out.productId = safe.productId
  if (safe.orderId) out.orderId = safe.orderId
  return Object.keys(out).length > 0 ? out : null
}

export function buildMessagesUrlWithContext(
  ctx?: LiveChatProductContext | null
): string {
  const safe = sanitizeProductContext(ctx)
  if (!safe) return '/account/messages'
  const params = new URLSearchParams()
  if (safe.productId) params.set('productId', safe.productId)
  if (safe.orderId) params.set('orderId', safe.orderId)
  if (safe.handle) params.set('handle', safe.handle)
  if (safe.title) params.set('title', safe.title)
  if (safe.imageUrl) params.set('image', safe.imageUrl)
  if (safe.priceLabel) params.set('price', safe.priceLabel)
  const qs = params.toString()
  return qs ? `/account/messages?${qs}` : '/account/messages'
}

export function buildLoginRedirectForLiveChat(
  ctx?: LiveChatProductContext | null
): string {
  const safe = sanitizeProductContext(ctx)
  let nextPath = '/account/messages'
  if (safe) {
    const params = new URLSearchParams()
    if (safe.productId) params.set('productId', safe.productId)
    if (safe.handle) params.set('handle', safe.handle)
    if (safe.orderId) params.set('orderId', safe.orderId)
    const qs = params.toString()
    if (qs && `/account/messages?${qs}`.length <= 240) {
      nextPath = `/account/messages?${qs}`
    }
  }
  return `/account/login?next=${encodeURIComponent(nextPath)}`
}

export function parseProductContextFromSearchParams(
  params: { get: (key: string) => string | null } | URLSearchParams | null | undefined
): LiveChatProductContext | null {
  if (!params) return null
  return sanitizeProductContext({
    productId: params.get('productId') ?? undefined,
    orderId: params.get('orderId') ?? undefined,
    handle: params.get('handle') ?? undefined,
    title: params.get('title') ?? undefined,
    imageUrl: params.get('image') ?? undefined,
    priceLabel: params.get('price') ?? undefined,
  })
}

export function rememberProductContextMeta(ctx: LiveChatProductContext | null | undefined): void {
  const safe = sanitizeProductContext(ctx)
  if (!safe?.productId || typeof window === 'undefined') return
  try {
    const raw = window.sessionStorage.getItem(LIVE_CHAT_PRODUCT_CACHE_KEY)
    const map: Record<string, LiveChatProductContext> = raw ? JSON.parse(raw) : {}
    map[safe.productId] = safe
    const keys = Object.keys(map)
    if (keys.length > MAX_CACHED_PRODUCTS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_CACHED_PRODUCTS)) {
        delete map[oldKey]
      }
    }
    window.sessionStorage.setItem(LIVE_CHAT_PRODUCT_CACHE_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function lookupCachedProductContext(
  productId: string | null | undefined
): LiveChatProductContext | null {
  if (!productId || typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(LIVE_CHAT_PRODUCT_CACHE_KEY)
    if (!raw) return null
    const map = JSON.parse(raw) as Record<string, LiveChatProductContext>
    return sanitizeProductContext(map[productId])
  } catch {
    return null
  }
}

/**
 * Lightweight boolean auth hint so unauthenticated storefront visitors make
 * zero `/account/api/chat-session` or `/account/api/auth/session` calls on mount.
 * Contains zero PII and zero tokens.
 */
export function readLiveChatAuthHint(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null
  if (!target) return false
  try {
    return target.getItem(LIVE_CHAT_AUTH_HINT_KEY) === '1'
  } catch {
    return false
  }
}

export function setLiveChatAuthHint(
  authenticated: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null
  if (!target) return
  try {
    if (authenticated) {
      target.setItem(LIVE_CHAT_AUTH_HINT_KEY, '1')
    } else {
      target.removeItem(LIVE_CHAT_AUTH_HINT_KEY)
    }
  } catch {
    // Ignore storage quota/privacy-mode errors.
  }
}

/**
 * Backend-driven order-gate eligibility check (App-First):
 * Only treats an authenticated customer as ineligible for full Order Support Chat
 * when `live_chat_eligible` is explicitly `false`. Missing/undefined defaults to `true`.
 */
export function isCustomerLiveChatEligible(
  customer: { live_chat_eligible?: boolean } | null | undefined
): boolean {
  return customer?.live_chat_eligible !== false
}

export function readLiveChatEligibilityHint(
  storage?: Pick<Storage, 'getItem'> | null
): boolean | null {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null
  if (!target) return null
  try {
    const raw = target.getItem(LIVE_CHAT_ELIGIBILITY_HINT_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
    return null
  } catch {
    return null
  }
}

export function setLiveChatEligibilityHint(
  eligible: boolean | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null
  if (!target) return
  try {
    if (eligible === true) {
      target.setItem(LIVE_CHAT_ELIGIBILITY_HINT_KEY, '1')
    } else if (eligible === false) {
      target.setItem(LIVE_CHAT_ELIGIBILITY_HINT_KEY, '0')
    } else {
      target.removeItem(LIVE_CHAT_ELIGIBILITY_HINT_KEY)
    }
  } catch {
    // Ignore storage quota/privacy-mode errors.
  }
}

function parseSeqBigInt(seq: string): bigint {
  try {
    return BigInt(seq)
  } catch {
    return 0n
  }
}

export function compareChatMessages(a: ClientChatMessage, b: ClientChatMessage): number {
  const aIsLocalOnly = Boolean(a.localStatus) && a.sequenceId === '0'
  const bIsLocalOnly = Boolean(b.localStatus) && b.sequenceId === '0'
  if (aIsLocalOnly !== bIsLocalOnly) {
    return aIsLocalOnly ? 1 : -1
  }
  const timeA = Date.parse(a.occurredAt)
  const timeB = Date.parse(b.occurredAt)
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB
  }
  const seqA = parseSeqBigInt(a.sequenceId)
  const seqB = parseSeqBigInt(b.sequenceId)
  if (seqA !== seqB) {
    return seqA < seqB ? -1 : 1
  }
  return a.id.localeCompare(b.id)
}

export function computeMaxSequenceId(messages: readonly ClientChatMessage[]): string {
  let max = 0n
  for (const m of messages) {
    if (m.localStatus) continue
    const val = parseSeqBigInt(m.sequenceId)
    if (val > max) max = val
  }
  return max.toString()
}

export function computeEarliestSequenceId(
  messages: readonly ClientChatMessage[]
): string | null {
  for (const m of messages) {
    if (!m.localStatus && m.sequenceId !== '0') {
      return m.sequenceId
    }
  }
  return null
}

export function normalizeChatReactionEmoji(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/[\s\p{Cc}\p{Cs}]/u.test(trimmed) || Array.from(trimmed).length > 32) {
    return null
  }
  return trimmed === '\u2764' ? '\u2764\uFE0F' : trimmed
}

export function normalizeChatReactions(
  reactions: readonly ChatReaction[] | null | undefined
): ChatReaction[] {
  if (!Array.isArray(reactions) || reactions.length === 0) return []
  const out: ChatReaction[] = []
  for (const item of reactions) {
    if (!item) continue
    const emoji = normalizeChatReactionEmoji(item.emoji)
    if (!emoji) continue
    if (item.actorRole !== 'customer' && item.actorRole !== 'support') continue
    out.push({
      emoji,
      actorRole: item.actorRole,
      reactedAt: item.reactedAt,
    })
  }
  return out
}

export function canReactToMessage(
  message: ClientChatMessage | null | undefined
): boolean {
  if (!message) return false
  if (message.isDeleted) return false
  if (message.channel !== 'live_chat') return false
  if (message.localStatus) return false
  if (message.deliveryStatus === 'failed') return false
  if (message.sequenceId === '0') return false
  return liveChatKey.safeParse(message.id).success
}

export function getCustomerReactionEmoji(
  message: Pick<OmniChatMessage, 'reactions'> | null | undefined
): string | null {
  if (!message?.reactions?.length) return null
  const match = message.reactions.find((r) => r.actorRole === 'customer')
  return match ? normalizeChatReactionEmoji(match.emoji) : null
}

export function aggregateMessageReactions(
  reactions: readonly ChatReaction[] | null | undefined
): AggregatedReactionPill[] {
  const normalized = normalizeChatReactions(reactions)
  if (normalized.length === 0) return []

  const byEmoji = new Map<
    string,
    { reactedByCustomer: boolean; reactedBySupport: boolean }
  >()
  for (const item of normalized) {
    const entry = byEmoji.get(item.emoji) ?? {
      reactedByCustomer: false,
      reactedBySupport: false,
    }
    if (item.actorRole === 'customer') entry.reactedByCustomer = true
    if (item.actorRole === 'support') entry.reactedBySupport = true
    byEmoji.set(item.emoji, entry)
  }

  const pills: AggregatedReactionPill[] = []
  for (const [emoji, flags] of byEmoji.entries()) {
    const count = (flags.reactedByCustomer ? 1 : 0) + (flags.reactedBySupport ? 1 : 0)
    if (count > 0) {
      pills.push({
        emoji,
        count,
        reactedByCustomer: flags.reactedByCustomer,
        reactedBySupport: flags.reactedBySupport,
      })
    }
  }
  return pills
}

export interface ComputedReactionToggle {
  request: ChatReactionRequest
  previousReactions: ChatReaction[]
  nextReactions: ChatReaction[]
}

export function computeReactionToggle(
  message: ClientChatMessage | null | undefined,
  rawEmoji: string,
  nowIso: string = new Date().toISOString()
): ComputedReactionToggle | null {
  if (!message || !canReactToMessage(message)) return null
  const emoji = normalizeChatReactionEmoji(rawEmoji)
  if (!emoji) return null

  const previousReactions = normalizeChatReactions(message.reactions)
  const currentCustomer = previousReactions.find((r) => r.actorRole === 'customer')
  const action: ChatReactionRequest['action'] =
    currentCustomer && currentCustomer.emoji === emoji ? 'remove' : 'add'

  const supportReactions = previousReactions.filter((r) => r.actorRole === 'support')
  const nextReactions: ChatReaction[] =
    action === 'add'
      ? [...supportReactions, { emoji, actorRole: 'customer', reactedAt: nowIso }]
      : supportReactions

  return {
    request: { action, emoji },
    previousReactions,
    nextReactions,
  }
}

export function applyOptimisticMessageReactions(
  messages: readonly ClientChatMessage[],
  messageId: string,
  nextReactions: readonly ChatReaction[]
): ClientChatMessage[] {
  const normalized = normalizeChatReactions(nextReactions)
  return messages.map((msg) =>
    msg.id === messageId ? { ...msg, reactions: normalized } : msg
  )
}

export function rollbackOptimisticCustomerReaction(
  messages: readonly ClientChatMessage[],
  messageId: string,
  previousReactions: readonly ChatReaction[]
): ClientChatMessage[] {
  const previousNormalized = normalizeChatReactions(previousReactions)
  const previousSupport = previousNormalized.filter((r) => r.actorRole === 'support')
  const previousCustomer = previousNormalized.find((r) => r.actorRole === 'customer')

  return messages.map((msg) => {
    if (msg.id !== messageId) return msg
    const currentSupport = normalizeChatReactions(msg.reactions).filter(
      (r) => r.actorRole === 'support'
    )
    const supportUnchanged =
      currentSupport.length === previousSupport.length &&
      currentSupport.every(
        (item, idx) =>
          item.emoji === previousSupport[idx]?.emoji &&
          item.reactedAt === previousSupport[idx]?.reactedAt
      )
    if (supportUnchanged) {
      return { ...msg, reactions: previousNormalized }
    }
    return {
      ...msg,
      reactions: previousCustomer
        ? [...currentSupport, previousCustomer]
        : currentSupport,
    }
  })
}

export type OptimisticReactionToggleResult =
  | { ok: true; message: OmniChatMessage }
  | { ok: false; reason: 'ineligible' | 'stale' | 'error'; error?: unknown }

export async function runOptimisticReactionToggle(options: {
  getMessages: () => readonly ClientChatMessage[]
  setMessages: (updater: (prev: ClientChatMessage[]) => ClientChatMessage[]) => void
  messageId: string
  emoji: string
  sendReaction: (
    messageId: string,
    request: ChatReactionRequest
  ) => Promise<ChatReactionResponse>
  isLatestRequest?: () => boolean
  nowIso?: string
}): Promise<OptimisticReactionToggleResult> {
  const target = options.getMessages().find((m) => m.id === options.messageId)
  const computed = computeReactionToggle(target, options.emoji, options.nowIso)
  if (!computed) {
    return { ok: false, reason: 'ineligible' }
  }

  options.setMessages((prev) =>
    applyOptimisticMessageReactions(prev, options.messageId, computed.nextReactions)
  )

  try {
    const response = await options.sendReaction(options.messageId, computed.request)
    if (options.isLatestRequest && !options.isLatestRequest()) {
      return { ok: false, reason: 'stale' }
    }
    options.setMessages((prev) => mergeMessages(prev, [response.message]))
    return { ok: true, message: response.message }
  } catch (error) {
    if (options.isLatestRequest && !options.isLatestRequest()) {
      return { ok: false, reason: 'stale' }
    }
    options.setMessages((prev) =>
      rollbackOptimisticCustomerReaction(
        prev,
        options.messageId,
        computed.previousReactions
      )
    )
    return { ok: false, reason: 'error', error }
  }
}

/**
 * Finds video attachment `uploadId`s that transitioned from `pending` to a playable (`ready`)
 * state across an incoming server update (SSE `message.upserted`, reconnect refresh, etc.).
 * Works even when `uploadId`, `mimeType`, and `sizeBytes` stay identical after transcoding.
 */
export function findVideoTransitionsToReady(
  existing: readonly ClientChatMessage[],
  incoming: readonly OmniChatMessage[]
): string[] {
  const prevById = new Map<string, ClientChatMessage>()
  for (const msg of existing) {
    prevById.set(msg.id, msg)
  }

  const transitioned = new Set<string>()
  for (const next of incoming) {
    if (next.isDeleted) continue
    const prev = prevById.get(next.id)
    if (!prev || prev.isDeleted) continue
    for (const nextAtt of next.attachments) {
      if (nextAtt.type !== 'video') continue
      if (nextAtt.mediaState === 'pending' || nextAtt.mediaState === 'unavailable') continue
      const prevAtt = prev.attachments.find((a) => a.uploadId === nextAtt.uploadId)
      if (prevAtt?.mediaState === 'pending') {
        transitioned.add(nextAtt.uploadId)
      }
    }
  }
  return Array.from(transitioned)
}

/**
 * Idempotently merges server messages into existing timeline state:
 * - Deduplicates by `id`
 * - Strictly ignores late non-deleted echoes for messages already recalled (`isDeleted === true`)
 * - Monotonically preserves server-confirmed `ready` attachments against stale `pending` echoes
 * - Synchronizes `replyTo` preview text across messages quoting an edited or recalled message
 * - Normalizes message reactions (`❤` -> `❤️`)
 * - Preserves client-side product card / preview metadata when reconciling an optimistic message
 * - Sorts chronologically by `(occurredAt, sequenceId)`
 */
export function mergeMessages(
  existing: readonly ClientChatMessage[],
  incoming: readonly OmniChatMessage[],
  reconcileClientMessageId?: string
): ClientChatMessage[] {
  const byId = new Map<string, ClientChatMessage>()
  let optimisticCarry: ClientChatMessage | undefined

  for (const msg of existing) {
    if (reconcileClientMessageId && msg.clientMessageId === reconcileClientMessageId) {
      optimisticCarry = msg
      continue
    }
    byId.set(msg.id, msg)
  }

  const updatedSummaries = new Map<
    string,
    { deleted: boolean; text: string | null }
  >()

  for (const next of incoming) {
    const prev = byId.get(next.id)
    // Strictly ignore stale/late non-deleted echoes after a message has been recalled.
    if (prev?.isDeleted && !next.isDeleted) {
      continue
    }

    const carried =
      prev ??
      (optimisticCarry && next.direction === 'inbound' && next.channel === 'live_chat'
        ? optimisticCarry
        : undefined)

    if (next.isDeleted) {
      byId.set(next.id, {
        ...next,
        text: null,
        attachments: [],
        reactions: [],
        cards: [],
        context: null,
        replyTo: null,
        isEdited: false,
        editedAt: null,
        isDeleted: true,
        recalledAt: next.recalledAt ?? prev?.recalledAt ?? new Date().toISOString(),
        localStatus: undefined,
        localError: undefined,
        localPreviews: undefined,
        localProductCard: undefined,
      })
      updatedSummaries.set(next.id, { deleted: true, text: null })
      continue
    }

    // Never regress a server-confirmed `ready` attachment back to `pending` on a late snapshot.
    const mergedAttachments =
      prev && !prev.localStatus
        ? next.attachments.map((nextAtt) => {
            if (nextAtt.mediaState !== 'pending') return nextAtt
            const prevAtt = prev.attachments.find((a) => a.uploadId === nextAtt.uploadId)
            if (prevAtt && prevAtt.mediaState === 'ready') {
              return prevAtt
            }
            return nextAtt
          })
        : next.attachments

    const resolvedReplyTo =
      next.replyTo !== undefined ? next.replyTo : carried?.replyTo
    byId.set(next.id, {
      ...next,
      attachments: mergedAttachments,
      isEdited: Boolean(next.isEdited),
      editedAt: next.editedAt ?? null,
      isDeleted: false,
      recalledAt: null,
      reactions: normalizeChatReactions(next.reactions),
      ...(resolvedReplyTo !== undefined ? { replyTo: resolvedReplyTo } : {}),
      ...(carried?.clientMessageId ? { clientMessageId: carried.clientMessageId } : {}),
      ...(carried?.localProductCard ? { localProductCard: carried.localProductCard } : {}),
    })

    if (next.isEdited || (prev && prev.text !== next.text)) {
      const trimmed =
        typeof next.text === 'string' && next.text.trim()
          ? next.text.trim().slice(0, 240)
          : null
      updatedSummaries.set(next.id, { deleted: false, text: trimmed })
    }
  }

  let merged = Array.from(byId.values())
  if (updatedSummaries.size > 0) {
    merged = merged.map((msg) => {
      if (!msg.replyTo) return msg
      const summary = updatedSummaries.get(msg.replyTo.id)
      if (!summary) return msg
      if (summary.deleted) {
        return {
          ...msg,
          replyTo: {
            ...msg.replyTo,
            text: null,
            deleted: true,
            attachmentCount: 0,
          },
        }
      }
      return {
        ...msg,
        replyTo: {
          ...msg.replyTo,
          text: summary.text,
          deleted: false,
        },
      }
    })
  }

  return merged.sort(compareChatMessages)
}

export function upsertOptimisticMessage(
  existing: readonly ClientChatMessage[],
  optimistic: ClientChatMessage
): ClientChatMessage[] {
  const filtered = existing.filter(
    (m) =>
      m.id !== optimistic.id &&
      (!optimistic.clientMessageId || m.clientMessageId !== optimistic.clientMessageId)
  )
  return [...filtered, optimistic].sort(compareChatMessages)
}

export function markOptimisticFailed(
  existing: readonly ClientChatMessage[],
  clientMessageId: string,
  errorText: string
): ClientChatMessage[] {
  return existing.map((msg) =>
    msg.clientMessageId === clientMessageId
      ? {
          ...msg,
          deliveryStatus: 'failed',
          localStatus: 'failed',
          localError: errorText,
        }
      : msg
  )
}

export function resolveOptimisticMessage(
  existing: readonly ClientChatMessage[],
  clientMessageId: string,
  confirmed: OmniChatMessage
): ClientChatMessage[] {
  return mergeMessages(existing, [confirmed], clientMessageId)
}

/**
 * Pure reducer for incoming stream events (`message.upserted`, `message.status`,
 * `message.deleted`, `unread.updated`, `resync.required`).
 */
export function applyStreamEvent(
  state: {
    messages: readonly ClientChatMessage[]
    unreadCount: number
    needsResync: boolean
  },
  event: ChatStreamEvent,
  activeChannel: 'all' | LiveChatChannel = 'all'
): {
  messages: ClientChatMessage[]
  unreadCount: number
  needsResync: boolean
} {
  switch (event.type) {
    case 'message.upserted': {
      const incoming = event.message
      const matchesFilter = activeChannel === 'all' || incoming.channel === activeChannel
      const nextMessages = matchesFilter
        ? mergeMessages(state.messages, [incoming])
        : [...state.messages]
      return {
        messages: nextMessages,
        unreadCount: state.unreadCount,
        needsResync: state.needsResync,
      }
    }
    case 'message.status': {
      const nextMessages = state.messages.map((msg) =>
        msg.id === event.id && !msg.isDeleted
          ? { ...msg, deliveryStatus: event.deliveryStatus }
          : msg
      )
      return {
        messages: nextMessages,
        unreadCount: state.unreadCount,
        needsResync: state.needsResync,
      }
    }
    case 'message.deleted': {
      const recalledAt = event.recalledAt ?? new Date().toISOString()
      const nextMessages: ClientChatMessage[] = []
      for (const msg of state.messages) {
        if (msg.id === event.id) {
          if (msg.channel === 'live_chat') {
            nextMessages.push({
              ...msg,
              text: null,
              attachments: [],
              reactions: [],
              cards: [],
              context: null,
              replyTo: null,
              isEdited: false,
              editedAt: null,
              isDeleted: true,
              recalledAt,
              localStatus: undefined,
              localError: undefined,
              localPreviews: undefined,
              localProductCard: undefined,
            })
          }
          // External channels (WhatsApp / Instagram / Email / etc.) remain hidden on deletion.
          continue
        }
        if (msg.replyTo && msg.replyTo.id === event.id) {
          nextMessages.push({
            ...msg,
            replyTo: {
              ...msg.replyTo,
              text: null,
              deleted: true,
              attachmentCount: 0,
            },
          })
          continue
        }
        nextMessages.push(msg)
      }
      return {
        messages: nextMessages,
        unreadCount: state.unreadCount,
        needsResync: state.needsResync,
      }
    }
    case 'unread.updated': {
      return {
        messages: [...state.messages],
        unreadCount: Math.max(0, event.unreadCount),
        needsResync: state.needsResync,
      }
    }
    case 'resync.required': {
      return {
        messages: [...state.messages],
        unreadCount: state.unreadCount,
        needsResync: true,
      }
    }
    case 'ping':
    default:
      return {
        messages: [...state.messages],
        unreadCount: state.unreadCount,
        needsResync: state.needsResync,
      }
  }
}

export const CHANNEL_DISPLAY_NAMES: Readonly<Record<LiveChatChannel, string>> = {
  live_chat: 'Live Chat',
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  imessage: 'iMessage',
  facebook: 'Facebook',
  email: 'Email',
  apple_messages: 'Apple Messages',
}

export const ALL_LIVE_CHAT_CHANNELS: readonly LiveChatChannel[] = liveChatChannel.options

export function formatChannelFilterLabel(channel: 'all' | LiveChatChannel): string {
  if (channel === 'all') return 'All'
  return CHANNEL_DISPLAY_NAMES[channel] ?? 'Messages'
}

export function formatExternalChannelBadge(channel: LiveChatChannel): string {
  return `via ${CHANNEL_DISPLAY_NAMES[channel]}`
}

export function formatReplyChannelBadge(channel: LiveChatChannel): string | null {
  if (channel === 'live_chat') return null
  return `via ${CHANNEL_DISPLAY_NAMES[channel]}`
}

export function formatChannelHeaderTag(channel: LiveChatChannel): string | null {
  if (channel === 'live_chat') return null
  return CHANNEL_DISPLAY_NAMES[channel] ?? null
}

export function formatReplySenderLabel(
  replyTo: Pick<ChatReplyTo, 'senderRole'>
): string {
  return replyTo.senderRole === 'customer' ? 'You' : '365D4U Support'
}

export function buildReplyToPreview(
  message: ClientChatMessage | null | undefined
): ChatReplyTo | null {
  if (!message || message.localStatus || message.isDeleted) return null
  if (!liveChatKey.safeParse(message.id).success) return null
  const trimmedText =
    typeof message.text === 'string' && message.text.trim()
      ? message.text.trim().slice(0, 240)
      : null
  return {
    id: message.id,
    channel: message.channel,
    senderRole: message.senderRole,
    senderDisplayName:
      message.senderRole === 'support'
        ? '365D4U Support'
        : message.senderDisplayName || 'You',
    kind: message.kind,
    text: trimmedText,
    deleted: false,
    attachmentCount: message.attachments.length,
  }
}

const MESSAGE_GROUP_WINDOW_MS = 5 * 60 * 1000

export function shouldGroupChatMessages(
  prev: Pick<ClientChatMessage, 'senderRole' | 'channel' | 'occurredAt'> | null | undefined,
  next: Pick<ClientChatMessage, 'senderRole' | 'channel' | 'occurredAt'>
): boolean {
  if (!prev) return false
  if (prev.senderRole !== next.senderRole) return false
  if (prev.channel !== next.channel) return false
  if (getDateKey(prev.occurredAt) !== getDateKey(next.occurredAt)) return false
  const prevMs = Date.parse(prev.occurredAt)
  const nextMs = Date.parse(next.occurredAt)
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs)) return false
  const delta = nextMs - prevMs
  return delta >= 0 && delta <= MESSAGE_GROUP_WINDOW_MS
}

export function formatReplyPreviewText(
  replyTo: ChatReplyTo,
  referencedMessage?: Pick<OmniChatMessage, 'attachments'> | null
): { text: string; isDeleted: boolean } {
  if (replyTo.deleted) {
    return { text: 'Original message unavailable', isDeleted: true }
  }
  const trimmed = replyTo.text?.trim()
  if (trimmed) {
    return { text: trimmed, isDeleted: false }
  }
  if (replyTo.attachmentCount > 0) {
    if (referencedMessage?.attachments?.some((att) => att.type === 'video')) {
      return { text: 'Video', isDeleted: false }
    }
    if (referencedMessage?.attachments?.some((att) => att.type === 'image')) {
      return { text: 'Photo', isDeleted: false }
    }
    return {
      text: replyTo.kind === 'media' ? 'Photo' : 'Attachment',
      isDeleted: false,
    }
  }
  return { text: 'Message', isDeleted: false }
}

export function formatDateDivider(isoDate: string, now: Date = new Date()): string {
  const target = new Date(isoDate)
  if (Number.isNaN(target.getTime())) return ''

  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

  const diffDays = Math.round((startOfDay(now) - startOfDay(target)) / 86_400_000)
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'

  const sameYear = target.getFullYear() === now.getFullYear()
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(target)
}

export function formatMessageTime(isoDate: string): string {
  const target = new Date(isoDate)
  if (Number.isNaN(target.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(target)
}

export function getDateKey(isoDate: string): string {
  const target = new Date(isoDate)
  if (Number.isNaN(target.getTime())) return isoDate
  return `${target.getFullYear()}-${target.getMonth()}-${target.getDate()}`
}

export function isCopyFreeOfTechnicalJargon(text: string): boolean {
  return !TECHNICAL_JARGON_PATTERN.test(text)
}

export function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `msg_${crypto.randomUUID().replace(/-/g, '')}`
  }
  const randomPart = Math.random().toString(36).slice(2, 14)
  return `msg_${Date.now().toString(36)}_${randomPart}`
}

export const CHAT_IMAGE_MAX_WIDTH = 224
export const CHAT_IMAGE_MAX_HEIGHT = 240
export const CHAT_IMAGE_MIN_WIDTH = 120
export const CHAT_IMAGE_MIN_HEIGHT = 96
export const CHAT_IMAGE_DEFAULT_WIDTH = 216
export const CHAT_IMAGE_DEFAULT_HEIGHT = 162

export const CHAT_VIDEO_BOX_WIDTH = 232
export const CHAT_VIDEO_BOX_HEIGHT = 152

export const LIVE_CHAT_ALLOWED_IMAGE_MIMES: readonly string[] = liveChatImageMime.options
export const LIVE_CHAT_ALLOWED_VIDEO_MIMES: readonly string[] = liveChatVideoMime.options
export const LIVE_CHAT_FILE_INPUT_ACCEPT = [
  ...liveChatImageMime.options,
  ...liveChatVideoMime.options,
].join(',')

const EXTENSION_TO_LIVE_CHAT_MIME: Readonly<Record<string, LiveChatMimeType>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
}

export function isVideoMimeType(mime: string | null | undefined): boolean {
  if (typeof mime !== 'string') return false
  return LIVE_CHAT_ALLOWED_VIDEO_MIMES.includes(mime.trim().toLowerCase())
}

/**
 * Resolves a validated Live Chat upload MIME type from browser `file.type`, falling back
 * to filename extension when mobile/desktop browsers emit an empty type or `application/octet-stream`.
 */
export function resolveChatUploadMime(file: {
  type?: string | null
  name?: string | null
}): LiveChatMimeType | null {
  const rawType = typeof file.type === 'string' ? file.type.trim().toLowerCase() : ''
  const normalizedType = rawType === 'image/jpg' ? 'image/jpeg' : rawType
  if (
    LIVE_CHAT_ALLOWED_IMAGE_MIMES.includes(normalizedType) ||
    LIVE_CHAT_ALLOWED_VIDEO_MIMES.includes(normalizedType)
  ) {
    return normalizedType as LiveChatMimeType
  }

  if (!normalizedType || normalizedType === 'application/octet-stream') {
    const rawName = typeof file.name === 'string' ? file.name.trim().toLowerCase() : ''
    const dotIdx = rawName.lastIndexOf('.')
    if (dotIdx >= 0) {
      const ext = rawName.slice(dotIdx)
      return EXTENSION_TO_LIVE_CHAT_MIME[ext] ?? null
    }
  }

  return null
}

export function formatChatFileSize(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return ''
  }
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024)
    return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(1)} MB`
  }
  if (bytes >= 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`
  }
  return `${Math.round(bytes)} B`
}

export interface ValidatedChatUploadItem<TFile extends { name: string; type: string; size: number }> {
  file: TFile
  mimeType: LiveChatMimeType
  mediaType: 'image' | 'video'
}

/**
 * Validates incoming composer file selections against Live Chat photo & video rules:
 * - Photos: JPG/PNG/WebP/GIF, up to `maxImages` (default 5)
 * - Videos: MP4/MOV/WebM, <= `maxVideoBytes` (default 50 MiB), strictly 1 video per message
 * - Mixing photos and videos in the same message is disallowed.
 */
export function validateChatUploadBatch<
  TFile extends { name: string; type: string; size: number },
>(options: {
  incomingFiles: readonly TFile[]
  existingUploads: readonly Pick<LiveChatPendingUpload, 'status' | 'mediaType'>[]
  maxImages?: number
  maxVideoBytes?: number
  maxVideos?: number
}): {
  accepted: ValidatedChatUploadItem<TFile>[]
  error: string | null
} {
  const maxImages = options.maxImages ?? 5
  const maxVideoBytes = options.maxVideoBytes ?? liveChatMaxVideoBytes
  const maxVideos = options.maxVideos ?? 1
  const activeExisting = options.existingUploads.filter((u) => u.status !== 'error')
  const existingHasVideo = activeExisting.some((u) => u.mediaType === 'video')
  const existingImageCount = activeExisting.filter((u) => u.mediaType === 'image').length

  if (options.incomingFiles.length === 0) {
    return { accepted: [], error: null }
  }

  const resolved: ValidatedChatUploadItem<TFile>[] = []
  let unsupportedSeen = false
  for (const file of options.incomingFiles) {
    const mimeType = resolveChatUploadMime(file)
    if (!mimeType) {
      unsupportedSeen = true
      continue
    }
    resolved.push({
      file,
      mimeType,
      mediaType: isVideoMimeType(mimeType) ? 'video' : 'image',
    })
  }

  if (resolved.length === 0) {
    return {
      accepted: [],
      error: unsupportedSeen
        ? 'Please choose a JPG, PNG, WebP, or GIF photo, or an MP4, MOV, or WebM video.'
        : null,
    }
  }

  const incomingVideos = resolved.filter((r) => r.mediaType === 'video')
  const incomingImages = resolved.filter((r) => r.mediaType === 'image')

  if (
    (incomingVideos.length > 0 && incomingImages.length > 0) ||
    (existingHasVideo && incomingImages.length > 0) ||
    (existingImageCount > 0 && incomingVideos.length > 0)
  ) {
    return {
      accepted: [],
      error: 'Videos and photos must be sent in separate messages.',
    }
  }

  if (incomingVideos.length > 0) {
    if (existingHasVideo || incomingVideos.length > maxVideos) {
      return {
        accepted: [],
        error: 'You can send one video per message.',
      }
    }
    const video = incomingVideos[0]!
    if (video.file.size <= 0) {
      return {
        accepted: [],
        error: 'This video file appears to be empty.',
      }
    }
    if (video.file.size > maxVideoBytes) {
      const limitMb = Math.round(maxVideoBytes / (1024 * 1024))
      return {
        accepted: [],
        error: `Videos must be ${limitMb} MB or smaller.`,
      }
    }
    return {
      accepted: [video],
      error: unsupportedSeen
        ? 'Only MP4, MOV, or WebM videos are supported.'
        : null,
    }
  }

  const remainingImageSlots = Math.max(0, maxImages - existingImageCount)
  if (remainingImageSlots <= 0) {
    return {
      accepted: [],
      error: `You can attach up to ${maxImages} photos per message.`,
    }
  }

  const acceptedImages = incomingImages.slice(0, remainingImageSlots)
  let error: string | null = null
  if (incomingImages.length > remainingImageSlots) {
    error = `Only the first ${remainingImageSlots} photo${remainingImageSlots === 1 ? '' : 's'} were added (limit ${maxImages}).`
  } else if (unsupportedSeen) {
    error = 'Some unsupported files were skipped. Please choose JPG, PNG, WebP, GIF, MP4, MOV, or WebM.'
  }

  return { accepted: acceptedImages, error }
}

export const LIVE_CHAT_DEFAULT_MAX_IMAGE_BYTES = liveChatMaxBytes
export const LIVE_CHAT_DEFAULT_MAX_VIDEO_BYTES = liveChatMaxVideoBytes

export interface ChatImageBox {
  width: number
  height: number
}

/**
 * Deterministic fixed pixel box for chat photo containers so asynchronous photo fetch/decode
 * never changes message bubble height (strict 0px layout shift).
 * - With valid positive width & height: preserves aspect ratio within [120..224] x [96..240].
 * - Without dimensions (e.g. legacy or external channel photos): locks a fixed 216x162 (4:3) box.
 */
export function computeChatImageBox(
  width?: number | null,
  height?: number | null
): ChatImageBox {
  const validWidth =
    typeof width === 'number' && Number.isFinite(width) && width > 0
  const validHeight =
    typeof height === 'number' && Number.isFinite(height) && height > 0

  if (!validWidth || !validHeight) {
    return {
      width: CHAT_IMAGE_DEFAULT_WIDTH,
      height: CHAT_IMAGE_DEFAULT_HEIGHT,
    }
  }

  let scaledWidth = width
  let scaledHeight = height

  if (scaledWidth > CHAT_IMAGE_MAX_WIDTH || scaledHeight > CHAT_IMAGE_MAX_HEIGHT) {
    const downScale = Math.min(
      CHAT_IMAGE_MAX_WIDTH / scaledWidth,
      CHAT_IMAGE_MAX_HEIGHT / scaledHeight
    )
    scaledWidth *= downScale
    scaledHeight *= downScale
  } else if (
    scaledWidth < CHAT_IMAGE_MIN_WIDTH &&
    scaledHeight < CHAT_IMAGE_MIN_HEIGHT
  ) {
    const upScale = Math.min(
      Math.max(
        CHAT_IMAGE_MIN_WIDTH / scaledWidth,
        CHAT_IMAGE_MIN_HEIGHT / scaledHeight
      ),
      Math.min(
        CHAT_IMAGE_MAX_WIDTH / scaledWidth,
        CHAT_IMAGE_MAX_HEIGHT / scaledHeight
      )
    )
    scaledWidth *= upScale
    scaledHeight *= upScale
  }

  return {
    width: Math.min(
      CHAT_IMAGE_MAX_WIDTH,
      Math.max(CHAT_IMAGE_MIN_WIDTH, Math.round(scaledWidth))
    ),
    height: Math.min(
      CHAT_IMAGE_MAX_HEIGHT,
      Math.max(CHAT_IMAGE_MIN_HEIGHT, Math.round(scaledHeight))
    ),
  }
}

const MAX_CACHED_CHAT_MEDIA_URLS = 80
const chatMediaBlobCache = new Map<string, string>()

export function getCachedChatMediaUrl(uploadId: string): string | null {
  const cached = chatMediaBlobCache.get(uploadId)
  if (!cached) return null
  // Refresh LRU recency
  chatMediaBlobCache.delete(uploadId)
  chatMediaBlobCache.set(uploadId, cached)
  return cached
}

export function setCachedChatMediaUrl(uploadId: string, objectUrl: string): void {
  const existing = chatMediaBlobCache.get(uploadId)
  if (existing && existing !== objectUrl) {
    try {
      URL.revokeObjectURL(existing)
    } catch {
      // Ignore revoke errors.
    }
  }
  chatMediaBlobCache.delete(uploadId)
  chatMediaBlobCache.set(uploadId, objectUrl)
  while (chatMediaBlobCache.size > MAX_CACHED_CHAT_MEDIA_URLS) {
    const oldest = chatMediaBlobCache.entries().next().value as
      | [string, string]
      | undefined
    if (!oldest) break
    chatMediaBlobCache.delete(oldest[0])
    try {
      URL.revokeObjectURL(oldest[1])
    } catch {
      // Ignore revoke errors.
    }
  }
}

export function clearChatMediaUrlCache(): void {
  for (const objectUrl of chatMediaBlobCache.values()) {
    try {
      URL.revokeObjectURL(objectUrl)
    } catch {
      // Ignore revoke errors.
    }
  }
  chatMediaBlobCache.clear()
}

export function revokeCachedChatMediaUrl(uploadId: string): void {
  const existing = chatMediaBlobCache.get(uploadId)
  if (!existing) return
  chatMediaBlobCache.delete(uploadId)
  try {
    URL.revokeObjectURL(existing)
  } catch {
    // Ignore revoke errors.
  }
}

export interface CachedChatPlaybackUrl {
  url: string
  mimeType: string
  expiresAtMs: number
}

const MAX_CACHED_PLAYBACK_URLS = 80
const PLAYBACK_URL_REFRESH_LEAD_MS = 30_000
const chatPlaybackUrlCache = new Map<string, CachedChatPlaybackUrl>()

/**
 * Lightweight session-scoped memory cache for short-lived streaming media URLs
 * (`/v1/chat/media/:id/url`, valid 300s). Automatically invalidates entries within
 * 30 seconds of expiry so `<video>` never mounts a stale signed link.
 */
export function getCachedChatPlaybackUrl(
  uploadId: string,
  nowMs: number = Date.now()
): CachedChatPlaybackUrl | null {
  const cached = chatPlaybackUrlCache.get(uploadId)
  if (!cached) return null
  if (cached.expiresAtMs - nowMs <= PLAYBACK_URL_REFRESH_LEAD_MS) {
    chatPlaybackUrlCache.delete(uploadId)
    return null
  }
  chatPlaybackUrlCache.delete(uploadId)
  chatPlaybackUrlCache.set(uploadId, cached)
  return cached
}

export function setCachedChatPlaybackUrl(
  uploadId: string,
  entry: CachedChatPlaybackUrl
): void {
  chatPlaybackUrlCache.delete(uploadId)
  chatPlaybackUrlCache.set(uploadId, entry)
  while (chatPlaybackUrlCache.size > MAX_CACHED_PLAYBACK_URLS) {
    const oldest = chatPlaybackUrlCache.keys().next().value as string | undefined
    if (!oldest) break
    chatPlaybackUrlCache.delete(oldest)
  }
}

export function invalidateCachedChatPlaybackUrl(uploadId: string): void {
  chatPlaybackUrlCache.delete(uploadId)
}

export function clearChatPlaybackUrlCache(): void {
  chatPlaybackUrlCache.clear()
}

export const DEFAULT_EDIT_RECALL_CONFIG: LiveChatEditRecallConfig = {
  enabled: false,
  editWindowSeconds: 900,
  recallWindowSeconds: 120,
  maxEditChars: liveChatMaxEditChars,
}

export const EDIT_RECALL_HIDE_BUFFER_MS = 5_000

/**
 * Checks whether the signed-in customer may currently edit a `live_chat` text message.
 * Hides 5 seconds before the backend deadline so users never race the cutoff.
 */
export function canEditChatMessage(
  message: ClientChatMessage | null | undefined,
  config: LiveChatEditRecallConfig | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!message || !config?.enabled) return false
  if (message.localStatus || message.isDeleted) return false
  if (
    message.channel !== 'live_chat' ||
    message.direction !== 'inbound' ||
    message.senderRole !== 'customer'
  ) {
    return false
  }
  if (message.kind !== 'text' || message.attachments.length > 0) return false
  if (message.cards && message.cards.length > 0) return false
  if (message.context?.productId || message.context?.orderId) return false
  const createdMs = Date.parse(message.occurredAt)
  if (!Number.isFinite(createdMs)) return false
  const allowedMs = Math.max(0, config.editWindowSeconds * 1000 - EDIT_RECALL_HIDE_BUFFER_MS)
  if (allowedMs <= 0) return false
  const elapsed = nowMs - createdMs
  return elapsed <= allowedMs
}

/**
 * Checks whether the signed-in customer may currently unsend/recall a `live_chat` message
 * (all message kinds within the 2-minute window, hiding 5 seconds before the deadline).
 */
export function canRecallChatMessage(
  message: ClientChatMessage | null | undefined,
  config: LiveChatEditRecallConfig | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!message || !config?.enabled) return false
  if (message.localStatus || message.isDeleted) return false
  if (
    message.channel !== 'live_chat' ||
    message.direction !== 'inbound' ||
    message.senderRole !== 'customer'
  ) {
    return false
  }
  const createdMs = Date.parse(message.occurredAt)
  if (!Number.isFinite(createdMs)) return false
  const allowedMs = Math.max(0, config.recallWindowSeconds * 1000 - EDIT_RECALL_HIDE_BUFFER_MS)
  if (allowedMs <= 0) return false
  const elapsed = nowMs - createdMs
  return elapsed <= allowedMs
}

export function getFriendlyMutationError(err: unknown, action: 'edit' | 'recall'): string {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : 0
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : ''

  if (status === 403 || code === 'FEATURE_DISABLED') {
    return action === 'edit'
      ? 'Editing messages is currently unavailable.'
      : 'Unsending messages is currently unavailable.'
  }
  if (code === 'WINDOW_EXPIRED') {
    return action === 'edit'
      ? 'This message can no longer be edited.'
      : 'This message can no longer be unsent.'
  }
  if (code === 'MESSAGE_RECALLED') {
    return 'This message was already unsent.'
  }
  if (code === 'EDIT_NOT_SUPPORTED') {
    return 'Only plain text messages can be edited.'
  }
  if (status === 404 || code === 'MESSAGE_UNAVAILABLE') {
    return 'This message is no longer available.'
  }
  if (status === 429) {
    return 'Please wait a moment and try again.'
  }
  return action === 'edit'
    ? 'Could not update this message. Please try again.'
    : 'Could not unsend this message. Please try again.'
}

export interface MonotonicUnreadTracker {
  accept: (unreadCount: number, version?: string | null) => { accepted: boolean; unreadCount: number }
  getVersion: () => string | null
  reset: () => void
}

/**
 * BigInt monotonic version guard for Item 839 (`read_version=1`).
 * Rejects stale bootstrap/reconnect unread snapshots whose version is lower than the
 * latest applied version for this customer session.
 */
export function createMonotonicUnreadTracker(): MonotonicUnreadTracker {
  let latestVersion: bigint | null = null
  let latestUnread = 0

  return {
    accept(unreadCount: number, version?: string | null) {
      const normalizedCount = Math.max(0, Math.floor(unreadCount))
      if (typeof version === 'string' && /^(0|[1-9]\d{0,18})$/.test(version)) {
        const parsed = BigInt(version)
        if (latestVersion !== null && parsed < latestVersion) {
          return { accepted: false, unreadCount: latestUnread }
        }
        latestVersion = parsed
        latestUnread = normalizedCount
        return { accepted: true, unreadCount: normalizedCount }
      }
      // Legacy unversioned update only applies before any versioned snapshot has been observed.
      if (latestVersion !== null) {
        return { accepted: false, unreadCount: latestUnread }
      }
      latestUnread = normalizedCount
      return { accepted: true, unreadCount: normalizedCount }
    },
    getVersion() {
      return latestVersion !== null ? latestVersion.toString() : null
    },
    reset() {
      latestVersion = null
      latestUnread = 0
    },
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Determines whether a rendered message is an eligible `live_chat` support message
 * that can advance a customer read receipt toward CRM (Item 839).
 */
export function isEligibleLiveChatReadReceiptTarget(
  message: ClientChatMessage | null | undefined
): boolean {
  if (!message) return false
  if (message.localStatus || message.isDeleted) return false
  if (
    message.channel !== 'live_chat' ||
    message.direction !== 'outbound' ||
    message.senderRole !== 'support'
  ) {
    return false
  }
  if (message.sequenceId === '0') return false
  return UUID_PATTERN.test(message.id)
}

export interface VisibleReadSubmission {
  lastReadSequenceId: string
  seenLiveChatMessageId?: string
  seenLiveChatSequenceId?: string
  clientPlatform: 'web'
}

/**
 * Computes the exact `POST /v1/chat/read` payload from messages that are genuinely visible
 * in the foreground viewport (Item 839):
 * - Advances `lastReadSequenceId` to the max visible non-optimistic sequence ID.
 * - Includes `seenLiveChatMessageId` ONLY when a newer eligible `live_chat` support message
 *   has been genuinely seen (strictly omits it when only external-channel messages are seen).
 * - Still allows submitting a newly seen `live_chat` support message even if the local
 *   sequence cursor did not increase.
 */
export function selectVisibleReadPayload(options: {
  visibleMessages: readonly ClientChatMessage[]
  lastSubmittedSeq: string
  lastSubmittedSeenSeq: string
}): VisibleReadSubmission | null {
  let maxVisibleSeq = 0n
  let latestSeenLiveChat: { id: string; seq: bigint; seqStr: string } | null = null

  for (const msg of options.visibleMessages) {
    if (msg.localStatus || msg.sequenceId === '0') continue
    const seq = parseSeqBigInt(msg.sequenceId)
    if (seq > maxVisibleSeq) {
      maxVisibleSeq = seq
    }
    if (isEligibleLiveChatReadReceiptTarget(msg)) {
      if (!latestSeenLiveChat || seq > latestSeenLiveChat.seq) {
        latestSeenLiveChat = { id: msg.id, seq, seqStr: msg.sequenceId }
      }
    }
  }

  if (maxVisibleSeq <= 0n) return null

  const prevSeq = parseSeqBigInt(options.lastSubmittedSeq)
  const prevSeenSeq = parseSeqBigInt(options.lastSubmittedSeenSeq)
  const cursorAdvances = maxVisibleSeq > prevSeq
  const seenAdvances =
    latestSeenLiveChat !== null && latestSeenLiveChat.seq > prevSeenSeq

  if (!cursorAdvances && !seenAdvances) return null

  const targetSeq = cursorAdvances ? maxVisibleSeq : prevSeq
  return {
    lastReadSequenceId: targetSeq.toString(),
    ...(seenAdvances && latestSeenLiveChat
      ? {
          seenLiveChatMessageId: latestSeenLiveChat.id,
          seenLiveChatSequenceId: latestSeenLiveChat.seqStr,
        }
      : {}),
    clientPlatform: 'web',
  }
}

const GENERIC_CUSTOMER_NAMES = new Set(['you', 'customer', 'guest', 'client', 'user'])

function firstAlphanumericChar(token: string): string | null {
  for (const ch of Array.from(token)) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      return ch.toUpperCase()
    }
  }
  return null
}

/**
 * Extracts a 1-2 character Haute Atelier customer monogram from display name or email.
 * - Multi-word name ("Demo Phase4") -> "DP"
 * - Single-word name ("Wilson") -> "W"
 * - Missing/generic name + email ("alex@example.com") -> "A"
 * - Both missing -> null (renders minimalist 1.5px UserAvatarIcon)
 */
export function extractCustomerMonogram(input: {
  displayName?: string | null
  email?: string | null
}): string | null {
  const rawName = typeof input.displayName === 'string' ? input.displayName.trim() : ''
  const rawEmail = typeof input.email === 'string' ? input.email.trim() : ''

  let effectiveName = rawName
  let effectiveEmail = rawEmail
  if (effectiveName.includes('@')) {
    if (!effectiveEmail) effectiveEmail = effectiveName
    effectiveName = ''
  }

  if (effectiveName && !GENERIC_CUSTOMER_NAMES.has(effectiveName.toLowerCase())) {
    const parts = effectiveName.split(/\s+/).filter(Boolean)
    if (parts.length >= 2) {
      const first = firstAlphanumericChar(parts[0] ?? '')
      const last = firstAlphanumericChar(parts[parts.length - 1] ?? '')
      if (first && last) return `${first}${last}`
      if (first) return first
      if (last) return last
    }
    const single = firstAlphanumericChar(parts[0] ?? '')
    if (single) return single
  }

  if (effectiveEmail) {
    const localPart = effectiveEmail.split('@', 1)[0] ?? ''
    const initial = firstAlphanumericChar(localPart)
    if (initial) return initial
  }

  return null
}

/**
 * Client-side display-only decode of the active Live Chat JWT payload (zero extra network requests)
 * to resolve the signed-in customer's display name or email for the monogram avatar.
 */
export function readCustomerIdentityFromChatToken(
  token: string | null | undefined
): { displayName?: string | null; email?: string | null } {
  if (typeof token !== 'string') return {}
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) return {}
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const jsonStr =
      typeof atob === 'function'
        ? decodeURIComponent(
            Array.from(atob(padded))
              .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
              .join('')
          )
        : Buffer.from(padded, 'base64').toString('utf8')
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>
    return {
      displayName: typeof parsed.display_name === 'string' ? parsed.display_name : null,
      email:
        typeof parsed.verified_email === 'string'
          ? parsed.verified_email
          : typeof parsed.login_email === 'string'
            ? parsed.login_email
            : null,
    }
  } catch {
    return {}
  }
}
