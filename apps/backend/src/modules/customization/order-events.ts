import { graphileOrders, queueOrder, type DeliveryRuntime } from './outbox-queue'
import { orderSender, orderTargets, type OrderTarget } from '../../adapters/order-event-targets'
import { availableStockSince } from './order-stock'
import { assertOrderCenterEvent, orderAmounts, orderEventId, ORDER_EVENT_KEYS,
  type OrderAmounts, type OrderEventCause } from '../../shared/contracts'
import { Quarantine, reviewNotification, scanNotifications } from '../../lib/notification-scan'
import { businessEnvironment } from '../payment-shared/environment'
import { authoritativeOrder, internalAccess } from './order-authority'
import { summary } from './order-center'
import { eventHistory } from './order-event-history'
import { eventRouting } from './crm'
import { orderEventSources } from './order-event-scan'
import { newId, type Connection, type CustomizationRuntime, type Row } from './store'

export async function holdDisabledTarget(db:Connection,environment:string,target:OrderTarget) {
  await db.query(`UPDATE d4u_order_delivery SET state='held',last_error='TARGET_UNCONFIGURED',updated_at=now()
    WHERE business_env=$1 AND target=$2 AND (state='pending' OR state='held' AND last_error='WAITING_FOR_FULFILLMENT'
      OR state='suppressed' AND last_error='NO_LONGER_READY')`,[environment,target])
}

export async function fulfillmentEligibility(db:Connection,row:Row) {
  if (['cancelled','completed'].includes(row.order_status) ||
      ['shipped','delivered','fulfilled'].includes(row.fulfillment_status)) return 'closed'
  if (!row.address_verified || row.busy_id || row.open_authorization ||
      row.order_status!=='active' || row.payment_status!=='settled' || row.risk_status!=='clear') return 'waiting'
  const actions=summary(row,internalAccess).allowed_actions
  if (row.order_kind==='custom') {
    if (row.custom_stage!==4 || ![1,2,3].every(stage=>row.approved.includes(stage)) || !actions.includes('ship'))
      return 'waiting'
    return {stockAt:0}
  }
  if (row.order_kind!=='standard' || !actions.includes('fulfill')) return 'waiting'
  const stockAt=await availableStockSince(db,row)
  return stockAt==null?'waiting':{stockAt}
}

async function readyAt(db:Connection,row:Row,stockAt:number,paidAt:Date|null) {
  if (!paidAt) return null
  const {rows:[facts]}=await db.query(`SELECT
    (SELECT min(created_at) FROM d4u_order_action WHERE business_env=$1 AND order_id=$2
      AND action='verify_address' AND state='applied' AND address_digest=$3) AS verified,
    (SELECT max(approved) FROM (SELECT min(customer_confirmed_at) AS approved FROM d4u_custom_artifact
      WHERE custom_order_id=$4 AND stage IN (1,2,3) AND review_status='approved' AND deleted_at IS NULL
      GROUP BY stage) stages) AS approved`,[businessEnvironment(),row.id,row.address_digest,row.custom_id])
  if (!facts.verified || row.order_kind==='custom' && !facts.approved) return null
  return new Date(Math.max(stockAt,...[paidAt,facts.verified,facts.approved??0].map(t=>new Date(t).getTime())))
}

// Restore only eligibility holds (including pre-fix suppressions). Destination,
// activation, ambiguous delivery and operator holds always require manual review.
async function resumeReady(db:Connection,environment:string,eventId:string) {
  const {rows}=await db.query(`WITH previous AS (
    SELECT * FROM d4u_order_delivery WHERE business_env=$1 AND event_id=$2 AND sent_at IS NULL
      AND (state='held' AND last_error='WAITING_FOR_FULFILLMENT'
        OR state='suppressed' AND last_error='NO_LONGER_READY') FOR UPDATE
  ), resumed AS (
    UPDATE d4u_order_delivery d SET state='pending',last_error=NULL,next_at=now(),updated_at=now()
      FROM previous p WHERE d.id=p.id RETURNING p.*
  ), audit AS (
    INSERT INTO d4u_notification_review (business_env,job,source_id,revision,reason,state,attempts)
      SELECT business_env,'fulfillment-resumed',id,state||':'||updated_at::text,last_error,'resolved',attempts
      FROM resumed ON CONFLICT DO NOTHING
  ) SELECT id FROM resumed`,[environment,eventId])
  for (const row of rows) await queueOrder(db,row.id)
}

// Called after all allocations, card receipts, approvals and action rows have been
// posted, inside the writer transaction. Scheduled reconciliation uses the same lock.
export async function recordOrderEvents(db:Connection,id:string) {
  const environment=businessEnvironment()
  const key=[environment,id]
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['order-events:'+JSON.stringify(key)])
  const row=await authoritativeOrder(db,id,internalAccess)
  const order=summary(row,internalAccess)
  const cancelled=order.order_status==='cancelled'
  const nativeCancelled=cancelled && order.order_kind!=='custom' && row.native_total!=null && !row.bad_currency &&
    row.issues.every((issue:string)=>['INVOICE_MANUAL','NATIVE_LEDGER'].includes(issue)) &&
    (!row.issues.includes('NATIVE_LEDGER') || !Number(row.captured))
  const amounts=order.amounts ?? (nativeCancelled
    ? orderAmounts(Number(row.native_minor),Number(row.captured),Number(row.refunded)) : null)
  if (!amounts || (row.order_kind==='custom' && !row.valid_owner)) return false
  const history=await eventHistory(db,row,amounts)
  if (!history) return false
  const {crm,funds,edges,cancelledAt}=history
  const frozen=new Set<OrderTarget>()
  const emit=async (cause:OrderEventCause, at:Date|null, snapshot:OrderAmounts, routing:Row|null=crm)=>{
    const causeKey=(cause as Row)[ORDER_EVENT_KEYS[cause.event_type]]
    const event_id=orderEventId(environment,id,cause.event_type,causeKey)
    // The epoch is a non-replayable sentinel for an unprovable historical time.
    const known=at!=null && Number.isFinite(new Date(at).getTime())
    // Integrations correlate custom events by the original order number, including deposits.
    const event=assertOrderCenterEvent({environment,event_id,order_id:id,order_no:row.custom_number ?? order.order_no,order_kind:order.order_kind,
      version:order.version,occurred_at:new Date(known?at:0).toISOString(),
      amounts:{...snapshot,currency_code:order.currency_code},...routing,...cause})
    const {rows:inserted}=await db.query(`INSERT INTO d4u_order_event
      (business_env,order_id,event_type,cause_key,event_id,occurred_at,payload) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT DO NOTHING RETURNING event_id`,[...key,event.event_type,String(causeKey),event_id,event.occurred_at,JSON.stringify(event)])
    // Older projections may lack a destination. Never replace or release an
    // existing delivery, and keep the original occurrence for activation checks.
    let targets:readonly OrderTarget[]=orderTargets
    let occurred=known?Date.parse(event.occurred_at):null
    if (!inserted.length) {
      if (!graphileOrders()) return event_id
      const {rows}=await db.query(`SELECT e.occurred_at,d.target FROM d4u_order_event e
        LEFT JOIN d4u_order_delivery d USING(event_id,business_env)
        WHERE e.business_env=$1 AND e.event_id=$2`,[environment,event_id])
      if (!rows.length) return event_id
      targets=orderTargets.filter(target=>!rows.some(row=>row.target===target))
      occurred=new Date(rows[0].occurred_at).getTime() || null
    }
    if (inserted.length && !routing) await reviewNotification(db,'order-event-routing',event_id,'source','UNTRUSTED_CRM_REMOVED')
    for (const target of targets) {
      const sender=orderSender(target)
      if (!sender && !frozen.has(target)) {
        await holdDisabledTarget(db,environment,target)
        frozen.add(target)
      }
      const hold=occurred===null?'UNKNOWN_OCCURRENCE':!sender?'TARGET_UNCONFIGURED':
        occurred<sender.start?'BEFORE_ACTIVATION':null
      const delivery=newId('odel')
      await db.query(`INSERT INTO d4u_order_delivery(id,event_id,business_env,target,destination_hash,state,last_error)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,[delivery,event_id,environment,target,sender?.hash??null,hold?'held':'pending',hold])
      if (!hold) await queueOrder(db,delivery)
    }
    return event_id
  }
  for (const {fact,at,amounts:snapshot} of funds) {
    const amount_minor=Number(fact.amount)
    const separate=fact.untrusted || fact.crm_contact_id!=null || fact.crm_conversation_id!=null
    const routing=separate ? eventRouting(fact) : crm && eventRouting({...fact,...crm})
    await emit(fact.kind==='refund' ? {event_type:'order.refund_settled',refund_id:fact.id,amount_minor}
      : {event_type:'order.payment_recorded',allocation_id:fact.id,amount_minor},at,snapshot,routing)
  }
  if (cancelled) {
    if (order.order_kind!=='custom' || row.custom_status==='cancelled')
      await emit({event_type:'order.cancelled',cancellation_id:id},cancelledAt,amounts)
    return true
  }
  if (row.busy_id || row.open_authorization || row.reasons.some((r:string)=>r!=='INVOICE_MANUAL') ||
      !['none','partial','full'].includes(order.refund_status)) return true
  for (const [index,edge] of edges.entries())
    await emit({event_type:'order.fully_paid',settlement_sequence:index+1},edge.at,edge.amounts)
  // The ordinal comes from durable facts, never from the number of callbacks.
  await db.query(`INSERT INTO d4u_order_settlement AS s (business_env,order_id,was_due,settlement_sequence)
    VALUES ($1,$2,$3,$4) ON CONFLICT (business_env,order_id) DO UPDATE SET was_due=excluded.was_due,
      settlement_sequence=excluded.settlement_sequence,updated_at=now()
    WHERE s.settlement_sequence<=excluded.settlement_sequence AND
      (s.was_due,s.settlement_sequence) IS DISTINCT FROM (excluded.was_due,excluded.settlement_sequence)`,
    [...key,amounts.due_minor>0,edges.length])
  const eligibility=await fulfillmentEligibility(db,row)
  if (typeof eligibility==='object' && amounts.total_minor>0) {
    const task_id='ready:'+id+':unit'
    await db.query(`INSERT INTO d4u_order_task(order_id,kind,reference,cause)
      VALUES ($1,'fulfillment_ready','unit',$2) ON CONFLICT DO NOTHING`,[id,task_id])
    const at=await readyAt(db,row,eligibility.stockAt,amounts.refunded_minor?funds.at(-1)?.at??null:edges.at(-1)?.at??null)
    const eventId=await emit({event_type:'order.fulfillment_ready',task_id,
      ...(row.reductions_only && {reductions_only:true})},at,amounts)
    await resumeReady(db,environment,eventId)
  }
  return true
}

export async function reconcileOrderEvents(rt:Pick<DeliveryRuntime,'reader'|'transaction'>,logger:{warn(message:string):void}) {
  const cutoff=Date.parse(process.env.ORDER_CENTER_EVENTS_START_AT??'')
  if (!Number.isFinite(cutoff)) {
    logger.warn('Order event backfill disabled: ORDER_CENTER_EVENTS_START_AT missing')
    return
  }
  return scanNotifications(rt.reader,'order-events',orderEventSources,[new Date(cutoff).toISOString()],
    async row=>{
      await rt.transaction(async tx=>{
        if (!await recordOrderEvents(tx,row.id)) throw new Quarantine('UNVERIFIED_ORDER_LEDGER')
        // Retain the old reason, fingerprint and attempt count for audit.
        await tx.query(`UPDATE d4u_notification_review SET state='resolved',updated_at=now()
          WHERE business_env=$1 AND job='order-events' AND source_id=$2 AND revision<>$3
            AND state IN ('quarantined','retry') AND updated_at<=now()`,[businessEnvironment(),row.id,row.revision])
      })
    },logger)
}
