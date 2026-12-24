'use client'

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { StorefrontPreviewSession } from '@d4u/contracts/customer-tools'
import type { OrderKind } from '@d4u/contracts/order-center'
import type { AccountCustomerProfile } from '@/lib/account-api'
import {
  clearPreviewSessionMetadata,
  createPreviewChatMediaProbe,
  createPreviewScopedFetch,
  getPreviewHandshakeContext,
  getPreviewSessionMetadata,
} from '@/lib/preview-orders-client'
import {
  buildPreviewChatMediaUrl,
  parsePreviewNavigateMessage,
  PREVIEW_HANDSHAKE_MESSAGE_TYPES,
  PREVIEW_ORDERS_ROOT,
  type PreviewSyncedRouteKind,
} from '@/lib/preview-orders-path'
import { AccountChatHistory } from './AccountChatHistory'
import { AccountProductsClient } from './AccountProductsClient'
import {
  AccountShellFrame,
  type AccountShellContext,
  type AccountTabKey,
} from './AccountShell'
import { UnifiedOrdersContent } from './AccountStandardOrdersClient'
import {
  OrderReadContext,
  type OrderReadContextValue,
  type PreviewOrderRouteTarget,
} from './OrderReadContext'
import { StudioOrderDetailClient } from './StudioOrderDetailClient'
import { UnifiedOrderDetailClient } from './UnifiedOrderDetailClient'
import { MyOrders } from '@/components/AccountOrdersClient'
import { OrderDetailContent } from '@/components/OrderDetailClient'
import { PageContainer } from '@/components/layout/PageContainer'

export type PreviewOrderRouteView =
  | { kind: 'default' }
  | { kind: 'products' }
  | { kind: 'unified-detail'; orderId: string }
  | { kind: 'studio-detail'; orderNo: string }
  | { kind: 'orders' }
  | { kind: 'custom-list' }
  | { kind: 'custom-detail'; orderId: string }
  | { kind: 'chat-history' }
  | { kind: 'invalid' }

type ResolvedPreviewRouteView = Exclude<PreviewOrderRouteView, { kind: 'default' }>

export interface PreviewOrdersViewClientProps {
  viewId: string
  routeView: PreviewOrderRouteView
  allowedParentOrigins: string[]
}

function buildSyntheticPreviewCustomer(
  viewId: string,
  session: StorefrontPreviewSession | null
): AccountCustomerProfile {
  return {
    id: session?.customer_summary.id || `preview_${viewId}`,
    email: session?.customer_summary.email ?? '',
    first_name: session?.customer_summary.first_name ?? null,
    last_name: session?.customer_summary.last_name ?? null,
    phone: null,
    has_password: false,
    linked_providers: [],
    active_session_count: 0,
    custom_orders_summary: {
      active_count: 0,
      pending_review_count: 0,
    },
  }
}

function describeSyncedRoute(
  view: ResolvedPreviewRouteView
): {
  routeKind: PreviewSyncedRouteKind
  storefrontPath: string
  pageLabel: string
} | null {
  if (view.kind === 'products') {
    return {
      routeKind: 'products',
      storefrontPath: '/account/products',
      pageLabel: 'Product Orders',
    }
  }
  if (view.kind === 'unified-detail') {
    return {
      routeKind: 'orders',
      storefrontPath: `/account/orders/${encodeURIComponent(view.orderId)}`,
      pageLabel: 'Order Detail',
    }
  }
  if (view.kind === 'studio-detail') {
    return {
      routeKind: 'studio-detail',
      storefrontPath: `/account/custom-orders/studio/${encodeURIComponent(view.orderNo)}`,
      pageLabel: 'Flow Studio Detail',
    }
  }
  if (view.kind === 'orders') {
    return {
      routeKind: 'orders',
      storefrontPath: '/account/orders',
      pageLabel: 'All Orders',
    }
  }
  if (view.kind === 'custom-list') {
    return {
      routeKind: 'custom-orders',
      storefrontPath: '/account/custom-orders',
      pageLabel: 'My Custom Orders',
    }
  }
  if (view.kind === 'custom-detail') {
    return {
      routeKind: 'custom-detail',
      storefrontPath: `/account/custom-orders/${encodeURIComponent(view.orderId)}`,
      pageLabel: 'Custom Order Detail',
    }
  }
  if (view.kind === 'chat-history') {
    return {
      routeKind: 'chat-history',
      storefrontPath: '/account/chat-history',
      pageLabel: 'Chat History',
    }
  }
  return null
}

export function PreviewOrdersViewClient({
  viewId,
  routeView,
  allowedParentOrigins,
}: PreviewOrdersViewClientProps) {
  const router = useRouter()
  const [session] = useState<StorefrontPreviewSession | null>(() =>
    getPreviewSessionMetadata(viewId)
  )
  const [handshake] = useState(() => getPreviewHandshakeContext(viewId))
  const [expiredReason, setExpiredReason] = useState<'expired' | 'forbidden' | null>(null)
  const [isStandaloneTab, setIsStandaloneTab] = useState(false)
  const [blockedNavHint, setBlockedNavHint] = useState<string | null>(null)
  const blockedHintTimerRef = useRef<number | null>(null)

  const allowedStudioOrders = session?.allowed_studio_orders === true
  const allowedChatHistory = session?.allowed_chat_history === true
  const effectiveView: ResolvedPreviewRouteView = useMemo(() => {
    if (routeView.kind === 'default') {
      return allowedStudioOrders ? { kind: 'products' } : { kind: 'orders' }
    }
    return routeView
  }, [allowedStudioOrders, routeView])

  const allowedOriginsKey = allowedParentOrigins.join('|')
  const stableAllowedParentOrigins = useMemo(
    () => (allowedOriginsKey ? allowedOriginsKey.split('|') : []),
    [allowedOriginsKey]
  )
  const allowedOriginSet = useMemo(
    () => new Set(stableAllowedParentOrigins),
    [stableAllowedParentOrigins]
  )

  const basePath = `${PREVIEW_ORDERS_ROOT}/${encodeURIComponent(viewId)}`

  const buildOrderHref = useCallback(
    (target: PreviewOrderRouteTarget): string => {
      if (target.kind === 'products') {
        return `${basePath}/products`
      }
      if (target.kind === 'unified-detail') {
        return `${basePath}/unified-orders/${encodeURIComponent(target.orderId)}`
      }
      if (target.kind === 'studio-detail') {
        return `${basePath}/studio/${encodeURIComponent(target.orderNo)}`
      }
      if (target.kind === 'custom-list') {
        return `${basePath}/custom-orders`
      }
      if (target.kind === 'custom-detail') {
        return `${basePath}/custom-orders/${encodeURIComponent(target.customOrderId)}`
      }
      if (target.kind === 'chat-history') {
        return `${basePath}/chat-history`
      }
      return `${basePath}/orders`
    },
    [basePath]
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      setIsStandaloneTab(window.self === window.top)
    } catch {
      setIsStandaloneTab(false)
    }
    return () => {
      if (blockedHintTimerRef.current !== null) {
        window.clearTimeout(blockedHintTimerRef.current)
        blockedHintTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    setBlockedNavHint(null)
    if (blockedHintTimerRef.current !== null) {
      window.clearTimeout(blockedHintTimerRef.current)
      blockedHintTimerRef.current = null
    }
  }, [effectiveView])

  // Report current read-only preview route to the verified parent Admin window.
  useEffect(() => {
    if (typeof window === 'undefined' || expiredReason) return
    if (window.parent === window) return
    const synced = describeSyncedRoute(effectiveView)
    if (!synced) return

    const targetOrigins =
      handshake?.parentOrigin && allowedOriginSet.has(handshake.parentOrigin)
        ? [handshake.parentOrigin]
        : stableAllowedParentOrigins

    for (const origin of targetOrigins) {
      try {
        window.parent.postMessage(
          {
            type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.ROUTE,
            nonce: handshake?.nonce ?? null,
            viewId,
            routeKind: synced.routeKind,
            storefrontPath: synced.storefrontPath,
            pageLabel: synced.pageLabel,
            allowedStudioOrders,
            allowedChatHistory,
          },
          origin
        )
      } catch {
        // Ignore non-matching parent origin entries.
      }
    }
  }, [
    allowedChatHistory,
    allowedOriginSet,
    allowedStudioOrders,
    effectiveView,
    expiredReason,
    handshake,
    stableAllowedParentOrigins,
    viewId,
  ])

  // Receive origin + nonce + view verified one-click navigation commands from Admin.
  useEffect(() => {
    if (typeof window === 'undefined' || expiredReason) return
    if (window.parent === window) return

    const handleNavigateMessage = (event: MessageEvent) => {
      const parsed = parsePreviewNavigateMessage(event, {
        allowedOrigins: allowedOriginSet,
        expectedParentOrigin: handshake?.parentOrigin ?? null,
        expectedSource: window.parent,
        expectedNonce: handshake?.nonce ?? null,
        expectedViewId: viewId,
      })
      if (!parsed) return
      if (parsed.target === 'products') {
        if (!allowedStudioOrders) return
        router.push(buildOrderHref({ kind: 'products' }))
        return
      }
      if (parsed.target === 'chat-history') {
        if (!allowedChatHistory) return
        router.push(buildOrderHref({ kind: 'chat-history' }))
        return
      }
      router.push(buildOrderHref({ kind: 'all' }))
    }

    window.addEventListener('message', handleNavigateMessage)
    return () => {
      window.removeEventListener('message', handleNavigateMessage)
    }
  }, [
    allowedChatHistory,
    allowedOriginSet,
    allowedStudioOrders,
    buildOrderHref,
    expiredReason,
    handshake,
    router,
    viewId,
  ])

  const handlePreviewNavBlocked = useCallback((label: string) => {
    setBlockedNavHint(`${label} · 仅支持客户只读预览`)
    if (blockedHintTimerRef.current !== null) {
      window.clearTimeout(blockedHintTimerRef.current)
    }
    blockedHintTimerRef.current = window.setTimeout(() => {
      setBlockedNavHint(null)
      blockedHintTimerRef.current = null
    }, 2400)
  }, [])

  const handlePreviewAuthError = useCallback(
    (status: 401 | 403) => {
      const reason = status === 403 ? 'forbidden' : 'expired'
      clearPreviewSessionMetadata(viewId)
      setExpiredReason(reason)
      if (typeof window !== 'undefined' && window.parent !== window) {
        const targetOrigins =
          handshake?.parentOrigin && allowedOriginSet.has(handshake.parentOrigin)
            ? [handshake.parentOrigin]
            : stableAllowedParentOrigins
        for (const origin of targetOrigins) {
          try {
            window.parent.postMessage(
              {
                type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.EXPIRED,
                reason,
              },
              origin
            )
          } catch {
            // Ignore non-matching parent origin entries.
          }
        }
      }
    },
    [allowedOriginSet, handshake, stableAllowedParentOrigins, viewId]
  )

  const navigateToCustomOrder = useCallback(
    (customOrderId: string) => {
      router.push(buildOrderHref({ kind: 'custom-detail', customOrderId }))
    },
    [buildOrderHref, router]
  )

  const scopedFetch = useMemo(() => createPreviewScopedFetch(viewId), [viewId])

  const authorizedOrderKinds: readonly OrderKind[] = useMemo(
    () =>
      session?.authorized_order_kinds && session.authorized_order_kinds.length > 0
        ? session.authorized_order_kinds
        : [],
    [session]
  )
  const canViewCustom = authorizedOrderKinds.includes('custom')

  const buildChatMediaUrl = useCallback(
    (key: string) => buildPreviewChatMediaUrl(viewId, key),
    [viewId]
  )

  const mediaProbe = useRef<ReturnType<typeof createPreviewChatMediaProbe> | null>(null)
  useLayoutEffect(() => {
    if (!session || !allowedChatHistory || expiredReason || effectiveView.kind !== 'chat-history') return
    const probe = createPreviewChatMediaProbe(viewId, status => {
      if (getPreviewSessionMetadata(viewId) === session) handlePreviewAuthError(status)
    })
    mediaProbe.current = probe
    return () => {
      mediaProbe.current = null
      probe.dispose()
    }
  }, [allowedChatHistory, effectiveView.kind, expiredReason, handlePreviewAuthError, session, viewId])

  const onChatMediaError = useCallback((key: string) => {
    void mediaProbe.current?.check(key)
  }, [])

  const orderReadContextValue = useMemo<OrderReadContextValue>(
    () => ({
      readOnlyPreview: true,
      fetchImpl: scopedFetch,
      authorizedOrderKinds,
      allowedStudioOrders,
      allowedChatHistory,
      buildOrderHref,
      buildChatMediaUrl,
      onChatMediaError,
      navigateToCustomOrder,
      onPreviewAuthError: handlePreviewAuthError,
    }),
    [
      allowedChatHistory,
      allowedStudioOrders,
      authorizedOrderKinds,
      buildChatMediaUrl,
      buildOrderHref,
      handlePreviewAuthError,
      onChatMediaError,
      navigateToCustomOrder,
      scopedFetch,
    ]
  )

  const syntheticCustomer = useMemo(
    () => buildSyntheticPreviewCustomer(viewId, session),
    [session, viewId]
  )

  const previewShellContext = useMemo<AccountShellContext>(
    () => ({
      customer: syntheticCustomer,
      setCustomer: () => undefined,
      refreshSession: async () => null,
      redirectToLogin: () => handlePreviewAuthError(401),
    }),
    [handlePreviewAuthError, syntheticCustomer]
  )

  const previewNavHrefs = useMemo<Partial<Record<AccountTabKey, string>>>(() => {
    const hrefs: Partial<Record<AccountTabKey, string>> = {}
    if (allowedStudioOrders) {
      hrefs.products = buildOrderHref({ kind: 'products' })
    }
    if (allowedChatHistory) {
      hrefs['chat-history'] = buildOrderHref({ kind: 'chat-history' })
    }
    return hrefs
  }, [allowedChatHistory, allowedStudioOrders, buildOrderHref])

  const previewHiddenTabs = useMemo<ReadonlySet<AccountTabKey>>(() => {
    const hidden = new Set<AccountTabKey>()
    if (!allowedChatHistory) {
      hidden.add('chat-history')
    }
    return hidden
  }, [allowedChatHistory])

  const activeAccountTab: AccountTabKey =
    effectiveView.kind === 'products' || effectiveView.kind === 'studio-detail'
      ? 'products'
      : effectiveView.kind === 'chat-history'
        ? 'chat-history'
        : effectiveView.kind === 'custom-list' || effectiveView.kind === 'custom-detail'
          ? 'custom-orders'
          : 'orders'

  if (expiredReason) {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <div
          data-testid="preview-session-expired"
          className="mx-auto my-8 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-2"
        >
          <h1 className="text-base font-semibold text-[#0B0B0B]">
            {expiredReason === 'forbidden'
              ? 'Preview access is no longer available'
              : 'Preview session expired — please reopen from Customers'}
          </h1>
          <p className="text-xs text-[#595959] leading-relaxed">
            {expiredReason === 'forbidden'
              ? 'Your account permissions changed or do not include this customer view. Reopen from the Customers page to refresh.'
              : 'For customer privacy, read-only customer view sessions expire automatically. Please reopen from the Customers page.'}
          </p>
        </div>
      </PageContainer>
    )
  }

  if (effectiveView.kind === 'invalid') {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <div
          data-testid="preview-invalid-view"
          className="mx-auto my-8 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-3"
        >
          <h1 className="text-base font-semibold text-[#0B0B0B]">
            Preview page not found
          </h1>
          <Link
            href={
              allowedStudioOrders
                ? buildOrderHref({ kind: 'products' })
                : buildOrderHref({ kind: 'all' })
            }
            prefetch={false}
            className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
          >
            {allowedStudioOrders ? 'Back to Product Orders' : 'Back to All Orders'}
          </Link>
        </div>
      </PageContainer>
    )
  }

  return (
    <div data-testid="storefront-preview-shell" className="flex-1 flex flex-col">
      <AccountShellFrame
        customer={syntheticCustomer}
        activeTab={activeAccountTab}
        previewMode
        previewNavHrefs={previewNavHrefs}
        previewHiddenTabs={previewHiddenTabs}
        onPreviewNavBlocked={handlePreviewNavBlocked}
      >
        <OrderReadContext.Provider value={orderReadContextValue}>
          <Suspense
            fallback={
              <div className="py-12 text-center text-xs text-[#595959]">
                Loading preview…
              </div>
            }
          >
            {effectiveView.kind === 'chat-history' ? (
              allowedChatHistory ? (
                <AccountChatHistory
                  key={`${viewId}:${syntheticCustomer.id}`}
                  ctx={previewShellContext}
                />
              ) : (
                <div
                  data-testid="preview-chat-not-authorized"
                  className="mx-auto my-12 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-3"
                >
                  <p className="text-sm font-semibold text-[#0B0B0B]">
                    Chat History is outside your preview scope
                  </p>
                  <p className="text-xs leading-relaxed text-[#595959]">
                    This preview session does not include chat history access. Reopen from the Customers page to refresh permissions.
                  </p>
                  <Link
                    href={
                      allowedStudioOrders
                        ? buildOrderHref({ kind: 'products' })
                        : buildOrderHref({ kind: 'all' })
                    }
                    prefetch={false}
                    className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
                  >
                    {allowedStudioOrders ? 'Back to Product Orders' : 'View All Orders'}
                  </Link>
                </div>
              )
            ) : effectiveView.kind === 'products' ? (
              allowedStudioOrders ? (
                <AccountProductsClient key={viewId} ctx={previewShellContext} />
              ) : (
                <div
                  data-testid="preview-products-not-authorized"
                  className="mx-auto my-12 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-3"
                >
                  <p className="text-sm font-semibold text-[#0B0B0B]">
                    Flow Products are outside your preview scope
                  </p>
                  <p className="text-xs leading-relaxed text-[#595959]">
                    Staff accounts require both Customers and Custom Orders access to preview Flow Products.
                  </p>
                  <Link
                    href={buildOrderHref({ kind: 'all' })}
                    prefetch={false}
                    className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
                  >
                    View All Orders
                  </Link>
                </div>
              )
            ) : effectiveView.kind === 'studio-detail' ? (
              allowedStudioOrders ? (
                <StudioOrderDetailClient
                  key={effectiveView.orderNo}
                  orderNo={effectiveView.orderNo}
                  ctx={previewShellContext}
                />
              ) : (
                <div
                  data-testid="preview-products-not-authorized"
                  className="mx-auto my-12 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-3"
                >
                  <p className="text-sm font-semibold text-[#0B0B0B]">
                    Flow Products are outside your preview scope
                  </p>
                  <p className="text-xs leading-relaxed text-[#595959]">
                    Staff accounts require both Customers and Custom Orders access to preview Flow Products.
                  </p>
                  <Link
                    href={buildOrderHref({ kind: 'all' })}
                    prefetch={false}
                    className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
                  >
                    View All Orders
                  </Link>
                </div>
              )
            ) : effectiveView.kind === 'unified-detail' ? (
              <UnifiedOrderDetailClient
                key={effectiveView.orderId}
                orderId={effectiveView.orderId}
                ctx={previewShellContext}
              />
            ) : effectiveView.kind === 'orders' ? (
              <UnifiedOrdersContent ctx={previewShellContext} />
            ) : !canViewCustom && effectiveView.kind === 'custom-detail' ? (
              <div
                data-testid="preview-custom-not-authorized"
                className="mx-auto my-12 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-3"
              >
                <p className="text-sm font-semibold text-[#0B0B0B]">
                  Custom orders are outside your preview scope
                </p>
                <Link
                  href={buildOrderHref({ kind: 'all' })}
                  prefetch={false}
                  className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
                >
                  View Authorized Orders
                </Link>
              </div>
            ) : effectiveView.kind === 'custom-list' ? (
              <MyOrders ctx={previewShellContext} />
            ) : (
              <OrderDetailContent
                orderId={effectiveView.orderId}
                ctx={previewShellContext}
              />
            )}
          </Suspense>
        </OrderReadContext.Provider>
      </AccountShellFrame>

      {/* Non-intrusive cue shown only when staff clicks a non-order account link */}
      {blockedNavHint ? (
        <div
          role="status"
          data-testid="preview-blocked-nav-cue"
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#E5E2DC] bg-[#0B0B0B] px-4 py-1.5 text-xs font-medium text-[#FFFFFF] shadow-lg whitespace-nowrap"
        >
          {blockedNavHint}
        </div>
      ) : null}

      {/* Standalone new-tab subtle read-only indicator (omitted inside Admin iframe) */}
      {isStandaloneTab ? (
        <div
          data-testid="preview-standalone-pill"
          className="fixed bottom-4 right-4 z-40 rounded-full border border-[#E5E2DC] bg-[#0B0B0B] px-3 py-1 text-[11px] font-medium text-[#FFFFFF] shadow-md"
        >
          Read-Only Customer View · Actions Disabled
        </div>
      ) : null}
    </div>
  )
}
