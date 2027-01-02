'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  liveChatKey,
  liveChatMaxBytes,
  liveChatMaxVideoBytes,
  liveChatMime,
} from '@d4u/contracts/live-chat'
import {
  ImagePreprocessError,
  preprocessImageForDirectUpload,
} from '@/lib/browser-image-preprocess'
import {
  ALL_LIVE_CHAT_CHANNELS,
  DEFAULT_EDIT_RECALL_CONFIG,
  LiveChatApiError,
  LiveChatTokenManager,
  applyStreamEvent,
  buildApiMessageContext,
  clearChatMediaUrlCache,
  clearChatPlaybackUrlCache,
  completeChatUpload,
  computeEarliestSequenceId,
  computeMaxSequenceId,
  consumeChatEventStream,
  createClientMessageId,
  createMonotonicUnreadTracker,
  createPresenceReporter,
  editChatMessage,
  fetchChatBootstrap,
  fetchChatMediaPlaybackUrl,
  fetchChatMessages,
  fetchPrivateMediaObjectUrl,
  findVideoTransitionsToReady,
  getCachedChatMediaUrl,
  getCachedChatPlaybackUrl,
  getFriendlyMutationError,
  getLiveChatWarmSnapshot,
  getWarmChannelSnapshot,
  invalidateCachedChatPlaybackUrl,
  isIncomingSupportMessage,
  isLiveChatOrderRequiredError,
  markChatRead,
  markOptimisticFailed,
  mergeMessages,
  prepareChatUpload,
  readDocumentPresenceVisibility,
  recallChatMessage,
  rememberProductContextMeta,
  resolveOptimisticMessage,
  revokeCachedChatMediaUrl,
  runOptimisticReactionToggle,
  sanitizeProductContext,
  selectVisibleReadPayload,
  sendChatMessage,
  setCachedChatMediaUrl,
  setCachedChatPlaybackUrl,
  setWarmBootstrapSnapshot,
  setWarmChannelSnapshot,
  updateChatMessageReaction,
  uploadBlobToPresignedUrl,
  upsertOptimisticMessage,
  validateChatUploadBatch,
  type ChatBootstrap,
  type ChatReplyTo,
  type ClientChatMessage,
  type LiveChatChannel,
  type LiveChatChannelFilter,
  type LiveChatEditRecallConfig,
  type LiveChatMimeType,
  type LiveChatPendingUpload,
  type LiveChatProductContext,
  type OmniChatMessage,
} from '@/lib/live-chat'

const PAGE_LIMIT = 30
const POLL_FALLBACK_INTERVAL_MS = 5_000
const VIDEO_UPLOAD_TIMEOUT_MS = 240_000
const BACKOFF_SCHEDULE_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const

export type LiveChatConnectionState = 'connecting' | 'live' | 'reconnecting'

export interface UseOmniChatOptions {
  enabled: boolean
  tokenManager: LiveChatTokenManager
  initialChannel?: LiveChatChannelFilter
  onUnreadCountChange?: (count: number, version?: string | null) => void
  onSessionInvalid?: () => void
  onOrderRequired?: () => void
  onIncomingSupportMessage?: (message: OmniChatMessage) => void
  onKnownMessagesLoaded?: (messageIds: readonly string[]) => void
  onMessageDeleted?: (messageId: string) => void
}

export interface UseOmniChatResult {
  messages: ClientChatMessage[]
  channel: LiveChatChannelFilter
  setChannel: (next: LiveChatChannelFilter) => void
  availableChannels: readonly LiveChatChannel[]
  unreadCount: number
  hasMore: boolean
  loading: boolean
  loadingOlder: boolean
  error: string | null
  connectionState: LiveChatConnectionState
  pendingUploads: LiveChatPendingUpload[]
  maxAttachments: number
  maxUploadBytes: number
  maxVideoBytes: number
  maxVideos: number
  editRecall: LiveChatEditRecallConfig
  sendMessage: (input: {
    text?: string
    productContext?: LiveChatProductContext | null
    replyTo?: ChatReplyTo | null
    replyToMessageId?: string
  }) => Promise<boolean>
  retryMessage: (clientMessageId: string) => Promise<boolean>
  editMessage: (
    messageId: string,
    text: string
  ) => Promise<{ ok: boolean; error?: string }>
  recallMessage: (
    messageId: string
  ) => Promise<{ ok: boolean; error?: string }>
  toggleReaction: (messageId: string, emoji: string) => Promise<boolean>
  reactionError: string | null
  clearReactionError: () => void
  loadContext: (target: { aroundMessageId: string } | { newerThanSeq: string }) => Promise<void>
  newerCursor: string | null
  loadOlder: () => Promise<number>
  refresh: () => Promise<void>
  markVisibleRead: (visibleMessages: readonly ClientChatMessage[]) => Promise<void>
  addUploadFiles: (files: FileList | File[]) => Promise<void>
  retryPendingUpload: (localId: string) => Promise<void>
  removePendingUpload: (localId: string) => void
  clearUploadError: () => void
  uploadError: string | null
  resolveMediaUrl: (uploadId: string) => Promise<string>
  resolveVideoPlaybackUrl: (
    uploadId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<{ url: string; mimeType: string }>
}

interface FailedSendRecord {
  text?: string
  uploadIds: string[]
  context: { orderId?: string; productId?: string } | null
  productCard?: LiveChatProductContext
  replyToMessageId?: string
  replyTo?: ChatReplyTo
}

function getFriendlyChatError(err: unknown): string {
  if (err instanceof LiveChatApiError) {
    if (err.status === 429) {
      return 'You are sending messages too quickly. Please wait a moment and try again.'
    }
    if (err.status === 401 || err.status === 403) {
      return 'Your session expired. Please sign in again to continue.'
    }
    if (err.status === 409) {
      return 'Unable to match your conversation right now. Please try again shortly.'
    }
  }
  return 'Could not connect right now. Please try again in a moment.'
}

export function useOmniChat({
  enabled,
  tokenManager,
  initialChannel = 'all',
  onUnreadCountChange,
  onSessionInvalid,
  onOrderRequired,
  onIncomingSupportMessage,
  onKnownMessagesLoaded,
  onMessageDeleted,
}: UseOmniChatOptions): UseOmniChatResult {
  const initialWarmSnap = enabled ? getLiveChatWarmSnapshot(tokenManager) : null
  const initialChannelSnap = enabled
    ? getWarmChannelSnapshot(tokenManager, initialChannel)
    : null

  const [channel, setChannelState] = useState<LiveChatChannelFilter>(initialChannel)
  const [messages, setMessages] = useState<ClientChatMessage[]>(
    () => initialChannelSnap?.messages ?? []
  )
  const [availableChannels, setAvailableChannels] = useState<readonly LiveChatChannel[]>(() =>
    initialWarmSnap?.bootstrap?.channels && initialWarmSnap.bootstrap.channels.length > 0
      ? initialWarmSnap.bootstrap.channels
      : ALL_LIVE_CHAT_CHANNELS
  )
  const [unreadCount, setUnreadCount] = useState(
    () => initialWarmSnap?.bootstrap?.unreadCount ?? 0
  )
  const [hasMore, setHasMore] = useState(() => initialChannelSnap?.hasMore ?? false)
  const [loading, setLoading] = useState(
    () => enabled && initialChannelSnap === null
  )
  const [newerCursor, setNewerCursor] = useState<string | null>(null)
  const contextBusy = useRef(false)
  const contextActive = useRef(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connectionState, setConnectionState] =
    useState<LiveChatConnectionState>('connecting')
  const [pendingUploads, setPendingUploads] = useState<LiveChatPendingUpload[]>([])
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [reactionError, setReactionError] = useState<string | null>(null)
  const [uploadLimits, setUploadLimits] = useState<ChatBootstrap['uploads']>(
    () =>
      initialWarmSnap?.bootstrap?.uploads ?? {
        mimeTypes: [...liveChatMime.options],
        maxBytes: liveChatMaxBytes,
        maxAttachments: 5,
        maxVideoBytes: liveChatMaxVideoBytes,
        maxVideos: 1,
      }
  )
  const [editRecall, setEditRecall] = useState<LiveChatEditRecallConfig>(
    () => initialWarmSnap?.bootstrap?.editRecall ?? DEFAULT_EDIT_RECALL_CONFIG
  )

  const mountedRef = useRef(true)
  const channelRef = useRef<LiveChatChannelFilter>(channel)
  channelRef.current = channel
  const messagesRef = useRef<ClientChatMessage[]>(messages)
  messagesRef.current = messages
  const pendingUploadsRef = useRef<LiveChatPendingUpload[]>(pendingUploads)
  pendingUploadsRef.current = pendingUploads
  const maxSeqRef = useRef<string>(initialWarmSnap?.maxSeq ?? '0')
  const lastEventIdRef = useRef<string | undefined>(initialWarmSnap?.lastEventId)
  const lastMarkedReadSeqRef = useRef<string>('0')
  const lastSeenLiveChatSeqRef = useRef<string>('0')
  const unreadTrackerRef = useRef(createMonotonicUnreadTracker())
  const initialLoadRef = useRef<{
    controller: AbortController
    foreground: boolean
    resyncPending: boolean
  } | null>(null)
  const reactionSeqRef = useRef<Map<string, number>>(new Map())
  const reactionErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const failedSendsRef = useRef<Map<string, FailedSendRecord>>(new Map())
  const failedUploadFilesRef = useRef<
    Map<string, { file: File; mimeType: LiveChatMimeType; mediaType: 'image' | 'video' }>
  >(new Map())
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map())
  const mediaInflightRef = useRef<Map<string, Promise<string>>>(new Map())
  const videoUrlInflightRef = useRef<Map<string, Promise<{ url: string; mimeType: string }>>>(
    new Map()
  )
  const previewUrlsRef = useRef<Set<string>>(new Set())

  const onUnreadChangeRef = useRef(onUnreadCountChange)
  onUnreadChangeRef.current = onUnreadCountChange
  const onSessionInvalidRef = useRef(onSessionInvalid)
  onSessionInvalidRef.current = onSessionInvalid
  const onOrderRequiredRef = useRef(onOrderRequired)
  onOrderRequiredRef.current = onOrderRequired
  const onIncomingSupportMessageRef = useRef(onIncomingSupportMessage)
  onIncomingSupportMessageRef.current = onIncomingSupportMessage
  const onKnownMessagesLoadedRef = useRef(onKnownMessagesLoaded)
  onKnownMessagesLoadedRef.current = onKnownMessagesLoaded
  const onMessageDeletedRef = useRef(onMessageDeleted)
  onMessageDeletedRef.current = onMessageDeleted

  const updateUnread = useCallback((next: number, version?: string | null) => {
    const res = unreadTrackerRef.current.accept(next, version)
    if (res.accepted) {
      setUnreadCount(res.unreadCount)
      onUnreadChangeRef.current?.(res.unreadCount, version)
    }
  }, [])

  const evictMessageMediaCaches = useCallback((message: ClientChatMessage | undefined) => {
    if (!message) return
    for (const att of message.attachments) {
      revokeCachedChatMediaUrl(att.uploadId)
      invalidateCachedChatPlaybackUrl(att.uploadId)
      videoUrlInflightRef.current.delete(att.uploadId)
    }
    for (const preview of message.localPreviews ?? []) {
      revokeCachedChatMediaUrl(preview.uploadId)
      invalidateCachedChatPlaybackUrl(preview.uploadId)
      videoUrlInflightRef.current.delete(preview.uploadId)
      try {
        URL.revokeObjectURL(preview.objectUrl)
      } catch {
        // Ignore revoke errors.
      }
      previewUrlsRef.current.delete(preview.objectUrl)
    }
  }, [])

  const invalidateTransitionedVideoCaches = useCallback(
    (prevMessages: readonly ClientChatMessage[], incoming: readonly OmniChatMessage[]) => {
      const readyUploadIds = findVideoTransitionsToReady(prevMessages, incoming)
      if (readyUploadIds.length === 0) return
      const readySet = new Set(readyUploadIds)
      for (const uploadId of readyUploadIds) {
        invalidateCachedChatPlaybackUrl(uploadId)
        videoUrlInflightRef.current.delete(uploadId)
      }
      for (const msg of prevMessages) {
        for (const preview of msg.localPreviews ?? []) {
          if (!readySet.has(preview.uploadId)) continue
          try {
            URL.revokeObjectURL(preview.objectUrl)
          } catch {
            // Ignore revoke errors.
          }
          previewUrlsRef.current.delete(preview.objectUrl)
        }
      }
    },
    []
  )

  const syncMaxSeq = useCallback((list: readonly ClientChatMessage[]) => {
    const nextMax = computeMaxSequenceId(list)
    if (BigInt(nextMax) > BigInt(maxSeqRef.current)) {
      maxSeqRef.current = nextMax
    }
  }, [])

  // Cleanup local preview blob URLs and abort pending uploads on unmount.
  // Private media object URLs stay in the bounded session-scoped cache across drawer reopen/re-render
  // and are revoked on session invalidation/change.
  useEffect(() => {
    mountedRef.current = true
    const uploadControllers = uploadControllersRef.current
    const mediaInflight = mediaInflightRef.current
    const videoUrlInflight = videoUrlInflightRef.current
    const failedUploadFiles = failedUploadFilesRef.current
    const previewUrls = previewUrlsRef.current
    return () => {
      mountedRef.current = false
      for (const controller of uploadControllers.values()) {
        controller.abort()
      }
      uploadControllers.clear()
      mediaInflight.clear()
      videoUrlInflight.clear()
      failedUploadFiles.clear()
      for (const previewUrl of previewUrls) {
        try {
          URL.revokeObjectURL(previewUrl)
        } catch {
          // Ignore revoke errors.
        }
      }
      previewUrls.clear()
      if (reactionErrorTimerRef.current !== null) {
        clearTimeout(reactionErrorTimerRef.current)
        reactionErrorTimerRef.current = null
      }
    }
  }, [])

  const loadInitial = useCallback(
    async (targetChannel: LiveChatChannelFilter, silent = false) => {
      if (!enabled) return
      const reqGen = tokenManager.currentGeneration
      const previous = initialLoadRef.current
      // Repeated stream reconnects must not keep resetting the same page's deadline.
      if (silent && previous?.resyncPending) return
      // A reconnect replacing the first page inherits responsibility for its spinner and errors.
      const request = {
        controller: new AbortController(),
        foreground: !silent || Boolean(previous?.foreground),
        resyncPending: silent,
      }
      initialLoadRef.current = request
      previous?.controller.abort()
      const { signal } = request.controller
      const ownsLoad = () => mountedRef.current && initialLoadRef.current === request && !signal.aborted
      const isCurrent = () => ownsLoad() && tokenManager.currentGeneration === reqGen &&
        channelRef.current === targetChannel
      if (!silent) {
        setLoading(true)
        setError(null)
      }

      // Optional metadata has its own deadline. Never delay or discard a successful page.
      void fetchChatBootstrap(tokenManager, signal).then(boot => {
        if (!isCurrent()) return
        setWarmBootstrapSnapshot(tokenManager, boot, reqGen)
        setAvailableChannels(
          boot.channels.length > 0 ? boot.channels : ALL_LIVE_CHAT_CHANNELS
        )
        setUploadLimits(boot.uploads)
        setEditRecall(boot.editRecall ?? DEFAULT_EDIT_RECALL_CONFIG)
        updateUnread(boot.unreadCount, boot.version)
      }).catch(() => {
        // Keep cached/default metadata. Messages and the session manager enforce access.
      })

      try {
        const page = await fetchChatMessages(tokenManager, {
          channel: targetChannel,
          limit: PAGE_LIMIT,
          signal,
        })
        if (!isCurrent()) return
        if (!contextActive.current) setHasMore(page.hasMore)
        if (page.messages.length > 0) {
          onKnownMessagesLoadedRef.current?.(page.messages.map((m) => m.id))
        }
        setMessages((prev) => {
          if (!isCurrent()) return prev
          invalidateTransitionedVideoCaches(prev, page.messages)
          const base = silent ? prev : prev.filter((m) => Boolean(m.localStatus))
          const merged = mergeMessages(base, page.messages)
          syncMaxSeq(merged)
          if (!contextActive.current) setWarmChannelSnapshot(
            tokenManager,
            targetChannel,
            {
              messages: merged,
              hasMore: page.hasMore,
              lastEventId: lastEventIdRef.current,
            },
            reqGen
          )
          return merged
        })
        setError(null)
      } catch (err) {
        if (!isCurrent()) return
        if (isLiveChatOrderRequiredError(err)) {
          onOrderRequiredRef.current?.()
          return
        }
        if (err instanceof LiveChatApiError && err.status === 401) {
          onSessionInvalidRef.current?.()
          return
        }
        if (request.foreground) {
          setError(getFriendlyChatError(err))
        }
      } finally {
        if (ownsLoad()) {
          request.resyncPending = false
          request.foreground = false
          setLoading(false)
        }
      }
    },
    [enabled, invalidateTransitionedVideoCaches, syncMaxSeq, tokenManager, updateUnread]
  )

  const syncIncremental = useCallback(async () => {
    if (!enabled || !mountedRef.current || tokenManager.isOrderRequiredTripped) return
    const since = maxSeqRef.current
    const load = initialLoadRef.current
    const generation = tokenManager.currentGeneration
    const isCurrent = () => mountedRef.current && initialLoadRef.current === load &&
      generation === tokenManager.currentGeneration
    try {
      const [boot, page] = await Promise.all([
        fetchChatBootstrap(tokenManager).catch(() => null),
        since !== '0'
          ? fetchChatMessages(tokenManager, {
              channel: channelRef.current,
              afterSeq: since,
              limit: 50,
            })
          : fetchChatMessages(tokenManager, {
              channel: channelRef.current,
              limit: PAGE_LIMIT,
            }),
      ])
      if (!isCurrent()) return
      if (boot) {
        setEditRecall(boot.editRecall ?? DEFAULT_EDIT_RECALL_CONFIG)
        updateUnread(boot.unreadCount, boot.version)
      }
      if (page.messages.length > 0) {
        onKnownMessagesLoadedRef.current?.(page.messages.map((m) => m.id))
        setMessages((prev) => {
          invalidateTransitionedVideoCaches(prev, page.messages)
          const merged = mergeMessages(prev, page.messages)
          syncMaxSeq(merged)
          return merged
        })
      }
    } catch (err) {
      if (!isCurrent()) return
      if (isLiveChatOrderRequiredError(err)) {
        onOrderRequiredRef.current?.()
        return
      }
      if (err instanceof LiveChatApiError && err.status === 401) {
        onSessionInvalidRef.current?.()
      }
    }
  }, [enabled, invalidateTransitionedVideoCaches, syncMaxSeq, tokenManager, updateUnread])

  const setChannel = useCallback(
    (next: LiveChatChannelFilter) => {
      if (next === channelRef.current) return
      contextActive.current = false
      setNewerCursor(null)
      setChannelState(next)
      const cached = getWarmChannelSnapshot(tokenManager, next)
      if (cached) {
        setMessages(cached.messages)
        setHasMore(cached.hasMore)
        setLoading(false)
      } else {
        setMessages([])
        setHasMore(false)
        setLoading(true)
      }
      setReactionError(null)
    },
    [tokenManager]
  )

  // Persist active channel messages into the session-scoped warm cache so closing &
  // reopening the drawer renders history instantaneously (0ms) with zero skeleton flash.
  useEffect(() => {
    if (!enabled) return
    // Only a successful page above can establish that a channel is really empty.
    if (contextActive.current || messages.length === 0) return
    setWarmChannelSnapshot(tokenManager, channel, {
      messages,
      hasMore,
      lastEventId: lastEventIdRef.current,
    })
  }, [channel, enabled, hasMore, messages, tokenManager])

  // Load initial page whenever enabled or channel changes.
  // When warm cache already holds messages for this channel, paint immediately and sync silently.
  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    const cached = getWarmChannelSnapshot(tokenManager, channel)
    if (cached) setLoading(false)
    void loadInitial(channel, Boolean(cached))
    return () => {
      initialLoadRef.current?.controller.abort()
      initialLoadRef.current = null
    }
  }, [enabled, channel, loadInitial, tokenManager])

  // Real-time `chat` SSE stream + 3-state Presence (`online` / `away` / `offline`)
  // with exponential backoff reconnect + 5s polling fallback when disconnected.
  // Stays connected when tab goes to background (`visibility: 'hidden'`) and immediately
  // sends `leaving: true` on drawer close / unmount / `pagehide` so no zombie `chat` session lingers.
  useEffect(() => {
    if (!enabled || tokenManager.isOrderRequiredTripped) return

    let disposed = false
    let streamController: AbortController | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let attempt = 0
    let hadConnectedOnce = false
    let connected = false

    const presence = createPresenceReporter(tokenManager)

    const stopPolling = () => {
      if (pollTimer !== null) {
        clearInterval(pollTimer)
        pollTimer = null
      }
    }

    const startPolling = () => {
      if (pollTimer !== null || disposed || tokenManager.isOrderRequiredTripped) return
      pollTimer = setInterval(() => {
        if (disposed || tokenManager.isOrderRequiredTripped) {
          stopPolling()
          return
        }
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return
        }
        void syncIncremental()
      }, POLL_FALLBACK_INTERVAL_MS)
    }

    const scheduleReconnect = () => {
      if (disposed || tokenManager.isOrderRequiredTripped) {
        stopPolling()
        return
      }
      setConnectionState('reconnecting')
      startPolling()
      const baseDelay =
        BACKOFF_SCHEDULE_MS[Math.min(attempt, BACKOFF_SCHEDULE_MS.length - 1)]
      const jitter = Math.floor(Math.random() * 400)
      attempt += 1
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        void connect()
      }, baseDelay + jitter)
    }

    const connect = async () => {
      if (disposed || tokenManager.isOrderRequiredTripped) {
        stopPolling()
        return
      }
      streamController?.abort()
      const controller = new AbortController()
      streamController = controller
      if (!hadConnectedOnce) {
        setConnectionState('connecting')
      }
      const initialVisibility = readDocumentPresenceVisibility()

      try {
        await consumeChatEventStream(tokenManager, {
          lastEventId: lastEventIdRef.current,
          sinceSeq: maxSeqRef.current !== '0' ? maxSeqRef.current : undefined,
          surface: 'chat',
          visibility: initialVisibility,
          clientPlatform: 'web',
          readVersion: true,
          signal: controller.signal,
          onOpen: () => {
            if (disposed) return
            const wasReconnect = hadConnectedOnce
            hadConnectedOnce = true
            connected = true
            attempt = 0
            stopPolling()
            setConnectionState('live')
            if (wasReconnect) {
              // Refresh current page & unread count after reconnect to sync edits/deletions/statuses.
              void loadInitial(channelRef.current, true)
            }
          },
          onEvent: (event, eventId) => {
            if (disposed) return
            if (event.type === 'ready') {
              const liveVisibility = readDocumentPresenceVisibility()
              presence.setConnectionId(event.connection_id, {
                surface: 'chat',
                visibility: initialVisibility,
              })
              if (liveVisibility !== initialVisibility) {
                presence.reportState('chat', liveVisibility, { immediate: true })
              }
              return
            }
            if (eventId) {
              lastEventIdRef.current = eventId
            }
            if (event.type === 'message.upserted') {
              const seq = event.message.sequenceId
              if (BigInt(seq) > BigInt(maxSeqRef.current)) {
                maxSeqRef.current = seq
              }
              if (
                !event.message.isDeleted &&
                !event.message.isEdited &&
                isIncomingSupportMessage(event.message)
              ) {
                onIncomingSupportMessageRef.current?.(event.message)
              }
            }
            if (event.type === 'message.deleted') {
              const target = messagesRef.current.find((m) => m.id === event.id)
              evictMessageMediaCaches(target)
              onMessageDeletedRef.current?.(event.id)
            }
            if (event.type === 'unread.updated') {
              updateUnread(event.unreadCount, event.version)
              return
            }
            if (event.type === 'resync.required') {
              void loadInitial(channelRef.current, true)
              return
            }
            setMessages((prev) => {
              if (event.type === 'message.upserted') {
                invalidateTransitionedVideoCaches(prev, [event.message])
              }
              const reduced = applyStreamEvent(
                { messages: prev, unreadCount: 0, needsResync: false },
                event,
                channelRef.current
              )
              return reduced.messages
            })
          },
        })
        if (!disposed && !controller.signal.aborted) {
          scheduleReconnect()
        }
      } catch (err) {
        if (disposed || controller.signal.aborted) return
        if (isLiveChatOrderRequiredError(err)) {
          disposed = true
          stopPolling()
          presence.reportLeaving('chat')
          onOrderRequiredRef.current?.()
          return
        }
        if (err instanceof LiveChatApiError && err.status === 401) {
          presence.reportLeaving('chat')
          onSessionInvalidRef.current?.()
          return
        }
        scheduleReconnect()
      } finally {
        connected = false
        presence.setConnectionId(null)
      }
    }

    void connect()

    const handleVisibilityChange = () => {
      if (disposed || tokenManager.isOrderRequiredTripped) return
      const nextVis = readDocumentPresenceVisibility()
      presence.reportState('chat', nextVis)
      if (nextVis === 'visible') {
        void syncIncremental()
      }
    }

    const handlePageHide = () => {
      presence.reportLeaving('chat')
    }

    const handlePageShow = (evt: PageTransitionEvent) => {
      if (disposed || tokenManager.isOrderRequiredTripped) return
      if (evt.persisted && !connected) {
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        attempt = 0
        void connect()
      }
      void syncIncremental()
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide)
      window.addEventListener('pageshow', handlePageShow)
    }

    return () => {
      disposed = true
      presence.reportLeaving('chat')
      presence.dispose()
      streamController?.abort()
      if (reconnectTimer !== null) clearTimeout(reconnectTimer)
      stopPolling()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide)
        window.removeEventListener('pageshow', handlePageShow)
      }
    }
  }, [
    enabled,
    evictMessageMediaCaches,
    invalidateTransitionedVideoCaches,
    loadInitial,
    syncIncremental,
    tokenManager,
    updateUnread,
  ])

  // Merge the target window with the live tail. A gap has its own event-time
  // cursor and must never be persisted as a contiguous warm snapshot.
  const loadContext = useCallback(async (target: { aroundMessageId: string } | { newerThanSeq: string }) => {
    if (!enabled || contextBusy.current) return
    const generation = tokenManager.currentGeneration
    const current = channelRef.current
    contextBusy.current = true
    try {
      const page = await fetchChatMessages(tokenManager, { channel: current, ...target, limit: PAGE_LIMIT })
      if (!mountedRef.current || generation !== tokenManager.currentGeneration || current !== channelRef.current) return
      if (page.target_found === false) return
      if ('aroundMessageId' in target) setHasMore(page.hasMore)
      const known = new Set(messagesRef.current.map(m => m.id))
      const cursor = page.messages.some(m => known.has(m.id)) ? null : page.newer_than_seq ?? null
      contextActive.current = Boolean(cursor)
      setNewerCursor(cursor)
      onKnownMessagesLoadedRef.current?.(page.messages.map(m => m.id))
      setMessages(prev => mergeMessages(prev, page.messages))
      setError(null)
    } catch (err) {
      if (!mountedRef.current) return
      if (isLiveChatOrderRequiredError(err)) onOrderRequiredRef.current?.()
      else if (err instanceof LiveChatApiError && err.status === 401) onSessionInvalidRef.current?.()
      else setError(getFriendlyChatError(err))
    } finally {
      contextBusy.current = false
    }
  }, [enabled, tokenManager])

  const loadOlder = useCallback(async (): Promise<number> => {
    if (!enabled || loadingOlder || !hasMore) return 0
    const earliest = computeEarliestSequenceId(messagesRef.current)
    if (!earliest) {
      setHasMore(false)
      return 0
    }
    setLoadingOlder(true)
    try {
      const page = await fetchChatMessages(tokenManager, {
        channel: channelRef.current,
        beforeSeq: earliest,
        limit: PAGE_LIMIT,
      })
      if (!mountedRef.current) return 0
      setHasMore(page.hasMore)
      if (page.messages.length > 0) {
        onKnownMessagesLoadedRef.current?.(page.messages.map((m) => m.id))
        setMessages((prev) => mergeMessages(prev, page.messages))
      }
      return page.messages.length
    } catch (err) {
      if (mountedRef.current) {
        if (isLiveChatOrderRequiredError(err)) {
          onOrderRequiredRef.current?.()
        } else if (err instanceof LiveChatApiError && err.status === 401) {
          onSessionInvalidRef.current?.()
        } else {
          setError(getFriendlyChatError(err))
        }
      }
      return 0
    } finally {
      if (mountedRef.current) setLoadingOlder(false)
    }
  }, [enabled, hasMore, loadingOlder, tokenManager])

  const markVisibleRead = useCallback(
    async (visibleMessages: readonly ClientChatMessage[]) => {
      if (!enabled) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return
      }
      const payload = selectVisibleReadPayload({
        visibleMessages,
        lastSubmittedSeq: lastMarkedReadSeqRef.current,
        lastSubmittedSeenSeq: lastSeenLiveChatSeqRef.current,
      })
      if (!payload) return

      const prevReadSeq = lastMarkedReadSeqRef.current
      const prevSeenSeq = lastSeenLiveChatSeqRef.current
      if (BigInt(payload.lastReadSequenceId) > BigInt(prevReadSeq)) {
        lastMarkedReadSeqRef.current = payload.lastReadSequenceId
      }
      if (
        payload.seenLiveChatSequenceId &&
        BigInt(payload.seenLiveChatSequenceId) > BigInt(prevSeenSeq)
      ) {
        lastSeenLiveChatSeqRef.current = payload.seenLiveChatSequenceId
      }

      try {
        const res = await markChatRead(tokenManager, {
          lastReadSequenceId: payload.lastReadSequenceId,
          ...(payload.seenLiveChatMessageId
            ? { seenLiveChatMessageId: payload.seenLiveChatMessageId }
            : {}),
          clientPlatform: payload.clientPlatform,
        })
        if (!mountedRef.current) return
        if (BigInt(res.lastReadSequenceId) > BigInt(lastMarkedReadSeqRef.current)) {
          lastMarkedReadSeqRef.current = res.lastReadSequenceId
        }
        updateUnread(res.unreadCount, res.version)
      } catch {
        // Roll back optimistic cursor so the next visibility/dwell check retries cleanly.
        if (lastMarkedReadSeqRef.current === payload.lastReadSequenceId) {
          lastMarkedReadSeqRef.current = prevReadSeq
        }
        if (
          payload.seenLiveChatSequenceId &&
          lastSeenLiveChatSeqRef.current === payload.seenLiveChatSequenceId
        ) {
          lastSeenLiveChatSeqRef.current = prevSeenSeq
        }
      }
    },
    [enabled, tokenManager, updateUnread]
  )

  const runSingleUpload = useCallback(
    async (
      localId: string,
      file: File,
      resolvedMime: LiveChatMimeType,
      mediaType: 'image' | 'video',
      previewUrl: string
    ) => {
      const controller = new AbortController()
      uploadControllersRef.current.set(localId, controller)
      failedUploadFilesRef.current.set(localId, {
        file,
        mimeType: resolvedMime,
        mediaType,
      })

      try {
        let uploadBlob: Blob = file
        let uploadFileName = file.name || (mediaType === 'video' ? 'video.mp4' : 'photo.jpg')
        let uploadMime: LiveChatMimeType = resolvedMime
        let uploadSize = file.size

        if (mediaType === 'image') {
          const processed = await preprocessImageForDirectUpload(file)
          if (controller.signal.aborted || !mountedRef.current) return
          uploadBlob = processed.blob
          uploadFileName = processed.filename
          uploadMime = processed.contentType as LiveChatMimeType
          uploadSize = processed.sizeBytes
        }

        setPendingUploads((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  fileName: uploadFileName,
                  mimeType: uploadMime,
                  sizeBytes: uploadSize,
                  status: 'preparing',
                  progress: 12,
                  error: undefined,
                }
              : item
          )
        )

        const prepared = await prepareChatUpload(
          tokenManager,
          {
            file_name: uploadFileName,
            mime_type: uploadMime,
            size_bytes: uploadSize,
          },
          controller.signal
        )
        if (controller.signal.aborted || !mountedRef.current) return

        setPendingUploads((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? { ...item, uploadId: prepared.uploadId, status: 'uploading', progress: 20 }
              : item
          )
        )

        await uploadBlobToPresignedUrl(
          prepared.putUrl,
          prepared.headers,
          uploadBlob,
          {
            signal: controller.signal,
            timeoutMs: mediaType === 'video' ? VIDEO_UPLOAD_TIMEOUT_MS : 60_000,
            onProgress: (pct) => {
              if (!mountedRef.current) return
              const mapped = Math.min(92, 20 + Math.round(pct * 0.72))
              setPendingUploads((prev) =>
                prev.map((item) =>
                  item.localId === localId ? { ...item, progress: mapped } : item
                )
              )
            },
          }
        )
        if (controller.signal.aborted || !mountedRef.current) return

        setPendingUploads((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? { ...item, status: 'completing', progress: 96 }
              : item
          )
        )

        await completeChatUpload(tokenManager, prepared.uploadId, controller.signal)
        if (controller.signal.aborted || !mountedRef.current) return

        failedUploadFilesRef.current.delete(localId)

        if (mediaType === 'image') {
          // Transfer photo blob URL ownership to the session-scoped module cache so drawer
          // unmount never revokes an uploaded photo that is already cached for reuse.
          previewUrlsRef.current.delete(previewUrl)
          setCachedChatMediaUrl(prepared.uploadId, previewUrl)
        }

        setPendingUploads((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  uploadId: prepared.uploadId,
                  status: 'ready',
                  progress: 100,
                  error: undefined,
                }
              : item
          )
        )
      } catch (err) {
        if (controller.signal.aborted || !mountedRef.current) return
        const friendly =
          err instanceof ImagePreprocessError
            ? err.message
            : err instanceof LiveChatApiError && err.status === 429
              ? 'Too many uploads right now. Please wait a moment.'
              : err instanceof LiveChatApiError && err.code === 'UPLOAD_TIMEOUT'
                ? 'Upload timed out. Please try again on a steadier connection.'
                : mediaType === 'video'
                  ? 'Could not upload this video. Please try an MP4, MOV, or WebM under 50 MB.'
                  : 'Could not upload this photo. Please try another JPG, PNG, WebP, or GIF under 10 MB.'
        setUploadError(friendly)
        setPendingUploads((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? { ...item, status: 'error', error: friendly }
              : item
          )
        )
      } finally {
        uploadControllersRef.current.delete(localId)
      }
    },
    [tokenManager]
  )

  const addUploadFiles = useCallback(
    async (filesInput: FileList | File[]) => {
      if (!enabled) return
      setUploadError(null)
      const incomingFiles = Array.from(filesInput)
      if (incomingFiles.length === 0) return

      const validated = validateChatUploadBatch({
        incomingFiles,
        existingUploads: pendingUploadsRef.current,
        maxImages: uploadLimits.maxAttachments,
        maxVideoBytes: uploadLimits.maxVideoBytes ?? liveChatMaxVideoBytes,
        maxVideos: uploadLimits.maxVideos ?? 1,
      })

      if (validated.error) {
        setUploadError(validated.error)
      }
      if (validated.accepted.length === 0) {
        return
      }

      for (const item of validated.accepted) {
        const localId = createClientMessageId()
        const previewUrl = URL.createObjectURL(item.file)
        previewUrlsRef.current.add(previewUrl)

        setPendingUploads((prev) => [
          ...prev,
          {
            localId,
            fileName:
              item.file.name ||
              (item.mediaType === 'video' ? 'video.mp4' : 'photo.jpg'),
            mimeType: item.mimeType,
            mediaType: item.mediaType,
            sizeBytes: item.file.size,
            previewUrl,
            status: 'preparing',
            progress: 5,
          },
        ])

        await runSingleUpload(
          localId,
          item.file,
          item.mimeType,
          item.mediaType,
          previewUrl
        )
      }
    },
    [
      enabled,
      runSingleUpload,
      uploadLimits.maxAttachments,
      uploadLimits.maxVideoBytes,
      uploadLimits.maxVideos,
    ]
  )

  const retryPendingUpload = useCallback(
    async (localId: string) => {
      if (!enabled) return
      const stored = failedUploadFilesRef.current.get(localId)
      const existing = pendingUploadsRef.current.find((u) => u.localId === localId)
      if (!stored || !existing) return
      setUploadError(null)
      setPendingUploads((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: 'preparing', progress: 5, error: undefined }
            : item
        )
      )
      await runSingleUpload(
        localId,
        stored.file,
        stored.mimeType,
        stored.mediaType,
        existing.previewUrl
      )
    },
    [enabled, runSingleUpload]
  )

  const removePendingUpload = useCallback((localId: string) => {
    uploadControllersRef.current.get(localId)?.abort()
    uploadControllersRef.current.delete(localId)
    failedUploadFilesRef.current.delete(localId)
    setPendingUploads((prev) => {
      const target = prev.find((item) => item.localId === localId)
      if (target && (!target.uploadId || target.mediaType === 'video')) {
        try {
          URL.revokeObjectURL(target.previewUrl)
        } catch {
          // Ignore revoke errors.
        }
        previewUrlsRef.current.delete(target.previewUrl)
      }
      return prev.filter((item) => item.localId !== localId)
    })
  }, [])

  const sendMessage = useCallback(
    async (input: {
      text?: string
      productContext?: LiveChatProductContext | null
      replyTo?: ChatReplyTo | null
      replyToMessageId?: string
    }): Promise<boolean> => {
      if (!enabled) return false

      const readyUploads = pendingUploadsRef.current.filter(
        (item) => item.status === 'ready' && Boolean(item.uploadId)
      )
      const inProgressUploads = pendingUploadsRef.current.some(
        (item) =>
          item.status === 'preparing' ||
          item.status === 'uploading' ||
          item.status === 'completing'
      )
      if (inProgressUploads) {
        setUploadError('Please wait for your upload to finish.')
        return false
      }

      const safeProduct = sanitizeProductContext(input.productContext)
      if (safeProduct) {
        rememberProductContextMeta(safeProduct)
      }

      const rawReplyId = input.replyToMessageId ?? input.replyTo?.id
      const replyToMessageId =
        typeof rawReplyId === 'string' && liveChatKey.safeParse(rawReplyId).success
          ? rawReplyId
          : undefined
      const replyToPreview =
        replyToMessageId && input.replyTo && input.replyTo.id === replyToMessageId
          ? input.replyTo
          : undefined

      let trimmedText = (input.text ?? '').trim()
      if (!trimmedText && readyUploads.length === 0 && safeProduct?.title) {
        trimmedText = `Hi, I’d like a custom quote for ${safeProduct.title}.`
      }
      if (!trimmedText && readyUploads.length === 0) {
        return false
      }

      const clientMessageId = createClientMessageId()
      const uploadIds = readyUploads.map((u) => u.uploadId!)
      const apiContext = buildApiMessageContext(safeProduct)

      const optimistic: ClientChatMessage = {
        id: clientMessageId,
        clientMessageId,
        channel: 'live_chat',
        direction: 'inbound',
        senderRole: 'customer',
        senderDisplayName: 'You',
        kind: uploadIds.length > 0 ? 'media' : 'text',
        text: trimmedText || null,
        attachments: readyUploads.map((u) => ({
          uploadId: u.uploadId!,
          type: u.mediaType,
          mediaState: 'ready',
          mimeType: u.mimeType,
          sizeBytes: u.sizeBytes,
        })),
        reactions: [],
        isEdited: false,
        editedAt: null,
        isDeleted: false,
        recalledAt: null,
        context: apiContext,
        ...(replyToPreview ? { replyTo: replyToPreview } : {}),
        deliveryStatus: 'queued',
        occurredAt: new Date().toISOString(),
        sequenceId: '0',
        localStatus: 'sending',
        localPreviews: readyUploads.map((u) => ({
          uploadId: u.uploadId!,
          objectUrl: u.previewUrl,
        })),
        ...(safeProduct ? { localProductCard: safeProduct } : {}),
      }

      failedSendsRef.current.set(clientMessageId, {
        ...(trimmedText ? { text: trimmedText } : {}),
        uploadIds,
        context: apiContext,
        ...(safeProduct ? { productCard: safeProduct } : {}),
        ...(replyToMessageId ? { replyToMessageId } : {}),
        ...(replyToPreview ? { replyTo: replyToPreview } : {}),
      })

      setMessages((prev) => upsertOptimisticMessage(prev, optimistic))
      setPendingUploads((prev) => prev.filter((item) => item.status !== 'ready'))
      setUploadError(null)
      setError(null)

      try {
        const confirmed = await sendChatMessage(tokenManager, {
          client_message_id: clientMessageId,
          ...(replyToMessageId ? { replyToMessageId } : {}),
          ...(trimmedText ? { text: trimmedText } : {}),
          upload_ids: uploadIds,
          context: apiContext,
        })
        if (!mountedRef.current) return true
        failedSendsRef.current.delete(clientMessageId)
        // Release local preview URLs for confirmed videos so transcoded server playback URLs take over cleanly.
        for (const u of readyUploads) {
          if (u.mediaType === 'video') {
            invalidateCachedChatPlaybackUrl(u.uploadId!)
            videoUrlInflightRef.current.delete(u.uploadId!)
            try {
              URL.revokeObjectURL(u.previewUrl)
            } catch {
              // Ignore revoke errors.
            }
            previewUrlsRef.current.delete(u.previewUrl)
          }
        }
        setMessages((prev) => {
          const next = resolveOptimisticMessage(prev, clientMessageId, confirmed)
          syncMaxSeq(next)
          return next
        })
        return true
      } catch (err) {
        if (!mountedRef.current) return false
        if (err instanceof LiveChatApiError && err.status === 401) {
          onSessionInvalidRef.current?.()
        }
        setMessages((prev) =>
          markOptimisticFailed(prev, clientMessageId, 'Message not sent')
        )
        return false
      }
    },
    [enabled, syncMaxSeq, tokenManager]
  )

  const retryMessage = useCallback(
    async (clientMessageId: string): Promise<boolean> => {
      if (!enabled) return false
      const record = failedSendsRef.current.get(clientMessageId)
      if (!record) return false

      setMessages((prev) =>
        prev.map((msg) =>
          msg.clientMessageId === clientMessageId
            ? {
                ...msg,
                deliveryStatus: 'queued',
                localStatus: 'sending',
                localError: undefined,
                ...(record.replyTo ? { replyTo: record.replyTo } : {}),
              }
            : msg
        )
      )

      try {
        const confirmed = await sendChatMessage(tokenManager, {
          client_message_id: clientMessageId,
          ...(record.replyToMessageId ? { replyToMessageId: record.replyToMessageId } : {}),
          ...(record.text ? { text: record.text } : {}),
          upload_ids: record.uploadIds,
          context: record.context,
        })
        if (!mountedRef.current) return true
        failedSendsRef.current.delete(clientMessageId)
        const videoUploadIds = new Set(
          confirmed.attachments
            .filter((att) => att.type === 'video')
            .map((att) => att.uploadId)
        )
        for (const uploadId of videoUploadIds) {
          invalidateCachedChatPlaybackUrl(uploadId)
          videoUrlInflightRef.current.delete(uploadId)
        }
        setMessages((prev) => {
          if (videoUploadIds.size > 0) {
            const existingOptimistic = prev.find(
              (m) => m.clientMessageId === clientMessageId
            )
            for (const preview of existingOptimistic?.localPreviews ?? []) {
              if (!videoUploadIds.has(preview.uploadId)) continue
              try {
                URL.revokeObjectURL(preview.objectUrl)
              } catch {
                // Ignore revoke errors.
              }
              previewUrlsRef.current.delete(preview.objectUrl)
            }
          }
          const next = resolveOptimisticMessage(prev, clientMessageId, confirmed)
          syncMaxSeq(next)
          return next
        })
        return true
      } catch (err) {
        if (!mountedRef.current) return false
        if (err instanceof LiveChatApiError && err.status === 401) {
          onSessionInvalidRef.current?.()
        }
        setMessages((prev) =>
          markOptimisticFailed(prev, clientMessageId, 'Message not sent')
        )
        return false
      }
    },
    [enabled, syncMaxSeq, tokenManager]
  )

  const editMessage = useCallback(
    async (
      messageId: string,
      rawText: string
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!enabled) return { ok: false, error: 'Editing messages is currently unavailable.' }
      const trimmed = rawText.trim()
      if (!trimmed) return { ok: false, error: 'Message cannot be empty.' }
      if (trimmed.length > editRecall.maxEditChars) {
        return {
          ok: false,
          error: `Messages can be up to ${editRecall.maxEditChars} characters.`,
        }
      }
      try {
        const res = await editChatMessage(tokenManager, messageId, { text: trimmed })
        if (!mountedRef.current) return { ok: true }
        setMessages((prev) => {
          const next = mergeMessages(prev, [res.message])
          syncMaxSeq(next)
          return next
        })
        return { ok: true }
      } catch (err) {
        if (err instanceof LiveChatApiError && err.status === 401) {
          onSessionInvalidRef.current?.()
        }
        return { ok: false, error: getFriendlyMutationError(err, 'edit') }
      }
    },
    [editRecall.maxEditChars, enabled, syncMaxSeq, tokenManager]
  )

  const recallMessage = useCallback(
    async (messageId: string): Promise<{ ok: boolean; error?: string }> => {
      if (!enabled) return { ok: false, error: 'Unsending messages is currently unavailable.' }
      const targetBefore = messagesRef.current.find((m) => m.id === messageId)
      try {
        const res = await recallChatMessage(tokenManager, messageId)
        evictMessageMediaCaches(targetBefore)
        if (!mountedRef.current) return { ok: true }
        setMessages((prev) => {
          const next = mergeMessages(prev, [res.message])
          syncMaxSeq(next)
          return next
        })
        onMessageDeletedRef.current?.(messageId)
        return { ok: true }
      } catch (err) {
        if (err instanceof LiveChatApiError && err.status === 401) {
          onSessionInvalidRef.current?.()
        }
        return { ok: false, error: getFriendlyMutationError(err, 'recall') }
      }
    },
    [enabled, evictMessageMediaCaches, syncMaxSeq, tokenManager]
  )

  const resolveMediaUrl = useCallback(
    async (uploadId: string): Promise<string> => {
      const cached = getCachedChatMediaUrl(uploadId)
      if (cached) return cached

      const inflight = mediaInflightRef.current.get(uploadId)
      if (inflight) return inflight

      const pending = fetchPrivateMediaObjectUrl(tokenManager, uploadId)
        .then((objectUrl) => {
          setCachedChatMediaUrl(uploadId, objectUrl)
          return objectUrl
        })
        .catch((err) => {
          if (err instanceof LiveChatApiError && err.status === 401) {
            clearChatMediaUrlCache()
            clearChatPlaybackUrlCache()
          }
          throw err
        })
        .finally(() => {
          mediaInflightRef.current.delete(uploadId)
        })

      mediaInflightRef.current.set(uploadId, pending)
      return pending
    },
    [tokenManager]
  )

  const resolveVideoPlaybackUrl = useCallback(
    async (
      uploadId: string,
      options?: { forceRefresh?: boolean }
    ): Promise<{ url: string; mimeType: string }> => {
      if (options?.forceRefresh) {
        invalidateCachedChatPlaybackUrl(uploadId)
      } else {
        const cached = getCachedChatPlaybackUrl(uploadId)
        if (cached) {
          return { url: cached.url, mimeType: cached.mimeType }
        }
      }

      if (!options?.forceRefresh) {
        const inflight = videoUrlInflightRef.current.get(uploadId)
        if (inflight) return inflight
      }

      const pending = fetchChatMediaPlaybackUrl(tokenManager, uploadId)
        .then((res) => {
          setCachedChatPlaybackUrl(uploadId, {
            url: res.url,
            mimeType: res.mimeType,
            expiresAtMs: res.expiresAtMs,
          })
          return { url: res.url, mimeType: res.mimeType }
        })
        .catch((err) => {
          if (err instanceof LiveChatApiError && err.status === 401) {
            clearChatMediaUrlCache()
            clearChatPlaybackUrlCache()
          }
          throw err
        })
        .finally(() => {
          if (videoUrlInflightRef.current.get(uploadId) === pending) {
            videoUrlInflightRef.current.delete(uploadId)
          }
        })

      videoUrlInflightRef.current.set(uploadId, pending)
      return pending
    },
    [tokenManager]
  )

  const clearReactionError = useCallback(() => {
    if (reactionErrorTimerRef.current !== null) {
      clearTimeout(reactionErrorTimerRef.current)
      reactionErrorTimerRef.current = null
    }
    setReactionError(null)
  }, [])

  const showReactionError = useCallback((message: string) => {
    if (reactionErrorTimerRef.current !== null) {
      clearTimeout(reactionErrorTimerRef.current)
    }
    setReactionError(message)
    reactionErrorTimerRef.current = setTimeout(() => {
      reactionErrorTimerRef.current = null
      if (mountedRef.current) {
        setReactionError(null)
      }
    }, 4_000)
  }, [])

  const toggleReaction = useCallback(
    async (messageId: string, emoji: string): Promise<boolean> => {
      if (!enabled) return false
      const nextSeq = (reactionSeqRef.current.get(messageId) ?? 0) + 1
      reactionSeqRef.current.set(messageId, nextSeq)

      const result = await runOptimisticReactionToggle({
        getMessages: () => messagesRef.current,
        setMessages: (updater) => {
          if (mountedRef.current) {
            setMessages(updater)
          }
        },
        messageId,
        emoji,
        sendReaction: (id, request) =>
          updateChatMessageReaction(tokenManager, id, request),
        isLatestRequest: () =>
          mountedRef.current && reactionSeqRef.current.get(messageId) === nextSeq,
      })

      if (result.ok) {
        if (mountedRef.current) {
          clearReactionError()
        }
        return true
      }

      if (result.reason === 'error' && mountedRef.current) {
        if (result.error instanceof LiveChatApiError && result.error.status === 401) {
          onSessionInvalidRef.current?.()
        } else if (
          result.error instanceof LiveChatApiError &&
          result.error.status === 429
        ) {
          showReactionError('Too many reactions right now. Please wait a moment.')
        } else {
          showReactionError('Could not update reaction. Please try again.')
        }
      }
      return false
    },
    [clearReactionError, enabled, showReactionError, tokenManager]
  )

  const refresh = useCallback(async () => {
    contextActive.current = false
    setNewerCursor(null)
    await loadInitial(channelRef.current, false)
  }, [loadInitial])

  return {
    messages,
    channel,
    setChannel,
    availableChannels,
    unreadCount,
    hasMore,
    loading,
    loadingOlder,
    error,
    connectionState,
    pendingUploads,
    maxAttachments: uploadLimits.maxAttachments,
    maxUploadBytes: uploadLimits.maxBytes,
    maxVideoBytes: uploadLimits.maxVideoBytes ?? liveChatMaxVideoBytes,
    maxVideos: uploadLimits.maxVideos ?? 1,
    editRecall,
    sendMessage,
    retryMessage,
    editMessage,
    recallMessage,
    toggleReaction,
    reactionError,
    clearReactionError,
    loadOlder,
    loadContext,
    newerCursor,
    refresh,
    markVisibleRead,
    addUploadFiles,
    retryPendingUpload,
    removePendingUpload,
    clearUploadError: () => setUploadError(null),
    uploadError,
    resolveMediaUrl,
    resolveVideoPlaybackUrl,
  }
}
