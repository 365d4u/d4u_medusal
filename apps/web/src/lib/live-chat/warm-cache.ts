import type { LiveChatTokenManager } from './client'
import { computeMaxSequenceId } from './guards'
import type {
  ChatBootstrap,
  ClientChatMessage,
  LiveChatChannelFilter,
} from './types'

export interface CachedChannelSnapshot {
  messages: ClientChatMessage[]
  hasMore: boolean
  updatedAtMs: number
}

export interface LiveChatWarmSnapshot {
  generation: number
  bootstrap: ChatBootstrap | null
  channels: Map<LiveChatChannelFilter, CachedChannelSnapshot>
  maxSeq: string
  lastEventId?: string
}

const MAX_CACHED_MESSAGES_PER_CHANNEL = 300
const warmCacheByManager = new WeakMap<LiveChatTokenManager, LiveChatWarmSnapshot>()

function ensureSnapshot(
  tokenManager: LiveChatTokenManager
): LiveChatWarmSnapshot {
  const gen = tokenManager.currentGeneration
  const existing = warmCacheByManager.get(tokenManager)
  if (existing && existing.generation === gen) {
    return existing
  }
  const fresh: LiveChatWarmSnapshot = {
    generation: gen,
    bootstrap: null,
    channels: new Map(),
    maxSeq: '0',
  }
  warmCacheByManager.set(tokenManager, fresh)
  return fresh
}

export function getLiveChatWarmSnapshot(
  tokenManager: LiveChatTokenManager | null | undefined
): LiveChatWarmSnapshot | null {
  if (!tokenManager) return null
  const existing = warmCacheByManager.get(tokenManager)
  if (!existing || existing.generation !== tokenManager.currentGeneration) {
    return null
  }
  return existing
}

export function getWarmChannelSnapshot(
  tokenManager: LiveChatTokenManager | null | undefined,
  channel: LiveChatChannelFilter
): CachedChannelSnapshot | null {
  const snap = getLiveChatWarmSnapshot(tokenManager)
  if (!snap) return null
  return snap.channels.get(channel) ?? null
}

export function setWarmBootstrapSnapshot(
  tokenManager: LiveChatTokenManager,
  bootstrap: ChatBootstrap,
  expectedGeneration = tokenManager.currentGeneration
): void {
  if (tokenManager.currentGeneration !== expectedGeneration) return
  const snap = ensureSnapshot(tokenManager)
  snap.bootstrap = bootstrap
}

export function setWarmChannelSnapshot(
  tokenManager: LiveChatTokenManager,
  channel: LiveChatChannelFilter,
  data: {
    messages: readonly ClientChatMessage[]
    hasMore: boolean
    lastEventId?: string
  },
  expectedGeneration = tokenManager.currentGeneration
): void {
  if (tokenManager.currentGeneration !== expectedGeneration) return
  const snap = ensureSnapshot(tokenManager)
  // Keep newest bounded slice in memory when drawer unmounts so reopening stays instant and memory-bounded.
  const bounded =
    data.messages.length > MAX_CACHED_MESSAGES_PER_CHANNEL
      ? data.messages.slice(data.messages.length - MAX_CACHED_MESSAGES_PER_CHANNEL)
      : [...data.messages]
  snap.channels.set(channel, {
    messages: bounded,
    hasMore:
      data.hasMore || data.messages.length > MAX_CACHED_MESSAGES_PER_CHANNEL,
    updatedAtMs: Date.now(),
  })
  const nextMax = computeMaxSequenceId(bounded)
  if (BigInt(nextMax) > BigInt(snap.maxSeq)) {
    snap.maxSeq = nextMax
  }
  if (data.lastEventId) {
    snap.lastEventId = data.lastEventId
  }
}

export function clearLiveChatWarmCache(
  tokenManager: LiveChatTokenManager | null | undefined
): void {
  if (!tokenManager) return
  warmCacheByManager.delete(tokenManager)
}
