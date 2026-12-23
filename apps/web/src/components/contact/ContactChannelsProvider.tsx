'use client'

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
import { contactCopyListener } from '@/lib/tracking/contact-copy'
import { usePathname } from 'next/navigation'
import {
  CONTACT_CHANNELS_API_PATH,
  CONTACT_CHANNELS_CRISP_MAX_AGE_MS,
  CONTACT_CHANNELS_FETCH_TIMEOUT_MS,
  CONTACT_CHANNELS_POLL_INTERVAL_MS,
  DEFAULT_CONTACT_CHANNELS_VIEW,
  SMS_PIN_COOKIE_NAME,
  SMS_SEED_COOKIE_NAME,
  WA_PIN_COOKIE_NAME,
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
  parseStorefrontContactChannelsResponse,
  persistClientContactPin,
  readContactPinCookie,
  resolveContactChannelsView,
  type ResolvedContactChannelsView,
  type StorefrontContactChannelsResponse,
} from '@/lib/contact-channels'
import { isCrispExcludedRoute } from '@/lib/crisp'

const ContactChannelsContext = createContext<ResolvedContactChannelsView>(
  DEFAULT_CONTACT_CHANNELS_VIEW
)

const REVALIDATION_COALESCE_WINDOW_MS = 800

function getEffectiveBrowserPath(routerPathname: string | null): string {
  if (typeof window !== 'undefined' && window.location?.pathname) {
    return window.location.pathname
  }
  return routerPathname ?? '/'
}

function isRouteHardExcluded(routerPathname: string | null): boolean {
  const browserPath = getEffectiveBrowserPath(routerPathname)
  return (
    isCrispExcludedRoute(browserPath) || isCrispExcludedRoute(routerPathname)
  )
}

function applyClientPins(
  payload: StorefrontContactChannelsResponse,
  pathname: string | null,
  memoryPins: { sms: string | null; whatsapp: string | null }
): ResolvedContactChannelsView {
  const cookieStr = typeof document !== 'undefined' ? document.cookie : ''
  const smsPinCookie = readContactPinCookie(cookieStr, SMS_PIN_COOKIE_NAME)
  const smsSeedCookie = readContactPinCookie(cookieStr, SMS_SEED_COOKIE_NAME)
  const waPinCookie = readContactPinCookie(cookieStr, WA_PIN_COOKIE_NAME)

  const view = resolveContactChannelsView({
    payload,
    loaded: true,
    pathname,
    smsPinCookie,
    smsSeedCookie,
    smsMemoryPin: memoryPins.sms,
    waPinCookie,
    waMemoryPin: memoryPins.whatsapp,
  })

  if (view.sms) {
    memoryPins.sms = view.sms.id
    if (view.sms.shouldUpdatePin) {
      persistClientContactPin(
        SMS_PIN_COOKIE_NAME,
        view.sms.id,
        view.sms.cookieDays
      )
    }
  } else {
    memoryPins.sms = null
  }

  if (view.whatsapp) {
    memoryPins.whatsapp = view.whatsapp.id
    if (view.whatsapp.shouldUpdatePin) {
      persistClientContactPin(
        WA_PIN_COOKIE_NAME,
        view.whatsapp.id,
        view.whatsapp.cookieDays
      )
    }
  } else {
    memoryPins.whatsapp = null
  }

  return view
}

function failCloseCrispOnPayload(
  payload: StorefrontContactChannelsResponse
): StorefrontContactChannelsResponse {
  if (!payload.crisp_enabled && payload.crisp_website_id === null) {
    return payload
  }
  return {
    ...payload,
    crisp_enabled: false,
    crisp_website_id: null,
    surfaces: filterSurfacesByAvailability(
      payload.surfaces,
      payload.channels,
      false
    ),
  }
}

export interface ContactChannelsProviderProps {
  children?: ReactNode
  pollIntervalMs?: number
  fetchTimeoutMs?: number
  crispMaxAgeMs?: number
}

/**
 * Single storefront contact-channels runtime provider (mounted in root `layout.tsx`).
 *
 * - SSR and first client hydration ALWAYS render `DEFAULT_CONTACT_CHANNELS_VIEW`
 *   (Crisp strictly OFF, deterministic operational fallbacks, zero cookie/random/DOM reads)
 *   preserving 34/34 static SSG routes and zero React #418 hydration errors.
 * - On hard-isolated routes (`/pay*`, `/payit*`, `/checkout*`, `/account/checkout-resume*`,
 *   `/tracking*`): performs ZERO `/shop/api/contact-channels` fetches.
 * - On eligible routes: performs ONE immediate uncached fetch on mount, refreshes every
 *   30s while visible, and immediately revalidates on `visibilitychange` (visible),
 *   `pageshow` (including bfcache `event.persisted`), `focus`, and `online`, with a 5s
 *   request timeout and a 45s hard local expiry on Crisp ON state.
 * - Resolves dual independent sticky pools (`_d4u_sms_pin` + `_d4u_sms_seed` for SMS,
 *   independent `_d4u_wa_pin` for WhatsApp) with in-memory fallback if cookies are blocked.
 */
export function ContactChannelsProvider({
  children,
  pollIntervalMs = CONTACT_CHANNELS_POLL_INTERVAL_MS,
  fetchTimeoutMs = CONTACT_CHANNELS_FETCH_TIMEOUT_MS,
  crispMaxAgeMs = CONTACT_CHANNELS_CRISP_MAX_AGE_MS,
}: ContactChannelsProviderProps) {
  const pathname = usePathname()
  const pathnameRef = useRef(pathname)
  pathnameRef.current = pathname

  const [view, setView] = useState<ResolvedContactChannelsView>(
    DEFAULT_CONTACT_CHANNELS_VIEW
  )

  const latestPayloadRef = useRef<StorefrontContactChannelsResponse>(
    buildFallbackContactChannelsResponse({ degraded: false })
  )
  const memoryPinsRef = useRef<{ sms: string | null; whatsapp: string | null }>({
    sms: null,
    whatsapp: null,
  })
  const crispConfirmedAtRef = useRef<number | null>(null)
  const crispExpiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inflightRef = useRef<{
    controller: AbortController | null
    startedAt: number
    seq: number
  } | null>(null)
  const fetchSeqRef = useRef(0)

  const clearCrispExpiryTimer = useCallback(() => {
    if (crispExpiryTimerRef.current !== null) {
      clearTimeout(crispExpiryTimerRef.current)
      crispExpiryTimerRef.current = null
    }
  }, [])

  const expireCrispImmediately = useCallback(() => {
    clearCrispExpiryTimer()
    crispConfirmedAtRef.current = null
    const closedPayload = failCloseCrispOnPayload(latestPayloadRef.current)
    latestPayloadRef.current = closedPayload
    setView(
      applyClientPins(
        closedPayload,
        getEffectiveBrowserPath(pathnameRef.current),
        memoryPinsRef.current
      )
    )
  }, [clearCrispExpiryTimer])

  const scheduleCrispExpiry = useCallback(
    (confirmedAtMs: number) => {
      clearCrispExpiryTimer()
      crispConfirmedAtRef.current = confirmedAtMs
      const remainingMs = confirmedAtMs + crispMaxAgeMs - Date.now()
      if (remainingMs <= 0) {
        expireCrispImmediately()
        return
      }
      crispExpiryTimerRef.current = setTimeout(() => {
        expireCrispImmediately()
      }, remainingMs)
    },
    [clearCrispExpiryTimer, crispMaxAgeMs, expireCrispImmediately]
  )

  // Keep hard-excluded state reactive across router pathname changes without
  // re-fetching on ordinary eligible-to-eligible SPA transitions.
  const isRouterExcluded = isCrispExcludedRoute(pathname)

  useEffect(() => {
    if (isRouteHardExcluded(pathname)) {
      clearCrispExpiryTimer()
      crispConfirmedAtRef.current = null
      inflightRef.current?.controller?.abort()
      inflightRef.current = null
      setView((prev) => {
        if (!prev.crispEnabled && prev.crispWebsiteId === null) return prev
        return {
          ...prev,
          crispEnabled: false,
          crispWebsiteId: null,
          surfaces: {
            ...prev.surfaces,
            quick: prev.surfaces.quick.filter((id) => id !== 'live_chat'),
            contact: prev.surfaces.contact.filter((id) => id !== 'live_chat'),
          },
        }
      })
      return
    }

    let unmounted = false

    const commitPayload = (
      payload: StorefrontContactChannelsResponse,
      requestStartedAt: number
    ) => {
      if (unmounted) return
      if (isRouteHardExcluded(pathnameRef.current)) {
        clearCrispExpiryTimer()
        crispConfirmedAtRef.current = null
        return
      }

      const alreadyExpired =
        payload.crisp_enabled && Date.now() - requestStartedAt >= crispMaxAgeMs
      const effectivePayload = alreadyExpired
        ? failCloseCrispOnPayload(payload)
        : payload

      latestPayloadRef.current = effectivePayload
      if (effectivePayload.crisp_enabled && effectivePayload.crisp_website_id) {
        scheduleCrispExpiry(requestStartedAt)
      } else {
        clearCrispExpiryTimer()
        crispConfirmedAtRef.current = null
      }

      setView(
        applyClientPins(
          effectivePayload,
          getEffectiveBrowserPath(pathnameRef.current),
          memoryPinsRef.current
        )
      )
    }

    const fetchLatest = (options: { force?: boolean } = {}) => {
      if (unmounted) return
      if (isRouteHardExcluded(pathnameRef.current)) return

      const now = Date.now()
      // Enforce 45s hard local expiry on Crisp ON before issuing/awaiting refresh.
      if (
        crispConfirmedAtRef.current !== null &&
        now - crispConfirmedAtRef.current >= crispMaxAgeMs
      ) {
        expireCrispImmediately()
      }

      const active = inflightRef.current
      if (
        active &&
        !options.force &&
        now - active.startedAt < REVALIDATION_COALESCE_WINDOW_MS
      ) {
        return
      }

      active?.controller?.abort()
      const controller =
        typeof AbortController !== 'undefined' ? new AbortController() : null
      const seq = ++fetchSeqRef.current
      const requestStartedAt = Date.now()
      inflightRef.current = { controller, startedAt: requestStartedAt, seq }

      let timedOut = false
      const timeoutId = setTimeout(() => {
        timedOut = true
        controller?.abort()
      }, fetchTimeoutMs)

      void fetch(CONTACT_CHANNELS_API_PATH, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      })
        .then(async (res) => {
          if (!res.ok) return null
          const json: unknown = await res.json().catch(() => null)
          return parseStorefrontContactChannelsResponse(json)
        })
        .catch(() => null)
        .then((parsed) => {
          clearTimeout(timeoutId)
          if (inflightRef.current?.seq === seq) {
            inflightRef.current = null
          }
          if (unmounted || seq !== fetchSeqRef.current) return
          if (isRouteHardExcluded(pathnameRef.current)) return

          if (parsed) {
            commitPayload(parsed, requestStartedAt)
            return
          }

          // Fail closed on Crisp when fetch fails/times out/returns corrupt JSON;
          // preserve safe operational channels without throwing.
          const fallback = timedOut
            ? failCloseCrispOnPayload(latestPayloadRef.current)
            : buildFallbackContactChannelsResponse({ degraded: true })
          commitPayload(
            { ...fallback, degraded: true },
            requestStartedAt
          )
        })
    }

    // Immediate initial fetch on mount
    fetchLatest({ force: true })

    // 30s live refresh while tab is visible
    const pollTimer = setInterval(() => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState !== 'visible'
      ) {
        return
      }
      fetchLatest()
    }, pollIntervalMs)

    const onVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible'
      ) {
        fetchLatest()
      }
    }

    const onPageShow = (event: PageTransitionEvent) => {
      // Ignore the initial non-persisted pageshow fired immediately after mount;
      // always revalidate immediately on bfcache restore (event.persisted === true).
      if (!event.persisted) return
      fetchLatest({ force: true })
    }

    const onFocus = () => {
      fetchLatest()
    }

    const onOnline = () => {
      fetchLatest({ force: true })
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onOnline)

    return () => {
      unmounted = true
      clearInterval(pollTimer)
      clearCrispExpiryTimer()
      inflightRef.current?.controller?.abort()
      inflightRef.current = null
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onOnline)
    }
    // Intentionally depend ONLY on `isRouterExcluded` (plus timing config) so
    // SPA transitions between eligible storefront pages do not fire duplicate fetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isRouterExcluded,
    pollIntervalMs,
    fetchTimeoutMs,
    crispMaxAgeMs,
    clearCrispExpiryTimer,
    expireCrispImmediately,
    scheduleCrispExpiry,
  ])

  const contextValue = useMemo<ResolvedContactChannelsView>(() => {
    if (!isCrispExcludedRoute(pathname)) {
      return view
    }
    if (!view.crispEnabled && view.crispWebsiteId === null) {
      return view
    }
    return {
      ...view,
      crispEnabled: false,
      crispWebsiteId: null,
      surfaces: {
        ...view.surfaces,
        quick: view.surfaces.quick.filter((id) => id !== 'live_chat'),
        contact: view.surfaces.contact.filter((id) => id !== 'live_chat'),
      },
    }
  }, [pathname, view])

  useEffect(() => {
    const listener = contactCopyListener(contextValue)
    document.addEventListener('copy', listener, { passive: true })
    return () => document.removeEventListener('copy', listener)
  }, [contextValue])

  return (
    <ContactChannelsContext.Provider value={contextValue}>
      {children}
    </ContactChannelsContext.Provider>
  )
}

export function useContactChannels(): ResolvedContactChannelsView {
  return useContext(ContactChannelsContext)
}
