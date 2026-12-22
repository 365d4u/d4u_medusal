'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Package, RefreshCw } from 'lucide-react'
import { fetchStudioOrders, type StudioOrder } from '@/lib/account-api'
import { StoreApiError } from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { AccountShell, type AccountShellContext } from './AccountShell'

const PAGE_SIZE = 20

function StudioOrderList({ orders }: { orders: StudioOrder[] }) {
  const [visible, setVisible] = useState(PAGE_SIZE)
  return (
    <section aria-label="Products" className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
        {orders.slice(0, visible).map((order) => (
          <Link
            key={order.order_no}
            href={'/account/custom-orders/studio/' + encodeURIComponent(order.order_no)}
            prefetch={false}
            data-testid="studio-product-card"
            className="group flex min-w-0 flex-col gap-4 rounded-2xl md:rounded-xl border border-[#E5E2DC] md:border-[#E5E5E5] bg-white p-4 sm:p-5 no-underline text-[#0B0B0B] transition-colors hover:border-[#0B0B0B] md:hover:border-[#999] focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wider text-[#59554E] break-all tabular-nums">
                Order #{order.order_no}
              </span>
              {order.status && <Badge variant="neutral">{order.status}</Badge>}
            </div>
            <div className="flex items-center gap-3.5 sm:gap-4">
              {order.preview_url && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={order.preview_url}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-20 w-20 shrink-0 rounded-xl border border-[#EFECE6] bg-[#F7F6F3] object-cover"
                />
              )}
              <div className="min-w-0 space-y-1.5">
                <h2 className="m-0 text-[15px] sm:text-base font-semibold leading-snug text-[#0B0B0B] break-words">
                  {order.title || 'Custom jewelry'}
                </h2>
                {order.total_cents !== null && order.total_cents > 0 && (
                  <p className="m-0 text-sm text-[#59554E] tabular-nums">
                    {order.paid_cents !== null ? (
                      <>
                        Paid{' '}
                        <strong className="text-[#0B0B0B]">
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
            <span className="mt-auto flex items-center justify-end gap-1.5 border-t border-[#F3F1EC] pt-3 md:border-t-0 md:pt-0 text-[13.5px] md:text-sm font-semibold md:font-medium text-[#0B0B0B] group-hover:underline">
              View details <ArrowRight aria-hidden size={15} />
            </span>
          </Link>
        ))}
      </div>
      {visible < orders.length && (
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

function ProductsContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, redirectToLogin } = ctx
  const [studioOrders, setStudioOrders] = useState<StudioOrder[]>([])
  const [studioLoading, setStudioLoading] = useState(true)
  const [studioError, setStudioError] = useState<string | null>(null)
  const [studioRefresh, setStudioRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setStudioLoading(true)
    setStudioError(null)
    setStudioOrders([])
    fetchStudioOrders(signal)
      .then((rows) => {
        if (!signal.aborted) setStudioOrders(rows)
      })
      .catch((err) => {
        if (signal.aborted) return
        if (err instanceof StoreApiError && err.status === 401) {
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
            'Please contact us to confirm which products belong to your account.'
          )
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
  }, [customer.id, redirectToLogin, studioRefresh])

  return (
    <div
      data-testid="account-products-root"
      className="min-w-0 bg-white md:space-y-5"
    >
      {/* Mobile (< 768px) Compact Solid Header | Desktop (>= 768px) Classic Heading */}
      <div className="flex items-center justify-between gap-3 border-b border-[#E5E2DC] bg-white px-4 py-3 md:border-b-0 md:px-0 md:py-0">
        <div className="min-w-0">
          <h1 className="m-0 text-[18px] font-bold leading-tight tracking-[-0.02em] text-[#0B0B0B] md:font-serif-luxury md:text-3xl lg:text-4xl md:font-semibold">
            Products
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
      <div className="px-4 pt-4 pb-[calc(116px+env(safe-area-inset-bottom,0px))] md:px-0 md:pt-0 md:pb-0">
        {studioError ? (
          <Alert variant="warning">{studioError}</Alert>
        ) : studioLoading ? (
          <p role="status" className="text-sm text-[#595959]">
            Loading products…
          </p>
        ) : studioOrders.length ? (
          <StudioOrderList orders={studioOrders} />
        ) : (
          <Card
            padding="lg"
            className="rounded-2xl md:rounded-xl border-[#E5E2DC] bg-[#F7F6F3] md:bg-white text-center text-sm space-y-2"
          >
            <span className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#E5E2DC] bg-white text-[#0B0B0B] md:hidden">
              <Package size={18} aria-hidden />
            </span>
            <p className="m-0 font-medium text-[#0B0B0B]">No products yet.</p>
          </Card>
        )}
      </div>
    </div>
  )
}

export function AccountProductsClient() {
  return (
    <AccountShell activeTab="products" hideMobileChrome>
      {(ctx) => <ProductsContent ctx={ctx} />}
    </AccountShell>
  )
}
