'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, ChevronRight, Package, ReceiptText, RefreshCw } from 'lucide-react'
import { formatMinorMoney } from '@/lib/order-center-api'
import { fetchStudioOrdersPage, type NativeProductOrder, type StudioOrder } from '@/lib/account-api'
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

function PaidOrderCard({ order }: { order: NativeProductOrder }) {
  const paid = formatMinorMoney(order.net_minor, order.currency_code, order.minor_digits)
  return (
    <details
      data-testid="paid-product-card"
      className="min-w-0 rounded-xl border border-[#E5E2DC] bg-white p-4 md:p-5"
    >
      <summary className="cursor-pointer text-sm font-medium">
        <span className="break-all tabular-nums">Order {order.order_no}</span>
        <span className="mt-3 block break-words text-base font-semibold">{order.title}</span>
        <span className="mt-1 block text-[#595959]">Paid {paid}</span>
      </summary>
      <dl className="mt-4 grid grid-cols-2 gap-2 border-t border-[#E5E2DC] pt-3 text-sm">
        <dt>Order type</dt>
        <dd>{order.order_kind === 'custom' ? 'Custom' : 'Standard'}</dd>
        <dt>Status</dt>
        <dd className="capitalize">{order.order_status}</dd>
        <dt>Fulfillment</dt>
        <dd className="capitalize">{order.fulfillment_status.replaceAll('_', ' ')}</dd>
      </dl>
    </details>
  )
}

function StudioOrderList({
  orders,
  nativeOrders,
  buildDetailHref,
  isPreview,
}: {
  orders: StudioOrder[]
  nativeOrders: NativeProductOrder[]
  buildDetailHref: (orderNo: string) => string
  isPreview: boolean
}) {
  const [visible, setVisible] = useState(PAGE_SIZE)
  return (
    <section aria-label="Product Orders" className="space-y-4">
      <div
        className={
          isPreview
            ? 'grid grid-cols-1 md:grid-cols-2 gap-5'
            : 'grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5'
        }
      >
        {nativeOrders.slice(0, visible).map((order) => (
          <PaidOrderCard key={order.order_id} order={order} />
        ))}
        {orders.slice(0, Math.max(0, visible - nativeOrders.length)).map((order) => (
          <Link
            key={order.detail_key ?? order.order_no}
            href={buildDetailHref(order.detail_key ?? order.order_no)}
            prefetch={false}
            data-testid={`studio-order-card-${order.detail_key ?? order.order_no}`}
            data-studio-product-card="true"
            className={
              isPreview
                ? 'group flex min-w-0 flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-white p-5 transition-colors hover:border-[#999] focus-visible:outline-2 focus-visible:outline-offset-2'
                : 'group flex min-w-0 flex-col gap-4 max-md:rounded-2xl md:rounded-xl max-md:border-[#E5E2DC] md:border-[#E5E5E5] border bg-white max-md:p-4 md:p-5 max-md:no-underline max-md:text-[#0B0B0B] transition-colors max-md:hover:border-[#0B0B0B] md:hover:border-[#999] focus-visible:outline-2 focus-visible:outline-offset-2'
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wider text-[#595959] break-all tabular-nums">
                Order #{order.order_no}
              </span>
              {order.status && <Badge variant="neutral">{order.status}</Badge>}
            </div>
            <div className="flex items-center gap-4">
              {order.preview_url && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  decoding="async"
                  src={order.preview_url}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className={
                    isPreview
                      ? 'h-20 w-20 shrink-0 rounded-lg object-cover'
                      : 'h-20 w-20 shrink-0 max-md:rounded-xl md:rounded-lg max-md:border max-md:border-[#EFECE6] max-md:bg-[#F7F6F3] object-cover'
                  }
                />
              )}
              <div className="min-w-0 space-y-1.5">
                <h2 className="text-base font-semibold break-words">
                  {order.title || 'Custom jewelry'}
                </h2>
                {order.total_cents !== null && order.total_cents > 0 && (
                  <p className="text-sm text-[#595959]">
                    {order.paid_cents !== null ? (
                      <>
                        Paid{' '}
                        <strong className="text-[#0D0D0D]">
                          <MoneyText cents={order.paid_cents} />
                        </strong>{' '}
                        of{' '}
                      </>
                    ) : (
                      'Total '
                    )}
                    <MoneyText cents={order.total_cents} />
                  </p>
                )}
              </div>
            </div>
            <span
              className={
                isPreview
                  ? 'mt-auto flex items-center justify-end gap-2 text-sm font-medium group-hover:underline'
                  : 'mt-auto flex items-center justify-end gap-2 max-md:border-t max-md:border-[#F3F1EC] max-md:pt-3 text-sm max-md:font-semibold md:font-medium group-hover:underline'
              }
            >
              View details <ArrowRight aria-hidden size={15} />
            </span>
          </Link>
        ))}
      </div>
      {visible < orders.length + nativeOrders.length && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setVisible((n) => n + PAGE_SIZE)}
        >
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
  const [nativeOrders, setNativeOrders] = useState<NativeProductOrder[]>([])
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
    setNativeOrders([])
    if (isPreview && !previewFetchImpl) {
      setStudioLoading(false)
      setStudioError('Preview is unavailable.')
      return
    }
    fetchStudioOrdersPage(signal, previewFetchImpl)
      .then((page) => {
        if (signal.aborted) return
        const sanitizedRows = isPreview
          ? page.orders.map((order) => ({
              ...order,
              preview_url: toSafePreviewMediaUrl(order.preview_url),
            }))
          : page.orders
        setStudioOrders(sanitizedRows)
        setNativeOrders((page.native_orders ?? []).filter(
          order => !isPreview || readCtx.authorizedOrderKinds?.includes(order.order_kind)
        ))
        setEmptyReason(
          page.empty_reason === 'missing_customer_email'
            ? 'missing_customer_email'
            : null
        )
      })
      .catch((err) => {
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
        if (
          err instanceof StoreApiError &&
          err.code === 'STUDIO_EMAIL_VERIFICATION_REQUIRED'
        ) {
          setStudioError(
            'Sign out and sign in with an email code to view your products.'
          )
        } else if (err instanceof StoreApiError && err.status === 409) {
          setStudioError(
            isPreview
              ? 'Multiple Flow customer profiles matched this email address. Please confirm ownership in Flow before sharing.'
              : 'Please contact us to confirm which products belong to your account.'
          )
        } else if (
          err instanceof StoreApiError &&
          err.status === 404 &&
          err.code === 'CUSTOMER_NOT_FOUND'
        ) {
          setStudioError('Customer record is no longer available.')
        } else {
          setStudioError(
            'We couldn’t load your products. Select Refresh to try again.'
          )
        }
      })
      .finally(() => {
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

  // Strict preview isolation: keep 100% baseline layout inside Admin read-only preview iframe.
  if (isPreview) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
            Product Orders
          </h1>
          <Button
            variant="secondary"
            size="sm"
            loading={studioLoading}
            onClick={() => setStudioRefresh((n) => n + 1)}
          >
            Refresh
          </Button>
        </div>
        {studioError ? (
          <Alert variant="warning">{studioError}</Alert>
        ) : studioLoading ? (
          <p role="status">Loading products…</p>
        ) : studioOrders.length || nativeOrders.length ? (
          <StudioOrderList
            orders={studioOrders}
            nativeOrders={nativeOrders}
            buildDetailHref={buildDetailHref}
            isPreview
          />
        ) : emptyReason === 'missing_customer_email' ? (
          <Card
            padding="lg"
            data-testid="preview-products-missing-email"
            className="border-[#E5E2DC] bg-[#F7F6F3] text-center space-y-3"
          >
            <p className="text-sm font-semibold text-[#0B0B0B]">
              No customer email on file
            </p>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-[#595959]">
              Flow Products are matched by customer email. This customer does not
              have a valid email address, so no Flow studio works were queried.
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
          <Card
            padding="lg"
            data-testid="products-empty-state"
            className="text-center text-sm"
          >
            No products yet.
          </Card>
        )}
      </div>
    )
  }

  return (
    <div
      data-testid="account-products-root"
      className="min-w-0 bg-white md:space-y-5"
    >
      {/* Mobile (< 768px) Compact Solid Header | Desktop (>= 768px) Exact Baseline Heading (36px) */}
      <div className="flex items-center justify-between gap-3 max-md:border-b max-md:border-[#E5E2DC] max-md:bg-white max-md:px-4 max-md:py-3">
        <div className="min-w-0">
          <h1 className="m-0 max-md:text-[18px] max-md:font-bold max-md:leading-tight max-md:tracking-[-0.02em] max-md:text-[#0B0B0B] md:font-serif-luxury md:text-4xl md:font-semibold md:text-[#0D0D0D]">
            Product Orders
          </h1>
          <p
            data-testid="mobile-products-subtitle"
            className="m-0 mt-0.5 truncate text-[11.5px] leading-tight text-[#6E6A63] md:hidden"
          >
            Your custom pieces &amp; studio orders
          </p>
        </div>

        <button
          type="button"
          disabled={studioLoading}
          onClick={() => setStudioRefresh((n) => n + 1)}
          aria-label="Refresh"
          data-testid="mobile-products-refresh-button"
          className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] transition-colors hover:bg-[#F7F6F3] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] md:hidden cursor-pointer"
        >
          <RefreshCw
            size={15}
            className={studioLoading ? 'animate-spin' : ''}
            aria-hidden
          />
        </button>

        <div className="hidden md:block">
          <Button
            variant="secondary"
            size="sm"
            loading={studioLoading}
            onClick={() => setStudioRefresh((n) => n + 1)}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Content body with generous mobile bottom clearance above floating 5-tab bar */}
      <div className="max-md:px-4 max-md:pt-4 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))] max-md:space-y-4">
        {studioError ? (
          <Alert variant="warning">{studioError}</Alert>
        ) : studioLoading ? (
          <p role="status">Loading products…</p>
        ) : studioOrders.length || nativeOrders.length ? (
          <StudioOrderList
            orders={studioOrders}
            nativeOrders={nativeOrders}
            buildDetailHref={buildDetailHref}
            isPreview={false}
          />
        ) : (
          <Card
            padding="lg"
            data-testid="products-empty-state"
            className="max-md:rounded-2xl max-md:border-[#E5E2DC] max-md:bg-[#F7F6F3] text-center text-sm max-md:space-y-2"
          >
            <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] md:hidden">
              <Package size={18} aria-hidden />
            </span>
            <p className="m-0 max-md:font-medium max-md:text-[#0B0B0B]">
              No products yet.
            </p>
          </Card>
        )}

        {/* Mobile (< 768px) restrained secondary links so standard-order & payment-link customers stay 1-tap reachable */}
        <div
          data-testid="mobile-products-orders-links"
          className="overflow-hidden rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] divide-y divide-[#EAE6DF] md:hidden"
        >
          <Link
            href={allOrdersHref}
            prefetch={false}
            data-testid="mobile-products-standard-orders-link"
            className="group flex items-center gap-3 px-4 py-3 text-left no-underline transition-colors hover:bg-[#EFECE6]"
          >
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B]">
              <ReceiptText className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-semibold leading-tight text-[#0B0B0B]">
                Standard Orders &amp; Payment Links
              </span>
              <span className="mt-0.5 block truncate text-[11.5px] text-[#6E6A63]">
                Track regular orders, invoices &amp; balances
              </span>
            </span>
            <ChevronRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-[#8C8881] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#0B0B0B]"
              strokeWidth={2}
            />
          </Link>
        </div>
      </div>
    </div>
  )
}

export function AccountProductsClient({ ctx }: { ctx?: AccountShellContext } = {}) {
  if (ctx) {
    return <ProductsContent ctx={ctx} />
  }
  return (
    <AccountShell activeTab="products" hideMobileChrome>
      {(shellCtx) => <ProductsContent ctx={shellCtx} />}
    </AccountShell>
  )
}
