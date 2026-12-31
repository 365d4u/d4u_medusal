import { liveChatKey } from '@d4u/contracts/live-chat'
import {
  chatNoticeGuestInfo,
  chatNoticeResponse,
  chatNoticeToken,
  type ChatNoticeGuestInfo,
} from '@d4u/contracts/live-chat-outbound'

const FOCUS_STORAGE_KEY = 'd4u.chat.focusMessageId'
const NOTICE_HANDOFF_STORAGE_KEY = 'd4u.chat.noticeHandoff'
const NOTICE_HANDOFF_TTL_MS = 120_000

export type NoticeHandoffPayload =
  | { kind: 'token'; token: string }
  | { kind: 'invalid' }

export type ChatNoticeGuestLookupResult =
  | { ok: true; info: ChatNoticeGuestInfo }
  | { ok: false; kind: 'auth_error' }
  | { ok: false; kind: 'rate_limited'; retryAfterSeconds?: number }
  | { ok: false; kind: 'unavailable' }

export async function readChatNotice(token: string, signal?: AbortSignal) {
  if (!chatNoticeToken.safeParse(token).success) return { state: 'invalid' } as const
  const result = await fetch('/account/api/chat-notice/' + token, {
    cache: 'no-store', credentials: 'same-origin', signal, referrerPolicy: 'no-referrer',
  })
  if (!result.ok) throw Error('Notice unavailable')
  return chatNoticeResponse.parse(await result.json())
}

export async function readChatNoticeGuest(
  token: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
): Promise<ChatNoticeGuestLookupResult> {
  if (!chatNoticeToken.safeParse(token).success) {
    return {
      ok: true,
      info: { status: 'not_found', guest_access_mode: 'unavailable' },
    }
  }
  const fetchImpl = options?.fetchImpl ?? fetch
  try {
    const response = await fetchImpl(`/account/api/chat-notice/${token}/guest`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      signal: options?.signal,
    })

    if (response.status === 401) {
      return { ok: false, kind: 'auth_error' }
    }

    if (response.status === 429) {
      let retryAfterSeconds: number | undefined
      try {
        const body = (await response.json()) as { retry_after_seconds?: unknown }
        if (
          typeof body?.retry_after_seconds === 'number' &&
          Number.isFinite(body.retry_after_seconds) &&
          body.retry_after_seconds >= 0
        ) {
          retryAfterSeconds = Math.ceil(body.retry_after_seconds)
        }
      } catch {
        // Ignore malformed body.
      }
      if (retryAfterSeconds === undefined) {
        const rawHeader = response.headers.get('retry-after')?.trim()
        if (rawHeader && /^\d+$/.test(rawHeader)) {
          retryAfterSeconds = Number(rawHeader)
        }
      }
      return { ok: false, kind: 'rate_limited', retryAfterSeconds }
    }

    if (!response.ok) {
      return { ok: false, kind: 'unavailable' }
    }

    const parsed = chatNoticeGuestInfo.safeParse(await response.json())
    if (!parsed.success) {
      return { ok: false, kind: 'unavailable' }
    }
    return { ok: true, info: parsed.data }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err
    }
    return { ok: false, kind: 'unavailable' }
  }
}

export function rememberChatFocus(messageId: string | null) {
  try {
    sessionStorage.removeItem(FOCUS_STORAGE_KEY)
    if (messageId) sessionStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify({
      id: liveChatKey.parse(messageId), expires: Date.now() + 60_000,
    }))
  } catch {
    // Storage can be disabled. Still open Messages.
  }
}

export function consumeChatFocus(): string | null {
  try {
    const raw = sessionStorage.getItem(FOCUS_STORAGE_KEY)
    sessionStorage.removeItem(FOCUS_STORAGE_KEY)
    if (raw) {
      const { id, expires } = JSON.parse(raw)
      if (typeof expires === 'number' && expires > Date.now()) return liveChatKey.parse(id)
    }
  } catch {
    // Ignore malformed or expired navigation hints.
  }
  return null
}

/**
 * Stores a one-time short-lived notice handoff payload strictly in `sessionStorage`
 * (never `localStorage`, never URL query params) so `/account/messages/notice/[token]`
 * can replace-navigate to a clean `/` and open the homepage Live Chat drawer.
 */
export function rememberNoticeHandoff(
  token: string,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
  nowMs: number = Date.now()
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null
  if (!target) return false
  try {
    target.removeItem(NOTICE_HANDOFF_STORAGE_KEY)
    const valid = chatNoticeToken.safeParse(token).success
    const payload = valid
      ? { kind: 'token', token, expires: nowMs + NOTICE_HANDOFF_TTL_MS }
      : { kind: 'invalid', expires: nowMs + NOTICE_HANDOFF_TTL_MS }
    target.setItem(NOTICE_HANDOFF_STORAGE_KEY, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

/**
 * Non-consuming peek checking whether a valid, unexpired notice handoff payload
 * is currently waiting in `sessionStorage` so other auto-open surfaces (such as
 * URL-triggered `Message Us`) can yield to the notice drawer before it mounts.
 */
export function hasPendingNoticeHandoff(
  storage?: Pick<Storage, 'getItem'> | null,
  nowMs: number = Date.now()
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null
  if (!target) return false
  try {
    const raw = target.getItem(NOTICE_HANDOFF_STORAGE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as {
      kind?: unknown
      token?: unknown
      expires?: unknown
    }
    if (typeof parsed?.expires !== 'number' || parsed.expires <= nowMs) {
      return false
    }
    if (parsed.kind === 'invalid') return true
    return (
      parsed.kind === 'token' &&
      typeof parsed.token === 'string' &&
      chatNoticeToken.safeParse(parsed.token).success
    )
  } catch {
    return false
  }
}

/**
 * Reads and immediately removes the one-time notice handoff payload from `sessionStorage`.
 */
export function consumeNoticeHandoff(
  storage?: Pick<Storage, 'getItem' | 'removeItem'> | null,
  nowMs: number = Date.now()
): NoticeHandoffPayload | null {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null
  if (!target) return null
  try {
    const raw = target.getItem(NOTICE_HANDOFF_STORAGE_KEY)
    target.removeItem(NOTICE_HANDOFF_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      kind?: unknown
      token?: unknown
      expires?: unknown
    }
    if (typeof parsed?.expires !== 'number' || parsed.expires <= nowMs) {
      return null
    }
    if (parsed.kind === 'invalid') {
      return { kind: 'invalid' }
    }
    if (
      parsed.kind === 'token' &&
      typeof parsed.token === 'string' &&
      chatNoticeToken.safeParse(parsed.token).success
    ) {
      return { kind: 'token', token: parsed.token }
    }
    return { kind: 'invalid' }
  } catch {
    return null
  }
}
