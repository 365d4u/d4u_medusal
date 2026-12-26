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
  evaluateLiveChatAutoProbe,
  fetchChatBootstrap,
  isAccountProtectedLiveChatPath,
  isLiveChatPaymentRoute,
  isTrackOrIsolatedNoAuthProbePath,
  normalizeLiveChatPathname,
  readLiveChatAuthHint,
  rememberProductContextMeta,
  sanitizeProductContext,
  type LiveChatAvailability,
  type LiveChatProductContext,
} from '@/lib/live-chat'
import { subscribeSessionChanges } from '@/lib/store-api'
import { navigateRespectingPrivacyBoundary } from '@/lib/tracking'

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
  openLiveChat: (productContext?: LiveChatProductContext | null) => void
  closeLiveChat: () => void
  toggleLiveChatDrawer: () => void
  clearPendingProductContext: () => void
  setUnreadCount: (count: number) => void
  refreshAvailability: (options?: { force?: boolean }) => Promise<LiveChatAvailability>
  markSessionExpired: () => void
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

  const mountedRef = useRef(true)
  const probeEpochRef = useRef(0)
  const availabilityRef = useRef<LiveChatAvailability>(availability)
  availabilityRef.current = availability
  const lastAutoProbedKeyRef = useRef<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    if (typeof window !== 'undefined') {
      setBrowserPathname(window.location.pathname)
    }
    return () => {
      mountedRef.current = false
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

  // Never keep desktop drawer open on payment routes or full-screen messages pages.
  useEffect(() => {
    if (onPaymentRoute || onFullScreenMessagesRoute) {
      setDrawerOpen(false)
    }
  }, [onPaymentRoute, onFullScreenMessagesRoute])

  const setUnreadCount = useCallback((count: number) => {
    setUnreadCountState(Math.max(0, count))
  }, [])

  const setAvailabilitySync = useCallback((next: LiveChatAvailability) => {
    availabilityRef.current = next
    setAvailability(next)
  }, [])

  const markSessionExpired = useCallback(() => {
    probeEpochRef.current += 1
    tokenManager.clear()
    setAvailabilitySync('guest')
    setUnreadCountState(0)
    setDrawerOpen(false)
  }, [setAvailabilitySync, tokenManager])

  const refreshAvailability = useCallback(
    async (options?: { force?: boolean }): Promise<LiveChatAvailability> => {
      const epoch = ++probeEpochRef.current
      if (options?.force) {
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
              setUnreadCountState(Math.max(0, boot.unreadCount))
            }
          } catch {
            // Unread badge will sync when stream/view connects.
          }
          return 'enabled'
        }
        if (result.status === 'disabled') {
          setAvailabilitySync('disabled')
          setUnreadCountState(0)
          setDrawerOpen(false)
          return 'disabled'
        }
        if (result.status === 'forbidden') {
          setAvailabilitySync('forbidden')
          setUnreadCountState(0)
          setDrawerOpen(false)
          return 'forbidden'
        }
        if (result.status === 'unauthenticated') {
          setAvailabilitySync('guest')
          setUnreadCountState(0)
          setDrawerOpen(false)
          return 'guest'
        }
        setAvailabilitySync('unavailable')
        setDrawerOpen(false)
        return 'unavailable'
      } catch {
        if (!mountedRef.current || epoch !== probeEpochRef.current) {
          return 'idle'
        }
        setAvailabilitySync('unavailable')
        return 'unavailable'
      }
    },
    [setAvailabilitySync, tokenManager]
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
      tokenManager.clear()
      lastAutoProbedKeyRef.current = null
      setDrawerOpen(false)
      setUnreadCountState(0)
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
  }, [browserPathname, pathname, refreshAvailability, sessionVersion, setAvailabilitySync, tokenManager])

  // Mutual exclusion with other contact popovers.
  useEffect(() => {
    return subscribeContactMenuOpened('live_chat_drawer', () => {
      setDrawerOpen(false)
    })
  }, [])

  // Lightweight background unread sync via stream while authenticated & enabled,
  // paused when full-screen messages or desktop drawer already holds an active stream.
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

    const connectUnreadStream = async () => {
      if (disposed) return
      controller?.abort()
      const nextController = new AbortController()
      controller = nextController
      try {
        await consumeChatEventStream(tokenManager, {
          signal: nextController.signal,
          onOpen: () => {
            backoffMs = 3_000
          },
          onEvent: (event) => {
            if (disposed) return
            if (event.type === 'unread.updated') {
              setUnreadCountState(Math.max(0, event.unreadCount))
            } else if (
              event.type === 'message.upserted' &&
              event.message.direction === 'outbound'
            ) {
              void fetchChatBootstrap(tokenManager)
                .then((boot) => {
                  if (!disposed) setUnreadCountState(Math.max(0, boot.unreadCount))
                })
                .catch(() => {})
            }
          },
        })
      } catch {
        // Reconnect gently in background.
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
      if (disposed || document.visibilityState !== 'visible') return
      void fetchChatBootstrap(tokenManager)
        .then((boot) => {
          if (!disposed) setUnreadCountState(Math.max(0, boot.unreadCount))
        })
        .catch(() => {})
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }

    return () => {
      disposed = true
      controller?.abort()
      if (reconnectTimer !== null) clearTimeout(reconnectTimer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [
    availability,
    drawerOpen,
    onFullScreenMessagesRoute,
    onIsolatedNoProbeRoute,
    tokenManager,
  ])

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
        return
      }

      if (onFullScreenMessagesRoute) {
        // Already viewing full-screen messages: never stack a duplicate drawer.
        setDrawerOpen(false)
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
      notifyContactMenuOpened('live_chat_drawer')
      setDrawerOpen(true)
    },
    [browserPathname, onFullScreenMessagesRoute, onPaymentRoute, pathname, router]
  )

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
      openLiveChat,
      closeLiveChat,
      toggleLiveChatDrawer,
      clearPendingProductContext,
      setUnreadCount,
      refreshAvailability,
      markSessionExpired,
    }),
    [
      availability,
      unreadCount,
      drawerOpen,
      pendingProductContext,
      tokenManager,
      openLiveChat,
      closeLiveChat,
      toggleLiveChatDrawer,
      clearPendingProductContext,
      setUnreadCount,
      refreshAvailability,
      markSessionExpired,
    ]
  )

  return (
    <LiveChatContext.Provider value={value}>
      {children}
      {drawerOpen && availability === 'enabled' && !onPaymentRoute && !onFullScreenMessagesRoute ? (
        <LiveChatDesktopDrawer />
      ) : null}
    </LiveChatContext.Provider>
  )
}
