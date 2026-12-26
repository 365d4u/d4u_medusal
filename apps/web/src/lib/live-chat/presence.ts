import { sendChatPresence, type LiveChatTokenManager } from './client'
import type {
  ChatPresenceRequest,
  LiveChatPresenceSurface,
  LiveChatPresenceVisibility,
} from './types'

export function readDocumentPresenceVisibility(): LiveChatPresenceVisibility {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return 'hidden'
  }
  return 'visible'
}

export interface PresenceReporter {
  setConnectionId: (
    connectionId: string | null,
    initial?: { surface: LiveChatPresenceSurface; visibility: LiveChatPresenceVisibility }
  ) => void
  getConnectionId: () => string | null
  reportState: (
    surface: LiveChatPresenceSurface,
    visibility: LiveChatPresenceVisibility,
    options?: { immediate?: boolean }
  ) => void
  reportLeaving: (surface: LiveChatPresenceSurface) => void
  dispose: () => void
}

/**
 * Lightweight deduplicating & burst-coalescing presence reporter for an active SSE stream.
 * - Never disconnects SSE on background transitions (`visibility: 'hidden'`).
 * - Deduplicates identical `(connectionId, surface, visibility)` payloads.
 * - Coalesces rapid bursts (default 150ms) to stay well below the 120/min server rate limit.
 * - Fires `leaving: true` immediately via `fetch(..., { keepalive: true })` on `pagehide`, logout, or close.
 */
export function createPresenceReporter(
  tokenManager: LiveChatTokenManager,
  options?: {
    debounceMs?: number
    sendImpl?: (
      manager: LiveChatTokenManager,
      payload: ChatPresenceRequest,
      opts?: { keepalive?: boolean }
    ) => Promise<{ ok: boolean; status?: number }> | void
  }
): PresenceReporter {
  const debounceMs = options?.debounceMs ?? 150
  const sendImpl = options?.sendImpl ?? sendChatPresence

  let connectionId: string | null = null
  let lastSentKey: string | null = null
  let pendingTimer: ReturnType<typeof setTimeout> | null = null
  let pendingState: {
    surface: LiveChatPresenceSurface
    visibility: LiveChatPresenceVisibility
  } | null = null
  let disposed = false

  const clearTimer = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer)
      pendingTimer = null
    }
  }

  const flush = (
    surface: LiveChatPresenceSurface,
    visibility: LiveChatPresenceVisibility
  ) => {
    if (disposed || !connectionId) return
    const nextKey = `${connectionId}:${surface}:${visibility}`
    if (nextKey === lastSentKey) return
    lastSentKey = nextKey
    void sendImpl(tokenManager, {
      connection_id: connectionId,
      surface,
      visibility,
      client_platform: 'web',
    })
  }

  return {
    setConnectionId(nextId, initial) {
      clearTimer()
      pendingState = null
      connectionId = nextId
      lastSentKey =
        nextId && initial ? `${nextId}:${initial.surface}:${initial.visibility}` : null
    },
    getConnectionId() {
      return connectionId
    },
    reportState(surface, visibility, opts) {
      if (disposed || !connectionId) return
      const nextKey = `${connectionId}:${surface}:${visibility}`
      if (nextKey === lastSentKey && pendingState === null) return

      if (opts?.immediate || debounceMs <= 0) {
        clearTimer()
        pendingState = null
        flush(surface, visibility)
        return
      }

      pendingState = { surface, visibility }
      if (pendingTimer === null) {
        pendingTimer = setTimeout(() => {
          pendingTimer = null
          const target = pendingState
          pendingState = null
          if (target) {
            flush(target.surface, target.visibility)
          }
        }, debounceMs)
      }
    },
    reportLeaving(surface) {
      clearTimer()
      pendingState = null
      const activeId = connectionId
      if (!activeId) return
      connectionId = null
      lastSentKey = null
      void sendImpl(
        tokenManager,
        {
          connection_id: activeId,
          surface,
          visibility: 'hidden',
          client_platform: 'web',
          leaving: true,
        },
        { keepalive: true }
      )
    },
    dispose() {
      disposed = true
      clearTimer()
      pendingState = null
      connectionId = null
      lastSentKey = null
    },
  }
}
