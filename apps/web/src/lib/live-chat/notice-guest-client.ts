import {
  chatMediaUrlResponse,
  chatPage,
  chatStreamEvent,
  chatUploadComplete,
  chatUploadPrepare,
  chatUploadPrepared,
  omniChatMessage,
} from '@d4u/contracts/live-chat'
import {
  chatNoticeToken,
  noticeGuestError,
  noticeGuestSend,
  noticeGuestSession,
  type ChatNoticeGuestInfo,
} from '@d4u/contracts/live-chat-outbound'
import {
  createSseFrameParser,
  type ChatMediaPlaybackUrlResult,
} from './client'
import { sanitizeLiveChatUrl } from './guards'
import type {
  ChatPage,
  ChatStreamEvent,
  ChatUploadPrepare,
  OmniChatMessage,
} from './types'

export const NOTICE_GUEST_REFRESH_LEAD_MS = 30_000
export const NOTICE_GUEST_WINDOW_END_GUARD_MS = 3_000

export interface ActiveNoticeGuestSession {
  token: string
  expiresAt: string
  expiresAtMs: number
  guestExpiresAt: string
  guestExpiresAtMs: number
  apiBaseUrl: string
  anchorMessageId: string
}

export type NoticeGuestSessionResult =
  | { status: 'ready'; session: ActiveNoticeGuestSession }
  | { status: 'guest_window_expired' }
  | { status: 'wrong_account' }
  | {
      status: 'unavailable'
      reason: 'INVALID_NOTICE' | 'NOTICE_EXPIRED' | 'NOTICE_REVOKED'
    }
  | { status: 'recheck_needed' }
  | { status: 'auth_error' }
  | { status: 'rate_limited'; retryAfterSeconds: number }
  | { status: 'temporary_error'; code: string }

export class NoticeGuestApiError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfterSeconds?: number

  constructor(
    status: number,
    code: string,
    options?: { message?: string; retryAfterSeconds?: number }
  ) {
    super(options?.message || code)
    this.name = 'NoticeGuestApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = options?.retryAfterSeconds
  }
}

function parseRetryAfterSeconds(headers: Headers, body: unknown): number {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const raw = (body as { retry_after_seconds?: unknown }).retry_after_seconds
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return Math.ceil(raw)
    }
  }
  const rawHeader = headers.get('retry-after')?.trim()
  if (rawHeader && /^\d+$/.test(rawHeader)) {
    const seconds = Number(rawHeader)
    if (Number.isFinite(seconds) && seconds > 0) return seconds
  }
  return 15
}

async function parseNoticeGuestApiError(response: Response): Promise<NoticeGuestApiError> {
  let code = `HTTP_${response.status}`
  let body: unknown = null
  try {
    body = await response.json()
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const rawCode = (body as { code?: unknown }).code
      if (typeof rawCode === 'string' && rawCode.trim()) {
        code = rawCode.trim()
      }
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  const retryAfterSeconds =
    response.status === 429 ? parseRetryAfterSeconds(response.headers, body) : undefined
  return new NoticeGuestApiError(response.status, code, { retryAfterSeconds })
}

export async function exchangeNoticeGuestSession(
  noticeToken: string,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal }
): Promise<NoticeGuestSessionResult> {
  if (!chatNoticeToken.safeParse(noticeToken).success) {
    return { status: 'unavailable', reason: 'INVALID_NOTICE' }
  }
  const fetchImpl = options?.fetchImpl ?? fetch
  try {
    const response = await fetchImpl(
      `/account/api/chat-notice/${noticeToken}/guest-session`,
      {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: options?.signal,
      }
    )

    if (options?.signal?.aborted) {
      throw new DOMException('Guest session exchange aborted', 'AbortError')
    }

    let raw: unknown = null
    try {
      raw = await response.json()
    } catch {
      raw = null
    }

    if (response.status === 200) {
      const parsed = noticeGuestSession.safeParse(raw)
      if (!parsed.success) {
        return { status: 'temporary_error', code: 'INVALID_SESSION_RESPONSE' }
      }
      const safeBase = sanitizeLiveChatUrl(parsed.data.chat_api_base_url, {
        allowLoopbackHttp: true,
      })
      const expiresAtMs = Date.parse(parsed.data.expires_at)
      const guestExpiresAtMs = Date.parse(parsed.data.guest_expires_at)
      if (
        !safeBase ||
        !Number.isFinite(expiresAtMs) ||
        !Number.isFinite(guestExpiresAtMs)
      ) {
        return { status: 'temporary_error', code: 'INVALID_SESSION_RESPONSE' }
      }
      return {
        status: 'ready',
        session: {
          token: parsed.data.token,
          expiresAt: parsed.data.expires_at,
          expiresAtMs,
          guestExpiresAt: parsed.data.guest_expires_at,
          guestExpiresAtMs,
          apiBaseUrl: safeBase.replace(/\/+$/, ''),
          anchorMessageId: parsed.data.anchor_message_id,
        },
      }
    }

    if (response.status === 401) {
      return { status: 'auth_error' }
    }

    const parsedError = noticeGuestError.safeParse(raw)
    const code = parsedError.success ? parsedError.data.code : `HTTP_${response.status}`

    if (response.status === 403 && code === 'GUEST_WINDOW_EXPIRED') {
      return { status: 'guest_window_expired' }
    }
    if (response.status === 403 && code === 'WRONG_ACCOUNT') {
      return { status: 'wrong_account' }
    }
    if (response.status === 404 || code === 'INVALID_NOTICE') {
      return { status: 'unavailable', reason: 'INVALID_NOTICE' }
    }
    if (
      response.status === 410 ||
      code === 'NOTICE_EXPIRED' ||
      code === 'NOTICE_REVOKED'
    ) {
      return {
        status: 'unavailable',
        reason: code === 'NOTICE_REVOKED' ? 'NOTICE_REVOKED' : 'NOTICE_EXPIRED',
      }
    }
    if (response.status === 409 || code === 'NOTICE_UNAVAILABLE') {
      return { status: 'recheck_needed' }
    }
    if (response.status === 429 || code === 'RATE_LIMITED') {
      return {
        status: 'rate_limited',
        retryAfterSeconds: parseRetryAfterSeconds(response.headers, raw),
      }
    }

    return { status: 'temporary_error', code }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err
    }
    return { status: 'temporary_error', code: 'NETWORK_ERROR' }
  }
}

/**
 * Strictly memory-only, isolated token manager for Scoped Notice Guest Chat.
 *
 * Security invariants:
 * - Never writes to `localStorage`, `sessionStorage`, cookies, or full-chat caches.
 * - Never touches `LiveChatTokenManager` or full-chat endpoints (`/v1/chat/*`).
 * - Single-flight renewal ~30s before JWT `exp`, without loop-renewing near `guest_expires_at`.
 * - Immediately wipes in-memory token and aborts pending exchange on `clear()` or terminal expiry.
 */
export class NoticeGuestSessionManager {
  private readonly noticeToken: string
  private readonly fetchImpl: typeof fetch
  private readonly nowMs: () => number
  private session: ActiveNoticeGuestSession | null = null
  private inflightExchange: Promise<NoticeGuestSessionResult> | null = null
  private inflightController: AbortController | null = null
  private inflightIsForce = false
  private generation = 0
  private clearGeneration = 0
  private rateLimitedUntilMs = 0

  constructor(
    noticeToken: string,
    options?: { fetchImpl?: typeof fetch; nowMs?: () => number }
  ) {
    this.noticeToken = noticeToken
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args))
    this.nowMs = options?.nowMs ?? (() => Date.now())
  }

  get current(): ActiveNoticeGuestSession | null {
    return this.session
  }

  get currentGeneration(): number {
    return this.generation
  }

  clear(): void {
    this.generation += 1
    this.clearGeneration += 1
    const controller = this.inflightController
    this.inflightController = null
    this.inflightExchange = null
    this.inflightIsForce = false
    this.session = null
    this.rateLimitedUntilMs = 0
    controller?.abort()
  }

  /**
   * Returns milliseconds until proactive single-flight renewal (~30s before JWT `exp`),
   * or `null` when the current JWT already extends to `guest_expires_at` (preventing renewal loops).
   */
  computeNextRenewalDelayMs(): number | null {
    const active = this.session
    if (!active) return null
    if (
      active.guestExpiresAtMs - active.expiresAtMs <=
      NOTICE_GUEST_WINDOW_END_GUARD_MS
    ) {
      return null
    }
    const now = this.nowMs()
    if (active.guestExpiresAtMs - now <= NOTICE_GUEST_WINDOW_END_GUARD_MS) {
      return null
    }
    return Math.max(1_000, active.expiresAtMs - now - NOTICE_GUEST_REFRESH_LEAD_MS)
  }

  /**
   * Returns milliseconds until the 72-hour guest window ends, or `null` if no session is active.
   */
  computeWindowExpiryDelayMs(): number | null {
    const active = this.session
    if (!active) return null
    return Math.max(0, active.guestExpiresAtMs - this.nowMs())
  }

  async ensureSession(forceRefresh = false): Promise<NoticeGuestSessionResult> {
    const now = this.nowMs()

    if (this.session) {
      if (now >= this.session.guestExpiresAtMs) {
        this.session = null
        return { status: 'guest_window_expired' }
      }

      if (!forceRefresh) {
        const reachesWindowEnd =
          this.session.guestExpiresAtMs - this.session.expiresAtMs <=
          NOTICE_GUEST_WINDOW_END_GUARD_MS
        if (
          this.session.expiresAtMs - now > NOTICE_GUEST_REFRESH_LEAD_MS ||
          (reachesWindowEnd && this.session.expiresAtMs > now)
        ) {
          return { status: 'ready', session: this.session }
        }
      }
    }

    if (this.rateLimitedUntilMs > now) {
      return {
        status: 'rate_limited',
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((this.rateLimitedUntilMs - now) / 1000)
        ),
      }
    }

    if (this.inflightExchange) {
      if (!forceRefresh || this.inflightIsForce) {
        return this.inflightExchange
      }
      this.generation += 1
      const prevController = this.inflightController
      this.inflightController = null
      this.inflightExchange = null
      this.inflightIsForce = false
      prevController?.abort()
    }

    const requestGeneration = this.generation
    const requestClearGen = this.clearGeneration
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null
    this.inflightController = controller
    this.inflightIsForce = forceRefresh

    const pending = exchangeNoticeGuestSession(this.noticeToken, {
      fetchImpl: this.fetchImpl,
      signal: controller?.signal,
    })
      .then((result): NoticeGuestSessionResult => {
        if (
          requestGeneration !== this.generation ||
          requestClearGen !== this.clearGeneration ||
          controller?.signal.aborted
        ) {
          return { status: 'temporary_error', code: 'ABORTED' }
        }
        if (result.status === 'ready') {
          this.session = result.session
          this.rateLimitedUntilMs = 0
        } else if (
          result.status === 'guest_window_expired' ||
          result.status === 'wrong_account' ||
          result.status === 'unavailable'
        ) {
          this.session = null
        } else if (result.status === 'rate_limited') {
          this.rateLimitedUntilMs = this.nowMs() + result.retryAfterSeconds * 1000
        }
        return result
      })
      .catch((err): NoticeGuestSessionResult => {
        if (
          requestGeneration !== this.generation ||
          requestClearGen !== this.clearGeneration ||
          controller?.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return { status: 'temporary_error', code: 'ABORTED' }
        }
        return { status: 'temporary_error', code: 'NETWORK_ERROR' }
      })

    this.inflightExchange = pending
    try {
      return await pending
    } finally {
      if (this.inflightExchange === pending) {
        this.inflightExchange = null
        this.inflightIsForce = false
      }
      if (this.inflightController === controller) {
        this.inflightController = null
      }
    }
  }

  private mapSessionFailureToError(result: Exclude<NoticeGuestSessionResult, { status: 'ready' }>): NoticeGuestApiError {
    if (result.status === 'guest_window_expired') {
      return new NoticeGuestApiError(403, 'GUEST_WINDOW_EXPIRED')
    }
    if (result.status === 'wrong_account') {
      return new NoticeGuestApiError(403, 'WRONG_ACCOUNT')
    }
    if (result.status === 'unavailable') {
      return new NoticeGuestApiError(
        result.reason === 'INVALID_NOTICE' ? 404 : 410,
        result.reason
      )
    }
    if (result.status === 'recheck_needed') {
      return new NoticeGuestApiError(409, 'NOTICE_UNAVAILABLE')
    }
    if (result.status === 'auth_error') {
      return new NoticeGuestApiError(401, 'AUTH_REQUIRED')
    }
    if (result.status === 'rate_limited') {
      return new NoticeGuestApiError(429, 'RATE_LIMITED', {
        retryAfterSeconds: result.retryAfterSeconds,
      })
    }
    return new NoticeGuestApiError(503, result.code)
  }

  async fetchAuthorized(
    path: string,
    init: RequestInit = {},
    allowRetry = true
  ): Promise<Response> {
    const reqClearGen = this.clearGeneration
    const ensured = await this.ensureSession(false)
    if (this.clearGeneration !== reqClearGen) {
      throw new NoticeGuestApiError(499, 'ABORTED')
    }
    if (ensured.status !== 'ready') {
      throw this.mapSessionFailureToError(ensured)
    }

    const doFetch = (active: ActiveNoticeGuestSession) => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${active.token}`)
      return this.fetchImpl(`${active.apiBaseUrl}/v1/chat/guest-notice${path}`, {
        ...init,
        headers,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      })
    }

    const response = await doFetch(ensured.session)

    if (response.status === 401 && allowRetry && this.clearGeneration === reqClearGen) {
      const now = this.nowMs()
      if (now >= ensured.session.guestExpiresAtMs) {
        this.session = null
        throw new NoticeGuestApiError(403, 'GUEST_WINDOW_EXPIRED')
      }
      const refreshed = await this.ensureSession(true)
      if (this.clearGeneration !== reqClearGen) {
        throw new NoticeGuestApiError(499, 'ABORTED')
      }
      if (refreshed.status !== 'ready') {
        throw this.mapSessionFailureToError(refreshed)
      }
      return doFetch(refreshed.session)
    }

    return response
  }
}

export async function fetchNoticeGuestMessages(
  manager: NoticeGuestSessionManager,
  options: {
    beforeSeq?: string
    afterSeq?: string
    limit?: number
    signal?: AbortSignal
  } = {}
): Promise<ChatPage> {
  const params = new URLSearchParams()
  if (options.beforeSeq) params.set('before_seq', options.beforeSeq)
  if (options.afterSeq) params.set('after_seq', options.afterSeq)
  if (options.limit) params.set('limit', String(options.limit))
  const qs = params.toString()
  const response = await manager.fetchAuthorized(`/messages${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    signal: options.signal,
  })
  if (!response.ok) {
    const err = await parseNoticeGuestApiError(response)
    if (err.status === 410 || err.code === 'GUEST_WINDOW_EXPIRED') {
      manager.clear()
    }
    throw err
  }
  return chatPage.parse(await response.json())
}

export async function sendNoticeGuestMessage(
  manager: NoticeGuestSessionManager,
  payload: {
    client_message_id: string
    text?: string
    upload_ids?: string[]
  },
  signal?: AbortSignal
): Promise<OmniChatMessage> {
  const validated = noticeGuestSend.parse({
    client_message_id: payload.client_message_id,
    ...(payload.text ? { text: payload.text } : {}),
    upload_ids: payload.upload_ids ?? [],
  })
  const response = await manager.fetchAuthorized('/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': validated.client_message_id,
    },
    body: JSON.stringify({
      client_message_id: validated.client_message_id,
      ...(validated.text ? { text: validated.text } : {}),
      ...(validated.upload_ids.length > 0 ? { upload_ids: validated.upload_ids } : {}),
    }),
    signal,
  })
  if (!response.ok) {
    const err = await parseNoticeGuestApiError(response)
    if (err.status === 410 || err.code === 'GUEST_WINDOW_EXPIRED') {
      manager.clear()
    }
    throw err
  }
  return omniChatMessage.parse(await response.json())
}

export async function prepareNoticeGuestUpload(
  manager: NoticeGuestSessionManager,
  input: ChatUploadPrepare,
  signal?: AbortSignal
): Promise<{
  uploadId: string
  putUrl: string
  headers: { 'Content-Type': ChatUploadPrepare['mime_type']; 'If-None-Match': '*' }
}> {
  const validated = chatUploadPrepare.parse(input)
  const response = await manager.fetchAuthorized('/media/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validated),
    signal,
  })
  if (!response.ok) {
    const err = await parseNoticeGuestApiError(response)
    if (err.status === 410 || err.code === 'GUEST_WINDOW_EXPIRED') {
      manager.clear()
    }
    throw err
  }
  const parsed = chatUploadPrepared.parse(await response.json())
  const safePutUrl = sanitizeLiveChatUrl(parsed.putUrl, { allowLoopbackHttp: true })
  if (!safePutUrl) {
    throw new NoticeGuestApiError(502, 'UPLOAD_URL_INVALID')
  }
  return { ...parsed, putUrl: safePutUrl }
}

export async function completeNoticeGuestUpload(
  manager: NoticeGuestSessionManager,
  uploadId: string,
  signal?: AbortSignal
): Promise<{ uploadId: string; type: string; mimeType: string; sizeBytes: number }> {
  const validated = chatUploadComplete.parse({ upload_id: uploadId })
  const response = await manager.fetchAuthorized('/media/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validated),
    signal,
  })
  if (!response.ok) {
    const err = await parseNoticeGuestApiError(response)
    if (err.status === 410 || err.code === 'GUEST_WINDOW_EXPIRED') {
      manager.clear()
    }
    throw err
  }
  return response.json() as Promise<{
    uploadId: string
    type: string
    mimeType: string
    sizeBytes: number
  }>
}

export async function fetchNoticeGuestMediaUrl(
  manager: NoticeGuestSessionManager,
  uploadId: string,
  signal?: AbortSignal
): Promise<ChatMediaPlaybackUrlResult> {
  const response = await manager.fetchAuthorized(
    `/media/${encodeURIComponent(uploadId)}/url`,
    {
      method: 'GET',
      signal,
    }
  )
  if (!response.ok) {
    const err = await parseNoticeGuestApiError(response)
    if (err.status === 410 || err.code === 'GUEST_WINDOW_EXPIRED') {
      manager.clear()
    }
    throw err
  }
  const parsed = chatMediaUrlResponse.parse(await response.json())
  const safeUrl = sanitizeLiveChatUrl(parsed.url, { allowLoopbackHttp: true })
  if (!safeUrl) {
    throw new NoticeGuestApiError(502, 'MEDIA_URL_INVALID')
  }
  const expiresAtMs = Date.parse(parsed.expires_at)
  return {
    url: safeUrl,
    expiresAt: parsed.expires_at,
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 240_000,
    mimeType: parsed.mime_type,
    type: parsed.type,
  }
}

export async function consumeNoticeGuestStream(
  manager: NoticeGuestSessionManager,
  options: {
    sinceSeq?: string
    lastEventId?: string
    signal: AbortSignal
    onOpen?: () => void
    onEvent: (event: ChatStreamEvent, eventId?: string) => void
  }
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
  }
  if (options.lastEventId) {
    headers['Last-Event-ID'] = options.lastEventId
  }

  const params = new URLSearchParams()
  if (!options.lastEventId && options.sinceSeq) {
    params.set('since_seq', options.sinceSeq)
  }
  const qs = params.toString()
  const query = qs ? `?${qs}` : ''

  const response = await manager.fetchAuthorized(`/stream${query}`, {
    method: 'GET',
    headers,
    signal: options.signal,
  })

  if (!response.ok) {
    const err = await parseNoticeGuestApiError(response)
    if (err.status === 410 || err.code === 'GUEST_WINDOW_EXPIRED') {
      manager.clear()
    }
    throw err
  }

  if (!response.body) {
    throw new NoticeGuestApiError(502, 'STREAM_BODY_MISSING')
  }

  options.onOpen?.()

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parser = createSseFrameParser((frame) => {
    try {
      const parsedJson = JSON.parse(frame.data)
      const validated = chatStreamEvent.safeParse(parsedJson)
      if (validated.success) {
        options.onEvent(validated.data, frame.id)
      }
    } catch {
      // Ignore malformed frames silently.
    }
  })

  try {
    while (!options.signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        parser.push(decoder.decode(value, { stream: true }))
      }
    }
    parser.push(decoder.decode())
    parser.end()
  } finally {
    try {
      await reader.cancel()
    } catch {
      // Ignore stream cancellation errors.
    }
  }
}

export function isTerminalNoticeGuestError(error: unknown): 'otp' | 'unavailable' | null {
  if (!(error instanceof NoticeGuestApiError)) return null
  if (error.code === 'GUEST_WINDOW_EXPIRED') return 'otp'
  if (
    error.status === 410 ||
    error.code === 'NOTICE_EXPIRED' ||
    error.code === 'NOTICE_REVOKED' ||
    error.code === 'INVALID_NOTICE'
  ) {
    return 'unavailable'
  }
  return null
}

export type NoticeDrawerViewState =
  | { kind: 'loading' }
  | { kind: 'upgrading' }
  | {
      kind: 'guest_ready'
      token: string
      maskedEmail: string
      anchorMessageId: string | null
      guestExpiresAt: string
    }
  | {
      kind: 'otp_required'
      token: string
      maskedEmail: string
      anchorMessageId: string | null
      reason: 'expired_window' | 'runtime_expired'
    }
  | {
      kind: 'wrong_account'
      token: string
      maskedEmail: string
    }
  | {
      kind: 'unavailable'
      token?: string
      canRecheck?: boolean
      reason?: 'expired' | 'revoked' | 'not_found' | 'anchor_pending' | 'invalid'
    }
  | {
      kind: 'auth_error'
      token: string
    }
  | {
      kind: 'temporary_error'
      token: string
      message: string
    }

/**
 * Pure 5-state resolver mapping `GET /account/api/chat-notice/:token/guest` output
 * into the homepage drawer view model.
 */
export function resolveNoticeDrawerViewFromInfo(
  token: string,
  info: ChatNoticeGuestInfo
): NoticeDrawerViewState | { kind: 'matched_account'; anchorMessageId: string | null } {
  if (info.status !== 'valid') {
    return {
      kind: 'unavailable',
      token,
      canRecheck: false,
      reason: info.status,
    }
  }

  if (info.account_match === true) {
    return {
      kind: 'matched_account',
      anchorMessageId: info.anchor_message_id,
    }
  }

  if (info.account_match === false) {
    return {
      kind: 'wrong_account',
      token,
      maskedEmail: info.masked_email,
    }
  }

  if (info.guest_access_mode === 'guest_ready') {
    return {
      kind: 'guest_ready',
      token,
      maskedEmail: info.masked_email,
      anchorMessageId: info.anchor_message_id,
      guestExpiresAt: info.guest_expires_at,
    }
  }

  if (info.guest_access_mode === 'otp_required_guest_expired') {
    return {
      kind: 'otp_required',
      token,
      maskedEmail: info.masked_email,
      anchorMessageId: info.anchor_message_id,
      reason: 'expired_window',
    }
  }

  return {
    kind: 'unavailable',
    token,
    canRecheck: true,
    reason: 'anchor_pending',
  }
}

/**
 * Maps restricted guest chat errors to calm Haute Atelier client copy without exposing
 * internal technical terminology.
 */
export function mapNoticeGuestUiError(error: unknown): string {
  if (error instanceof NoticeGuestApiError) {
    switch (error.code) {
      case 'RATE_LIMITED':
        return 'Too many requests right now. Please pause a moment and try again.'
      case 'INVALID_INPUT':
      case 'INVALID_KEY':
      case 'INVALID_ATTACHMENTS':
        return 'Please check your message or attachment and try again.'
      case 'INVALID_VIDEO':
        return 'This video could not be processed. Please try an MP4, MOV, or WebM file under 50 MB.'
      case 'UPLOAD_NOT_READY':
      case 'UPLOAD_MISMATCH':
        return 'Your attachment is still finishing. Please try attaching it again.'
      case 'IDEMPOTENCY_CONFLICT':
        return 'This message is already being processed. Please refresh or send a new reply.'
      case 'MEDIA_UNAVAILABLE':
        return 'This media item is no longer available.'
      case 'NOTICE_UNAVAILABLE':
        return 'Your order update is currently unavailable. Please try again shortly.'
      default:
        return 'We could not complete your request right now. Please try again.'
    }
  }
  return 'We could not complete your request right now. Please try again.'
}

export type NoticeTranscriptScrollTrigger =
  | 'initial'
  | 'resync'
  | 'customer_send'
  | 'live_reply'
  | 'load_older'

export interface NoticeGuestAnchorState {
  anchorIds: string[]
  anchorIdSet: ReadonlySet<string>
  isBatch: boolean
}

/**
 * Identifies the ordered anchor order-update messages returned by the scoped guest
 * endpoint. Before the customer sends their first reply, the scoped guest endpoint
 * returns strictly the 1 (single) or 2–5 (batch) outbound support anchor messages
 * in sequence order. Subsequent support replies only appear after the first customer
 * message, so the leading contiguous run of support messages equals the full anchor set.
 */
export function resolveNoticeGuestAnchorState(
  messages: readonly Pick<OmniChatMessage, 'id' | 'senderRole'>[],
  primaryAnchorId: string | null
): NoticeGuestAnchorState {
  const anchorIds: string[] = []
  for (const msg of messages) {
    if (msg.senderRole !== 'support') break
    if (!anchorIds.includes(msg.id)) {
      anchorIds.push(msg.id)
    }
  }
  if (
    anchorIds.length === 0 &&
    primaryAnchorId &&
    messages.some((m) => m.id === primaryAnchorId)
  ) {
    anchorIds.push(primaryAnchorId)
  }
  return {
    anchorIds,
    anchorIdSet: new Set(anchorIds),
    isBatch: anchorIds.length >= 2,
  }
}

/**
 * Determines how the guest transcript scroll position should update after a list change:
 * - On initial load and resync, always pin to the top (`scrollTop = 0`) so the first
 *   order update card is framed cleanly even when a batch contains 2–5 cards.
 * - Only auto-scroll to bottom when the customer sends a reply or a new live reply arrives.
 * - Preserve scroll position when loading earlier messages.
 */
export function resolveNoticeTranscriptScrollAction(
  trigger: NoticeTranscriptScrollTrigger
): 'top' | 'bottom' | 'preserve' {
  switch (trigger) {
    case 'initial':
    case 'resync':
      return 'top'
    case 'customer_send':
    case 'live_reply':
      return 'bottom'
    case 'load_older':
      return 'preserve'
  }
}

export function resolveNoticeDrawerHeaderSubtitle(
  viewKind: NoticeDrawerViewState['kind'],
  isBatch: boolean
): string {
  switch (viewKind) {
    case 'guest_ready':
      return isBatch ? 'Order Updates · Quick Reply' : 'Order Update · Quick Reply'
    case 'otp_required':
      return isBatch
        ? 'Order Updates · Verify to Continue'
        : 'Order Update · Verify to Continue'
    case 'wrong_account':
      return 'Order Update · Account Check'
    case 'unavailable':
      return 'Order Update'
    default:
      return 'Opening your order update…'
  }
}
