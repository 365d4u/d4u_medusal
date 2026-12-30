'use client'

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { MessagesSquare, Package } from 'lucide-react'
import { usePathname, useRouter } from 'next/navigation'
import {
  describeAccountError,
  fetchAccountSession,
  logoutAccount,
  shouldClearCartOnAccountLoginRedirect,
  type AccountCustomerProfile,
  type AccountLoginRedirectReason,
} from '@/lib/account-api'
import {
  createAccountSessionController,
  type AccountSessionController,
} from '@/lib/account-session-guard'
import { subscribeSessionChanges } from '@/lib/store-api'
import { useCart } from '@/components/cart/CartProvider'
import { useOptionalLiveChat } from '@/components/live-chat/LiveChatProvider'
import { isLiveChatFeatureEnabled } from '@/lib/live-chat'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'

export type AccountTabKey =
  | 'overview'
  | 'custom-orders'
  | 'orders'
  | 'products'
  | 'chat-history'
  | 'wishlist'
  | 'addresses'
  | 'profile'

export type { AccountLoginRedirectReason }

export interface AccountShellContext {
  customer: AccountCustomerProfile
  setCustomer: (next: AccountCustomerProfile) => void
  refreshSession: () => Promise<AccountCustomerProfile | null>
  redirectToLogin: (reason?: AccountLoginRedirectReason) => void
  signOutThisDevice?: () => Promise<void>
}

interface AccountShellProps {
  activeTab: AccountTabKey
  hideMobileChrome?: boolean
  children: (ctx: AccountShellContext) => ReactNode
}

const NAV_ITEMS: ReadonlyArray<{
  key: AccountTabKey
  label: string
  href: string
  icon: ReactNode
}> = [
  {
    key: 'overview',
    label: 'Overview',
    href: '/account',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="7" height="9" rx="1" />
        <rect x="14" y="3" width="7" height="5" rx="1" />
        <rect x="14" y="12" width="7" height="9" rx="1" />
        <rect x="3" y="16" width="7" height="5" rx="1" />
      </svg>
    ),
  },
  {
    key: 'orders',
    label: 'Product Orders',
    href: '/account/orders',
    icon: <Package size={16} strokeWidth={1.75} aria-hidden />,
  },
  {
    key: 'chat-history',
    label: 'Chat History',
    href: '/account/chat-history',
    icon: <MessagesSquare size={16} strokeWidth={1.75} aria-hidden />,
  },
  {
    key: 'wishlist',
    label: 'Saved Items',
    href: '/account/wishlist',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      </svg>
    ),
  },
  {
    key: 'addresses',
    label: 'Address Book',
    href: '/account/addresses',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
        <circle cx="12" cy="10" r="3" />
      </svg>
    ),
  },
  {
    key: 'profile',
    label: 'Profile & Security',
    href: '/account/profile',
    icon: (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="8" r="4" />
        <path d="M20 21a8 8 0 0 0-16 0" />
      </svg>
    ),
  },
]

function getCustomerDisplayName(customer: AccountCustomerProfile): string {
  const full = [customer.first_name, customer.last_name]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
  if (full) return full
  const prefix = customer.email.split('@')[0]
  return prefix || '365D4U Client'
}

function getCustomerInitials(customer: AccountCustomerProfile): string {
  const first = customer.first_name?.trim()?.[0]
  const last = customer.last_name?.trim()?.[0]
  if (first && last) return `${first}${last}`.toUpperCase()
  if (first) return first.toUpperCase()
  return (customer.email[0] || 'C').toUpperCase()
}

export interface AccountShellFrameProps {
  customer: AccountCustomerProfile
  activeTab: AccountTabKey
  signingOut?: boolean
  signOutError?: string | null
  onSignOut?: () => void
  previewMode?: boolean
  onPreviewNavBlocked?: (label: string) => void
  previewNavHrefs?: Partial<Record<AccountTabKey, string>>
  previewHiddenTabs?: ReadonlySet<AccountTabKey>
  hideMobileChrome?: boolean
  children: ReactNode
}

/**
 * Pure presentational Personal Center layout shared 1:1 between the real
 * `AccountShell` and read-only staff storefront preview (`previewMode`).
 * Contains ZERO session/auth/cart network side effects.
 */
export function AccountShellFrame({
  customer,
  activeTab,
  signingOut = false,
  signOutError = null,
  onSignOut,
  previewMode = false,
  onPreviewNavBlocked,
  previewNavHrefs,
  previewHiddenTabs,
  hideMobileChrome = false,
  children,
}: AccountShellFrameProps) {
  const displayName = getCustomerDisplayName(customer)
  const initials = getCustomerInitials(customer)
  const liveChat = useOptionalLiveChat()
  const customerLiveChatEligible = customer.live_chat_eligible !== false
  const liveChatNavEnabled = !previewMode && isLiveChatFeatureEnabled()
  const unreadMessages =
    liveChatNavEnabled && customerLiveChatEligible && liveChat?.enabled
      ? liveChat.unreadCount
      : 0
  const previewBlockedTitle = previewMode ? '仅支持客户只读预览' : undefined
  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (previewMode && previewHiddenTabs?.has(item.key)) return false
    if (!previewMode && item.key === 'chat-history' && !customerLiveChatEligible) {
      return false
    }
    return true
  })
  // Strictly gate mobile standalone chrome hiding to real storefront sessions (never Admin preview).
  const effectiveHideMobileChrome = !previewMode && hideMobileChrome

  return (
    <PageContainer
      maskSensitiveContent
      className={
        effectiveHideMobileChrome
          ? 'max-md:!px-0 max-md:!py-0'
          : undefined
      }
    >
      {/* Mobile Header + Horizontal Scrollable Tab Bar (strictly untouched in previewMode and >= 768px) */}
      <div
        data-testid="account-mobile-chrome"
        className={
          effectiveHideMobileChrome
            ? 'hidden md:block lg:hidden mb-6 space-y-4'
            : 'lg:hidden mb-6 space-y-4'
        }
      >
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0D0D0D] text-xs font-semibold text-white ring-1 ring-[#C9A96E]/60">
              {initials}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#0D0D0D] truncate">
                {displayName}
              </p>
              <p className="text-xs text-[#595959] truncate">
                {customer.email || '—'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={!previewMode && signingOut}
            title={previewBlockedTitle}
            onClick={
              previewMode
                ? (e) => {
                    e.preventDefault()
                    onPreviewNavBlocked?.('Sign out')
                  }
                : () => onSignOut?.()
            }
            className="shrink-0 rounded-full border border-[#D4D4D4] bg-white px-3 py-1.5 text-xs font-medium text-[#0D0D0D] hover:bg-[#F7F7F7] disabled:opacity-50 cursor-pointer"
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>

        <nav
          aria-label="Account sections"
          className={
            previewMode
              ? 'flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1'
              : 'flex flex-wrap items-center gap-2 pb-1 md:flex-nowrap md:overflow-x-auto md:-mx-1 md:px-1'
          }
        >
          {visibleNavItems.map((item) => {
            const isActive =
              item.key === activeTab ||
              (item.key === 'orders' &&
                (activeTab === 'products' || activeTab === 'custom-orders'))
            const itemLabel =
              (previewMode || liveChatNavEnabled) && item.key === 'chat-history'
                ? 'Messages'
                : item.label
            const itemHref =
              liveChatNavEnabled && item.key === 'chat-history' ? '/account/messages' : item.href
            const previewHref = previewMode ? previewNavHrefs?.[item.key] : undefined
            const isBlockedInPreview = previewMode && !previewHref
            const ownedByMobileTabBar =
              !previewMode &&
              (item.key === 'orders' || item.key === 'chat-history')
            return (
              <Link
                key={item.key}
                href={previewHref ?? itemHref}
                prefetch={previewMode ? false : undefined}
                aria-current={isActive ? 'page' : undefined}
                title={isBlockedInPreview ? previewBlockedTitle : undefined}
                data-account-mobile-nav-key={item.key}
                onClick={
                  isBlockedInPreview
                    ? (e) => {
                        e.preventDefault()
                        onPreviewNavBlocked?.(itemLabel)
                      }
                    : undefined
                }
                className={`${
                  ownedByMobileTabBar ? 'hidden md:inline-flex' : 'inline-flex'
                } items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors shrink-0 ${
                  isActive
                    ? 'bg-[#0D0D0D] text-white'
                    : previewMode
                      ? 'border border-[#E5E5E5] bg-white text-[#595959] hover:text-[#0D0D0D] hover:border-[#0D0D0D]'
                      : 'border border-[#E5E2DC] md:border-[#E5E5E5] bg-white text-[#595959] hover:text-[#0D0D0D] hover:border-[#0D0D0D]'
                }`}
              >
                {!previewMode && item.key === 'overview' ? (
                  <>
                    <span className="md:hidden">Account</span>
                    <span className="hidden md:inline">{itemLabel}</span>
                  </>
                ) : (
                  <span>{itemLabel}</span>
                )}
                {!previewMode && item.key === 'chat-history' && unreadMessages > 0 ? (
                  <span
                    data-testid="account-mobile-nav-unread"
                    className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-[#C81E1E] px-1 text-[10px] font-bold leading-none text-white tabular-nums"
                  >
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </span>
                ) : null}
              </Link>
            )
          })}
        </nav>
      </div>

      {/* Desktop 240px Left Sidebar + Content */}
      <div className="flex flex-col lg:flex-row gap-8 lg:gap-10 items-start">
        <aside className="hidden lg:flex lg:flex-col w-[240px] shrink-0 sticky top-[calc(var(--d4u-header-height,158px)+20px)] space-y-6">
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] p-4 space-y-3">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0D0D0D] text-xs font-semibold text-white ring-1 ring-[#C9A96E]/70">
                {initials}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#0D0D0D] truncate">
                  {displayName}
                </p>
                <p className="text-xs text-[#595959] truncate">
                  {customer.email || '—'}
                </p>
              </div>
            </div>
            <div className="pt-2 border-t border-[#E5E5E5] flex items-center justify-between text-[11px] text-[#737373]">
              <span>365D4U Member</span>
              <span className="text-[#C9A96E] font-medium">Atelier</span>
            </div>
          </div>

          <nav aria-label="Account navigation" className="space-y-1">
            {visibleNavItems.map((item) => {
              const isActive =
                item.key === activeTab ||
                (item.key === 'orders' &&
                  (activeTab === 'products' || activeTab === 'custom-orders'))
              const itemLabel =
                (previewMode || liveChatNavEnabled) && item.key === 'chat-history'
                  ? 'Messages'
                  : item.label
              const itemHref =
                liveChatNavEnabled && item.key === 'chat-history' ? '/account/messages' : item.href
              const previewHref = previewMode ? previewNavHrefs?.[item.key] : undefined
              const isBlockedInPreview = previewMode && !previewHref
              return (
                <Link
                  key={item.key}
                  href={previewHref ?? itemHref}
                  prefetch={previewMode ? false : undefined}
                  aria-current={isActive ? 'page' : undefined}
                  title={isBlockedInPreview ? previewBlockedTitle : undefined}
                  onClick={
                    isBlockedInPreview
                      ? (e) => {
                          e.preventDefault()
                          onPreviewNavBlocked?.(itemLabel)
                        }
                      : undefined
                  }
                  className={`flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-sm transition-colors ${
                    isActive
                      ? 'bg-[#0D0D0D] text-white font-medium'
                      : 'text-[#595959] hover:bg-[#F7F7F7] hover:text-[#0D0D0D]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className={isActive ? 'text-[#C9A96E]' : 'text-[#737373]'}>
                      {item.icon}
                    </span>
                    <span className="truncate">{itemLabel}</span>
                  </span>
                  {!previewMode && item.key === 'chat-history' && unreadMessages > 0 ? (
                    <span
                      data-testid="account-sidebar-messages-unread"
                      className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#C81E1E] px-1.5 text-[10.5px] font-bold leading-none text-white tabular-nums"
                    >
                      {unreadMessages > 99 ? '99+' : unreadMessages}
                    </span>
                  ) : null}
                </Link>
              )
            })}
          </nav>

          <div className="pt-4 border-t border-[#E5E5E5]">
            <button
              type="button"
              disabled={!previewMode && signingOut}
              title={previewBlockedTitle}
              onClick={
                previewMode
                  ? (e) => {
                      e.preventDefault()
                      onPreviewNavBlocked?.('Sign out')
                    }
                  : () => onSignOut?.()
              }
              className="w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm text-[#595959] hover:bg-[#F7F7F7] hover:text-[#0D0D0D] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" x2="9" y1="12" y2="12" />
              </svg>
              <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
        </aside>

        <section className="flex-1 min-w-0 w-full space-y-4">
          {signOutError ? <Alert variant="danger">{signOutError}</Alert> : null}
          {children}
        </section>
      </div>
    </PageContainer>
  )
}

export function AccountShell({
  activeTab,
  hideMobileChrome = false,
  children,
}: AccountShellProps) {
  const router = useRouter()
  const pathname = usePathname()
  const { clearCartLocal } = useCart()
  const liveChat = useOptionalLiveChat()

  const [customer, setCustomer] = useState<AccountCustomerProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [verifyingSession, setVerifyingSession] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [signingOut, setSigningOut] = useState(false)

  const mountedRef = useRef(true)
  const redirectingRef = useRef(false)
  const signingOutRef = useRef(false)
  const pendingSignOutReverifyRef = useRef<null | 'passive' | 'session_change'>(null)
  const shellIdentityVersionRef = useRef(0)
  const activeCustomerIdRef = useRef<string | null>(null)
  const signOutErrorCustomerIdRef = useRef<string | null>(null)
  const clearCartLocalRef = useRef(clearCartLocal)
  clearCartLocalRef.current = clearCartLocal

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const redirectToLogin = useCallback(
    (reason?: AccountLoginRedirectReason) => {
      if (redirectingRef.current) return
      redirectingRef.current = true
      if (shouldClearCartOnAccountLoginRedirect(reason)) {
        clearCartLocal()
      }
      const params = new URLSearchParams()
      if (pathname && pathname.startsWith('/account') && pathname !== '/account/login') {
        params.set('next', pathname)
      }
      if (reason) {
        params.set('reason', reason)
      }
      const query = params.toString()
      router.replace(query ? `/account/login?${query}` : '/account/login')
    },
    [clearCartLocal, pathname, router]
  )

  const redirectToLoginRef = useRef(redirectToLogin)
  redirectToLoginRef.current = redirectToLogin

  const sessionControllerRef = useRef<AccountSessionController | null>(null)
  if (!sessionControllerRef.current) {
    sessionControllerRef.current = createAccountSessionController({
      fetchSession: () => fetchAccountSession(),
      describeError: describeAccountError,
      isMounted: () => mountedRef.current,
      isRedirecting: () => redirectingRef.current,
      onCustomerChange: (next) => {
        const nextId = next?.id ?? null
        if (activeCustomerIdRef.current !== nextId) {
          shellIdentityVersionRef.current += 1
        }
        if (
          nextId &&
          signOutErrorCustomerIdRef.current &&
          nextId !== signOutErrorCustomerIdRef.current
        ) {
          signOutErrorCustomerIdRef.current = null
          setSignOutError(null)
        }
        activeCustomerIdRef.current = nextId
        setCustomer(next)
      },
      onLoadingChange: (next) => {
        setLoading(next)
      },
      onVerifyingChange: (next) => {
        setVerifyingSession(next)
      },
      onSessionErrorChange: (next) => {
        setSessionError(next)
      },
      onClearTransientUi: () => {
        setSignOutError(null)
      },
      onUnauthenticated: (redirectReason) => {
        if (shouldClearCartOnAccountLoginRedirect(redirectReason)) {
          clearCartLocalRef.current()
        }
        redirectToLoginRef.current(redirectReason)
      },
    })
  }

  const refreshSession = useCallback(async (): Promise<AccountCustomerProfile | null> => {
    return sessionControllerRef.current?.refresh() ?? null
  }, [])

  useEffect(() => {
    void refreshSession()
  }, [refreshSession])

  useEffect(() => {
    if (!customer || !liveChat) return
    liveChat.syncCustomerEligibility(customer.live_chat_eligible)
  }, [customer, customer?.id, customer?.live_chat_eligible, liveChat])

  // Sync account identity across tabs (BroadcastChannel / storage signal) and on tab focus/visibility.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const handleSessionSignal = () => {
      if (!mountedRef.current || redirectingRef.current) return
      // Synchronously bump shell identity version and clear active customer so any
      // pre-commit stale child PATCH callback is immediately rejected.
      shellIdentityVersionRef.current += 1
      activeCustomerIdRef.current = null
      setCustomer(null)
      if (signingOutRef.current) {
        pendingSignOutReverifyRef.current = 'session_change'
        sessionControllerRef.current?.invalidateInFlight()
        return
      }
      void sessionControllerRef.current?.handleSessionChanged()
    }
    const triggerPassiveRefresh = () => {
      if (!mountedRef.current || redirectingRef.current) return
      if (signingOutRef.current) {
        if (pendingSignOutReverifyRef.current === null) {
          pendingSignOutReverifyRef.current = 'passive'
        }
        return
      }
      void sessionControllerRef.current?.refresh()
    }
    const unsubscribe = subscribeSessionChanges(handleSessionSignal)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerPassiveRefresh()
      }
    }
    window.addEventListener('focus', triggerPassiveRefresh)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', triggerPassiveRefresh)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  const handleSignOut = useCallback(async () => {
    if (signingOutRef.current || redirectingRef.current) return
    signingOutRef.current = true
    pendingSignOutReverifyRef.current = null
    const initiatorCustomerId = activeCustomerIdRef.current
    // Immediately hide private content, invalidate child callbacks, and invalidate in-flight reads.
    shellIdentityVersionRef.current += 1
    activeCustomerIdRef.current = null
    setSigningOut(true)
    setSignOutError(null)
    sessionControllerRef.current?.beginSignOut()

    let nextSignOutError: string | null = null
    try {
      const res = await logoutAccount({ all_devices: false })
      if (!mountedRef.current || redirectingRef.current) return
      if (res.ok && res.remote_revoked) {
        clearCartLocalRef.current()
        redirectToLoginRef.current('signed_out')
        return
      }
      if (res.ok && res.already_signed_out) {
        clearCartLocalRef.current()
        redirectToLoginRef.current('already_signed_out')
        return
      }
      if (res.local_cleared) {
        clearCartLocalRef.current()
        redirectToLoginRef.current('local_only')
        return
      }
      nextSignOutError =
        'Unable to complete sign-out right now. Please try again.'
    } catch (err) {
      if (!mountedRef.current || redirectingRef.current) return
      nextSignOutError = describeAccountError(err)
    } finally {
      signingOutRef.current = false
      const pendingSignal = pendingSignOutReverifyRef.current
      pendingSignOutReverifyRef.current = null
      if (mountedRef.current) {
        setSigningOut(false)
      }
      if (mountedRef.current && !redirectingRef.current) {
        if (pendingSignal === 'session_change') {
          signOutErrorCustomerIdRef.current = null
          setSignOutError(null)
          void sessionControllerRef.current?.handleSessionChanged()
        } else {
          signOutErrorCustomerIdRef.current = initiatorCustomerId
          setSignOutError(nextSignOutError)
          void sessionControllerRef.current?.refresh()
        }
      }
    }
  }, [])

  const shellContext = useMemo<AccountShellContext | null>(() => {
    if (!customer) return null
    const capturedVersion = shellIdentityVersionRef.current
    const capturedCustomerId = customer.id
    const updateCustomerForIdentity = (updated: AccountCustomerProfile) => {
      if (
        !mountedRef.current ||
        redirectingRef.current ||
        signingOutRef.current ||
        shellIdentityVersionRef.current !== capturedVersion ||
        updated.id !== capturedCustomerId ||
        activeCustomerIdRef.current !== capturedCustomerId
      ) {
        return
      }
      setCustomer(updated)
    }
    return {
      customer,
      setCustomer: updateCustomerForIdentity,
      refreshSession,
      redirectToLogin,
      signOutThisDevice: handleSignOut,
    }
  }, [customer, refreshSession, redirectToLogin, handleSignOut])

  if (loading || verifyingSession || signingOut) {
    return (
      <PageContainer maskSensitiveContent>
        <div className="flex flex-col lg:flex-row gap-8">
          <div className="hidden lg:block w-[240px] shrink-0 space-y-3">
            <div className="h-20 rounded-xl bg-[#F7F7F7] border border-[#E5E5E5] animate-pulse" />
            <div className="h-64 rounded-xl bg-[#F7F7F7] border border-[#E5E5E5] animate-pulse" />
          </div>
          <div className="flex-1 min-w-0">
            <Card
              padding="lg"
              data-testid={
                signingOut
                  ? 'account-session-signing-out'
                  : verifyingSession
                    ? 'account-session-verifying'
                    : 'account-session-loading'
              }
              className="text-center space-y-3"
            >
              <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
              <p className="text-xs text-[#595959]">
                {signingOut
                  ? 'Signing out…'
                  : verifyingSession
                    ? 'Updating your account session…'
                    : 'Loading your account…'}
              </p>
            </Card>
          </div>
        </div>
      </PageContainer>
    )
  }

  if (sessionError && !customer) {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <Alert
          variant="danger"
          title="Unable to verify your session"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setLoading(true)
                void refreshSession()
              }}
            >
              Retry
            </Button>
          }
        >
          {sessionError}
        </Alert>
      </PageContainer>
    )
  }

  if (!customer) {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-7 w-7 rounded-full border-2 border-[#E5E5E5] border-t-[#0D0D0D] animate-spin" />
          <p className="text-xs text-[#595959]">Redirecting to sign in…</p>
        </Card>
      </PageContainer>
    )
  }

  return (
    <AccountShellFrame
      customer={customer}
      activeTab={activeTab}
      signingOut={signingOut}
      signOutError={signOutError}
      onSignOut={() => void handleSignOut()}
      hideMobileChrome={hideMobileChrome}
    >
      {shellContext ? (
        <Fragment key={customer.id}>{children(shellContext)}</Fragment>
      ) : null}
    </AccountShellFrame>
  )
}
