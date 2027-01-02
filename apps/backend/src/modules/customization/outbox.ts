import { customId, graphileCustom, queueCustom, type DeliveryRuntime } from './outbox-queue'
import { feishuSender } from '../../adapters/custom-outbox-feishu'
import { safeRoutingPayload } from './crm'
import { authoritativeOrder, internalAccess } from './order-authority'
import { reviewNotification } from '../../lib/notification-scan'
import { mailAttemptLimit, mailCode, mailRetrySeconds } from '../../lib/mail-retry'
import { smtpFailure, SmtpUnknown } from '../../lib/mail-outbox'
import { createHmac, randomUUID } from 'node:crypto'
import type { CustomDomainEventSink } from '../../adapters/pg-customization-acl'
import { customAmqpSender, amqpEvent } from '../../adapters/custom-outbox-amqp'
import { customEmailSender, type ReceiptEmail } from '../../adapters/custom-outbox-email'
import { validInvoiceEmail } from '../../lib/invoice-note'
import { redactPaymentUrlSecrets } from '../../lib/payment-url-redaction'
import type { CustomDeliveryChannel, CustomOutboxEvent, CustomPaymentEvent } from '../../shared/contracts'
import { allPaymentRows } from './index-scopes'
import { CustomizationError, conflict, forbidden, newId, notFound, staff, staffCapabilities, type Actor, type Connection, type CustomizationRuntime, type Transaction } from './store'

export function paymentEvent(aggregate_type: CustomPaymentEvent['aggregate_type'], aggregate_id: string,
  event_type: CustomPaymentEvent['event_type'], key: string, payload: CustomPaymentEvent['payload']): CustomPaymentEvent {
  return { event_id: newId('evt'), event_schema_version: '1.0', occurred_at: new Date().toISOString(),
    aggregate_type, aggregate_id, event_type, idempotency_key: key, payload }
}

function outboundBody(event: unknown) {
  return JSON.stringify(event, (_key, value) => typeof value === 'string' ? redactPaymentUrlSecrets(value) : value)
}

type EventIdentity = Pick<CustomOutboxEvent, 'event_id' | 'idempotency_key' | 'event_type'>
async function enqueue(db: Connection, channel: CustomDeliveryChannel, identity: EventIdentity,
  aggregateType: string, aggregateId: string, payload: unknown, eventType: string = identity.event_type) {
  const result = await db.query(`INSERT INTO d4u_custom_outbox_event
    (id,delivery_channel,event_key,aggregate_type,aggregate_id,event_type,payload_json,next_retry_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now())
    ON CONFLICT (delivery_channel,event_key) WHERE ${allPaymentRows} DO NOTHING RETURNING id`,
    [channel === 'webhook' ? identity.event_id : newId('delivery'), channel, identity.idempotency_key,
      aggregateType, aggregateId, eventType, outboundBody(payload)])
  if (result.rows.length) await queueCustom(db,result.rows[0].id,channel)
  return result
}

async function routingMetadata(db: Connection, type: string, id: string, paymentCardId?: string) {
  const columns = ['crm_contact_id', 'crm_channel', 'crm_conversation_id']
  // A card issued for a different DM must never inherit that order's conversation.
  const joined = columns.map(col =>
    'CASE WHEN c.crm_contact_id IS NOT NULL OR c.crm_conversation_id IS NOT NULL THEN c.' + col +
    ' ELSE coalesce(o.' + col + ',c.' + col + ') END AS ' + col).join(',')
  if (type === 'custom_order' && paymentCardId) {
    const { rows } = await db.query('SELECT ' + joined +
      ' FROM d4u_custom_order o LEFT JOIN d4u_custom_payment_card c ON c.id=$2 WHERE o.id=$1', [id, paymentCardId])
    return Object.fromEntries(Object.entries(rows[0] ?? {}).filter(([, value]) => value != null))
  }
  const target = type === 'custom_payment_intent'
    ? 'SELECT ' + joined +
      ' FROM d4u_custom_payment_intent i LEFT JOIN d4u_custom_order o ON i.custom_order_id=o.id LEFT JOIN d4u_custom_payment_card c ON i.payment_card_id=c.id WHERE i.id=$1'
    : 'SELECT ' + columns.join(',') + ' FROM ' + (type === 'custom_order' ? 'd4u_custom_order' : 'd4u_custom_payment_card') + ' WHERE id=$1'
  const { rows } = await db.query(target, [id])
  return Object.fromEntries(Object.entries(rows[0] ?? {}).filter(([, value]) => value != null))
}

export const customOutbox: CustomDomainEventSink = {
  async append(db, events, paymentCardId) {
    for (const event of events) {
      const aggregate = 'custom_order_id' in event
        ? { type: 'custom_order', id: event.custom_order_id } : { type: event.aggregate_type, id: event.aggregate_id }
      const metadata = await routingMetadata(db, aggregate.type, aggregate.id, paymentCardId)
      const crm = await safeRoutingPayload(db, metadata, event.event_id, 'legacy-source')
      const inserted = await enqueue(db, 'webhook', event, aggregate.type, aggregate.id, { ...event, payload: { ...event.payload, ...crm } })
      if (inserted.rows.length) {
        const message = amqpEvent(event)
        await enqueue(db, 'amqp', event, aggregate.type, aggregate.id, { ...message, payload: { ...message.payload, ...crm } }, message.event_type)
      }
    }
  },
}

export async function enqueueReceipt(db: Connection, event: CustomOutboxEvent, email: ReceiptEmail) {
  if (!validInvoiceEmail(email.recipient)) {
    await reviewNotification(db,'custom-email',event.idempotency_key,'1','INVALID_RECIPIENT')
    return
  }
  const id = 'custom_order_id' in event ? event.custom_order_id : event.aggregate_id
  await enqueue(db, 'customer_email', event, 'custom_order_id' in event ? 'custom_order' : event.aggregate_type, id, email)
}

// The schema already supports webhook destinations. Reserve an independent key
// and type so the general integration sender cannot claim a robot delivery.
// Store only identifiers here. The card is read from the committed ledger.
const depositEvent = 'self_serve_deposit.feishu'
type ReceiptKeys = { feishu: string; customer_email: string }

export async function enqueueDepositNotice(tx: Transaction, event: CustomOutboxEvent,
  orderId: string, captureId: string, paidAt: string, receiptKey: string) {
  const key = 'feishu-deposit:'+orderId
  await enqueue(tx,'webhook',{...event,event_id:newId('delivery'),idempotency_key:key},'custom_order',orderId,
    {order_id:orderId,capture_id:captureId,paid_at:paidAt},depositEvent)
  if (graphileCustom()) return
  // A card receipt is inserted later in this same transaction. Wait for commit
  // and claim only this pair, even if older deliveries are overdue.
  tx.afterCommit?.((_db,rt)=>dispatchPendingCustomOutboxEvents(rt,{
    receiptKeys:{feishu:key,customer_email:receiptKey},
  }).catch(()=>console.warn('Deposit notification dispatch deferred')))
}

type DispatchOptions = {
  receiptKeys?: ReceiptKeys
  url?: string
  secret?: string
  transport?: typeof fetch
  limit?: number
  env?: NodeJS.ProcessEnv
  connect?: Parameters<typeof customAmqpSender>[1]
  createTransport?: Parameters<typeof customEmailSender>[1]
}
type Target = CustomDeliveryChannel | 'feishu'
type Delivery = { id: string; event_key: string; payload_json: any; attempts: number; created_at: Date }
type Deliver = (row: Delivery) => Promise<string | null>

function webhookSender(options: DispatchOptions, env: NodeJS.ProcessEnv): Deliver | null {
  const url = options.url ?? env.CUSTOM_ORDER_WEBHOOK_URL
  const secret = options.secret ?? env.CUSTOM_ORDER_WEBHOOK_SECRET
  if (!url || !secret) return null
  if (!options.transport && (!URL.canParse(url) || new URL(url).protocol !== 'https:'))
    throw new Error('Custom order webhook requires an HTTPS URL')
  return async event => {
    const body = outboundBody(event.payload_json)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', secret).update(timestamp + '.' + event.event_key + '.' + body).digest('hex')
    const response = await (options.transport ?? fetch)(url, { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Event-Key': event.event_key, 'X-Event-Timestamp': timestamp,
        'X-Event-Signature': 'sha256=' + signature }, body, signal: AbortSignal.timeout(8000) })
    await response.body?.cancel()
    return response.ok ? null : 'HTTP_' + response.status
  }
}

function cutoff(value?: string) {
  if (!value?.trim()) return null
  const date = Date.parse(value)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(date) || new Date(value.slice(0,10)).toISOString().slice(0,10)!==value.slice(0,10))
    throw new Error('Invalid notification start time')
  return date
}

function destinationFor(channel: Target) {
  return channel==='feishu' ? "event_type='"+depositEvent+"'" : "event_type<>'"+depositEvent+"'"
}

async function recoverExpired(tx:Connection,channel:Target,key?:string,id?:string) {
  const storedChannel = channel==='feishu' ? 'webhook' : channel
  const destination = destinationFor(channel)
  // A lease belongs to one delivery. Fence late completions after recovering an abandoned batch.
  await tx.query(`WITH stale AS (
    SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel=$1 AND ${destination}
      AND ($2::text IS NULL OR event_key=$2) AND ($3::text IS NULL OR id=$3)
      AND status='processing' AND locked_at < now()-interval '2 minutes'
      AND deleted_at IS NULL ORDER BY created_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  ) UPDATE d4u_custom_outbox_event e SET
    status=CASE WHEN delivery_channel='customer_email' THEN 'suppressed'
      WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'pending' END,
    last_error=CASE WHEN delivery_channel='customer_email' THEN 'SMTP_UNCONFIRMED' ELSE 'DELIVERY_UNCONFIRMED' END,locked_at=NULL,lock_token=NULL,updated_at=now()
    FROM stale WHERE e.id=stale.id`, [storedChannel,key ?? null,id ?? null])
}

async function repairChannel(rt:DeliveryRuntime,channel:Target,enabled:boolean,limit:number) {
  return rt.transaction(async tx=>{
    await recoverExpired(tx,channel)
    if (!enabled) return 0
    const {rows}=await tx.query(`SELECT id,delivery_channel FROM d4u_custom_outbox_event e
      WHERE delivery_channel=$1 AND ${destinationFor(channel)} AND deleted_at IS NULL
        AND status='pending' AND next_retry_at<=now() AND id ~ $2
        AND NOT EXISTS (SELECT FROM graphile_worker.jobs j WHERE j.key='custom_outbox:'||e.id
          AND (j.locked_at IS NOT NULL OR j.attempts<j.max_attempts))
      ORDER BY created_at,id LIMIT $3 FOR UPDATE SKIP LOCKED`,
      [channel==='feishu'?'webhook':channel,customId.source,limit])
    for (const row of rows) await queueCustom(tx,row.id,row.delivery_channel)
    return rows.length
  })
}

async function dispatchChannel(rt: DeliveryRuntime, channel: Target, limit: number, deliver: Deliver | null,
  env: NodeJS.ProcessEnv, key?: string, id?:string) {
  if (!deliver) return 0
  const receipt = channel==='feishu' || channel==='customer_email'
  const since = receipt ? cutoff(env.CUSTOM_ORDER_NOTIFY_SINCE) : null
  const storedChannel = channel==='feishu' ? 'webhook' : channel
  const destination = destinationFor(channel)
  const token = randomUUID()
  const events = await rt.transaction(async tx => {
    await recoverExpired(tx,channel,key,id)
    const result = await tx.query<Delivery>(`WITH batch AS (
      SELECT id FROM d4u_custom_outbox_event WHERE delivery_channel=$3 AND ${destination}
        AND ($4::text IS NULL OR event_key=$4) AND ($5::text IS NULL OR id=$5)
        AND status='pending' AND next_retry_at <= now() AND deleted_at IS NULL
      ORDER BY created_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
    ) UPDATE d4u_custom_outbox_event e SET status='processing',locked_at=now(),lock_token=$2,updated_at=now(),attempts=attempts+1
      FROM batch WHERE e.id=batch.id RETURNING e.id,e.event_key,e.payload_json,e.attempts,e.max_attempts,e.created_at`, [limit, token, storedChannel,key ?? null,id ?? null])
    return result.rows
  })
  await Promise.all(events.map(async event => {
    let error: string | null
    let delay: number | null = Math.min(3600, 10 * 2 ** Math.min(event.attempts - 1, 9))
    if (channel==='customer_email' && event.attempts>mailAttemptLimit) {
      // Older receipts used the generic eight-attempt outbox budget.
      await rt.transaction(tx=>tx.query(`UPDATE d4u_custom_outbox_event SET status='dead_letter',
        attempts=attempts-1, locked_at=NULL,lock_token=NULL,updated_at=now()
        WHERE id=$1 AND status='processing' AND lock_token=$2`,[event.id,token]))
      return
    }
    try {
      if (since!==null && channel==='customer_email' && event.payload_json && !event.payload_json.paid_at)
        event.payload_json=await receiptForDelivery(rt.reader,event)
      if (since!==null && !(new Date(event.created_at).getTime()>=since &&
          Date.parse(event.payload_json?.paid_at)>=since)) error='SUPPRESS_BEFORE_CUTOFF'
      else if (!receipt && (!event.payload_json?.event_id || !event.payload_json?.event_type ||
          event.payload_json?.idempotency_key!==event.event_key)) error='INVALID_OUTBOX_PAYLOAD'
      else {
        if (!receipt)
          event.payload_json.payload=await safeRoutingPayload(rt.reader,event.payload_json.payload,event.id,channel)
        error=await deliver(event)
      }
    } catch (cause) {
      // Preserve known transport outcomes without storing provider messages or connection credentials.
      const safeCodes = ['AMQP_UNROUTABLE','SMTP_INVALID_RECIPIENT','SMTP_RECIPIENT_REJECTED']
      error = cause instanceof SmtpUnknown ? 'SMTP_UNCONFIRMED'
        : cause instanceof Error && safeCodes.includes(cause.message) ? cause.message : 'DELIVERY_UNCONFIRMED'
      if (channel==='customer_email') {
        const failure=smtpFailure(cause)
        const code=mailCode(failure?.smtp_error ?? {})
        delay=mailRetrySeconds(code,event.attempts)
        if (failure?.state==='rejected' && code!=='smtp_rejected_550') error=code
      }
    }
    await rt.transaction(async tx => {
      const {rows}=await tx.query(`UPDATE d4u_custom_outbox_event SET
      status=CASE WHEN $3::text IS NULL THEN 'delivered'
        WHEN $3='SMTP_UNCONFIRMED' OR starts_with($3,'SUPPRESS_') THEN 'suppressed'
        WHEN $3 IN ('INVALID_OUTBOX_PAYLOAD','SMTP_INVALID_RECIPIENT') OR attempts >= max_attempts OR $4::int IS NULL THEN 'dead_letter'
        ELSE 'pending' END,
      delivered_at=CASE WHEN $3::text IS NULL THEN now() END, last_error=$3, locked_at=NULL, lock_token=NULL,
      next_retry_at=now()+coalesce($4::int,0) * interval '1 second', updated_at=now()
      WHERE id=$1 AND status='processing' AND lock_token=$2 RETURNING status,next_retry_at`, [event.id, token, error, delay])
      if (channel==='customer_email' && rows[0]?.status==='pending')
        await queueCustom(tx,event.id,channel,rows[0].next_retry_at)
    })
  }))
  return events.length
}

// Check every selected unit against the captured tranche, native anchor and
// current owner. A combined receipt is indivisible, never redirect part of it.
async function verifyReceipt(rt:DeliveryRuntime,event:Delivery) {
  const db=rt.reader
  const email=event.payload_json
  if (!Array.isArray(email?.items) || !email.items.length || !validInvoiceEmail(email.recipient??''))
    return 'INVALID_OUTBOX_PAYLOAD'
  const [kind,id]=event.event_key.split(':')
  if (!id || !['captured','card-settled'].includes(kind)) return 'INVALID_OUTBOX_PAYLOAD'
  if (kind==='card-settled' && email.items.some((i:ReceiptEmail['items'][number])=>i?.item_type==='flow_order_milestone')) {
    const {rows}=await db.query(`SELECT i.id,i.order_no,i.next_amount_cents,l.customer_email,c.currency_code,
      u.email AS current_email,c.customer_email AS card_email,m->>'label' AS label,
      EXISTS(SELECT 1 FROM d4u_custom_refund r WHERE r.payment_intent_id=c.receipt_json->>'payment_intent_id'
        AND r.status IN ('pending','succeeded')) AS refunded
      FROM d4u_custom_payment_card c JOIN d4u_order_progress_link_item i ON i.payment_card_id=c.id
      JOIN d4u_order_progress_link l ON l.id=i.link_id AND l.customer_id=c.customer_id
      JOIN customer u ON u.id=l.customer_id AND u.deleted_at IS NULL
      CROSS JOIN LATERAL jsonb_array_elements(c.items_json) m
      WHERE c.id=$1 AND c.status='paid' AND c.deleted_at IS NULL AND i.paid_at IS NOT NULL
        AND m->>'item_type'='flow_order_milestone' AND m->>'progress_link_item_id'=i.id`,[id])
    if (rows.length!==email.items.length) return 'SUPPRESS_OWNER_CONFLICT'
    for (const r of rows) {
      if (r.refunded) return 'SUPPRESS_LEDGER_REVIEW'
      if ([r.current_email,r.customer_email,r.card_email].some(v=>v?.trim().toLowerCase()!==email.recipient.toLowerCase()))
        return 'SUPPRESS_RECIPIENT_CHANGED'
      const item=email.items.find((i:ReceiptEmail['items'][number])=>i?.order_id===r.id)
      if (item?.item_type!=='flow_order_milestone' || item.label!==r.label || item.order_no!==r.order_no ||
          item.amount_cents!==r.next_amount_cents || email.currency_code!==r.currency_code) return 'INVALID_OUTBOX_PAYLOAD'
    }
    return null
  }
  const {rows}=await db.query(`SELECT c.id,c.order_no,c.medusa_order_id,c.promoted_at,c.customer_id,c.customer_email,
    u.email AS current_email,o.email AS native_email,t.amount_cents,t.currency_code,
    c.source='storefront_self_serve' AND t.id=(SELECT first.id FROM d4u_custom_payment_tranche first
      WHERE first.custom_order_id=c.id AND first.deleted_at IS NULL AND first.status='captured'
      ORDER BY first.paid_at,first.created_at,first.id LIMIT 1) AS deposit,
    coalesce(c.spec_json->>'product_title',c.title) AS reference_title
    FROM d4u_custom_payment_tranche t JOIN d4u_custom_order c ON c.id=t.custom_order_id AND c.deleted_at IS NULL
    LEFT JOIN "order" o ON o.id=c.medusa_order_id AND o.deleted_at IS NULL
    JOIN customer u ON u.id=c.customer_id AND u.deleted_at IS NULL
    WHERE t.deleted_at IS NULL AND t.status='captured'
      AND ((c.medusa_order_id IS NOT NULL AND o.id IS NOT NULL)
        OR (c.medusa_order_id IS NULL AND c.promoted_at IS NOT NULL))
      AND CASE WHEN $1='captured' THEN t.id=$2 AND t.payment_card_id IS NULL ELSE t.payment_card_id=$2 END`,[kind,id])
  if (kind==='card-settled') {
    const bills=await db.query(`SELECT id,bill_no AS order_no,source_order_no,customer_id,customer_email,status,
      amount_cents,refunded_total_cents,currency_code,true AS shipping FROM d4u_shipping_fee_bill
      WHERE paid_payment_card_id=$1 AND deleted_at IS NULL`,[id])
    rows.push(...bills.rows)
  }
  if (rows.length!==email.items.length || new Set(rows.map(r=>r.customer_id)).size!==1) return 'SUPPRESS_OWNER_CONFLICT'
  let shippingOwner: string | undefined
  for (const r of rows) {
    const item=email.items.find((i:ReceiptEmail['items'][number])=>i?.order_id===r.id)
    if (item?.order_no!==r.order_no || item.amount_cents!==Number(r.amount_cents) ||
        r.currency_code!==email.currency_code) return 'INVALID_OUTBOX_PAYLOAD'
    if (r.customer_email?.trim().toLowerCase()!==email.recipient.toLowerCase()) return 'SUPPRESS_RECIPIENT_CHANGED'
    if (r.shipping) {
      if (!r.customer_id) return 'SUPPRESS_OWNER_CONFLICT'
      if (!shippingOwner) {
        try { shippingOwner=(await rt.acl.resolveOrEnsureCustomer({customer_id:r.customer_id})).email }
        catch (e) {
          if (e instanceof CustomizationError && e.httpStatus===422) return 'SUPPRESS_OWNER_CONFLICT'
          throw e
        }
      }
      if (shippingOwner.trim().toLowerCase()!==email.recipient.toLowerCase()) return 'SUPPRESS_RECIPIENT_CHANGED'
      if (item.item_type!=='shipping_fee_bill' || item.source_order_no!==r.source_order_no) return 'INVALID_OUTBOX_PAYLOAD'
      if (r.status!=='paid') return 'SUPPRESS_FULL_REFUND'
      if (Number(r.refunded_total_cents)>0) return 'SUPPRESS_LEDGER_REVIEW'
      continue
    }
    const emailsToCheck = r.medusa_order_id ? [r.current_email,r.native_email] : [r.current_email]
    if (emailsToCheck.some(v=>v?.trim().toLowerCase()!==email.recipient.toLowerCase()))
      return 'SUPPRESS_RECIPIENT_CHANGED'
    if (item.item_type==='shipping_fee_bill') return 'INVALID_OUTBOX_PAYLOAD'
    const row=await authoritativeOrder(db,r.medusa_order_id ?? r.id,internalAccess)
    if (row.order_status==='cancelled' || ['cancelled','canceled'].includes(row.native_status)) return 'SUPPRESS_ORDER_CANCELLED'
    if (row.refund_status==='full') return 'SUPPRESS_FULL_REFUND'
    if (!row.valid_owner || row.custom_id!==r.id || !row.priced || row.refund_status!=='none' || row.order_status==='review')
      return 'SUPPRESS_LEDGER_REVIEW'
    if (r.deposit && rows.length===1) {
      email.self_serve_deposit=true
      item.label=r.reference_title
      item.order_no=row.order_no
    }
  }
  return null
}

// Pre-upgrade email rows contain the original totals but no timestamp. Use their immutable payment key.
async function receiptForDelivery(db: Connection, event: Delivery): Promise<ReceiptEmail> {
  const email = event.payload_json
  if (email.paid_at) return email
  const [kind, id] = event.event_key.split(':')
  const table = kind === 'captured' ? 'd4u_custom_payment_tranche' : kind === 'card-settled' ? 'd4u_custom_payment_card' : null
  if (!table) return email
  const { rows } = await db.query('SELECT paid_at FROM ' + table + ' WHERE id=$1', [id])
  return rows[0]?.paid_at ? { ...email, paid_at: new Date(rows[0].paid_at).toISOString() } : email
}

function channelSenders(rt:DeliveryRuntime,options:DispatchOptions,env:NodeJS.ProcessEnv) {
  const senders: Record<Target, () => Deliver | null> = {
    feishu: () => feishuSender(rt.reader,env,options.transport),
    webhook: () => webhookSender(options, env),
    amqp: () => {
      const send = customAmqpSender(env, options.connect)
      return send && (async event => { await send(JSON.parse(outboundBody(event.payload_json))); return null })
    },
    customer_email: () => {
      const send = customEmailSender(env, options.createTransport)
      return send && (async event => {
        const reason=await verifyReceipt(rt,event)
        if (reason) return reason
        return await send(event.id, JSON.parse(outboundBody(await receiptForDelivery(rt.reader, event)))) ?? null
      })
    },
  }
  return senders
}

export async function consumeCustomEvent(rt:DeliveryRuntime,id:string) {
  if (!graphileCustom() || !customId.test(id)) return
  const {rows:[row]}=await rt.reader.query(`SELECT delivery_channel,event_type FROM d4u_custom_outbox_event
    WHERE id=$1 AND deleted_at IS NULL AND status IN ('pending','processing')`,[id])
  if (!row) return
  const channel:Target=row.event_type===depositEvent?'feishu':row.delivery_channel
  const send=channelSenders(rt,{},process.env)[channel]()
  await dispatchChannel(rt,channel,1,send,process.env,undefined,id)
}

export async function dispatchPendingCustomOutboxEvents(rt: DeliveryRuntime, options: DispatchOptions = {}) {
  const env = options.env ?? process.env
  const limit = options.limit ?? 20
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid outbox batch size')
  const senders=channelSenders(rt,options,env)
  // Even a configuration error is isolated to its channel. Surface it after all enabled channels finish.
  const keys = options.receiptKeys
  const channels = Object.keys(keys ?? senders) as Target[]
  const results = await Promise.allSettled(channels.map(async channel => {
    if (graphileCustom()) return repairChannel(rt,channel,!!senders[channel](),limit)
    return dispatchChannel(rt,channel,limit,senders[channel](),env,
      channel==='feishu' || channel==='customer_email' ? keys?.[channel] : undefined)
  }))
  let count = 0
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
    count += result.value
  }
  return count
}

export async function retryOutboxEvent(rt: CustomizationRuntime, { actor, id }: { actor: Actor; id?: string }) {
  const employee = staff(actor)
  if (!staffCapabilities(employee).can_admin) forbidden()
  return rt.transaction(async tx => {
    const row = (await tx.query('SELECT status,attempts FROM d4u_custom_outbox_event WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0] ?? notFound()
    if (row.status !== 'dead_letter' && !(row.status === 'pending' && row.attempts > 0)) conflict('Only failed deliveries can be retried')
    const updated=(await tx.query(`UPDATE d4u_custom_outbox_event SET status='pending',attempts=0,last_error=NULL,
      next_retry_at=now(),updated_at=now() WHERE id=$1 RETURNING id,status,next_retry_at,delivery_channel`, [id])).rows[0]
    const {delivery_channel,...result}=updated
    await queueCustom(tx,result.id,delivery_channel)
    return result
  })
}
