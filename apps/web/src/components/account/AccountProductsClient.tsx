'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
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
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {orders.slice(0, visible).map(order => (
          <Link key={order.order_no} href={'/account/custom-orders/studio/' + encodeURIComponent(order.order_no)}
            prefetch={false}
            className="group flex min-w-0 flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-white p-5 transition-colors hover:border-[#999] focus-visible:outline-2 focus-visible:outline-offset-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wider text-[#595959] break-all">
                Order #{order.order_no}
              </span>
              {order.status && <Badge variant="neutral">{order.status}</Badge>}
            </div>
            <div className="flex items-center gap-4">
              {order.preview_url && (
                <img src={order.preview_url} alt="" loading="lazy" referrerPolicy="no-referrer"
                  className="h-20 w-20 shrink-0 rounded-lg object-cover" />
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
    fetchStudioOrders(signal).then(rows => {
      if (!signal.aborted) setStudioOrders(rows)
    }).catch(err => {
      if (signal.aborted) return
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      if (err instanceof StoreApiError && err.code === 'STUDIO_EMAIL_VERIFICATION_REQUIRED') {
        setStudioError('Sign out and sign in with an email code to view your products.')
      } else if (err instanceof StoreApiError && err.status === 409) {
        setStudioError('Please contact us to confirm which products belong to your account.')
      } else {
        setStudioError('We couldn’t load your products. Select Refresh to try again.')
      }
    }).finally(() => {
      if (!signal.aborted) setStudioLoading(false)
    })
    return () => controller.abort()
  }, [customer.id, redirectToLogin, studioRefresh])

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">Products</h1>
        <Button variant="secondary" size="sm" loading={studioLoading} onClick={() => setStudioRefresh(n => n + 1)}>Refresh</Button>
      </div>
      {studioError ? <Alert variant="warning">{studioError}</Alert> :
        studioLoading ? <p role="status">Loading products…</p> :
        studioOrders.length ? <StudioOrderList orders={studioOrders} /> :
        <Card padding="lg" className="text-center text-sm">No products yet.</Card>}
    </div>
  )
}

export function AccountProductsClient() {
  return (
    <AccountShell activeTab="products">
      {ctx => <ProductsContent ctx={ctx} />}
    </AccountShell>
  )
}
