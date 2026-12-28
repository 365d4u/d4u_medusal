'use client'

import { useEffect, useState } from 'react'
import { fetchPaymentRequests } from '@/lib/account-api'
import { isInternalPaymentRef, StoreApiError } from '@/lib/store-api'
import { formatDateTime } from '@/lib/format'
import type { AccountShellContext } from './AccountShell'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'

const statuses = {
  open: 'Open', processing: 'Processing', paid: 'Paid', expired: 'Expired', cancelled: 'Cancelled',
}

export function PaymentRequests({ ctx: { redirectToLogin } }: { ctx: AccountShellContext }) {
  const [{ offset, refresh }, setQuery] = useState({ offset: 0, refresh: 0 })
  const [page, setPage] = useState<Awaited<ReturnType<typeof fetchPaymentRequests>>>()
  const [error, setError] = useState(false)
  const load = (next: number) => {
    setPage(undefined)
    setError(false)
    setQuery({ offset: next, refresh: refresh + 1 })
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetchPaymentRequests(offset, signal).then(result => {
      if (!signal.aborted) setPage(result)
    }).catch(err => {
      if (signal.aborted) return
      if (err instanceof StoreApiError && err.status === 401) redirectToLogin('expired')
      else setError(true)
    })
    return () => controller.abort()
  }, [offset, refresh, redirectToLogin])

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Payment Requests</h2>
        <Button variant="secondary" size="sm" loading={!page && !error} onClick={() => load(offset)}>Refresh</Button>
      </div>
      {error ? <Alert variant="warning">Couldn’t load payment requests. Try refreshing.</Alert> :
        !page ? <p role="status" className="text-sm">Loading requests…</p> :
        !page.requests.length ? <Card padding="md" className="text-center text-sm text-[#595959]">No payment requests yet.</Card> :
        page.requests.map(request => {
          const heading = isInternalPaymentRef(request.card_no)
            ? 'Payment Request'
            : request.card_no
          const visibleReferences = request.references.filter(
            ref => !isInternalPaymentRef(ref)
          )
          return (
          <Card key={request.card_no} padding="md" className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm break-all">{heading}</strong>
                <Badge variant={request.status === 'paid' ? 'success' : request.status === 'open' ? 'warning' : 'neutral'}>
                  {statuses[request.status]}
                </Badge>
              </div>
              {visibleReferences.length > 0 && (
                <p className="text-sm break-all">{visibleReferences.join(' · ')}</p>
              )}
              <p className="text-xs text-[#595959]">{formatDateTime(request.created_at)}</p>
            </div>
            <div className="flex items-center gap-4">
              {request.amount_cents !== null && (
                <MoneyText className="font-semibold" cents={request.amount_cents} currencyCode={request.currency_code} />
              )}
              {request.status === 'open' && request.payment_path && /^\/pay\/[A-Za-z0-9_-]+$/.test(request.payment_path) && (
                <a href={request.payment_path} referrerPolicy="no-referrer"
                  className="rounded-full bg-[#0D0D0D] px-4 py-2 text-sm font-medium text-white">View &amp; Pay</a>
              )}
            </div>
          </Card>
          )
        })}
      {page && (offset > 0 || offset + page.limit < page.count) && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => load(Math.max(0,offset-page.limit))}>Previous</Button>
          <Button size="sm" variant="secondary" disabled={offset + page.limit >= page.count} onClick={() => load(offset+page.limit)}>Next</Button>
        </div>
      )}
    </div>
  )
}
