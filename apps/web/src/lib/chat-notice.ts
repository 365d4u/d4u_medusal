import { liveChatKey } from '@d4u/contracts/live-chat'
import { chatNoticeResponse, chatNoticeToken } from '@d4u/contracts/live-chat-outbound'

const key = 'd4u.chat.focusMessageId'

export async function readChatNotice(token: string, signal?: AbortSignal) {
  if (!chatNoticeToken.safeParse(token).success) return { state: 'invalid' } as const
  const result = await fetch('/account/api/chat-notice/' + token, {
    cache: 'no-store', credentials: 'same-origin', signal, referrerPolicy: 'no-referrer',
  })
  if (!result.ok) throw Error('Notice unavailable')
  return chatNoticeResponse.parse(await result.json())
}

export function rememberChatFocus(messageId: string | null) {
  try {
    sessionStorage.removeItem(key)
    if (messageId) sessionStorage.setItem(key, JSON.stringify({
      id: liveChatKey.parse(messageId), expires: Date.now() + 60_000,
    }))
  } catch {
    // Storage can be disabled. Still open Messages.
  }
}

export function consumeChatFocus(): string | null {
  try {
    const raw = sessionStorage.getItem(key)
    sessionStorage.removeItem(key)
    if (raw) {
      const { id, expires } = JSON.parse(raw)
      if (typeof expires === 'number' && expires > Date.now()) return liveChatKey.parse(id)
    }
  } catch {
    // Ignore malformed or expired navigation hints.
  }
  return null
}
