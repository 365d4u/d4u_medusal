'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { StorefrontPreviewSession } from '@d4u/contracts/customer-tools'
import type { OrderKind } from '@d4u/contracts/order-center'
import type { AccountCustomerProfile } from '@/lib/account-api'
import {
  clearPreviewSessionMetadata,
  createPreviewScopedFetch,
  getPreviewSessionMetadata,
} from '@/lib/preview-orders-client'
import {
  PREVIEW_HANDSHAKE_MESSAGE_TYPES,
  PREVIEW_ORDERS_ROOT,
} from '@/lib/preview-orders-path'
import {
  AccountShellFrame,
  type AccountShellContext,
} from './AccountShell'
import { UnifiedOrdersContent } from './AccountStandardOrdersClient'
import {
  OrderReadContext,
  type OrderReadContextValue,
  type PreviewOrderRouteTarget,
} from './OrderReadContext'
import { MyOrders } from '@/components/AccountOrdersClient'
import { OrderDetailContent } from '@/components/OrderDetailClient'
import { PageContainer } from '@/components/layout/PageContainer'

export type PreviewOrderRouteView =
  | { kind: 'all' }
  | { kind: 'custom-list' }
  | { kind: 'custom-detail'; orderId: string }
  | { kind: 'invalid' }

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

export function PreviewOrdersViewClient({
  viewId,
  routeView,
  allowedParentOrigins,
}: PreviewOrdersViewClientProps) {
  const router = useRouter()
  const [session] = useState<StorefrontPreviewSession | null>(() =>
    getPreviewSessionMetadata(viewId)
  )
  const [expiredReason, setExpiredReason] = useState<'expired' | 'forbidden' | null>(null)
  const [isStandaloneTab, setIsStandaloneTab] = useState(false)
  const [blockedNavHint, setBlockedNavHint] = useState<string | null>(null)
  const blockedHintTimerRef = useRef<number | null>(null)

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
  }, [routeView.kind])

  const handlePreviewNavBlocked = useCallback((label: string) => {
    setBlockedNavHint(`${label} · 仅支持订单只读预览`)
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
        for (const origin of allowedParentOrigins) {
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
    [allowedParentOrigins, viewId]
  )

  const basePath = `${PREVIEW_ORDERS_ROOT}/${encodeURIComponent(viewId)}`

  const buildOrderHref = useCallback(
    (target: PreviewOrderRouteTarget): string => {
      if (target.kind === 'custom-list') {
        return `${basePath}/custom-orders`
      }
      if (target.kind === 'custom-detail') {
        return `${basePath}/custom-orders/${encodeURIComponent(target.customOrderId)}`
      }
      return basePath
    },
    [basePath]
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
        : ['standard', 'custom', 'invoice'],
    [session]
  )
  const canViewCustom = authorizedOrderKinds.includes('custom')

  const orderReadContextValue = useMemo<OrderReadContextValue>(
    () => ({
      readOnlyPreview: true,
      fetchImpl: scopedFetch,
      authorizedOrderKinds,
      buildOrderHref,
      navigateToCustomOrder,
      onPreviewAuthError: handlePreviewAuthError,
    }),
    [
      authorizedOrderKinds,
      buildOrderHref,
      handlePreviewAuthError,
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

  const activeAccountTab =
    routeView.kind === 'custom-list' || routeView.kind === 'custom-detail'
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
              ? 'Your account permissions changed or do not include this order view. Reopen from the Customers page to refresh.'
              : 'For customer privacy, read-only preview sessions expire automatically. Please reopen from the Customers page.'}
          </p>
        </div>
      </PageContainer>
    )
  }

  if (routeView.kind === 'invalid') {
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
            href={buildOrderHref({ kind: 'all' })}
            prefetch={false}
            className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
          >
            Back to All Orders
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
        onPreviewNavBlocked={handlePreviewNavBlocked}
      >
        <OrderReadContext.Provider value={orderReadContextValue}>
          <Suspense
            fallback={
              <div className="py-12 text-center text-xs text-[#595959]">
                Loading orders…
              </div>
            }
          >
            {routeView.kind === 'all' ? (
              <UnifiedOrdersContent ctx={previewShellContext} />
            ) : !canViewCustom && routeView.kind === 'custom-detail' ? (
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
            ) : routeView.kind === 'custom-list' ? (
              <MyOrders ctx={previewShellContext} />
            ) : (
              <OrderDetailContent
                orderId={routeView.orderId}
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
          Read-Only Preview · Actions Disabled
        </div>
      ) : null}
    </div>
  )
}
