'use client'

import dynamic from 'next/dynamic'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
} from '@/lib/floating-contact-bus'
import {
  consumeNoticeHandoff,
  hasPendingNoticeHandoff,
  type NoticeHandoffPayload,
} from '@/lib/chat-notice'
import {
  LiveChatApiError,
  LiveChatTokenManager,
  applyStreamEvent,
  buildMessagesUrlWithContext,
  clearLiveChatWarmCache,
  consumeChatEventStream,
  createMonotonicUnreadTracker,
  createNotificationDeduper,
  createPresenceReporter,
  evaluateLiveChatAutoProbe,
  fetchChatBootstrap,
  fetchChatMessages,
  formatUnreadDocumentTitle,
  getDesktopNotificationUiState,
  getWarmChannelSnapshot,
  isAccountProtectedLiveChatPath,
  isIncomingSupportMessage,
  isLiveChatFeatureEnabled,
  isLiveChatFullScreenMessagesRoute,
  isLiveChatOrderRequiredError,
  isLiveChatPaymentRoute,
  isTrackOrIsolatedNoAuthProbePath,
  maybeShowDesktopChatNotification,
  normalizeLiveChatPathname,
  playSoftMessageChime,
  readDesktopNotificationsEnabled,
  readDocumentPresenceVisibility,
  readLiveChatAuthHint,
  readLiveChatEligibilityHint,
  readMessageSoundEnabled,
  rememberProductContextMeta,
  sanitizeProductContext,
  setLiveChatEligibilityHint,
  setWarmBootstrapSnapshot,
  setWarmChannelSnapshot,
  stripUnreadTitlePrefix,
  writeDesktopNotificationsEnabled,
  writeMessageSoundEnabled,
  type DesktopNotificationUiState,
  type LiveChatAvailability,
  type LiveChatProductContext,
  type OmniChatMessage,
  type PresenceReporter,
} from '@/lib/live-chat'
import { subscribeSessionChanges } from '@/lib/store-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'
import { LiveChatMessageSkeleton } from './LiveChatMessageSkeleton'
import { LiveChatToast } from './LiveChatToast'

let drawerChunkLoader: Promise<typeof import('./LiveChatDesktopDrawer')> | null = null
let resolvedDrawerComponent: ComponentType | null = null

export function preloadLiveChatDrawerChunk(): Promise<typeof import('./LiveChatDesktopDrawer')> {
  if (!drawerChunkLoader) {
    drawerChunkLoader = import('./LiveChatDesktopDrawer').then((mod) => {
      resolvedDrawerComponent = mod.LiveChatDesktopDrawer
      return mod
    })
  }
  return drawerChunkLoader
}

function LiveChatDrawerLoadingShell() {
  return (
    <aside
      role="dialog"
      aria-label="365D4U Support Live Chat"
      data-testid="live-chat-desktop-drawer"
      className="fixed inset-0 z-[55] flex h-[100dvh] w-full flex-col overflow-hidden bg-white md:inset-auto md:right-6 md:bottom-6 md:z-[45] md:h-[min(680px,calc(100dvh-100px))] md:w-[412px] md:max-w-[calc(100vw-32px)] md:rounded-[18px] md:border md:border-[#dfd9cf] md:shadow-[0_20px_54px_rgba(11,11,11,0.14)]"
    >
      <div className="shrink-0 border-b border-[#ebe6de] bg-white px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top,0px))]">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 shrink-0 rounded-full bg-[#0b0b0b]" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="d4u-chat-shimmer h-3.5 w-32 rounded-full" />
            <div className="d4u-chat-shimmer h-2.5 w-24 rounded-full opacity-75" />
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden bg-white px-4 py-4">
        <LiveChatMessageSkeleton variant="initial" />
      </div>
    </aside>
  )
}

const LiveChatDesktopDrawer = dynamic(
  () => preloadLiveChatDrawerChunk().then((mod) => mod.LiveChatDesktopDrawer),
  {
    ssr: false,
    loading: () => <LiveChatDrawerLoadingShell />,
  }
)

const NoticeLiveChatDrawer = dynamic(
  () => import('./NoticeLiveChatDrawer').then((mod) => mod.NoticeLiveChatDrawer),
  {
    ssr: false,
    loading: () => <LiveChatDrawerLoadingShell />,
  }
)

export interface LiveChatContextValue {
  availability: LiveChatAvailability
  enabled: boolean
  isAuthenticated: boolean
  unreadCount: number
  drawerOpen: boolean
  noticeDrawerOpen: boolean
  hasPendingNoticeHandoff: () => boolean
  pendingProductContext: LiveChatProductContext | null
  pendingFocusMessageId: string | null
  tokenManager: LiveChatTokenManager
  desktopNotificationsState: DesktopNotificationUiState
  messageSoundEnabled: boolean
  openLiveChat: (productContext?: LiveChatProductContext | null) => void
  closeLiveChat: () => void
  toggleLiveChatDrawer: () => void
  preloadLiveChat: () => void
  clearPendingProductContext: () => void
  setUnreadCount: (count: number, version?: string | null) => void
  refreshAvailability: (options?: { force?: boolean }) => Promise<LiveChatAvailability>
  syncCustomerEligibility: (eligible: boolean | undefined) => void
  markSessionExpired: () => void
  notifyIncomingSupportMessage: (message: OmniChatMessage) => void
  seedKnownMessageIds: (ids: readonly string[]) => void
  toggleDesktopNotifications: () => Promise<void>
  toggleMessageSound: () => void
}

const LiveChatContext = createContext<LiveChatContextValue | null>(null)

export function useOptionalLiveChat(): LiveChatContextValue | null {
  return useContext(LiveChatContext)
}

export function useLiveChat(): LiveChatContextValue {
  const ctx = useContext(LiveChatContext)
  if (!ctx) {
    throw new Error('useLiveChat must be used within LiveChatProvider')
  }
  return ctx
}

export function LiveChatProvider({ children }: { children: ReactNode }) {
  if (!isLiveChatFeatureEnabled()) {
    return <>{children}</>
  }
  return <LiveChatProviderInner>{children}</LiveChatProviderInner>
}

function LiveChatProviderInner({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()

  const tokenManagerRef = useRef<LiveChatTokenManager | null>(null)
  if (!tokenManagerRef.current) {
    tokenManagerRef.current = new LiveChatTokenManager()
  }
  const tokenManager = tokenManagerRef.current

  const [availability, setAvailability] = useState<LiveChatAvailability>('idle')
  const [sessionVersion, setSessionVersion] = useState(0)
  const [unreadCount, setUnreadCountState] = useState(0)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [pendingProductContext, setPendingProductContext] =
    useState<LiveChatProductContext | null>(null)
  const [pendingFocusMessageId, setPendingFocusMessageId] = useState<string | null>(null)
  const [activeNoticeHandoff, setActiveNoticeHandoff] =
    useState<NoticeHandoffPayload | null>(null)
  const [browserPathname, setBrowserPathname] = useState<string | null>(null)
  const [isDocumentHidden, setIsDocumentHidden] = useState(false)
  const [activeToast, setActiveToast] = useState<OmniChatMessage | null>(null)
  const [desktopNotifPref, setDesktopNotifPref] = useState(false)
  const [desktopNotifPermissionTick, setDesktopNotifPermissionTick] = useState(0)
  const [messageSoundEnabled, setMessageSoundEnabled] = useState(true)

  const mountedRef = useRef(true)
  const probeEpochRef = useRef(0)
  const availabilityRef = useRef<LiveChatAvailability>(availability)
  availabilityRef.current = availability
  const drawerOpenRef = useRef(drawerOpen)
  drawerOpenRef.current = drawerOpen
  const unreadCountRef = useRef(unreadCount)
  unreadCountRef.current = unreadCount
  const desktopNotifPrefRef = useRef(desktopNotifPref)
  desktopNotifPrefRef.current = desktopNotifPref
  const messageSoundEnabledRef = useRef(messageSoundEnabled)
  messageSoundEnabledRef.current = messageSoundEnabled
  const lastAutoProbedKeyRef = useRef<string | null>(null)
  const sitePresenceReporterRef = useRef<PresenceReporter | null>(null)
  const notificationDeduperRef = useRef(createNotificationDeduper(200))
  const unreadTrackerRef = useRef(createMonotonicUnreadTracker())
  const warmPrefetchInflightRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    if (typeof window !== 'undefined') {
      setBrowserPathname(window.location.pathname)
    }
    if (typeof document !== 'undefined') {
      setIsDocumentHidden(document.visibilityState === 'hidden')
    }
    setDesktopNotifPref(readDesktopNotificationsEnabled())
    setMessageSoundEnabled(readMessageSoundEnabled())

    const onVisibility = () => {
      if (typeof document !== 'undefined') {
        setIsDocumentHidden(document.visibilityState === 'hidden')
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      mountedRef.current = false
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setBrowserPathname(window.location.pathname)
    }
  }, [pathname])

  const onPaymentRoute = isLiveChatPaymentRoute(pathname, browserPathname)
  const onIsolatedNoProbeRoute = isTrackOrIsolatedNoAuthProbePath(
    pathname,
    browserPathname
  )
  const onFullScreenMessagesRoute = isLiveChatFullScreenMessagesRoute(
    pathname,
    browserPathname
  )

  const onPaymentRouteRef = useRef(onPaymentRoute)
  onPaymentRouteRef.current = onPaymentRoute
  const onFullScreenMessagesRouteRef = useRef(onFullScreenMessagesRoute)
  onFullScreenMessagesRouteRef.current = onFullScreenMessagesRoute

  // Never keep desktop drawer, notice drawer, or in-page toast open on payment routes or full-screen messages pages.
  useEffect(() => {
    if (onPaymentRoute || onFullScreenMessagesRoute) {
      setDrawerOpen(false)
      setActiveNoticeHandoff(null)
      setPendingFocusMessageId(null)
      setActiveToast(null)
    }
  }, [onPaymentRoute, onFullScreenMessagesRoute])

  // Pick up one-shot sessionStorage notice handoff on storefront entry (e.g. clean `/`)
  // and auto-open the 5-state homepage Live Chat notice drawer.
  useEffect(() => {
    if (onPaymentRoute || onFullScreenMessagesRoute || onIsolatedNoProbeRoute) {
      return
    }
    const handoff = consumeNoticeHandoff()
    if (!handoff) return
    setActiveToast(null)
    setDrawerOpen(false)
    setPendingFocusMessageId(null)
    notifyContactMenuOpened('live_chat_drawer')
    setActiveNoticeHandoff(handoff)
  }, [onFullScreenMessagesRoute, onIsolatedNoProbeRoute, onPaymentRoute, pathname])

  useEffect(() => {
    if (drawerOpen) {
      setActiveToast(null)
    }
  }, [drawerOpen])

  const setUnreadCount = useCallback((count: number, version?: string | null) => {
    const res = unreadTrackerRef.current.accept(count, version)
    if (res.accepted) {
      setUnreadCountState(res.unreadCount)
    }
  }, [])

  const resetUnreadCount = useCallback(() => {
    unreadTrackerRef.current.reset()
    setUnreadCountState(0)
  }, [])

  const setAvailabilitySync = useCallback((next: LiveChatAvailability) => {
    availabilityRef.current = next
    setAvailability(next)
  }, [])

  const markSessionExpired = useCallback(() => {
    probeEpochRef.current += 1
    warmPrefetchInflightRef.current = null
    sitePresenceReporterRef.current?.reportLeaving('site')
    notificationDeduperRef.current.clear()
    clearLiveChatWarmCache(tokenManager)
    tokenManager.clear()
    setAvailabilitySync('guest')
    resetUnreadCount()
    setDrawerOpen(false)
    setPendingFocusMessageId(null)
    setActiveToast(null)
  }, [resetUnreadCount, setAvailabilitySync, tokenManager])

  const markOrderRequired = useCallback(() => {
    probeEpochRef.current += 1
    warmPrefetchInflightRef.current = null
    sitePresenceReporterRef.current?.reportLeaving('site')
    notificationDeduperRef.current.clear()
    clearLiveChatWarmCache(tokenManager)
    if (!tokenManager.isOrderRequiredTripped) {
      tokenManager.tripOrderRequired()
    } else {
      setLiveChatEligibilityHint(false)
    }
    resetUnreadCount()
    setDrawerOpen(false)
    setPendingFocusMessageId(null)
    setActiveToast(null)
    setAvailabilitySync('order_required')
  }, [resetUnreadCount, setAvailabilitySync, tokenManager])

  useEffect(() => {
    return tokenManager.subscribeOrderRequired(() => {
      if (!mountedRef.current) return
      markOrderRequired()
    })
  }, [markOrderRequired, tokenManager])

  const refreshAvailability = useCallback(
    async (options?: { force?: boolean }): Promise<LiveChatAvailability> => {
      if (
        tokenManager.isOrderRequiredTripped ||
        (!options?.force &&
          readLiveChatAuthHint() &&
          readLiveChatEligibilityHint() === false)
      ) {
        setAvailabilitySync('order_required')
        resetUnreadCount()
        setDrawerOpen(false)
        setActiveToast(null)
        return 'order_required'
      }
      const epoch = ++probeEpochRef.current
      if (options?.force) {
        warmPrefetchInflightRef.current = null
        unreadTrackerRef.current.reset()
        clearLiveChatWarmCache(tokenManager)
        tokenManager.clear({
          preserveAuthHint: readLiveChatAuthHint(),
          preserveOrderRequired: tokenManager.isOrderRequiredTripped,
        })
      }
      if (availabilityRef.current !== 'enabled' || options?.force) {
        setAvailabilitySync('loading')
      }
      try {
        const result = await tokenManager.ensureSession(Boolean(options?.force))
        if (!mountedRef.current || epoch !== probeEpochRef.current) {
          return 'idle'
        }
        if (result.status === 'enabled') {
          const gen = tokenManager.currentGeneration
          setAvailabilitySync('enabled')
          try {
            const boot = await fetchChatBootstrap(tokenManager)
            if (mountedRef.current && epoch === probeEpochRef.current) {
              setWarmBootstrapSnapshot(tokenManager, boot, gen)
              setUnreadCount(boot.unreadCount, boot.version)
            }
          } catch {
            // Unread badge will sync when stream/view connects.
          }
          return 'enabled'
        }
        if (result.status === 'disabled') {
          setAvailabilitySync('disabled')
          resetUnreadCount()
          setDrawerOpen(false)
          setActiveToast(null)
          return 'disabled'
        }
        if (result.status === 'order_required') {
          setAvailabilitySync('order_required')
          resetUnreadCount()
          setDrawerOpen(false)
          setActiveToast(null)
          return 'order_required'
        }
        if (result.status === 'forbidden') {
          setAvailabilitySync('forbidden')
          resetUnreadCount()
          setDrawerOpen(false)
          setActiveToast(null)
          return 'forbidden'
        }
        if (result.status === 'unauthenticated') {
          setAvailabilitySync('guest')
          resetUnreadCount()
          setDrawerOpen(false)
          setActiveToast(null)
          return 'guest'
        }
        setAvailabilitySync('unavailable')
        setDrawerOpen(false)
        setActiveToast(null)
        return 'unavailable'
      } catch {
        if (!mountedRef.current || epoch !== probeEpochRef.current) {
          return 'idle'
        }
        setAvailabilitySync('unavailable')
        return 'unavailable'
      }
    },
    [resetUnreadCount, setAvailabilitySync, setUnreadCount, tokenManager]
  )

  const syncCustomerEligibility = useCallback(
    (eligible: boolean | undefined) => {
      if (eligible === false) {
        markOrderRequired()
        return
      }
      if (eligible === true) {
        setLiveChatEligibilityHint(true)
        tokenManager.resetOrderRequired()
        if (
          availabilityRef.current === 'order_required' &&
          !isTrackOrIsolatedNoAuthProbePath(pathname, browserPathname)
        ) {
          void refreshAvailability({ force: true })
        }
        return
      }
      if (!tokenManager.isOrderRequiredTripped && availabilityRef.current !== 'order_required') {
        setLiveChatEligibilityHint(true)
      }
    },
    [
      browserPathname,
      markOrderRequired,
      pathname,
      refreshAvailability,
      tokenManager,
    ]
  )

  // Strictly zero requests for unauthenticated visitors and 0-order authenticated users,
  // and strictly single probe per (sessionVersion, pathname) so 401/403 on /account/* can never loop.
  useEffect(() => {
    const decision = evaluateLiveChatAutoProbe({
      pathname,
      browserPathname,
      sessionVersion,
      hasAuthHint: readLiveChatAuthHint(),
      eligibilityHint: readLiveChatEligibilityHint(),
      availability: availabilityRef.current,
      lastProbedKey: lastAutoProbedKeyRef.current,
    })
    if (decision.action === 'skip') return
    if (decision.action === 'mark_guest') {
      setAvailability((prev) => (prev === 'idle' ? 'guest' : prev))
      return
    }
    if (decision.action === 'mark_order_required') {
      resetUnreadCount()
      setDrawerOpen(false)
      setActiveToast(null)
      setAvailabilitySync('order_required')
      return
    }
    lastAutoProbedKeyRef.current = decision.probeKey
    void refreshAvailability({ force: false })
  }, [
    browserPathname,
    pathname,
    refreshAvailability,
    resetUnreadCount,
    sessionVersion,
    setAvailabilitySync,
  ])

  // Keep synchronized with cross-tab and in-tab sign-in / sign-out events.
  useEffect(() => {
    return subscribeSessionChanges(() => {
      if (!mountedRef.current) return
      const hasAuthHintAfterEvent = readLiveChatAuthHint()
      const eligibilityHintAfterEvent = readLiveChatEligibilityHint()
      probeEpochRef.current += 1
      warmPrefetchInflightRef.current = null
      sitePresenceReporterRef.current?.reportLeaving('site')
      notificationDeduperRef.current.clear()
      clearLiveChatWarmCache(tokenManager)
      tokenManager.clear({ preserveAuthHint: hasAuthHintAfterEvent })
      lastAutoProbedKeyRef.current = null
      setDrawerOpen(false)
      setActiveToast(null)
      resetUnreadCount()
      setSessionVersion((v) => v + 1)

      if (isTrackOrIsolatedNoAuthProbePath(pathname, browserPathname)) {
        setAvailabilitySync('guest')
        return
      }
      if (hasAuthHintAfterEvent && eligibilityHintAfterEvent === false) {
        tokenManager.tripOrderRequired()
        setAvailabilitySync('order_required')
        return
      }
      if (hasAuthHintAfterEvent || isAccountProtectedLiveChatPath(pathname)) {
        lastAutoProbedKeyRef.current = `${sessionVersion + 1}:${normalizeLiveChatPathname(pathname)}`
        void refreshAvailability({ force: true })
      } else {
        setAvailabilitySync('guest')
      }
    })
  }, [browserPathname, pathname, refreshAvailability, resetUnreadCount, sessionVersion, setAvailabilitySync, tokenManager])

  // Mutual exclusion with other contact popovers.
  useEffect(() => {
    return subscribeContactMenuOpened('live_chat_drawer', () => {
      setDrawerOpen(false)
      setActiveNoticeHandoff(null)
    })
  }, [])

  const preloadLiveChat = useCallback(() => {
    if (availabilityRef.current !== 'enabled') return
    if (onPaymentRouteRef.current) return
    void preloadLiveChatDrawerChunk()

    const gen = tokenManager.currentGeneration
    if (
      getWarmChannelSnapshot(tokenManager, 'all') !== null ||
      warmPrefetchInflightRef.current === gen
    ) {
      return
    }
    warmPrefetchInflightRef.current = gen
    void fetchChatMessages(tokenManager, { channel: 'all', limit: 30 })
      .then((page) => {
        if (!mountedRef.current || tokenManager.currentGeneration !== gen) return
        // The drawer may have loaded a newer page while this idle prefetch was pending.
        if (getWarmChannelSnapshot(tokenManager, 'all')) return
        if (page.messages.length > 0) {
          notificationDeduperRef.current.seed(page.messages.map((m) => m.id))
        }
        setWarmChannelSnapshot(
          tokenManager,
          'all',
          {
            messages: page.messages,
            hasMore: page.hasMore,
          },
          gen
        )
      })
      .catch(() => {
        // Non-fatal idle warmup failure; drawer will fetch cleanly on open.
      })
      .finally(() => {
        if (warmPrefetchInflightRef.current === gen) {
          warmPrefetchInflightRef.current = null
        }
      })
  }, [tokenManager])

  // Low-priority idle preload for authenticated Live Chat users (never blocks initial storefront LCP):
  // pre-downloads the drawer JS chunk and warms the first page of messages so first click opens in <16ms.
  useEffect(() => {
    if (
      availability !== 'enabled' ||
      onPaymentRoute ||
      onIsolatedNoProbeRoute ||
      typeof window === 'undefined'
    ) {
      return
    }
    let cancelled = false
    let idleId: number | null = null
    let timerId: ReturnType<typeof setTimeout> | null = null
    const run = () => {
      if (cancelled) return
      preloadLiveChat()
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(run, { timeout: 600 })
    } else {
      timerId = setTimeout(run, 600)
    }
    return () => {
      cancelled = true
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId)
      }
      if (timerId !== null) {
        clearTimeout(timerId)
      }
    }
  }, [availability, onIsolatedNoProbeRoute, onPaymentRoute, preloadLiveChat])

  const openLiveChat = useCallback(
    (productContext?: LiveChatProductContext | null) => {
      if (availabilityRef.current !== 'enabled') return
      const safeContext = sanitizeProductContext(productContext)
      if (safeContext) {
        rememberProductContextMeta(safeContext)
      }

      const liveBrowserPath =
        typeof window !== 'undefined' ? window.location.pathname : browserPathname
      if (onPaymentRoute || isLiveChatPaymentRoute(pathname, liveBrowserPath)) {
        // Strictly never open overlay drawers on checkout/pay/payit/deposit routes.
        setDrawerOpen(false)
        setActiveToast(null)
        return
      }

      if (onFullScreenMessagesRoute) {
        // Already viewing full-screen messages: never stack a duplicate drawer.
        setDrawerOpen(false)
        setActiveToast(null)
        if (safeContext) {
          setPendingProductContext(safeContext)
        }
        if (pathname === '/account/chat-history') {
          const targetHref = buildMessagesUrlWithContext(safeContext)
          navigateRespectingPrivacyBoundary(targetHref, (href) => {
            router.push(href)
          })
        }
        return
      }

      // Open in-place responsive drawer on BOTH desktop and mobile without navigating away.
      if (safeContext) {
        setPendingProductContext(safeContext)
      }
      setActiveNoticeHandoff(null)
      setPendingFocusMessageId(null)
      setActiveToast(null)
      notifyContactMenuOpened('live_chat_drawer')
      setDrawerOpen(true)
    },
    [browserPathname, onFullScreenMessagesRoute, onPaymentRoute, pathname, router]
  )

  const seedKnownMessageIds = useCallback((ids: readonly string[]) => {
    notificationDeduperRef.current.seed(ids)
  }, [])

  const notifyIncomingSupportMessage = useCallback(
    (message: OmniChatMessage) => {
      if (!mountedRef.current || availabilityRef.current !== 'enabled') return
      if (onPaymentRouteRef.current) return
      if (!isIncomingSupportMessage(message)) return
      if (message.isDeleted || message.isEdited) return
      if (!notificationDeduperRef.current.markAndCheckNew(message.id)) return

      const hidden = readDocumentPresenceVisibility() === 'hidden'
      const viewingChat =
        drawerOpenRef.current || onFullScreenMessagesRouteRef.current

      // Foreground while actively viewing chat: stay completely quiet.
      if (!hidden && viewingChat) {
        return
      }

      if (!hidden && !viewingChat) {
        setActiveToast(message)
        if (messageSoundEnabledRef.current) {
          playSoftMessageChime()
        }
        return
      }

      // Background (`away`): optional native desktop notification + gentle chime.
      maybeShowDesktopChatNotification({
        message,
        isDocumentHidden: true,
        preferenceEnabled: desktopNotifPrefRef.current,
        onOpenChat: () => openLiveChat(null),
      })
      if (messageSoundEnabledRef.current) {
        playSoftMessageChime()
      }
    },
    [openLiveChat]
  )

  // Real-time background `site` SSE stream + 3-state Presence (`online` / `away` / `offline`).
  // Stays connected when tab moves to background (`visibility: 'hidden'`), paused while drawer
  // or /account/messages holds its own `surface: 'chat'` stream.
  useEffect(() => {
    if (
      availability !== 'enabled' ||
      tokenManager.isOrderRequiredTripped ||
      readLiveChatEligibilityHint() === false ||
      drawerOpen ||
      onFullScreenMessagesRoute ||
      onIsolatedNoProbeRoute
    ) {
      return
    }

    let disposed = false
    let controller: AbortController | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let backoffMs = 3_000
    let connected = false

    const presence = createPresenceReporter(tokenManager)
    sitePresenceReporterRef.current = presence

    const connectUnreadStream = async () => {
      if (
        disposed ||
        tokenManager.isOrderRequiredTripped ||
        availabilityRef.current !== 'enabled'
      ) {
        return
      }
      controller?.abort()
      const nextController = new AbortController()
      controller = nextController
      const initialVisibility = readDocumentPresenceVisibility()
      try {
        await consumeChatEventStream(tokenManager, {
          surface: 'site',
          visibility: initialVisibility,
          clientPlatform: 'web',
          readVersion: true,
          signal: nextController.signal,
          onOpen: () => {
            backoffMs = 3_000
            connected = true
          },
          onEvent: (event) => {
            if (disposed) return
            if (event.type === 'ready') {
              const liveVisibility = readDocumentPresenceVisibility()
              presence.setConnectionId(event.connection_id, {
                surface: 'site',
                visibility: initialVisibility,
              })
              if (liveVisibility !== initialVisibility) {
                presence.reportState('site', liveVisibility, { immediate: true })
              }
              return
            }
            if (event.type === 'unread.updated') {
              setUnreadCount(event.unreadCount, event.version)
            } else if (
              event.type === 'message.upserted' ||
              event.type === 'message.status' ||
              event.type === 'message.deleted'
            ) {
              const existingWarm = getWarmChannelSnapshot(tokenManager, 'all')
              if (existingWarm) {
                const reduced = applyStreamEvent(
                  {
                    messages: existingWarm.messages,
                    unreadCount: unreadCountRef.current,
                    needsResync: false,
                  },
                  event,
                  'all'
                )
                setWarmChannelSnapshot(tokenManager, 'all', {
                  messages: reduced.messages,
                  hasMore: existingWarm.hasMore,
                })
              }
              if (
                event.type === 'message.upserted' &&
                isIncomingSupportMessage(event.message) &&
                !event.message.isDeleted &&
                !event.message.isEdited
              ) {
                notifyIncomingSupportMessage(event.message)
                const gen = tokenManager.currentGeneration
                void fetchChatBootstrap(tokenManager)
                  .then((boot) => {
                    if (!disposed) {
                      setWarmBootstrapSnapshot(tokenManager, boot, gen)
                      setUnreadCount(boot.unreadCount, boot.version)
                    }
                  })
                  .catch((err) => {
                    if (isLiveChatOrderRequiredError(err)) {
                      disposed = true
                      markOrderRequired()
                    }
                  })
              }
            }
          },
        })
      } catch (err) {
        if (isLiveChatOrderRequiredError(err)) {
          disposed = true
          markOrderRequired()
          return
        }
        if (err instanceof LiveChatApiError && err.status === 401) {
          disposed = true
          markSessionExpired()
          return
        }
        // Reconnect gently in background for transient errors.
      } finally {
        connected = false
        presence.setConnectionId(null)
      }
      if (
        !disposed &&
        !nextController.signal.aborted &&
        !tokenManager.isOrderRequiredTripped &&
        availabilityRef.current === 'enabled'
      ) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          backoffMs = Math.min(30_000, backoffMs * 2)
          void connectUnreadStream()
        }, backoffMs)
      }
    }

    void connectUnreadStream()

    const onVisibility = () => {
      if (
        disposed ||
        tokenManager.isOrderRequiredTripped ||
        availabilityRef.current !== 'enabled'
      ) {
        return
      }
      const nextVis = readDocumentPresenceVisibility()
      presence.reportState('site', nextVis)
      if (nextVis === 'visible') {
        void fetchChatBootstrap(tokenManager)
          .then((boot) => {
            if (!disposed) setUnreadCount(boot.unreadCount, boot.version)
          })
          .catch((err) => {
            if (isLiveChatOrderRequiredError(err)) {
              disposed = true
              markOrderRequired()
            }
          })
      }
    }

    const onPageHide = () => {
      presence.reportLeaving('site')
    }

    const onPageShow = (evt: PageTransitionEvent) => {
      if (
        disposed ||
        tokenManager.isOrderRequiredTripped ||
        availabilityRef.current !== 'enabled'
      ) {
        return
      }
      if (evt.persisted && !connected) {
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        backoffMs = 3_000
        void connectUnreadStream()
      }
      void fetchChatBootstrap(tokenManager)
        .then((boot) => {
          if (!disposed) setUnreadCount(boot.unreadCount, boot.version)
        })
        .catch((err) => {
          if (isLiveChatOrderRequiredError(err)) {
            disposed = true
            markOrderRequired()
          }
        })
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', onPageHide)
      window.addEventListener('pageshow', onPageShow)
    }

    return () => {
      disposed = true
      presence.reportLeaving('site')
      presence.dispose()
      if (sitePresenceReporterRef.current === presence) {
        sitePresenceReporterRef.current = null
      }
      controller?.abort()
      if (reconnectTimer !== null) clearTimeout(reconnectTimer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide)
        window.removeEventListener('pageshow', onPageShow)
      }
    }
  }, [
    availability,
    drawerOpen,
    markOrderRequired,
    markSessionExpired,
    notifyIncomingSupportMessage,
    onFullScreenMessagesRoute,
    onIsolatedNoProbeRoute,
    setUnreadCount,
    tokenManager,
  ])

  // Browser <title> real-time unread indicator with MutationObserver route-title sync
  // and strict anti-nesting / clean restoration. Never modifies payment routes.
  const shouldShowUnreadTitle =
    availability === 'enabled' &&
    !onPaymentRoute &&
    unreadCount > 0 &&
    (isDocumentHidden || (!drawerOpen && !onFullScreenMessagesRoute))

  const shouldShowUnreadTitleRef = useRef(shouldShowUnreadTitle)
  shouldShowUnreadTitleRef.current = shouldShowUnreadTitle
  const baseTitleRef = useRef<string>('')
  const lastAppliedTitleRef = useRef<string | null>(null)
  const hasModifiedTitleRef = useRef(false)

  useEffect(() => {
    if (typeof document === 'undefined') return
    baseTitleRef.current = stripUnreadTitlePrefix(document.title)

    const syncFromExternalTitleChange = () => {
      const current = document.title
      if (current === lastAppliedTitleRef.current) return
      const clean = stripUnreadTitlePrefix(current)
      baseTitleRef.current = clean
      if (shouldShowUnreadTitleRef.current && !onPaymentRouteRef.current) {
        const formatted = formatUnreadDocumentTitle(clean, unreadCountRef.current)
        lastAppliedTitleRef.current = formatted
        hasModifiedTitleRef.current = true
        if (document.title !== formatted) {
          document.title = formatted
        }
      } else {
        lastAppliedTitleRef.current = null
        hasModifiedTitleRef.current = false
      }
    }

    const head = document.head
    if (!head || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      syncFromExternalTitleChange()
    })
    observer.observe(head, {
      childList: true,
      subtree: true,
      characterData: true,
    })

    return () => {
      observer.disconnect()
      if (hasModifiedTitleRef.current) {
        const clean = baseTitleRef.current || stripUnreadTitlePrefix(document.title)
        lastAppliedTitleRef.current = null
        hasModifiedTitleRef.current = false
        if (document.title !== clean) {
          document.title = clean
        }
      }
    }
  }, [])

  useEffect(() => {
    if (typeof document === 'undefined') return
    if (onPaymentRoute) {
      if (hasModifiedTitleRef.current) {
        const clean = baseTitleRef.current || stripUnreadTitlePrefix(document.title)
        lastAppliedTitleRef.current = null
        hasModifiedTitleRef.current = false
        if (document.title !== clean) {
          document.title = clean
        }
      }
      return
    }

    if (shouldShowUnreadTitle) {
      const currentClean =
        document.title === lastAppliedTitleRef.current
          ? baseTitleRef.current
          : stripUnreadTitlePrefix(document.title)
      baseTitleRef.current = currentClean
      const formatted = formatUnreadDocumentTitle(currentClean, unreadCount)
      lastAppliedTitleRef.current = formatted
      hasModifiedTitleRef.current = true
      if (document.title !== formatted) {
        document.title = formatted
      }
    } else if (hasModifiedTitleRef.current) {
      const clean = baseTitleRef.current || stripUnreadTitlePrefix(document.title)
      lastAppliedTitleRef.current = null
      hasModifiedTitleRef.current = false
      if (document.title !== clean) {
        document.title = clean
      }
    }
  }, [onPaymentRoute, pathname, shouldShowUnreadTitle, unreadCount])

  const closeLiveChat = useCallback(() => {
    setDrawerOpen(false)
    setPendingFocusMessageId(null)
  }, [])

  const closeNoticeDrawer = useCallback(() => {
    setActiveNoticeHandoff(null)
  }, [])

  const upgradeNoticeToAuthenticatedDrawer = useCallback(
    (focusMessageId: string | null) => {
      setActiveNoticeHandoff(null)
      if (onPaymentRouteRef.current || onFullScreenMessagesRouteRef.current) {
        return
      }
      setPendingFocusMessageId(focusMessageId)
      setActiveToast(null)
      notifyContactMenuOpened('live_chat_drawer')
      setDrawerOpen(true)
    },
    []
  )

  const toggleLiveChatDrawer = useCallback(() => {
    if (availabilityRef.current !== 'enabled') return
    if (onPaymentRoute || onFullScreenMessagesRoute) {
      setDrawerOpen(false)
      return
    }
    if (drawerOpen) {
      setDrawerOpen(false)
      return
    }
    openLiveChat(null)
  }, [drawerOpen, onFullScreenMessagesRoute, onPaymentRoute, openLiveChat])

  const clearPendingProductContext = useCallback(() => {
    setPendingProductContext(null)
  }, [])

  const toggleDesktopNotifications = useCallback(async () => {
    if (typeof Notification === 'undefined') return
    if (Notification.permission === 'denied') {
      writeDesktopNotificationsEnabled(false)
      setDesktopNotifPref(false)
      setDesktopNotifPermissionTick((t) => t + 1)
      return
    }
    if (Notification.permission === 'granted' && desktopNotifPrefRef.current) {
      writeDesktopNotificationsEnabled(false)
      setDesktopNotifPref(false)
      return
    }
    if (Notification.permission === 'granted') {
      writeDesktopNotificationsEnabled(true)
      setDesktopNotifPref(true)
      return
    }
    try {
      const permission = await Notification.requestPermission()
      const granted = permission === 'granted'
      writeDesktopNotificationsEnabled(granted)
      if (mountedRef.current) {
        setDesktopNotifPref(granted)
        setDesktopNotifPermissionTick((t) => t + 1)
      }
    } catch {
      if (mountedRef.current) {
        setDesktopNotifPermissionTick((t) => t + 1)
      }
    }
  }, [])

  const toggleMessageSound = useCallback(() => {
    setMessageSoundEnabled((prev) => {
      const next = !prev
      writeMessageSoundEnabled(next)
      if (next) {
        playSoftMessageChime()
      }
      return next
    })
  }, [])

  const desktopNotificationsState = useMemo(
    () => {
      void desktopNotifPermissionTick
      return getDesktopNotificationUiState(desktopNotifPref)
    },
    [desktopNotifPermissionTick, desktopNotifPref]
  )

  const value = useMemo<LiveChatContextValue>(
    () => ({
      availability,
      enabled: availability === 'enabled',
      isAuthenticated:
        availability === 'enabled' ||
        availability === 'disabled' ||
        availability === 'order_required' ||
        availability === 'forbidden',
      unreadCount,
      drawerOpen,
      noticeDrawerOpen: Boolean(activeNoticeHandoff),
      hasPendingNoticeHandoff: () => hasPendingNoticeHandoff(),
      pendingProductContext,
      pendingFocusMessageId,
      tokenManager,
      desktopNotificationsState,
      messageSoundEnabled,
      openLiveChat,
      closeLiveChat,
      toggleLiveChatDrawer,
      preloadLiveChat,
      clearPendingProductContext,
      setUnreadCount,
      refreshAvailability,
      syncCustomerEligibility,
      markSessionExpired,
      notifyIncomingSupportMessage,
      seedKnownMessageIds,
      toggleDesktopNotifications,
      toggleMessageSound,
    }),
    [
      availability,
      unreadCount,
      drawerOpen,
      activeNoticeHandoff,
      pendingProductContext,
      pendingFocusMessageId,
      tokenManager,
      desktopNotificationsState,
      messageSoundEnabled,
      openLiveChat,
      closeLiveChat,
      toggleLiveChatDrawer,
      preloadLiveChat,
      clearPendingProductContext,
      setUnreadCount,
      refreshAvailability,
      syncCustomerEligibility,
      markSessionExpired,
      notifyIncomingSupportMessage,
      seedKnownMessageIds,
      toggleDesktopNotifications,
      toggleMessageSound,
    ]
  )

  return (
    <LiveChatContext.Provider value={value}>
      {children}
      {activeToast &&
      availability === 'enabled' &&
      !onPaymentRoute &&
      !drawerOpen &&
      !activeNoticeHandoff &&
      !onFullScreenMessagesRoute ? (
        <LiveChatToast
          message={activeToast}
          onOpen={() => {
            setActiveToast(null)
            openLiveChat(null)
          }}
          onDismiss={() => setActiveToast(null)}
        />
      ) : null}
      {drawerOpen && availability === 'enabled' && !onPaymentRoute && !onFullScreenMessagesRoute ? (
        (() => {
          const DrawerComponent = resolvedDrawerComponent ?? LiveChatDesktopDrawer
          return <DrawerComponent />
        })()
      ) : null}
      {activeNoticeHandoff && !drawerOpen && !onPaymentRoute && !onFullScreenMessagesRoute ? (
        <NoticeLiveChatDrawer
          handoff={activeNoticeHandoff}
          onClose={closeNoticeDrawer}
          onUpgradeToAuthenticated={upgradeNoticeToAuthenticatedDrawer}
        />
      ) : null}
    </LiveChatContext.Provider>
  )
}
