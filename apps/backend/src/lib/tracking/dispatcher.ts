import { randomUUID } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { TrackingOutboxEvent, TrackingOutboxStatus } from '../../shared/contracts'
import { adapterChannel, runtimeAdapters } from './runtime'
import { channelRows } from './channels'
import TrackingService, { deliveryPayload, type TrackingClient, type TrackingDatabase } from '../../modules/tracking/service'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { capturedSessions, receiptContact } from '../../modules/payment-shared/payment-contact'
import { submittedCardContact } from '../../modules/customization/card-contact'
import { websiteTransaction } from '../../worker/enqueue'
import { graphileTracking, queueTracking, repairTracking } from './queue'
import { Quarantine } from '../notification-scan'
import { purchaseEventId } from './authoritative'
import { isCrmInquiry, isGa4Conversion, MAX_TRACKING_BACKOFF_MS, type Delivery, type Identity, type TrackingDestinationAdapter } from './adapter'
import { verifiedInquiryEmail } from './crm-inquiry'
import { Ga4MpTrackingAdapter } from './ga4-mp'
import { ZernioTrackingAdapter } from './zernio'

type Claimed = TrackingOutboxEvent & { lease_token: string }
type Attempt = Delivery & { adapter: TrackingDestinationAdapter; duration: number }
export function destinations() {
  return {zernio:new ZernioTrackingAdapter(),meta_capi:undefined,google_ads:undefined,
    ga4_mp:new Ga4MpTrackingAdapter()}
}

function invoicePurchase(row: TrackingOutboxEvent) {
  return row.event_name==='purchase' && (row.entity_type==='invoice' || row.payment_stage==='invoice_full')
}

function cardPurchase(row: TrackingOutboxEvent) {
  return row.event_name==='custom_payment_received' && !!row.payload_json.metadata.payment_card_id
}

function memberDepositRefund(row: TrackingOutboxEvent) {
  const metadata = row.payload_json.metadata
  return row.event_name==='order_refunded' && metadata.order_source==='custom_deposit' &&
    metadata.payment_card_id?.startsWith('cc_ss_')
}

// Only called after the corresponding receipt and winning capture are verified.
// Keep these private hints out of all public contact projections and outbox rows.
async function payerClient(db: TrackingDatabase, session: string, type: 'payment_card'|'invoice', target: string) {
  const {rows:[row]} = await db.query<{client?:TrackingClient}>(`SELECT contact_json->'payer_client' AS client
    FROM d4u_payment_contact WHERE business_env=$1 AND session_id=$2 AND target_type=$3 AND target_id=$4`,
    [businessEnvironment(),session,type,target])
  return row?.client
}

async function cardPayer(db: TrackingDatabase, row: TrackingOutboxEvent): Promise<Identity | undefined> {
  const event = row.payload_json
  if (row.entity_type!=='custom_order' || event.source!=='server' || event.event_name!==row.event_name || event.event_id!==row.event_id ||
      event.metadata.custom_order_id!==row.entity_id) throw new Quarantine('CARD_EVENT_MISMATCH')
  const refund = memberDepositRefund(row)
  const receipt = refund ? event.metadata.original_event_id : row.event_id
  const {rows:[tranche]} = await db.query(`SELECT t.id, i.intent_no, t.metadata_json->>'payment_intent_id' AS intent,
      c.customer_email AS owner_email, i.gateway_session_json->'checkout'->>'mode' AS mode, c.receipt_json->>'payment_intent_id' AS winner
    FROM d4u_custom_payment_tranche t
    JOIN d4u_custom_payment_card c ON c.id=t.payment_card_id AND c.deleted_at IS NULL
    LEFT JOIN d4u_custom_payment_intent i ON i.id=t.metadata_json->>'payment_intent_id'
    WHERE 'cst_pay_'||t.id=$1 AND t.custom_order_id=$2 AND t.payment_card_id=$3
      AND ($4::bigint IS NULL OR t.amount_cents=$4) AND upper(t.currency_code)=$5 AND t.deleted_at IS NULL`,
    [receipt,row.entity_id,event.metadata.payment_card_id,refund ? null : event.value_cents,event.currency])
  if (!tranche || tranche.intent!==tranche.winner) throw new Quarantine('CARD_TRANCHE_MISMATCH')
  // Manual and pre-v1 payments may lack a frozen payer. The relay still omits device attribution.
  if (!tranche.intent) return
  const contact = await submittedCardContact(db,row.entity_id,tranche.id,null)
  if (contact.source==='unavailable' && tranche.mode!=='embedded') return
  if (contact.source!=='payment_card_frozen' || contact.payment_intent_id!==tranche.intent)
    throw new Quarantine('CARD_PAYER_MISMATCH')
  const identity: Identity = {email:contact.email,phone:contact.billing_address.phone,verifiedCardPayer:true,
    payerClient:await payerClient(db,tranche.intent_no,'payment_card',event.metadata.payment_card_id)}
  if (event.metadata.order_source==='custom_deposit' && event.metadata.payment_card_id.startsWith('cc_ss_') &&
      contact.email.trim().toLowerCase()!==tranche.owner_email?.trim().toLowerCase()) identity.differentPayer = true
  applyBillingAddress(identity,contact.billing_address)
  return identity
}

async function invoicePayer(readers: TrackingReaders, db: TrackingDatabase, row: TrackingOutboxEvent): Promise<Identity> {
  const event = row.payload_json
  if (row.entity_type!=='invoice' || row.payment_stage!=='invoice_full' || event.event_name!=='purchase' ||
      event.payment_stage!=='invoice_full' || event.event_id!==row.event_id || event.metadata.order_id!==row.entity_id)
    throw new Quarantine('INVOICE_EVENT_MISMATCH')
  const order = await readers.invoice(row.entity_id)
  const captures = capturedSessions(order)
  if (order.metadata?.is_invoice!==true || captures.length!==1 || !captures[0].id ||
      purchaseEventId('invoice',captures[0].id)!==row.event_id)
    throw new Quarantine('INVOICE_CAPTURE_MISMATCH')
  // An invoice recipient need not be the payer. Never merge their identities.
  const {order:payer,session_id} = await receiptContact(db,order)
  const identity: Identity = {email:payer.email,phone:payer.billing_address.phone,
    payerClient:await payerClient(db,session_id,'invoice',row.entity_id)}
  applyBillingAddress(identity,payer.billing_address)
  return identity
}

export class TrackingDispatcher {
  constructor(private readonly db: TrackingDatabase,
    private readonly adapters: TrackingDestinationAdapter[],
    private readonly identify: (row: TrackingOutboxEvent)=>Promise<Identity> = async row=>({externalId:row.customer_id ?? undefined})) {}

  private get subscription() {
    // GA-only dispatch and replay leave Store events and manual custom
    // payments (including their refunds) available for Zernio when it resumes.
    return this.adapters.every(a=>a.subscription==='ga4_conversions')
      ? `AND source='server' AND (event_name IN ('purchase','complete_registration','crm_inquiry_contacted','crm_inquiry_qualified')
          OR (event_name='order_refunded' AND order_type IN ('standard','invoice'))
          OR (event_name IN ('custom_payment_received','order_refunded')
            AND coalesce(payload_json->'metadata'->>'payment_card_id','')<>''))` : ''
  }

  // No network I/O under a row lock. A crashed worker's lease expires and its
  // token cannot finalize a newer attempt. Replay claims the same row atomically.
  private async claim(id?: string, mode: 'job'|'legacy' = 'legacy') {
    const token = randomUUID()
    const filter = mode==='job' ? `id=$2 AND status IN ('pending','failed','partial_failed') AND next_retry_at<=now()`
      : id ? `id=$2 AND status IN ('failed','partial_failed','skipped_dry_run')
        AND (lease_token IS NULL OR next_retry_at<=now())
        AND (next_retry_at IS NULL OR next_retry_at<=now() OR NOT EXISTS (
          SELECT 1 FROM d4u_tracking_delivery_log log WHERE log.outbox_event_id=d4u_tracking_outbox_event.id
          AND log.http_status=429 AND log.created_at=d4u_tracking_outbox_event.updated_at))`
      : `status IN ('pending','failed','partial_failed') AND next_retry_at<=now()`
    return (await this.db.query<Claimed>(`UPDATE d4u_tracking_outbox_event SET
        lease_token=$1, next_retry_at=now()+interval '2 minutes', updated_at=now(), dispatched_at=NULL,
        status='pending',retry_count=${id && mode==='legacy' ? '0' : 'retry_count'}
      WHERE id=(SELECT id FROM d4u_tracking_outbox_event WHERE ${filter} ${this.subscription}
        ORDER BY (source <> 'server'), next_retry_at, created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`,id ? [token,id] : [token])).rows[0]
  }

  async deliverJob(id: string, attempt: number, maxAttempts: number) {
    if (!graphileTracking() || !this.adapters.length) return
    const row = await this.claim(id,'job')
    if (!row) {
      // Graphile can wake up before a vendor Retry-After deadline. Defer
      // without an HTTP attempt or burning the remaining business retries.
      await websiteTransaction(this.db,async tx=>{
        const {rows:[early]} = await tx.query(`SELECT id,source,max_retries,next_retry_at
          FROM d4u_tracking_outbox_event WHERE id=$1 AND status IN ('failed','partial_failed')
          AND lease_token IS NULL AND next_retry_at>now() ${this.subscription} FOR UPDATE SKIP LOCKED`,[id])
        if (early) await queueTracking(tx,early,'replace',early.next_retry_at)
      })
      return
    }
    if (await this.deliver(row,{attempt,maxAttempts})) throw new Error('Tracking delivery retry')
  }

  private async deliver(row: Claimed, job?: {attempt:number;maxAttempts:number}) {
    // A permanent rejection on one adapter must survive a transient failure
    // on another. Manual replay resets retry_count and can retry rejections.
    const previous = await this.db.query(job && row.retry_count>0
      ? `SELECT DISTINCT ON (adapter,mode) adapter,mode,status,error_message,
          response_summary_json->>'retryable'='false' AS permanent
        FROM d4u_tracking_delivery_log WHERE outbox_event_id=$1 ORDER BY adapter,mode,created_at DESC`
      : `SELECT adapter,mode,status FROM d4u_tracking_delivery_log
        WHERE outbox_event_id=$1 AND status IN ('sent','not_supported_by_platform')`,[row.id])
    const rejected = previous.rows.filter(p=>p.permanent &&
      this.adapters.some(a=>p.adapter===a.name && p.mode===a.mode))
    const pending = this.adapters.filter(a=>(!a.subscription || isGa4Conversion(row.payload_json)) &&
      // A successful send survives an engine change while a sibling retries.
      !previous.rows.some(p=>p.mode===a.mode && (p.status==='sent'
        ? adapterChannel(p.adapter)===adapterChannel(a.name)
        : p.adapter===a.name && (p.status==='not_supported_by_platform' || p.permanent))))
    let blocked: Delivery | undefined
    // Preserve receipt binding checks on payment links. A GA-only retry on a
    // standard order needs no customer or billing information.
    const needsIdentity = row.event_name!=='payment_card_viewed' &&
      (pending.some(a=>a.name!=='ga4_mp') || invoicePurchase(row) || cardPurchase(row) || memberDepositRefund(row))
    const identity: Identity = needsIdentity ? await this.identify(row).catch(error=>{
      if (!invoicePurchase(row) && !cardPurchase(row)) return {externalId:row.customer_id ?? undefined}
      const retry = !(error instanceof Quarantine) || error.message==='MISSING_SESSION_CONTACT'
      const subject = cardPurchase(row) ? 'Card payer' : 'Invoice payer'
      blocked = {status:'failed',request:{},retry,
        error:subject + (retry ? ' lookup unavailable' : ' binding conflict')}
      return {}
    }) : {}
    const attempts = await Promise.all(pending.map(async (adapter): Promise<Attempt>=>{
      const start = Date.now()
      let delivery: Delivery
      const recipient: Identity = adapter.name==='ga4_mp' ? {externalId:row.customer_id ?? undefined,
        ...(identity.differentPayer && {differentPayer:true})} : identity
      try { delivery = blocked ?? await adapter.deliver(deliveryPayload(row.payload_json),recipient) }
      catch { delivery = {status:'failed',error:'Adapter failed',request:{},retry:true} }
      return {...delivery,adapter,duration:Date.now()-start}
    }))
    const failed = attempts.filter(a=>a.status==='failed' || a.status==='partial_failed')
    // An unsupported destination is terminal for that adapter only. Keep a
    // Zernio-only dry run replayable even when GA skips a manual refund.
    const sentNow = attempts.some(a=>a.status==='sent' || a.status==='partial_failed')
    const someSent = sentNow || previous.rows.some(p=>p.status==='sent')
    const status: TrackingOutboxStatus = failed.length || rejected.length ? (someSent ? 'partial_failed' : 'failed') :
      !sentNow && attempts.some(a=>a.status==='skipped_dry_run') ? 'skipped_dry_run' : 'sent'
    const retry = failed.some(a=>a.retry) && row.retry_count < row.max_retries &&
      (!job || job.attempt<job.maxAttempts)
    // Mirror Graphile's exponential delay for the console and legacy rollback.
    // Only the runner schedules retries. A NULL deadline denotes terminal failure.
    const backoff = job ? Math.floor(1000*Math.exp(Math.min(job.attempt,10))) : 30000 * 2 ** row.retry_count
    const delay = Math.min(MAX_TRACKING_BACKOFF_MS,
      Math.max(backoff,...failed.map(a=>Math.ceil(a.retryAfterMs || 0))))
    const logs = attempts.map(a=>({id:randomUUID(),adapter:a.adapter.name,mode:a.adapter.mode,status:a.status,
      http_status:a.httpStatus,request_summary_json:a.request,response_summary_json:
        job && failed.includes(a) && !a.retry ? {...a.response,retryable:false} : a.response ?? {},
      error_message:a.error,duration_ms:a.duration}))
    const error = [...rejected.map(p=>p.error_message),...attempts.map(a=>a.error)]
      .filter(Boolean).join(', ').slice(0,1000) || null
    await this.db.query(`WITH finished AS (
        UPDATE d4u_tracking_outbox_event SET status=$3,last_error=$4,lease_token=NULL,updated_at=now(),
          retry_count=retry_count+CASE WHEN $5::bigint IS NULL THEN 0 ELSE 1 END,
          next_retry_at=now()+$5::bigint*interval '1 millisecond',
          dispatched_at=CASE WHEN $3 IN ('sent','skipped_dry_run') THEN now() END
        WHERE id=$1 AND lease_token=$2 RETURNING id,event_id
      )
      INSERT INTO d4u_tracking_delivery_log
        (id,outbox_event_id,event_id,adapter,mode,status,http_status,request_summary_json,response_summary_json,error_message,duration_ms)
      SELECT l.id,f.id,f.event_id,l.adapter,l.mode,l.status,l.http_status,l.request_summary_json,l.response_summary_json,l.error_message,l.duration_ms
      FROM finished f CROSS JOIN jsonb_to_recordset($6::jsonb) AS l(id text,adapter text,mode text,status text,
        http_status integer,request_summary_json jsonb,response_summary_json jsonb,error_message text,duration_ms integer)`,
      [row.id,row.lease_token,status,error,retry ? delay : null,JSON.stringify(logs)])
    return retry
  }

  async dispatch(limit = 25, scheduled = false) {
    if (graphileTracking() && this.adapters.length) return repairTracking(this.db,this.subscription,limit,scheduled)
    let processed = 0
    if (this.adapters.length) while (processed < limit) {
      const row = await this.claim()
      if (!row) break
      await this.deliver(row)
      processed++
    }
    return {processed}
  }

  async replay(id: string) {
    if (!this.adapters.length) return
    if (graphileTracking()) return websiteTransaction(this.db,async tx=>{
      const {rows:[event]} = await tx.query(`UPDATE d4u_tracking_outbox_event SET status='pending',
        retry_count=0,lease_token=NULL,last_error=NULL,next_retry_at=now(),dispatched_at=NULL,updated_at=now()
        WHERE id=(SELECT id FROM d4u_tracking_outbox_event WHERE id=$1
          AND status IN ('failed','partial_failed','skipped_dry_run') AND lease_token IS NULL
          ${this.subscription} FOR UPDATE SKIP LOCKED)
        RETURNING id,event_id,source,max_retries`,[id])
      if (!event) return
      await queueTracking(tx,event,'replace')
      return {event_id:event.event_id,processed:1}
    })
    const row = await this.claim(id)
    if (!row) return
    await this.deliver(row)
    return {event_id:row.event_id,processed:1}
  }
}

type Address = {
  first_name?: string | null; last_name?: string | null; city?: string | null
  province?: string | null; postal_code?: string | null; country_code?: string | null
  phone?: string | null; is_default_billing?: boolean
}
export interface TrackingReaders {
  invoice(id:string): Promise<Record<string,any>>
  customer(id:string,enrich:boolean): Promise<(Address & {email?:string|null;addresses?:(Address|null)[]|null})|undefined>
  order(id:string,enrich:boolean): Promise<{email?:string|null;billing_address?:Address|null}|undefined>
}

export function dispatcher(scope: MedusaContainer) {
  const db = scope.resolve<TrackingService>('tracking').db
  const addressFields = ['first_name','last_name','city','province','postal_code','country_code']
  return trackingDispatcher(db,{
    invoice(id) {
      // The standalone process never needs to load the Medusa workflow graph.
      const {invoiceOrderSnapshot} = require('../invoices') as typeof import('../invoices')
      return invoiceOrderSnapshot(scope,{order_id:id},db)
    },
    async customer(id,enrich) {
      const {data} = await scope.resolve('query').graph({entity:'customer',filters:{id},
        fields:['email','phone',...(enrich ? ['first_name','last_name','addresses.is_default_billing','addresses.phone',
          ...addressFields.map(key=>'addresses.'+key)] : [])]})
      return data[0]
    },
    async order(id,enrich) {
      const {data} = await scope.resolve('query').graph({entity:'order',filters:{id},
        fields:['email','billing_address.phone',...(enrich ? addressFields.map(key=>'billing_address.'+key) : [])]})
      return data[0]
    },
  })
}

export function trackingDispatcher(db: TrackingDatabase, readers: TrackingReaders) {
  // Workers live across config updates. Each job gets an immutable snapshot,
  // including concurrent jobs in this same process.
  const env = {...process.env}
  async function current() {
    return new TrackingDispatcher(db,runtimeAdapters(await channelRows(db,true),env),identify)
  }
  return {
    async dispatch(limit?:number,scheduled?:boolean) { return (await current()).dispatch(limit,scheduled) },
    async deliverJob(id:string,attempt:number,max:number) { return (await current()).deliverJob(id,attempt,max) },
    async replay(id:string) { return (await current()).replay(id) },
  }
  async function identify(row:TrackingOutboxEvent):Promise<Identity> {
    // Resolve contact details just in time. They never enter the outbox.
    if (isCrmInquiry(row.event_name)) {
      const crm = row.payload_json.crm_customer_id
      if (!row.customer_id || !crm || row.entity_type!=='customer' || row.entity_id!==row.customer_id) return {}
      return {email:await verifiedInquiryEmail(db,row.customer_id,crm)}
    }
    if (invoicePurchase(row)) return invoicePayer(readers,db,row)
    if (memberDepositRefund(row)) {
      // Partial refunds share the original tranche. Never expose the owner
      // session if payer verification is unavailable or disagrees.
      const payer = await cardPayer(db,row).catch(()=>undefined)
      return !payer || payer.differentPayer ? {differentPayer:true} : {}
    }
    if (cardPurchase(row)) {
      const payer = await cardPayer(db,row)
      if (payer) return payer
    }
    const customer = row.customer_id
    const order = row.entity_type==='order' || row.entity_type==='invoice'
    if (!customer && !order) return {}
    const identity: Identity = {externalId:row.payload_json.external_id ?? customer ?? undefined}
    const enrich = ['purchase','custom_payment_received','complete_registration'].includes(row.event_name)
    if (customer) {
      const person = await readers.customer(customer,enrich).catch(()=>undefined)
      identity.email = person?.email?.trim() || undefined
      identity.phone = person?.phone?.trim() || undefined
      if (enrich) {
        identity.firstName = person?.first_name?.trim() || undefined
        identity.lastName = person?.last_name?.trim() || undefined
        const address = person?.addresses?.find(a=>a?.is_default_billing)
        if (address) {
          applyBillingAddress(identity,address)
          if (!order) identity.phone ||= address.phone?.trim() || undefined
        }
      }
    }
    if (order && (enrich || !identity.phone || !identity.email)) {
      const bill = await readers.order(row.entity_id,enrich).catch(()=>undefined)
      identity.email ||= bill?.email?.trim() || undefined
      identity.phone ||= bill?.billing_address?.phone?.trim() || undefined
      if (enrich && bill?.billing_address) applyBillingAddress(identity,bill.billing_address)
    }
    return identity
  }
}

function applyBillingAddress(identity: Identity, address: Address) {
  identity.firstName ||= address.first_name?.trim() || undefined
  identity.lastName ||= address.last_name?.trim() || undefined
  identity.city = address.city?.trim() || identity.city
  identity.state = address.province?.trim() || identity.state
  identity.zip = address.postal_code?.trim() || identity.zip
  identity.country = address.country_code?.trim().toLowerCase() || identity.country
}
