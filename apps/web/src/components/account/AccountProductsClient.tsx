'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { ArrowRight, ChevronRight, Package, ReceiptText, RefreshCw } from 'lucide-react'
import { formatMinorMoney } from '@/lib/order-center-api'
import {
  describeAccountError,
  fetchStudioOrdersPage,
  fetchUnifiedOrdersPage,
  isOrderMasterDisabledError,
  type NativeProductOrder,
  type StoreUnifiedOrderSummary,
  type StudioOrder,
} from '@/lib/account-api'
import {
  formatPaidRatioLabel,
  formatUnifiedOrderStatusBadge,
  resolveUnifiedOrderCoverUrl,
  summarizeUnifiedOrderPayments,
  UNIFIED_STAGE_LABELS,
} from '@/lib/store-unified-orders-ui'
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
              {order.status && (
                <Badge variant="neutral">
                  {order.status.replace(/^flat design\b/i, 'Sketch')}
                </Badge>
              )}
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

function UnifiedProductList({
  orders,
  buildUnifiedDetailHref,
  isPreview,
}: {
  orders: StoreUnifiedOrderSummary[]
  buildUnifiedDetailHref: (orderId: string) => string
  isPreview: boolean
}) {
  const [visible, setVisible] = useState(PAGE_SIZE)
  return (
    <section aria-label="Product Orders" data-testid="unified-products-list" className="space-y-4">
      <div
        className={
          isPreview
            ? 'grid grid-cols-1 md:grid-cols-2 gap-5'
            : 'grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5'
        }
      >
        {orders.slice(0, visible).map((order) => {
          const payment = summarizeUnifiedOrderPayments(order)
          const statusBadge = formatUnifiedOrderStatusBadge(order.status)
          const isBespoke = order.fulfillment_mode === 'bespoke'
          const stageLabel =
            isBespoke && order.current_stage
              ? UNIFIED_STAGE_LABELS[order.current_stage]
              : null
          const progressWidth =
            isBespoke && order.paid_ratio_bps !== null
              ? Math.max(0, Math.min(100, Math.round(order.paid_ratio_bps / 100)))
              : 0
          const coverUrl = resolveUnifiedOrderCoverUrl(order)
          const itemCount = Array.isArray(order.line_items) ? order.line_items.length : 0

          return (
            <Link
              key={order.id}
              href={buildUnifiedDetailHref(order.id)}
              prefetch={false}
              data-testid={`unified-product-card-${order.id}`}
              data-fulfillment-mode={order.fulfillment_mode}
              className={
                isPreview
                  ? 'group flex min-w-0 flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-white p-5 transition-colors hover:border-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2'
                  : 'group flex min-w-0 flex-col gap-4 max-md:rounded-2xl md:rounded-xl max-md:border-[#E5E2DC] md:border-[#E5E5E5] border bg-white max-md:p-4 md:p-5 max-md:no-underline max-md:text-[#0B0B0B] transition-colors max-md:hover:border-[#0B0B0B] md:hover:border-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2'
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold tracking-wider text-[#595959] break-all tabular-nums">
                    {order.order_no}
                  </span>
                  <Badge variant={isBespoke ? 'dark' : 'neutral'}>
                    {isBespoke ? 'Custom' : 'Standard'}
                  </Badge>
                  {itemCount > 1 ? (
                    <span className="text-[11px] font-medium text-[#6E6A63] tabular-nums">
                      {itemCount} items
                    </span>
                  ) : null}
                </div>
                <Badge variant={statusBadge.variant}>
                  {stageLabel ?? statusBadge.label}
                </Badge>
              </div>

              <div className="flex items-center gap-4">
                {coverUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    decoding="async"
                    src={coverUrl}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className={
                      isPreview
                        ? 'h-20 w-20 shrink-0 rounded-lg object-cover'
                        : 'h-20 w-20 shrink-0 max-md:rounded-xl md:rounded-lg max-md:border max-md:border-[#EFECE6] max-md:bg-[#F7F6F3] object-cover'
                    }
                  />
                ) : null}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h2 className="text-base font-semibold break-words text-[#0B0B0B]">
                    {order.title || (isBespoke ? 'Custom Jewelry' : 'Jewelry Order')}
                  </h2>
                  <p className="text-sm text-[#595959] tabular-nums">
                    Paid <strong className="text-[#0B0B0B]">{payment.netPaidText}</strong>
                    {!payment.isUnpriced ? <> of {payment.grandTotalText}</> : null}
                  </p>
                  {isBespoke ? (
                    <div className="space-y-1 pt-0.5" data-testid={`unified-product-bespoke-progress-${order.id}`}>
                      <div className="flex items-center justify-between text-[11px] text-[#6E6A63] tabular-nums">
                        <span>Payment Progress</span>
                        <span className="font-semibold text-[#0B0B0B]">
                          {payment.isSettled
                            ? 'Paid in Full'
                            : formatPaidRatioLabel(order.paid_ratio_bps)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E5E2DC]">
                        <div
                          className={`h-full rounded-full ${
                            payment.isSettled ? 'bg-[#15803D]' : 'bg-[#0B0B0B]'
                          }`}
                          style={{ width: `${payment.isSettled ? 100 : progressWidth}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[#6E6A63]">
                      {payment.paymentStateLabel}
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
          )
        })}
      </div>
      {visible < orders.length ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setVisible((n) => n + PAGE_SIZE)}
        >
          Show more products
        </Button>
      ) : null}
    </section>
  )
}

export function ProductsContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const [sourceMode, setSourceMode] = useState<'unified' | 'legacy'>('unified')
  const [unifiedOrders, setUnifiedOrders] = useState<StoreUnifiedOrderSummary[]>([])
  const [modeFilter, setModeFilter] = useState<'all' | 'bespoke' | 'standard'>('all')
  const [searchInput, setSearchInput] = useState('')
  const [submittedQ, setSubmittedQ] = useState('')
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
    if (isPreview && !previewFetchImpl) {
      setStudioLoading(false)
      setStudioError('Preview is unavailable.')
      return
    }

    const loadLegacyStudio = () =>
      fetchStudioOrdersPage(signal, previewFetchImpl).then((page) => {
        if (signal.aborted) return
        setSourceMode('legacy')
        const sanitizedRows = isPreview
          ? page.orders.map((order) => ({
              ...order,
              preview_url: toSafePreviewMediaUrl(order.preview_url),
            }))
          : page.orders
        setStudioOrders(sanitizedRows)
        setNativeOrders(
          (page.native_orders ?? []).filter(
            (order) =>
              !isPreview || readCtx.authorizedOrderKinds?.includes(order.order_kind)
          )
        )
        setEmptyReason(
          page.empty_reason === 'missing_customer_email'
            ? 'missing_customer_email'
            : null
        )
      })

    const run = async () => {
      if (sourceMode === 'legacy') {
        await loadLegacyStudio()
        return
      }
      try {
        const page = await fetchUnifiedOrdersPage(
          {
            limit: 50,
            offset: 0,
            ...(modeFilter !== 'all' ? { fulfillment_mode: modeFilter } : {}),
            ...(submittedQ ? { q: submittedQ } : {}),
          },
          { signal, fetchImpl: previewFetchImpl }
        )
        if (signal.aborted) return
        const sanitized = isPreview
          ? page.orders.map((order) => ({
              ...order,
              preview_url: toSafePreviewMediaUrl(order.preview_url),
              product_thumbnail: toSafePreviewMediaUrl(order.product_thumbnail),
            }))
          : page.orders
        setUnifiedOrders(sanitized)
      } catch (err) {
        if (signal.aborted) return
        if (isOrderMasterDisabledError(err)) {
          await loadLegacyStudio()
          return
        }
        throw err
      }
    }

    run()
      .catch((err) => {
        if (signal.aborted) return
        if (
          err instanceof StoreApiError &&
          (err.status === 401 || (isPreview && err.status === 403))
        ) {
          if (isPreview) {
            setStudioOrders([])
            setUnifiedOrders([])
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
              ? 'Multiple customer profiles matched this email address.'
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
            sourceMode === 'unified'
              ? describeAccountError(err)
              : 'We couldn’t load your products. Select Refresh to try again.'
          )
        }
      })
      .finally(() => {
        if (!signal.aborted) setStudioLoading(false)
      })
    return () => controller.abort()
  }, [
    customer.id,
    isPreview,
    modeFilter,
    previewFetchImpl,
    readCtx,
    redirectToLogin,
    sourceMode,
    studioRefresh,
    submittedQ,
  ])

  const buildDetailHref = (orderNo: string) =>
    readCtx.buildOrderHref
      ? readCtx.buildOrderHref({ kind: 'studio-detail', orderNo })
      : '/account/custom-orders/studio/' + encodeURIComponent(orderNo)

  const buildUnifiedDetailHref = (orderId: string) =>
    readCtx.buildOrderHref
      ? readCtx.buildOrderHref({ kind: 'unified-detail', orderId })
      : '/account/orders/' + encodeURIComponent(orderId)

  const allOrdersHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'all' })
    : '/account/orders'

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    setSubmittedQ(searchInput.trim())
  }

  const visibleModeTabs =
    isPreview && readCtx.authorizedOrderKinds && readCtx.authorizedOrderKinds.length > 0
      ? ([
          { key: 'all', label: 'All' },
          ...(readCtx.authorizedOrderKinds.includes('custom')
            ? [{ key: 'bespoke' as const, label: 'Custom' }]
            : []),
          ...(readCtx.authorizedOrderKinds.includes('standard')
            ? [{ key: 'standard' as const, label: 'Standard' }]
            : []),
        ] as const)
      : ([
          { key: 'all', label: 'All' },
          { key: 'bespoke', label: 'Custom' },
          { key: 'standard', label: 'Standard' },
        ] as const)

  const unifiedFilterBar =
    sourceMode === 'unified' ? (
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter products">
          {visibleModeTabs.map((tab) => {
            const active = modeFilter === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`products-mode-tab-${tab.key}`}
                onClick={() => setModeFilter(tab.key)}
                className={`rounded-full px-3.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0B0B0B] text-white border border-[#0B0B0B]'
                    : 'border border-[#E5E2DC] bg-white text-[#595959] hover:border-[#0B0B0B] hover:text-[#0B0B0B]'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Order # or title"
            maxLength={100}
            aria-label="Search products"
            data-testid="products-search-input"
            className="w-full sm:w-56 rounded-full border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-1.5 text-xs text-[#0B0B0B] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:bg-white focus:outline-none"
          />
          <Button type="submit" variant="secondary" size="sm">
            Search
          </Button>
        </form>
      </div>
    ) : null

  const hasUnifiedRows = sourceMode === 'unified' && unifiedOrders.length > 0
  const hasLegacyRows =
    sourceMode === 'legacy' && (studioOrders.length > 0 || nativeOrders.length > 0)

  // Strict preview isolation: keep clean baseline layout inside Admin read-only preview iframe.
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
        {unifiedFilterBar}
        {studioError ? (
          <Alert variant="warning">{studioError}</Alert>
        ) : studioLoading ? (
          <p role="status">Loading products…</p>
        ) : hasUnifiedRows ? (
          <UnifiedProductList
            orders={unifiedOrders}
            buildUnifiedDetailHref={buildUnifiedDetailHref}
            isPreview
          />
        ) : hasLegacyRows ? (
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
            Your custom pieces &amp; jewelry orders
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
      <div className="max-md:px-4 max-md:pt-4 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))] space-y-4">
        {unifiedFilterBar}
        {studioError ? (
          <Alert variant="warning">{studioError}</Alert>
        ) : studioLoading ? (
          <p role="status">Loading products…</p>
        ) : hasUnifiedRows ? (
          <UnifiedProductList
            orders={unifiedOrders}
            buildUnifiedDetailHref={buildUnifiedDetailHref}
            isPreview={false}
          />
        ) : hasLegacyRows ? (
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
