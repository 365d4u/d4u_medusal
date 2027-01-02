import {
  blockedChatAttributionPath,
  chatBootstrap,
  chatEditResponse,
  chatMediaUrlResponse,
  chatPage,
  chatPresenceResponse,
  chatReactionResponse,
  chatReadResponse,
  chatRecallResponse,
  chatSessionResponse,
  chatStreamEvent,
  chatUploadPrepared,
  omniChatMessage,
  sanitizeChatTracking,
} from '@d4u/contracts/live-chat'
import { getAttributionSnapshot } from '../tracking/attribution'
import {
  isLiveChatPaymentRoute,
  readLiveChatAuthHint,
  readLiveChatEligibilityHint,
  sanitizeLiveChatUrl,
  setLiveChatAuthHint,
  setLiveChatEligibilityHint,
} from './guards'
import type {
  ActiveChatSession,
  ChatBootstrap,
  ChatEditRequest,
  ChatEditResponse,
  ChatPage,
  ChatPresenceRequest,
  ChatReactionRequest,
  ChatReactionResponse,
  ChatRecallResponse,
  ChatSend,
  ChatSessionProbeResult,
  ChatStreamEvent,
  ChatUploadPrepare,
  LiveChatChannelFilter,
  LiveChatClientPlatform,
  LiveChatPresenceSurface,
  LiveChatPresenceVisibility,
  OmniChatMessage,
} from './types'

const TOKEN_REFRESH_LEAD_MS = 60_000
const CHAT_REQUEST_TIMEOUT_MS = 15_000
const BOOTSTRAP_TIMEOUT_MS = 8_000

// Cover the session wait and response body too, even if a WebView ignores abort.
async function withChatDeadline<T>(
  timeoutMs: number,
  run: (signal?: AbortSignal) => Promise<T>,
  parent?: AbortSignal
): Promise<T> {
  if (parent?.aborted) throw new DOMException('Chat request cancelled', 'AbortError')
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: (() => void) | undefined
  try {
    return await new Promise<T>((resolve, reject) => {
      cancel = () => {
        reject(new DOMException('Chat request cancelled', 'AbortError'))
        controller?.abort()
      }
      timer = setTimeout(() => {
        reject(new LiveChatApiError(408, 'CHAT_TIMEOUT'))
        controller?.abort()
      }, timeoutMs)
      parent?.addEventListener('abort', cancel, { once: true })
      run(controller?.signal ?? parent).then(resolve, reject)
    })
  } finally {
    clearTimeout(timer)
    if (cancel) parent?.removeEventListener('abort', cancel)
  }
}

export class LiveChatApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message?: string) {
    super(message || code)
    this.name = 'LiveChatApiError'
    this.status = status
    this.code = code
  }
}

export function isLiveChatOrderRequiredError(err: unknown): boolean {
  return (
    err instanceof LiveChatApiError &&
    err.status === 403 &&
    err.code === 'LIVE_CHAT_ORDER_REQUIRED'
  )
}

export async function requestChatSession(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  options?: {
    syncAuthHint?: boolean
    storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
  }
): Promise<ChatSessionProbeResult> {
  const syncAuthHint = options?.syncAuthHint ?? true
  try {
    const response = await fetchImpl('/account/api/chat-session', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    })

    if (signal?.aborted) {
      throw new DOMException('Session request aborted', 'AbortError')
    }

    if (response.status === 401) {
      if (syncAuthHint) {
        setLiveChatAuthHint(false, options?.storage)
        setLiveChatEligibilityHint(null, options?.storage)
      }
      return { status: 'unauthenticated' }
    }

    if (response.status === 403) {
      let code: string | null = null
      let message: string | undefined
      try {
        const errJson = (await response.json()) as {
          code?: unknown
          message?: unknown
        }
        if (typeof errJson?.code === 'string' && errJson.code.trim()) {
          code = errJson.code.trim()
        }
        if (typeof errJson?.message === 'string' && errJson.message.trim()) {
          message = errJson.message.trim()
        }
      } catch {
        // Ignore non-JSON 403 error responses.
      }
      if (code === 'LIVE_CHAT_ORDER_REQUIRED') {
        if (syncAuthHint) {
          setLiveChatAuthHint(true, options?.storage)
          setLiveChatEligibilityHint(false, options?.storage)
        }
        return {
          status: 'order_required',
          ...(message ? { message } : {}),
        }
      }
      return { status: 'forbidden' }
    }

    if (!response.ok) {
      return { status: 'unavailable' }
    }

    const raw = await response.json()
    if (signal?.aborted) {
      throw new DOMException('Session request aborted', 'AbortError')
    }

    const parsed = chatSessionResponse.safeParse(raw)
    if (!parsed.success) {
      return { status: 'unavailable' }
    }

    if (!parsed.data.enabled) {
      return { status: 'disabled' }
    }

    const safeBase = sanitizeLiveChatUrl(parsed.data.chat_api_base_url, {
      allowLoopbackHttp: true,
    })
    if (!safeBase) {
      return { status: 'unavailable' }
    }

    const expiresAtMs = Date.parse(parsed.data.expires_at)
    if (!Number.isFinite(expiresAtMs)) {
      return { status: 'unavailable' }
    }

    if (syncAuthHint) {
      setLiveChatAuthHint(true, options?.storage)
      setLiveChatEligibilityHint(true, options?.storage)
    }
    return {
      status: 'enabled',
      session: {
        token: parsed.data.token,
        expiresAt: parsed.data.expires_at,
        expiresAtMs,
        apiBaseUrl: safeBase.replace(/\/+$/, ''),
      },
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err
    }
    return { status: 'unavailable' }
  }
}

export class LiveChatTokenManager {
  attributionEnabled = false
  private session: ActiveChatSession | null = null
  private inflightRefresh: Promise<ChatSessionProbeResult> | null = null
  private inflightController: AbortController | null = null
  private generation = 0
  private orderRequiredTripped = false
  private orderRequiredMessage: string | undefined = undefined
  private readonly orderRequiredListeners = new Set<(message?: string) => void>()
  private readonly fetchImpl: typeof fetch
  private readonly nowMs: () => number
  private readonly storage?:
    | (Pick<Storage, 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'getItem'>>)
    | null

  constructor(options?: {
    fetchImpl?: typeof fetch
    nowMs?: () => number
    storage?:
      | (Pick<Storage, 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'getItem'>>)
      | null
  }) {
    this.fetchImpl = options?.fetchImpl ?? ((...args) => fetch(...args))
    this.nowMs = options?.nowMs ?? (() => Date.now())
    this.storage = options?.storage
  }

  get current(): ActiveChatSession | null {
    return this.session
  }

  get currentGeneration(): number {
    return this.generation
  }

  get isOrderRequiredTripped(): boolean {
    return this.orderRequiredTripped || this.hasPersistedOrderRequiredHint()
  }

  private getReadableStorage(): Pick<Storage, 'getItem'> | null | undefined {
    if (this.storage === undefined) return undefined
    if (this.storage && typeof this.storage.getItem === 'function') {
      return this.storage as Pick<Storage, 'getItem'>
    }
    return null
  }

  private hasPersistedOrderRequiredHint(): boolean {
    const readable = this.getReadableStorage()
    if (readable === null) return false
    return (
      readLiveChatAuthHint(readable) &&
      readLiveChatEligibilityHint(readable) === false
    )
  }

  private notifyOrderRequiredListeners(message?: string): void {
    for (const listener of this.orderRequiredListeners) {
      try {
        listener(message)
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  subscribeOrderRequired(listener: (message?: string) => void): () => void {
    this.orderRequiredListeners.add(listener)
    return () => {
      this.orderRequiredListeners.delete(listener)
    }
  }

  tripOrderRequired(message?: string): void {
    const alreadyTripped = this.orderRequiredTripped
    this.orderRequiredTripped = true
    if (message !== undefined) {
      this.orderRequiredMessage = message
    }
    this.attributionEnabled = false
    this.generation += 1
    const controller = this.inflightController
    this.inflightController = null
    this.session = null
    this.inflightRefresh = null
    setLiveChatAuthHint(true, this.storage)
    setLiveChatEligibilityHint(false, this.storage)
    controller?.abort()
    if (!alreadyTripped) {
      this.notifyOrderRequiredListeners(this.orderRequiredMessage)
    }
  }

  resetOrderRequired(): void {
    this.orderRequiredTripped = false
    this.orderRequiredMessage = undefined
  }

  clear(options?: {
    preserveAuthHint?: boolean
    preserveOrderRequired?: boolean
  }): void {
    this.attributionEnabled = false
    this.generation += 1
    const controller = this.inflightController
    this.inflightController = null
    this.session = null
    this.inflightRefresh = null
    if (!options?.preserveOrderRequired) {
      this.orderRequiredTripped = false
      this.orderRequiredMessage = undefined
    }
    if (!options?.preserveAuthHint) {
      setLiveChatAuthHint(false, this.storage)
      setLiveChatEligibilityHint(null, this.storage)
    }
    controller?.abort()
  }

  async ensureSession(forceRefresh = false): Promise<ChatSessionProbeResult> {
    if (this.orderRequiredTripped || this.hasPersistedOrderRequiredHint()) {
      const wasTripped = this.orderRequiredTripped
      this.orderRequiredTripped = true
      this.session = null
      if (!wasTripped) {
        this.notifyOrderRequiredListeners(this.orderRequiredMessage)
      }
      return {
        status: 'order_required',
        ...(this.orderRequiredMessage
          ? { message: this.orderRequiredMessage }
          : {}),
      }
    }

    // A forced refresh bypasses a cached token, never another refresh in this generation.
    if (this.inflightRefresh) return this.inflightRefresh

    if (
      !forceRefresh &&
      this.session &&
      this.session.expiresAtMs - this.nowMs() > TOKEN_REFRESH_LEAD_MS
    ) {
      return { status: 'enabled', session: this.session }
    }

    const requestGeneration = this.generation
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null
    this.inflightController = controller

    const pending = withChatDeadline(
      CHAT_REQUEST_TIMEOUT_MS,
      signal => requestChatSession(this.fetchImpl, signal, { syncAuthHint: false }),
      controller?.signal
    )
      .then((result): ChatSessionProbeResult => {
        if (
          requestGeneration !== this.generation ||
          controller?.signal.aborted
        ) {
          return { status: 'unauthenticated' }
        }
        if (result.status === 'enabled') {
          this.orderRequiredTripped = false
          this.orderRequiredMessage = undefined
          this.session = result.session
          setLiveChatAuthHint(true, this.storage)
          setLiveChatEligibilityHint(true, this.storage)
        } else if (result.status === 'order_required') {
          const wasTripped = this.orderRequiredTripped
          this.session = null
          this.orderRequiredTripped = true
          this.orderRequiredMessage = result.message
          setLiveChatAuthHint(true, this.storage)
          setLiveChatEligibilityHint(false, this.storage)
          if (!wasTripped) {
            this.notifyOrderRequiredListeners(result.message)
          }
        } else if (result.status === 'unauthenticated') {
          this.session = null
          this.orderRequiredTripped = false
          this.orderRequiredMessage = undefined
          setLiveChatAuthHint(false, this.storage)
          setLiveChatEligibilityHint(null, this.storage)
        } else if (result.status === 'disabled' || result.status === 'forbidden') {
          this.session = null
        }
        return result
      })
      .catch((err): ChatSessionProbeResult => {
        if (
          requestGeneration !== this.generation ||
          controller?.signal.aborted ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          return { status: 'unauthenticated' }
        }
        return { status: 'unavailable' }
      })

    this.inflightRefresh = pending
    try {
      return await pending
    } finally {
      if (this.inflightRefresh === pending) {
        this.inflightRefresh = null
      }
      if (this.inflightController === controller) {
        this.inflightController = null
      }
    }
  }

  async fetchAuthorized(
    path: string,
    init: RequestInit = {},
    allowRetry = true
  ): Promise<Response> {
    const requestGeneration = this.generation
    const checkCurrent = () => {
      if (init.signal?.aborted || requestGeneration !== this.generation) {
        throw new DOMException('Chat request cancelled', 'AbortError')
      }
    }
    const requireSession = (result: ChatSessionProbeResult): ActiveChatSession => {
      checkCurrent()
      switch (result.status) {
        case 'enabled':
          return result.session
        case 'order_required':
          throw new LiveChatApiError(403, 'LIVE_CHAT_ORDER_REQUIRED', result.message)
        case 'unauthenticated':
          throw new LiveChatApiError(401, 'AUTH_REQUIRED')
        case 'forbidden':
          throw new LiveChatApiError(403, 'CHAT_FORBIDDEN')
        default:
          throw new LiveChatApiError(503, 'CHAT_UNAVAILABLE')
      }
    }
    const send = async (session: ActiveChatSession) => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${session.token}`)
      const response = await this.fetchImpl(`${session.apiBaseUrl}/v1/chat${path}`, {
        ...init,
        headers,
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      })
      checkCurrent()
      return response
    }

    checkCurrent()
    const session = requireSession(await this.ensureSession())
    const response = await send(session)
    if (response.status !== 401 || !allowRetry) return response

    // A late 401 may arrive after the other requests already replaced this session.
    checkCurrent()
    if (this.session && this.session !== session) return send(this.session)
    return send(requireSession(await this.ensureSession(true)))
  }

  /**
   * Synchronous best-effort keepalive POST using the already-active session token.
   * Designed for `pagehide`, unmount, and pre-logout `leaving: true` presence updates.
   */
  sendKeepalive(path: string, body: unknown): boolean {
    const active = this.session
    if (!active) return false
    try {
      void this.fetchImpl(`${active.apiBaseUrl}/v1/chat${path}`, {
        method: 'POST',
        keepalive: true,
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: {
          Authorization: `Bearer ${active.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }).catch(() => {})
      return true
    } catch {
      return false
    }
  }
}

async function parseErrorResponse(response: Response): Promise<LiveChatApiError> {
  let code = `HTTP_${response.status}`
  try {
    const json = (await response.json()) as { code?: unknown }
    if (typeof json?.code === 'string' && json.code.trim()) {
      code = json.code.trim()
    }
  } catch {
    // Ignore non-JSON error responses.
  }
  return new LiveChatApiError(response.status, code)
}

export async function fetchChatBootstrap(
  manager: LiveChatTokenManager,
  signal?: AbortSignal,
  options?: { video?: boolean; readVersion?: boolean }
): Promise<ChatBootstrap> {
  const params = new URLSearchParams()
  if (options?.video ?? true) params.set('video', '1')
  if (options?.readVersion ?? true) params.set('read_version', '1')
  params.set('attribution', '1')
  const generation = manager.currentGeneration
  const qs = params.toString()
  const bootstrap = await withChatDeadline(BOOTSTRAP_TIMEOUT_MS, async requestSignal => {
    const response = await manager.fetchAuthorized(`/bootstrap${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      signal: requestSignal,
    })
    if (!response.ok) throw await parseErrorResponse(response)
    return chatBootstrap.parse(await response.json())
  }, signal)
  if (!signal?.aborted && manager.currentGeneration === generation) {
    manager.attributionEnabled = bootstrap.attribution === true
  }
  return bootstrap
}

export async function fetchChatMessages(
  manager: LiveChatTokenManager,
  options: {
    channel?: LiveChatChannelFilter
    aroundMessageId?: string
    newerThanSeq?: string
    beforeSeq?: string
    afterSeq?: string
    limit?: number
    signal?: AbortSignal
  } = {}
): Promise<ChatPage> {
  const params = new URLSearchParams()
  if (options.channel && options.channel !== 'all') {
    params.set('channel', options.channel)
  }
  if (options.aroundMessageId) params.set('around_message_id', options.aroundMessageId)
  if (options.newerThanSeq) params.set('newer_than_seq', options.newerThanSeq)
  if (options.beforeSeq) {
    params.set('before_seq', options.beforeSeq)
  }
  if (options.afterSeq) {
    params.set('after_seq', options.afterSeq)
  }
  if (options.limit) {
    params.set('limit', String(options.limit))
  }
  const qs = params.toString()
  return withChatDeadline(CHAT_REQUEST_TIMEOUT_MS, async signal => {
    const response = await manager.fetchAuthorized(
      `/messages${qs ? `?${qs}` : ''}`,
      { method: 'GET', signal }
    )
    if (!response.ok) throw await parseErrorResponse(response)
    return chatPage.parse(await response.json())
  }, options.signal)
}

function chatTracking() {
  try {
    const { pathname, origin, protocol } = window.location
    if (!pathname || isLiveChatPaymentRoute(pathname) || blockedChatAttributionPath(pathname)) return {}
    // Use the existing cookie parser and logout isolation rules, with a single
    // read-only snapshot. A blocked cookie jar must not revive in-memory IDs.
    const header = document.cookie
    const snapshot = getAttributionSnapshot({
      readCookieHeader: () => header,
      writeCookie: () => {},
      isSecureContext: () => protocol === 'https:',
    })
    const touch = snapshot.last_touch ?? snapshot.first_touch
    const landing = touch?.landing_page
    return sanitizeChatTracking({
      ...touch,
      anonymous_id: snapshot.anonymous_id,
      landing_page: landing?.startsWith('/') ? origin + landing : landing,
    }, origin + pathname)
  } catch {
    return {}
  }
}

export async function sendChatMessage(
  manager: LiveChatTokenManager,
  payload: ChatSend,
  signal?: AbortSignal
): Promise<OmniChatMessage> {
  const host = typeof window === 'undefined' ? '' : window.location.host.slice(0, 120)
  const response = await manager.fetchAuthorized('/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': payload.client_message_id,
    },
    body: JSON.stringify({
      ...payload,
      context: {
        orderId: payload.context?.orderId,
        productId: payload.context?.productId,
        client_platform: 'web',
        ...(host ? { client_origin: host } : {}),
        ...(manager.attributionEnabled ? chatTracking() : {}),
      },
    }),
    signal,
  })
  if (!response.ok) throw await parseErrorResponse(response)
  return omniChatMessage.parse(await response.json())
}

export async function updateChatMessageReaction(
  manager: LiveChatTokenManager,
  messageId: string,
  payload: ChatReactionRequest,
  signal?: AbortSignal
): Promise<ChatReactionResponse> {
  const response = await manager.fetchAuthorized(
    `/messages/${encodeURIComponent(messageId)}/reaction`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }
  )
  if (!response.ok) throw await parseErrorResponse(response)
  return chatReactionResponse.parse(await response.json())
}

export async function editChatMessage(
  manager: LiveChatTokenManager,
  messageId: string,
  payload: ChatEditRequest,
  signal?: AbortSignal
): Promise<ChatEditResponse> {
  const response = await manager.fetchAuthorized(
    `/messages/${encodeURIComponent(messageId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }
  )
  if (!response.ok) throw await parseErrorResponse(response)
  return chatEditResponse.parse(await response.json())
}

export async function recallChatMessage(
  manager: LiveChatTokenManager,
  messageId: string,
  signal?: AbortSignal
): Promise<ChatRecallResponse> {
  const response = await manager.fetchAuthorized(
    `/messages/${encodeURIComponent(messageId)}/recall`,
    {
      method: 'POST',
      signal,
    }
  )
  if (!response.ok) throw await parseErrorResponse(response)
  return chatRecallResponse.parse(await response.json())
}

export async function markChatRead(
  manager: LiveChatTokenManager,
  input:
    | string
    | {
        lastReadSequenceId: string
        seenLiveChatMessageId?: string
        clientPlatform?: LiveChatClientPlatform
      },
  signal?: AbortSignal
): Promise<{ lastReadSequenceId: string; unreadCount: number; version?: string }> {
  const body =
    typeof input === 'string'
      ? { last_read_sequence_id: input, client_platform: 'web' as const }
      : {
          last_read_sequence_id: input.lastReadSequenceId,
          ...(input.seenLiveChatMessageId
            ? { seen_live_chat_message_id: input.seenLiveChatMessageId }
            : {}),
          client_platform: input.clientPlatform ?? ('web' as const),
        }
  const response = await manager.fetchAuthorized('/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) throw await parseErrorResponse(response)
  return chatReadResponse.parse(await response.json())
}

export async function sendChatPresence(
  manager: LiveChatTokenManager,
  payload: ChatPresenceRequest,
  options?: { keepalive?: boolean; signal?: AbortSignal }
): Promise<{ ok: boolean; status?: number }> {
  if (options?.keepalive) {
    return { ok: manager.sendKeepalive('/presence', payload) }
  }
  try {
    const response = await manager.fetchAuthorized(
      '/presence',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: options?.signal,
      },
      false
    )
    if (!response.ok) {
      return { ok: false, status: response.status }
    }
    const parsed = chatPresenceResponse.safeParse(await response.json())
    return { ok: parsed.success, status: response.status }
  } catch {
    return { ok: false }
  }
}

export async function prepareChatUpload(
  manager: LiveChatTokenManager,
  input: ChatUploadPrepare,
  signal?: AbortSignal
): Promise<{
  uploadId: string
  putUrl: string
  headers: { 'Content-Type': ChatUploadPrepare['mime_type']; 'If-None-Match': '*' }
}> {
  const response = await manager.fetchAuthorized('/media/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  })
  if (!response.ok) throw await parseErrorResponse(response)
  const parsed = chatUploadPrepared.parse(await response.json())
  const safePutUrl = sanitizeLiveChatUrl(parsed.putUrl, { allowLoopbackHttp: true })
  if (!safePutUrl) {
    throw new LiveChatApiError(502, 'UPLOAD_URL_INVALID')
  }
  return { ...parsed, putUrl: safePutUrl }
}

export function uploadBlobToPresignedUrl(
  putUrl: string,
  headers: Record<string, string>,
  blob: Blob,
  options?: {
    onProgress?: (percent: number) => void
    signal?: AbortSignal
    fetchImpl?: typeof fetch
    timeoutMs?: number
  }
): Promise<void> {
  const safePutUrl = sanitizeLiveChatUrl(putUrl, { allowLoopbackHttp: true })
  if (!safePutUrl) {
    return Promise.reject(new LiveChatApiError(400, 'UPLOAD_URL_INVALID'))
  }

  if (typeof XMLHttpRequest !== 'undefined' && !options?.fetchImpl) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', safePutUrl, true)
      xhr.timeout = options?.timeoutMs ?? 60_000

      for (const [key, value] of Object.entries(headers)) {
        xhr.setRequestHeader(key, value)
      }

      const onAbort = () => {
        xhr.abort()
        reject(new DOMException('Upload aborted', 'AbortError'))
      }

      if (options?.signal) {
        if (options.signal.aborted) {
          reject(new DOMException('Upload aborted', 'AbortError'))
          return
        }
        options.signal.addEventListener('abort', onAbort, { once: true })
      }

      const cleanup = () => {
        options?.signal?.removeEventListener('abort', onAbort)
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          options?.onProgress?.(Math.min(99, Math.round((evt.loaded / evt.total) * 100)))
        }
      }

      xhr.onload = () => {
        cleanup()
        if (xhr.status >= 200 && xhr.status < 300) {
          options?.onProgress?.(100)
          resolve()
        } else {
          reject(new LiveChatApiError(xhr.status || 500, 'UPLOAD_FAILED'))
        }
      }

      xhr.onerror = () => {
        cleanup()
        reject(new LiveChatApiError(0, 'UPLOAD_NETWORK_ERROR'))
      }

      xhr.ontimeout = () => {
        cleanup()
        reject(new LiveChatApiError(408, 'UPLOAD_TIMEOUT'))
      }

      xhr.send(blob)
    })
  }

  const impl = options?.fetchImpl ?? fetch
  return impl(safePutUrl, {
    method: 'PUT',
    headers,
    body: blob,
    signal: options?.signal,
    referrerPolicy: 'no-referrer',
  }).then((res) => {
    if (!res.ok) {
      throw new LiveChatApiError(res.status, 'UPLOAD_FAILED')
    }
    options?.onProgress?.(100)
  })
}

export async function completeChatUpload(
  manager: LiveChatTokenManager,
  uploadId: string,
  signal?: AbortSignal
): Promise<{ uploadId: string; type: string; mimeType: string; sizeBytes: number }> {
  const response = await manager.fetchAuthorized(
    `/media/${encodeURIComponent(uploadId)}/complete`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    }
  )
  if (!response.ok) throw await parseErrorResponse(response)
  return response.json() as Promise<{
    uploadId: string
    type: string
    mimeType: string
    sizeBytes: number
  }>
}

export interface ChatMediaPlaybackUrlResult {
  url: string
  expiresAt: string
  expiresAtMs: number
  mimeType: string
  type: 'image' | 'video' | 'file'
}

/**
 * Fetches a short-lived (300s) streaming URL for a private customer or external video/media item.
 * Never appends JWTs to the returned URL and never buffers video into a full Blob.
 */
export async function fetchChatMediaPlaybackUrl(
  manager: LiveChatTokenManager,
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
  if (!response.ok) throw await parseErrorResponse(response)
  const parsed = chatMediaUrlResponse.parse(await response.json())
  const safeUrl = sanitizeLiveChatUrl(parsed.url, { allowLoopbackHttp: true })
  if (!safeUrl) {
    throw new LiveChatApiError(502, 'MEDIA_URL_INVALID')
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

export async function fetchPrivateMediaObjectUrl(
  manager: LiveChatTokenManager,
  uploadId: string,
  signal?: AbortSignal
): Promise<string> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer =
    controller && typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), CHAT_REQUEST_TIMEOUT_MS)
      : null
  const onOuterAbort = () => controller?.abort()
  signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    const response = await manager.fetchAuthorized(
      `/media/${encodeURIComponent(uploadId)}`,
      {
        method: 'GET',
        redirect: 'follow',
        signal: controller?.signal ?? signal,
      }
    )
    if (!response.ok) throw await parseErrorResponse(response)
    const blob = await response.blob()
    if (!blob || blob.size === 0) {
      throw new LiveChatApiError(404, 'MEDIA_UNAVAILABLE')
    }
    return URL.createObjectURL(blob)
  } finally {
    if (timer !== null) clearTimeout(timer)
    signal?.removeEventListener('abort', onOuterAbort)
  }
}

export interface ParsedSseFrame {
  id?: string
  event?: string
  data: string
}

/**
 * Pure incremental SSE frame parser for `fetch` ReadableStream chunks.
 */
export function createSseFrameParser(onFrame: (frame: ParsedSseFrame) => void) {
  let buffer = ''
  let currentId: string | undefined
  let currentEvent: string | undefined
  let dataLines: string[] = []

  const flushFrame = () => {
    if (dataLines.length > 0) {
      onFrame({
        ...(currentId !== undefined ? { id: currentId } : {}),
        ...(currentEvent !== undefined ? { event: currentEvent } : {}),
        data: dataLines.join('\n'),
      })
    }
    currentId = undefined
    currentEvent = undefined
    dataLines = []
  }

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '') {
      flushFrame()
      return
    }
    if (line.startsWith(':')) {
      return
    }
    const colonIdx = line.indexOf(':')
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    if (field === 'id') {
      currentId = value
    } else if (field === 'event') {
      currentEvent = value
    } else if (field === 'data') {
      dataLines.push(value)
    }
  }

  return {
    push(chunk: string) {
      buffer += chunk
      let newlineIdx = buffer.indexOf('\n')
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx)
        buffer = buffer.slice(newlineIdx + 1)
        processLine(line)
        newlineIdx = buffer.indexOf('\n')
      }
    },
    end() {
      if (buffer.length > 0) {
        processLine(buffer)
        buffer = ''
      }
      flushFrame()
    },
  }
}

export async function consumeChatEventStream(
  manager: LiveChatTokenManager,
  options: {
    sinceSeq?: string
    lastEventId?: string
    surface?: LiveChatPresenceSurface
    visibility?: LiveChatPresenceVisibility
    clientPlatform?: LiveChatClientPlatform
    readVersion?: boolean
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
  if (options.readVersion) {
    params.set('read_version', '1')
  }
  if (!options.lastEventId && options.sinceSeq) {
    params.set('since_seq', options.sinceSeq)
  }
  if (options.surface) {
    params.set('surface', options.surface)
  }
  if (options.visibility) {
    params.set('visibility', options.visibility)
  }
  if (options.clientPlatform) {
    params.set('client_platform', options.clientPlatform)
  }
  const qs = params.toString()
  const query = qs ? `?${qs}` : ''

  const response = await manager.fetchAuthorized(`/stream${query}`, {
    method: 'GET',
    headers,
    signal: options.signal,
  })

  if (!response.ok) {
    throw await parseErrorResponse(response)
  }

  if (!response.body) {
    throw new LiveChatApiError(502, 'STREAM_BODY_MISSING')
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
