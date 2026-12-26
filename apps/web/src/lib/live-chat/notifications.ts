import type { OmniChatMessage } from './types'

export const LIVE_CHAT_DESKTOP_NOTIF_STORAGE_KEY = 'd4u_live_chat_desktop_notif_v1'
export const LIVE_CHAT_SOUND_STORAGE_KEY = 'd4u_live_chat_sound_v1'
export const LIVE_CHAT_NOTIFICATION_TAG = 'd4u-live-chat'

const UNREAD_TITLE_PREFIX_PATTERN = /^(?:\(\d+\)\s+New messages?\s+·\s+)+/

export type DesktopNotificationUiState = 'unsupported' | 'blocked' | 'on' | 'off'

export function isIncomingSupportMessage(
  message: Pick<OmniChatMessage, 'senderRole' | 'direction'> | null | undefined
): boolean {
  if (!message) return false
  return message.senderRole === 'support' && message.direction === 'outbound'
}

export function stripUnreadTitlePrefix(title: string): string {
  if (typeof title !== 'string') return ''
  return title.replace(UNREAD_TITLE_PREFIX_PATTERN, '')
}

export function formatUnreadDocumentTitle(
  baseTitle: string,
  unreadCount: number
): string {
  const cleanBase = stripUnreadTitlePrefix(baseTitle).trim()
  const count = Math.max(0, Math.floor(unreadCount))
  if (count <= 0) return cleanBase
  const label = count === 1 ? 'New message' : 'New messages'
  return cleanBase ? `(${count}) ${label} · ${cleanBase}` : `(${count}) ${label}`
}

export function formatNotificationPreviewText(
  message: Pick<OmniChatMessage, 'text' | 'attachments'>
): string {
  const trimmed =
    typeof message.text === 'string'
      ? message.text.replace(/\s+/g, ' ').trim()
      : ''
  if (trimmed) {
    return trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed
  }
  if (message.attachments?.some((att) => att.type === 'video')) {
    return 'Sent a video'
  }
  if (message.attachments?.some((att) => att.type === 'image')) {
    return 'Sent a photo'
  }
  if (message.attachments && message.attachments.length > 0) {
    return 'Sent an attachment'
  }
  return 'New message from 365D4U Support'
}

function resolveStorage(
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readDesktopNotificationsEnabled(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage
            } catch {
              return null
            }
          })()
        : null
  if (!target) return false
  try {
    return target.getItem(LIVE_CHAT_DESKTOP_NOTIF_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function writeDesktopNotificationsEnabled(
  enabled: boolean,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): void {
  const target = resolveStorage(storage)
  if (!target) return
  try {
    target.setItem(LIVE_CHAT_DESKTOP_NOTIF_STORAGE_KEY, enabled ? '1' : '0')
  } catch {
    // Ignore restricted storage environments.
  }
}

export function readMessageSoundEnabled(
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage
            } catch {
              return null
            }
          })()
        : null
  if (!target) return true
  try {
    return target.getItem(LIVE_CHAT_SOUND_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

export function writeMessageSoundEnabled(
  enabled: boolean,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): void {
  const target = resolveStorage(storage)
  if (!target) return
  try {
    target.setItem(LIVE_CHAT_SOUND_STORAGE_KEY, enabled ? '1' : '0')
  } catch {
    // Ignore restricted storage environments.
  }
}

export function getDesktopNotificationUiState(
  preferenceEnabled: boolean,
  notificationApi?: { permission?: string } | null
): DesktopNotificationUiState {
  const api =
    notificationApi !== undefined
      ? notificationApi
      : typeof Notification !== 'undefined'
        ? Notification
        : null
  if (!api) return 'unsupported'
  if (api.permission === 'denied') return 'blocked'
  if (api.permission === 'granted' && preferenceEnabled) return 'on'
  return 'off'
}

export interface NotificationDeduper {
  seed: (ids: readonly string[]) => void
  markAndCheckNew: (id: string) => boolean
  has: (id: string) => boolean
  clear: () => void
}

export function createNotificationDeduper(maxEntries = 200): NotificationDeduper {
  const seen = new Set<string>()
  const add = (id: string) => {
    if (!id) return
    if (seen.has(id)) return
    seen.add(id)
    while (seen.size > maxEntries) {
      const oldest = seen.values().next().value as string | undefined
      if (!oldest) break
      seen.delete(oldest)
    }
  }
  return {
    seed(ids) {
      for (const id of ids) add(id)
    },
    markAndCheckNew(id) {
      if (!id || seen.has(id)) return false
      add(id)
      return true
    },
    has(id) {
      return seen.has(id)
    },
    clear() {
      seen.clear()
    },
  }
}

export interface DesktopNotificationConstructorLike {
  readonly permission: string
  new (
    title: string,
    options?: { body?: string; tag?: string }
  ): {
    onclick: ((event: unknown) => void) | null
    close: () => void
  }
}

/**
 * Triggers a browser desktop notification strictly when the page is in the background (`hidden`),
 * browser permission is already `'granted'`, and the customer opted in.
 * NEVER calls `Notification.requestPermission()`.
 */
export function maybeShowDesktopChatNotification(options: {
  message: Pick<OmniChatMessage, 'text' | 'attachments'>
  isDocumentHidden: boolean
  preferenceEnabled: boolean
  onOpenChat: () => void
  NotificationImpl?: DesktopNotificationConstructorLike | null
  focusWindow?: () => void
}): boolean {
  if (!options.isDocumentHidden || !options.preferenceEnabled) return false
  const NotifCtor =
    options.NotificationImpl !== undefined
      ? options.NotificationImpl
      : typeof Notification !== 'undefined'
        ? (Notification as unknown as DesktopNotificationConstructorLike)
        : null
  if (!NotifCtor || NotifCtor.permission !== 'granted') return false

  try {
    const instance = new NotifCtor('365D4U Support', {
      body: formatNotificationPreviewText(options.message),
      tag: LIVE_CHAT_NOTIFICATION_TAG,
    })
    instance.onclick = () => {
      try {
        if (options.focusWindow) {
          options.focusWindow()
        } else if (typeof window !== 'undefined') {
          window.focus()
        }
      } catch {
        // Ignore focus errors.
      }
      try {
        instance.close()
      } catch {
        // Ignore close errors.
      }
      options.onOpenChat()
    }
    return true
  } catch {
    return false
  }
}

let sharedAudioCtx: AudioContext | null = null

/**
 * Synthesizes a subtle, warm two-tone harmonic chime via Web Audio API.
 * Zero external audio assets; silently no-ops under autoplay restrictions or unsupported browsers.
 */
export function playSoftMessageChime(): boolean {
  if (typeof window === 'undefined') return false
  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext
  if (!AudioCtxCtor) return false

  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtxCtor()
    }
    const ctx = sharedAudioCtx
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    const now = ctx.currentTime
    const notes = [
      { freq: 880, start: 0, dur: 0.12, peak: 0.032 },
      { freq: 1174.66, start: 0.085, dur: 0.16, peak: 0.028 },
    ]
    for (const note of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(note.freq, now + note.start)
      gain.gain.setValueAtTime(0.0001, now + note.start)
      gain.gain.exponentialRampToValueAtTime(note.peak, now + note.start + 0.018)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + note.start)
      osc.stop(now + note.start + note.dur + 0.01)
    }
    return true
  } catch {
    return false
  }
}
