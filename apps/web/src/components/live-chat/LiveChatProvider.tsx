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
  type ReactNode,
} from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  notifyContactMenuOpened,
  subscribeContactMenuOpened,
} from '@/lib/floating-contact-bus'
import {
  LiveChatTokenManager,
  buildMessagesUrlWithContext,
  consumeChatEventStream,
  createMonotonicUnreadTracker,
  createNotificationDeduper,
  createPresenceReporter,
  evaluateLiveChatAutoProbe,
  fetchChatBootstrap,
  formatUnreadDocumentTitle,
  getDesktopNotificationUiState,
  isAccountProtectedLiveChatPath,
  isIncomingSupportMessage,
  isLiveChatPaymentRoute,
  isTrackOrIsolatedNoAuthProbePath,
  maybeShowDesktopChatNotification,
  normalizeLiveChatPathname,
  playSoftMessageChime,
  readDesktopNotificationsEnabled,
  readDocumentPresenceVisibility,
  readLiveChatAuthHint,
  readMessageSoundEnabled,
  rememberProductContextMeta,
  sanitizeProductContext,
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
import { LiveChatToast } from './LiveChatToast'

const LiveChatDesktopDrawer = dynamic(
  () =>
    import('./LiveChatDesktopDrawer').then((mod) => mod.LiveChatDesktopDrawer),
  { ssr: false }
)

export interface LiveChatContextValue {
  availability: LiveChatAvailability
  enabled: boolean
  isAuthenticated: boolean
  unreadCount: number
  drawerOpen: boolean
  pendingProductContext: LiveChatProductContext | null
  tokenManager: LiveChatTokenManager
  desktopNotificationsState: DesktopNotificationUiState
  messageSoundEnabled: boolean
  openLiveChat: (productContext?: LiveChatProductContext | null) => void
  closeLiveChat: () => void
  toggleLiveChatDrawer: () => void
  clearPendingProductContext: () => void
  setUnreadCount: (count: number, version?: string | null) => void
  refreshAvailability: (options?: { force?: boolean }) => Promise<LiveChatAvailability>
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
  const onFullScreenMessagesRoute =
    pathname === '/account/messages' ||
    pathname === '/account/chat-history'

  const onPaymentRouteRef = useRef(onPaymentRoute)
  onPaymentRouteRef.current = onPaymentRoute
  const onFullScreenMessagesRouteRef = useRef(onFullScreenMessagesRoute)
  onFullScreenMessagesRouteRef.current = onFullScreenMessagesRoute

  // Never keep desktop drawer or in-page toast open on payment routes or full-screen messages pages.
  useEffect(() => {
    if (onPaymentRoute || onFullScreenMessagesRoute) {
      setDrawerOpen(false)
      setActiveToast(null)
    }
  }, [onPaymentRoute, onFullScreenMessagesRoute])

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
    sitePresenceReporterRef.current?.reportLeaving('site')
    notificationDeduperRef.current.clear()
    tokenManager.clear()
    setAvailabilitySync('guest')
    resetUnreadCount()
    setDrawerOpen(false)
    setActiveToast(null)
  }, [resetUnreadCount, setAvailabilitySync, tokenManager])

  const refreshAvailability = useCallback(
    async (options?: { force?: boolean }): Promise<LiveChatAvailability> => {
      const epoch = ++probeEpochRef.current
      if (options?.force) {
        unreadTrackerRef.current.reset()
        tokenManager.clear()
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
          setAvailabilitySync('enabled')
          try {
            const boot = await fetchChatBootstrap(tokenManager)
            if (mountedRef.current && epoch === probeEpochRef.current) {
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

  // Strictly zero requests for unauthenticated visitors and strictly single probe per
  // (sessionVersion, pathname) so 401/403 on /account/* can never trigger a probe loop.
  useEffect(() => {
    const decision = evaluateLiveChatAutoProbe({
      pathname,
      browserPathname,
      sessionVersion,
      hasAuthHint: readLiveChatAuthHint(),
      availability: availabilityRef.current,
      lastProbedKey: lastAutoProbedKeyRef.current,
    })
    if (decision.action === 'skip') return
    if (decision.action === 'mark_guest') {
      setAvailability((prev) => (prev === 'idle' ? 'guest' : prev))
      return
    }
    lastAutoProbedKeyRef.current = decision.probeKey
    void refreshAvailability({ force: false })
  }, [browserPathname, pathname, refreshAvailability, sessionVersion])

  // Keep synchronized with cross-tab and in-tab sign-in / sign-out events.
  useEffect(() => {
    return subscribeSessionChanges(() => {
      if (!mountedRef.current) return
      const hasAuthHintAfterEvent = readLiveChatAuthHint()
      probeEpochRef.current += 1
      sitePresenceReporterRef.current?.reportLeaving('site')
      notificationDeduperRef.current.clear()
      tokenManager.clear()
      lastAutoProbedKeyRef.current = null
      setDrawerOpen(false)
      setActiveToast(null)
      resetUnreadCount()
      setSessionVersion((v) => v + 1)

      if (isTrackOrIsolatedNoAuthProbePath(pathname, browserPathname)) {
        setAvailabilitySync('guest')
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
    })
  }, [])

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
      if (disposed) return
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
              event.type === 'message.upserted' &&
              isIncomingSupportMessage(event.message) &&
              !event.message.isDeleted &&
              !event.message.isEdited
            ) {
              notifyIncomingSupportMessage(event.message)
              void fetchChatBootstrap(tokenManager)
                .then((boot) => {
                  if (!disposed) setUnreadCount(boot.unreadCount, boot.version)
                })
                .catch(() => {})
            }
          },
        })
      } catch {
        // Reconnect gently in background.
      } finally {
        connected = false
        presence.setConnectionId(null)
      }
      if (!disposed && !nextController.signal.aborted) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          backoffMs = Math.min(30_000, backoffMs * 2)
          void connectUnreadStream()
        }, backoffMs)
      }
    }

    void connectUnreadStream()

    const onVisibility = () => {
      if (disposed) return
      const nextVis = readDocumentPresenceVisibility()
      presence.reportState('site', nextVis)
      if (nextVis === 'visible') {
        void fetchChatBootstrap(tokenManager)
          .then((boot) => {
            if (!disposed) setUnreadCount(boot.unreadCount, boot.version)
          })
          .catch(() => {})
      }
    }

    const onPageHide = () => {
      presence.reportLeaving('site')
    }

    const onPageShow = (evt: PageTransitionEvent) => {
      if (disposed) return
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
        .catch(() => {})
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
  }, [])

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
        availability === 'forbidden',
      unreadCount,
      drawerOpen,
      pendingProductContext,
      tokenManager,
      desktopNotificationsState,
      messageSoundEnabled,
      openLiveChat,
      closeLiveChat,
      toggleLiveChatDrawer,
      clearPendingProductContext,
      setUnreadCount,
      refreshAvailability,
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
      pendingProductContext,
      tokenManager,
      desktopNotificationsState,
      messageSoundEnabled,
      openLiveChat,
      closeLiveChat,
      toggleLiveChatDrawer,
      clearPendingProductContext,
      setUnreadCount,
      refreshAvailability,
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
        <LiveChatDesktopDrawer />
      ) : null}
    </LiveChatContext.Provider>
  )
}
