'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { fetchStudioOrdersPage, type StudioOrder } from '@/lib/account-api'
import { toSafePreviewMediaUrl } from '@/lib/preview-orders-path'
import { StoreApiError } from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { useOrderReadContext } from './OrderReadContext'

const PAGE_SIZE = 20

function StudioOrderList({
  orders,
  buildDetailHref,
}: {
  orders: StudioOrder[]
  buildDetailHref: (orderNo: string) => string
}) {
  const [visible, setVisible] = useState(PAGE_SIZE)
  return (
    <section aria-label="Products" className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {orders.slice(0, visible).map(order => (
          <Link
            key={order.order_no}
            href={buildDetailHref(order.order_no)}
            prefetch={false}
            data-testid={`studio-order-card-${order.order_no}`}
            className="group flex min-w-0 flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-white p-5 transition-colors hover:border-[#999] focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wider text-[#595959] break-all">
                Order #{order.order_no}
              </span>
              {order.status && <Badge variant="neutral">{order.status}</Badge>}
            </div>
            <div className="flex items-center gap-4">
              {order.preview_url && (
                <img
                  decoding="async"
                  src={order.preview_url}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-20 w-20 shrink-0 rounded-lg object-cover"
                />
              )}
              <div className="min-w-0 space-y-1.5">
                <h2 className="text-base font-semibold break-words">{order.title || 'Custom jewelry'}</h2>
                {order.total_cents !== null && order.total_cents > 0 && (
                  <p className="text-sm text-[#595959]">
                    {order.paid_cents !== null ? (
                      <>Paid <strong className="text-[#0D0D0D]"><MoneyText cents={order.paid_cents} /></strong> of{' '}</>
                    ) : 'Total '}
                    <MoneyText cents={order.total_cents} />
                  </p>
                )}
              </div>
            </div>
            <span className="mt-auto flex items-center justify-end gap-2 text-sm font-medium group-hover:underline">
              View details <ArrowRight aria-hidden size={15} />
            </span>
          </Link>
        ))}
      </div>
      {visible < orders.length && (
        <Button variant="secondary" size="sm" onClick={() => setVisible(n => n + PAGE_SIZE)}>
          Show more products
        </Button>
      )}
    </section>
  )
}

export function ProductsContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const [studioOrders, setStudioOrders] = useState<StudioOrder[]>([])
  const [emptyReason, setEmptyReason] = useState<'missing_customer_email' | null>(null)
  const [studioLoading, setStudioLoading] = useState(true)
  const [studioError, setStudioError] = useState<string | null>(null)
  const [studioRefresh, setStudioRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setStudioLoading(true)
    setStudioError(null)
    setEmptyReason(null)
    setStudioOrders([])
    fetchStudioOrdersPage(signal, previewFetchImpl).then(page => {
      if (signal.aborted) return
      const sanitizedRows = isPreview
        ? page.orders.map(order => ({
            ...order,
            preview_url: toSafePreviewMediaUrl(order.preview_url),
          }))
        : page.orders
      setStudioOrders(sanitizedRows)
      setEmptyReason(
        page.empty_reason === 'missing_customer_email' ? 'missing_customer_email' : null
      )
    }).catch(err => {
      if (signal.aborted) return
      if (
        err instanceof StoreApiError &&
        (err.status === 401 || (isPreview && err.status === 403))
      ) {
        if (isPreview) {
          setStudioOrders([])
          readCtx.onPreviewAuthError?.(err.status === 403 ? 403 : 401, err.code)
          return
        }
        redirectToLogin('expired')
        return
      }
      if (err instanceof StoreApiError && err.code === 'STUDIO_EMAIL_VERIFICATION_REQUIRED') {
        setStudioError('Sign out and sign in with an email code to view your products.')
      } else if (err instanceof StoreApiError && err.status === 409) {
        setStudioError(
          isPreview
            ? 'Multiple Flow customer profiles matched this email address. Please confirm ownership in Flow before sharing.'
            : 'Please contact us to confirm which products belong to your account.'
        )
      } else if (err instanceof StoreApiError && err.status === 404 && err.code === 'CUSTOMER_NOT_FOUND') {
        setStudioError('Customer record is no longer available.')
      } else {
        setStudioError('We couldn’t load your products. Select Refresh to try again.')
      }
    }).finally(() => {
      if (!signal.aborted) setStudioLoading(false)
    })
    return () => controller.abort()
  }, [customer.id, isPreview, previewFetchImpl, readCtx, redirectToLogin, studioRefresh])

  const buildDetailHref = (orderNo: string) =>
    readCtx.buildOrderHref
      ? readCtx.buildOrderHref({ kind: 'studio-detail', orderNo })
      : '/account/custom-orders/studio/' + encodeURIComponent(orderNo)

  const allOrdersHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'all' })
    : '/account/orders'

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">Products</h1>
        <Button variant="secondary" size="sm" loading={studioLoading} onClick={() => setStudioRefresh(n => n + 1)}>Refresh</Button>
      </div>
      {!isPreview && (
        <Link href="/account/custom-orders" prefetch={false}
          className="inline-flex items-center gap-2 text-sm font-semibold underline underline-offset-4">
          View custom orders, deposits and design progress <ArrowRight size={16} aria-hidden="true" />
        </Link>
      )}
      {studioError ? (
        <Alert variant="warning">{studioError}</Alert>
      ) : studioLoading ? (
        <p role="status">Loading products…</p>
      ) : studioOrders.length ? (
        <StudioOrderList orders={studioOrders} buildDetailHref={buildDetailHref} />
      ) : isPreview && emptyReason === 'missing_customer_email' ? (
        <Card
          padding="lg"
          data-testid="preview-products-missing-email"
          className="border-[#E5E2DC] bg-[#F7F6F3] text-center space-y-3"
        >
          <p className="text-sm font-semibold text-[#0B0B0B]">
            No customer email on file
          </p>
          <p className="mx-auto max-w-md text-xs leading-relaxed text-[#595959]">
            Flow Products are matched by customer email. This customer does not have a valid email address, so no Flow studio works were queried.
          </p>
          <div className="pt-1">
            <Link
              href={allOrdersHref}
              prefetch={false}
              className="inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-4 py-2 text-xs font-medium text-[#FFFFFF]"
            >
              View All Orders
            </Link>
          </div>
        </Card>
      ) : (
        <Card padding="lg" data-testid="products-empty-state" className="text-center text-sm">
          No products yet.
        </Card>
      )}
    </div>
  )
}

export function AccountProductsClient({ ctx }: { ctx?: AccountShellContext } = {}) {
  if (ctx) {
    return <ProductsContent ctx={ctx} />
  }
  return (
    <AccountShell activeTab="products">
      {shellCtx => <ProductsContent ctx={shellCtx} />}
    </AccountShell>
  )
}
