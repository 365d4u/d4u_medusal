'use client'

import { formatStorefrontCarrier } from '@/lib/storefront-carrier'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, RefreshCw, Truck, Wallet } from 'lucide-react'
import { studioStages, type StudioStage, type StudioOrderDetail } from '@d4u/contracts/studio-order'
import { fetchStudioOrder } from '@/lib/account-api'
import { toSafePreviewMediaUrl } from '@/lib/preview-orders-path'
import { StoreApiError } from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { MoneyText } from '@/components/ui/MoneyText'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { useOrderReadContext } from './OrderReadContext'
import { StudioGalleries, StudioMediaPreview } from './StudioOrderMedia'

const stages: Record<StudioStage, string> = {
  sketch: 'Sketch', cad: '3D Design', production: 'Production',
  ready: 'Ready to ship', shipping: 'Shipping', delivered: 'Delivered',
}

function OrderDate({ value }: { value: string }) {
  // Calendar dates have no time zone. Only convert actual timestamps to local time.
  const options: Intl.DateTimeFormatOptions = value.length === 10
    ? { dateStyle: 'medium', timeZone: 'UTC' }
    : { dateStyle: 'medium', timeStyle: 'short' }
  return <time dateTime={value}>{new Date(value).toLocaleString('en-US', options)}</time>
}

function Progress({ order }: { order: StudioOrderDetail }) {
  const current = order.current_stage ? studioStages.indexOf(order.current_stage) : -1
  if (current === -1 && !Object.keys(order.stage_updates).length) return null

  return (
    <section data-testid="studio-order-progress" className="border-t border-[#E5E5E5] pt-5">
      <h2 className="mb-5 text-lg font-semibold">Order progress</h2>
      <ol className="sm:flex">
        {studioStages.map((stage, index) => {
          const active = current === index
          const updated = order.stage_updates[stage]
          return (
            <li key={stage} aria-current={active ? 'step' : undefined}
              className="relative flex items-start gap-3 pb-5 last:pb-0 sm:flex-1 sm:flex-col sm:items-center sm:gap-2 sm:pb-0 sm:text-center">
              {index < studioStages.length - 1 && (
                <span aria-hidden className={'absolute left-[9px] top-[10px] h-full w-0.5 sm:left-1/2 sm:top-[9px] sm:h-0.5 sm:w-full ' +
                  (index < current ? 'bg-[#B79759]' : 'bg-[#E5E5E5]')} />
              )}
              <span aria-hidden className={'relative flex size-5 shrink-0 items-center justify-center rounded-full border-2 ' +
                (active ? 'border-black bg-black ring-4 ring-[#F1E9DA]' : index < current ? 'border-[#B79759] bg-[#B79759]' : 'border-[#DDD] bg-white')}>
                {active && <span className="size-2 rounded-full bg-[#E5C485]" />}
              </span>
              <div className="flex flex-1 flex-wrap items-center justify-between gap-x-3 sm:block">
                <p className={active ? 'text-sm font-semibold' : 'text-sm text-[#595959]'}>{stages[stage]}</p>
                {updated && <p className="text-xs text-[#696969] sm:mt-1"><span className="sr-only">Updated </span><OrderDate value={updated} /></p>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function Payments({ order }: { order: StudioOrderDetail }) {
  const amounts = [
    ['Order total', order.total_cents || null],
    ['Paid', order.paid_cents],
    ['Remaining balance', order.balance_cents],
  ] as const
  const known = amounts.filter(([, amount]) => amount !== null)
  return (
    <section className="space-y-4 rounded-2xl border border-[#E5E5E5] p-5 sm:p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Wallet size={18} aria-hidden />Payments</h2>
      {known.length > 0 && (
        <dl className="space-y-3 text-sm">
          {known.map(([label, amount]) => (
            <div key={label} className="flex flex-wrap items-center justify-between gap-1">
              <dt className="text-[#595959]">{label}</dt>
              <dd className="font-semibold"><MoneyText cents={amount} /></dd>
            </div>
          ))}
        </dl>
      )}
      {order.payments.length > 0 && (
        <div className="space-y-2 border-t border-[#E5E5E5] pt-4">
          <h3 className="text-sm font-semibold">Payment history</h3>
          <ul className="space-y-2 text-sm">
            {order.payments.map(({paid_at, amount_cents}, index) => (
              <li key={index} className="flex flex-wrap justify-between gap-2">
                <OrderDate value={paid_at} /><MoneyText cents={amount_cents} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-sm text-[#595959]">Contact us for payment details or to make a payment.</p>
    </section>
  )
}

function Shipping({ shipment }: Pick<StudioOrderDetail, 'shipment'>) {
  const carrier = formatStorefrontCarrier(shipment?.carrier)
  if (!shipment || !(carrier || shipment.tracking_number || shipment.shipped_at || shipment.estimated_delivery)) {
    return null
  }

  return (
    <section className="space-y-4 rounded-2xl border border-[#E5E5E5] p-5 sm:p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Truck size={19} aria-hidden />Shipping</h2>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm [&_dt]:text-[#595959] [&_dd]:text-right [&_dd]:break-words">
        {carrier && <><dt>Carrier</dt><dd>{carrier}</dd></>}
        {shipment.tracking_number && <><dt>Tracking number</dt><dd className="select-all font-medium">{shipment.tracking_number}</dd></>}
        {shipment.shipped_at && <><dt>Shipped</dt><dd><OrderDate value={shipment.shipped_at} /></dd></>}
        {shipment.estimated_delivery && <><dt>Estimated delivery</dt><dd><OrderDate value={shipment.estimated_delivery} /></dd></>}
      </dl>
    </section>
  )
}

function Details({ order }: { order: StudioOrderDetail }) {
  return (
    <div data-testid="studio-order-detail" className="space-y-5">
      <div className="space-y-6 rounded-2xl border border-[#E5E5E5] p-5 sm:p-6">
        <header className="flex items-center gap-4">
          {order.preview_url && <StudioMediaPreview label="order preview" item={{ type: 'image', url: order.preview_url }} />}
          <div className="min-w-0 space-y-1.5 break-words">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#826434]">Order #{order.order_no}</p>
            <h1 className="text-xl font-semibold leading-tight sm:text-2xl">{order.title || 'Custom jewelry'}</h1>
            <p className="text-sm text-[#595959]">
              {(order.status ? order.status.replace(/^flat design\b/i, 'Sketch') : '') ||
                (order.current_stage ? stages[order.current_stage] : 'Contact us for a progress update.')}
            </p>
          </div>
        </header>
        <Progress order={order} />
      </div>
      <StudioGalleries galleries={order.galleries} />
      <div className="grid gap-5 md:grid-cols-2 md:[&>:only-child]:col-span-full">
        <Payments order={order} />
        <Shipping shipment={order.shipment} />
      </div>
    </div>
  )
}

function sanitizeStudioDetailForPreview(order: StudioOrderDetail): StudioOrderDetail {
  return {
    ...order,
    preview_url: toSafePreviewMediaUrl(order.preview_url),
    galleries: order.galleries
      .map(group => ({
        ...group,
        media: group.media
          .map(item => {
            const safeUrl = toSafePreviewMediaUrl(item.url)
            return safeUrl ? { type: item.type, url: safeUrl } : null
          })
          .filter((item): item is NonNullable<typeof item> => item !== null),
      }))
      .filter(group => group.media.length > 0),
  }
}

function DetailContent({ orderNo, redirectToLogin }: { orderNo: string } & Pick<AccountShellContext, 'redirectToLogin'>) {
  const readCtx = useOrderReadContext()
  const isPreview = readCtx.readOnlyPreview
  const previewFetchImpl = readCtx.fetchImpl
  const [order, setOrder] = useState<StudioOrderDetail | null>(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const loading = !order && !error

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    if (isPreview && !previewFetchImpl) {
      setError('Preview is unavailable.')
      return
    }
    fetchStudioOrder(orderNo, signal, previewFetchImpl).then(data => {
      if (!signal.aborted) {
        setOrder(isPreview ? sanitizeStudioDetailForPreview(data) : data)
      }
    }).catch(err => {
      if (signal.aborted) return
      const status = err instanceof StoreApiError ? err.status : null
      if (status === 401 || (isPreview && status === 403)) {
        if (isPreview) {
          setOrder(null)
          readCtx.onPreviewAuthError?.(status === 403 ? 403 : 401, err instanceof StoreApiError ? err.code : undefined)
          return
        }
        return redirectToLogin('expired')
      }
      if (status === 403) setError('Sign out and sign in with an email code to view your products.')
      else if (status === 409) {
        setError(
          isPreview
            ? 'Multiple Flow customer profiles matched this email address. Please confirm ownership in Flow before sharing.'
            : 'Please contact us to confirm which orders belong to your account.'
        )
      } else if (status === 404) setError('This product is unavailable in your account. Check Product Orders or contact us.')
      else setError('We couldn’t load this order. Select Refresh to try again.')
    })
    return () => controller.abort()
  }, [isPreview, orderNo, previewFetchImpl, readCtx, redirectToLogin, refresh])

  const productsHref = readCtx.buildOrderHref
    ? readCtx.buildOrderHref({ kind: 'all' })
    : '/account/orders'

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <Link
          href={productsHref}
          prefetch={isPreview ? false : undefined}
          data-testid="studio-detail-back-products"
          className="flex items-center gap-2 text-sm font-medium hover:underline"
        >
          <ArrowLeft size={16} aria-hidden />Product Orders
        </Link>
        <Button size="sm" variant="secondary" disabled={loading} onClick={() => {
          setOrder(null)
          setError('')
          setRefresh(n => n + 1)
        }}>
          <RefreshCw size={14} aria-hidden />Refresh
        </Button>
      </div>
      {loading && <p role="status" className="py-8 text-sm text-[#595959]">Loading order details…</p>}
      {error && <Alert variant="warning">{error}</Alert>}
      {order && <Details order={order} />}
    </div>
  )
}

export function StudioOrderDetailClient({
  orderNo,
  ctx,
}: {
  orderNo: string
  ctx?: AccountShellContext
}) {
  if (ctx) {
    return <DetailContent key={orderNo} orderNo={orderNo} redirectToLogin={ctx.redirectToLogin} />
  }
  return (
    <AccountShell activeTab="products" hideMobileChrome>
      {({ redirectToLogin }) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <DetailContent key={orderNo} orderNo={orderNo} redirectToLogin={redirectToLogin} />
        </div>
      )}
    </AccountShell>
  )
}
