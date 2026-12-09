import { createHmac, randomUUID } from 'node:crypto'
import type { CustomDomainEventSink } from '../../adapters/medusa-customization-acl'
import type { CustomPaymentEvent } from '../../shared/contracts'
import { allPaymentRows } from './index-scopes'
import { conflict, forbidden, newId, notFound, staff, staffCapabilities, type Actor, type CustomizationRuntime } from './store'

export function paymentEvent(aggregate_type: CustomPaymentEvent['aggregate_type'], aggregate_id: string,
  event_type: CustomPaymentEvent['event_type'], key: string, payload: CustomPaymentEvent['payload']): CustomPaymentEvent {
  return { event_id: newId('evt'), event_schema_version: '1.0', occurred_at: new Date().toISOString(),
    aggregate_type, aggregate_id, event_type, idempotency_key: key, payload }
}

function outboundBody(event: unknown) {
  return JSON.stringify(event, (_key, value) => typeof value === 'string'
    ? value.replace(/(\/payment-cards\/)[^/?#\s]+/gi, '$1[REDACTED]') : value)
}

export const customOutbox: CustomDomainEventSink = {
  async append(db, events) {
    for (const e of events) {
      const orderEvent = 'custom_order_id' in e
      await db.query(`INSERT INTO d4u_custom_outbox_event
        (id,event_key,aggregate_type,aggregate_id,event_type,payload_json,next_retry_at)
        VALUES ($1,$2,$3,$4,$5,$6,now()) ON CONFLICT (event_key) WHERE ${allPaymentRows} DO NOTHING`,
        [e.event_id, e.idempotency_key, orderEvent ? 'custom_order' : e.aggregate_type,
          orderEvent ? e.custom_order_id : e.aggregate_id, e.event_type, outboundBody(e)])
    }
  },
}

type DispatchOptions = { url?: string; secret?: string; transport?: typeof fetch; limit?: number }
export async function dispatchPendingCustomOutboxEvents(rt: CustomizationRuntime, options: DispatchOptions = {}) {
  const url = options.url ?? process.env.CUSTOM_ORDER_WEBHOOK_URL
  const secret = options.secret ?? process.env.CUSTOM_ORDER_WEBHOOK_SECRET
  if (!url || !secret) return 0
  if (!options.transport && (!URL.canParse(url) || new URL(url).protocol !== 'https:'))
    throw new Error('Custom order webhook requires an HTTPS URL')
  const limit = options.limit ?? 20
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid outbox batch size')
  const token = randomUUID()
  const events = await rt.transaction(async tx => {
    // Recover abandoned batches. Each outbound request has an 8-second deadline
    // and starts immediately after the claim commits. Fence late completions.
    await tx.query(`WITH stale AS (
      SELECT id FROM d4u_custom_outbox_event WHERE status='processing' AND locked_at < now()-interval '2 minutes'
        AND deleted_at IS NULL ORDER BY id FOR UPDATE SKIP LOCKED
    ) UPDATE d4u_custom_outbox_event e SET
      status=CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'pending' END,
      last_error='DELIVERY_UNCONFIRMED',locked_at=NULL,lock_token=NULL,updated_at=now()
      FROM stale WHERE e.id=stale.id`)
    const result = await tx.query(`WITH batch AS (
      SELECT id FROM d4u_custom_outbox_event WHERE status='pending' AND next_retry_at <= now() AND deleted_at IS NULL
      ORDER BY created_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
    ) UPDATE d4u_custom_outbox_event e SET status='processing',locked_at=now(),lock_token=$2,updated_at=now(),attempts=attempts+1
      FROM batch WHERE e.id=batch.id RETURNING e.id,e.event_key,e.payload_json,e.attempts,e.max_attempts`, [limit, token])
    return result.rows
  })
  await Promise.all(events.map(async event => {
    const body = outboundBody(event.payload_json)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', secret).update(timestamp + '.' + event.event_key + '.' + body).digest('hex')
    let error: string | null = null
    try {
      const response = await (options.transport ?? fetch)(url, { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Event-Key': event.event_key, 'X-Event-Timestamp': timestamp,
          'X-Event-Signature': 'sha256=' + signature }, body, signal: AbortSignal.timeout(8000) })
      if (!response.ok) error = 'HTTP_' + response.status
      await response.body?.cancel()
    } catch { error = 'DELIVERY_UNCONFIRMED' }
    await rt.transaction(tx => tx.query(`UPDATE d4u_custom_outbox_event SET
      status=CASE WHEN $3::text IS NULL THEN 'delivered' WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'pending' END,
      delivered_at=CASE WHEN $3::text IS NULL THEN now() END, last_error=$3, locked_at=NULL, lock_token=NULL,
      next_retry_at=now()+$4::int * interval '1 second', updated_at=now()
      WHERE id=$1 AND status='processing' AND lock_token=$2`, [event.id, token, error, Math.min(3600, 10 * 2 ** Math.min(event.attempts - 1, 9))]))
  }))
  return events.length
}

export async function retryOutboxEvent(rt: CustomizationRuntime, { actor, id }: { actor: Actor; id?: string }) {
  const employee = staff(actor)
  if (!staffCapabilities(employee).can_admin) forbidden()
  return rt.transaction(async tx => {
    const row = (await tx.query('SELECT status,attempts FROM d4u_custom_outbox_event WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0] ?? notFound()
    if (row.status !== 'dead_letter' && !(row.status === 'pending' && row.attempts > 0)) conflict('Only failed deliveries can be retried')
    return (await tx.query(`UPDATE d4u_custom_outbox_event SET status='pending',attempts=0,last_error=NULL,
      next_retry_at=now(),updated_at=now() WHERE id=$1 RETURNING id,status,next_retry_at`, [id])).rows[0]
  })
}
