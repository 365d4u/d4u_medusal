'use client'

import { Suspense, useCallback, useMemo, useState } from 'react'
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
import type { AccountShellContext } from './AccountShell'
import { UnifiedOrdersContent } from './AccountStandardOrdersClient'
import {
  OrderReadContext,
  type OrderReadContextValue,
  type PreviewOrderRouteTarget,
} from './OrderReadContext'
import { CustomOrdersContent } from '@/components/AccountOrdersClient'
import { OrderDetailContent } from '@/components/OrderDetailClient'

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

function formatPreviewCustomerLabel(session: StorefrontPreviewSession | null): string {
  if (!session) return 'Customer'
  const summary = session.customer_summary
  const fullName = [summary.first_name, summary.last_name]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(' ')
    .trim()
  if (fullName && summary.email) return `${fullName} (${summary.email})`
  if (fullName) return fullName
  if (summary.email) return summary.email
  return 'Customer'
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

  const previewShellContext = useMemo<AccountShellContext>(() => {
    const syntheticCustomer = buildSyntheticPreviewCustomer(viewId, session)
    return {
      customer: syntheticCustomer,
      setCustomer: () => undefined,
      refreshSession: async () => null,
      redirectToLogin: () => handlePreviewAuthError(401),
    }
  }, [handlePreviewAuthError, session, viewId])

  const customerLabel = formatPreviewCustomerLabel(session)
  const isCustomActive =
    routeView.kind === 'custom-list' || routeView.kind === 'custom-detail'

  return (
    <div
      data-testid="storefront-preview-shell"
      className="min-h-screen flex flex-col bg-[#FFFFFF] text-[#0B0B0B]"
    >
      {/* Slim Solid Read-Only Preview Top Bar */}
      <header
        data-testid="preview-top-bar"
        className="sticky top-0 z-20 border-b border-[#E5E2DC] bg-[#F7F6F3]"
      >
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6 sm:py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="inline-flex items-center rounded-full bg-[#0B0B0B] px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-[#FFFFFF] whitespace-nowrap">
              Read-Only Preview
            </span>
            <span className="hidden sm:inline text-[#737373]" aria-hidden="true">
              ·
            </span>
            <span
              data-testid="preview-customer-identity"
              className="font-medium text-[#0B0B0B] truncate max-w-[210px] sm:max-w-[380px]"
            >
              {customerLabel}
            </span>
            <span className="hidden sm:inline text-[#737373]" aria-hidden="true">
              ·
            </span>
            <span className="text-[11px] sm:text-xs text-[#595959] whitespace-nowrap">
              Actions Disabled
            </span>
          </div>

          {!expiredReason && routeView.kind !== 'invalid' ? (
            <nav
              aria-label="Preview order views"
              className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-0.5"
            >
              <Link
                href={buildOrderHref({ kind: 'all' })}
                prefetch={false}
                data-testid="preview-tab-all-orders"
                aria-current={!isCustomActive ? 'page' : undefined}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  !isCustomActive
                    ? 'bg-[#0B0B0B] text-[#FFFFFF]'
                    : 'text-[#595959] hover:text-[#0B0B0B]'
                }`}
              >
                All Orders
              </Link>
              {canViewCustom ? (
                <Link
                  href={buildOrderHref({ kind: 'custom-list' })}
                  prefetch={false}
                  data-testid="preview-tab-custom-orders"
                  aria-current={isCustomActive ? 'page' : undefined}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    isCustomActive
                      ? 'bg-[#0B0B0B] text-[#FFFFFF]'
                      : 'text-[#595959] hover:text-[#0B0B0B]'
                  }`}
                >
                  Custom Orders
                </Link>
              ) : null}
            </nav>
          ) : null}
        </div>
      </header>

      {/* Main Preview Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        {expiredReason ? (
          <div
            data-testid="preview-session-expired"
            className="mx-auto my-12 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-2"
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
        ) : routeView.kind === 'invalid' ? (
          <div
            data-testid="preview-invalid-view"
            className="mx-auto my-12 max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-3"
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
        ) : (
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
              ) : !canViewCustom ? (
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
                <div className="space-y-6">
                  <div className="border-b border-[#E5E2DC] pb-5 space-y-1">
                    <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#9A783A]">
                      365D4U Custom Studio
                    </p>
                    <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
                      Custom Orders
                    </h1>
                  </div>
                  <CustomOrdersContent ctx={previewShellContext} />
                </div>
              ) : (
                <OrderDetailContent
                  orderId={routeView.orderId}
                  ctx={previewShellContext}
                />
              )}
            </Suspense>
          </OrderReadContext.Provider>
        )}
      </main>
    </div>
  )
}
