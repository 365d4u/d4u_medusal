'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import {
  describeAccountError,
  fetchUnifiedOrderDetail,
  type StoreUnifiedOrderDetail,
} from '@/lib/account-api'
import { sanitizeUnifiedOrderForPreview } from '@/lib/store-unified-orders-ui'
import { StoreApiError } from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { useOrderReadContext } from './OrderReadContext'
import { UnifiedOrderDetailView } from './UnifiedOrderDetailView'

function UnifiedDetailContent({
  orderId,
  redirectToLogin,
}: {
  orderId: string
  redirectToLogin: AccountShellContext['redirectToLogin']
}) {
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl

  const [order, setOrder] = useState<StoreUnifiedOrderDetail | null>(null)
  const [error, setError] = useState('')
  const [refreshSeq, setRefreshSeq] = useState(0)
  const loading = !order && !error

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    if (isPreview && !previewFetchImpl) {
      setError('Preview is unavailable.')
      return
    }
    fetchUnifiedOrderDetail(orderId, { signal, fetchImpl: previewFetchImpl })
      .then((detail) => {
        if (!signal.aborted) {
          setOrder(isPreview ? sanitizeUnifiedOrderForPreview(detail) : detail)
        }
      })
      .catch((err) => {
        if (signal.aborted) return
        if (
          err instanceof StoreApiError &&
          (err.status === 401 || (isPreview && err.status === 403))
        ) {
          if (isPreview) {
            setOrder(null)
            readCtx.onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
            return
          }
          redirectToLogin('expired')
          return
        }
        // Strict P0 rule: NEVER fall back to email/order_no lookup on 404 ORDER_NOT_FOUND or 403
        if (err instanceof StoreApiError && err.status === 404) {
          setError('We could not find this order in your account.')
          return
        }
        setError(describeAccountError(err))
      })
    return () => controller.abort()
  }, [isPreview, orderId, previewFetchImpl, readCtx, redirectToLogin, refreshSeq])

  const backHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'all' })
    : '/account/orders'

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <Link
          href={backHref}
          prefetch={isPreview ? false : undefined}
          data-testid="unified-detail-back-link"
          className="inline-flex items-center gap-2 text-sm font-medium text-[#0B0B0B] hover:underline"
        >
          <ArrowLeft size={16} aria-hidden />
          Orders
        </Link>
        <Button
          size="sm"
          variant="secondary"
          disabled={loading}
          onClick={() => {
            setOrder(null)
            setError('')
            setRefreshSeq((n) => n + 1)
          }}
        >
          <RefreshCw size={14} aria-hidden />
          Refresh
        </Button>
      </div>

      {loading ? (
        <p role="status" className="py-8 text-sm text-[#595959]">
          Loading order details…
        </p>
      ) : null}
      {error ? <Alert variant="warning">{error}</Alert> : null}
      {order ? (
        <UnifiedOrderDetailView order={order} readOnlyPreview={isPreview} />
      ) : null}
    </div>
  )
}

export function UnifiedOrderDetailClient({
  orderId,
  ctx,
}: {
  orderId: string
  ctx?: AccountShellContext
}) {
  if (ctx) {
    return (
      <UnifiedDetailContent
        key={orderId}
        orderId={orderId}
        redirectToLogin={ctx.redirectToLogin}
      />
    )
  }
  return (
    <AccountShell activeTab="orders" hideMobileChrome>
      {({ redirectToLogin }) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <UnifiedDetailContent
            key={orderId}
            orderId={orderId}
            redirectToLogin={redirectToLogin}
          />
        </div>
      )}
    </AccountShell>
  )
}
