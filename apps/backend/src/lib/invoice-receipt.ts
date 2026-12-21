import type { OceanTimes } from '../modules/payment-shared/ocean-payment-time'

type Capture = { id: string; created_at: Date | string; amount: number | string; deleted_at?: unknown }
type Payment = {
  id: string
  provider_id: string
  captured_at?: Date | string
  amount: number | string
  deleted_at?: unknown
  captures?: Capture[]
}

export function invoiceReceiptPayment(collections: { payments?: Payment[] }[], amount: number | string,
  paidTimes: ReadonlyMap<string, OceanTimes> = new Map()) {
  const captures = collections.flatMap(collection => collection.payments ?? []).filter(payment => !payment.deleted_at)
    .flatMap(payment => {
      const active = payment.captures?.filter(capture => !capture.deleted_at) ?? []
      const events = active.length || !payment.captured_at ? active : [
        { id: payment.id, created_at: payment.captured_at, amount: payment.amount },
      ]
      const notice = events.length===1 && Number(events[0].amount)===Number(payment.amount)
        ? paidTimes.get(payment.id) : undefined
      return events.map(event => ({
        id: event.id,
        time: notice?.paidAt.getTime() ?? new Date(event.created_at).getTime(),
        notice,
        cents: Math.round(Number(event.amount) * 100),
        provider_id: payment.provider_id,
      }))
    })
    .filter(event => Number.isFinite(event.time) && Number.isSafeInteger(event.cents) && event.cents > 0)
    .sort((left, right) => left.time - right.time || left.id.localeCompare(right.id))

  const total = Math.round(Number(amount) * 100)
  let received = 0
  for (const capture of captures) {
    received += capture.cents
    if (received >= total) return {
      paid_at: new Date(capture.time).toISOString(), provider_id: capture.provider_id,
      ...(capture.notice && { time_basis:'receipt_received_at' }),
      ...(capture.notice?.heldAt && { held_at:capture.notice.heldAt.toISOString() }),
    }
  }
  return null
}
