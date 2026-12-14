import { orderSender, orderTargets } from '../../adapters/order-event-targets'
import { assertOrderCenterEvent, orderAmounts, orderEventId, ORDER_EVENT_KEYS, type OrderEventCause } from '../../shared/contracts'
import { Quarantine, scanNotifications } from '../../lib/notification-scan'
import { businessEnvironment } from '../payment-shared/environment'
import { authoritativeOrder, internalAccess } from './order-authority'
import { summary } from './order-center'
import { newId, type Connection, type CustomizationRuntime, type Row } from './store'

const crmFields=['crm_contact_id','crm_channel','crm_conversation_id','crm_agent_id']
function context(source: Row) {
  return Object.fromEntries(crmFields.filter(k=>typeof source?.[k]==='string' && source[k].trim()).map(k=>[k,source[k].trim()]))
}

export function readyForFulfillment(row:Row) {
  if (row.refund_status!=='none' || !row.address_verified || row.busy_id || row.open_authorization ||
    row.order_status!=='active' || row.payment_status!=='settled' || row.risk_status!=='clear') return false
  const actions=summary(row,internalAccess).allowed_actions
  return row.order_kind==='custom'
    ? row.custom_stage===4 && [1,2,3].every(stage=>row.approved.includes(stage)) && actions.includes('ship')
    : row.order_kind==='standard' && actions.includes('fulfill')
}

async function sources(db:Connection,row:Row) {
  if (row.order_kind==='custom') {
    const {rows:[order]}=await db.query('SELECT '+crmFields.join(',')+' FROM d4u_custom_order WHERE id=$1',[row.custom_id])
    const {rows}=await db.query(`SELECT t.id,t.paid_at AS at,t.amount_cents AS amount,false AS refund,
      c.crm_contact_id,c.crm_channel,c.crm_conversation_id,c.crm_agent_id
      FROM d4u_custom_payment_tranche t LEFT JOIN d4u_custom_payment_card c ON c.id=t.payment_card_id
      WHERE t.custom_order_id=$1 AND t.status='captured' AND t.deleted_at IS NULL
      UNION ALL SELECT id,completed_at,amount_cents,true,NULL,NULL,NULL,NULL FROM d4u_custom_refund
      WHERE custom_order_id=$1 AND status='succeeded' AND deleted_at IS NULL ORDER BY at,id`,[row.custom_id])
    return {crm:context(order),rows}
  }
  // Never infer a conversation from a payer email. Only enrich a native order
  // from an unambiguous live contact link belonging to its customer.
  const {rows:links}=await db.query(`SELECT l.crm_contact_id,l.crm_channel,
      CASE WHEN o.metadata->>'crm_contact_id'=l.crm_contact_id THEN o.metadata->>'crm_conversation_id' END AS crm_conversation_id,
      CASE WHEN o.metadata->>'crm_contact_id'=l.crm_contact_id THEN o.metadata->>'crm_agent_id' END AS crm_agent_id
    FROM "order" o JOIN d4u_crm_contact_link l ON o.customer_id=l.customer_id AND l.deleted_at IS NULL
    WHERE o.id=$1 AND (o.metadata->>'crm_contact_id' IS NULL OR l.crm_contact_id=o.metadata->>'crm_contact_id') LIMIT 2`,[row.id])
  const {rows}=await db.query(`SELECT x.id,x.at,x.amount*$2::numeric AS amount,x.refund
    FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id AND p.deleted_at IS NULL
    JOIN LATERAL (SELECT id,updated_at AS at,amount,false AS refund FROM capture WHERE payment_id=p.id AND deleted_at IS NULL
      UNION ALL SELECT id,updated_at,amount,true FROM refund WHERE payment_id=p.id AND status='succeeded' AND deleted_at IS NULL) x ON true
    WHERE l.order_id=$1 AND l.deleted_at IS NULL ORDER BY x.at,x.id`,[row.id,row.scale])
  return {crm:links.length===1?context(links[0]):{},rows}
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
  const {crm,rows}=await sources(db,row)
  const sum=(refund:boolean)=>rows.filter(r=>r.refund===refund).reduce((n,r)=>n+Number(r.amount),0)
  if (sum(false)!==amounts.captured_minor || sum(true)!==amounts.refunded_minor) return false
  const emit=async (cause:OrderEventCause, at:Date|string=order.updated_at, routing:Row=crm)=>{
    const causeKey=(cause as Row)[ORDER_EVENT_KEYS[cause.event_type]]
    const event_id=orderEventId(environment,id,cause.event_type,causeKey)
    const event=assertOrderCenterEvent({environment,event_id,order_id:id,order_no:order.order_no,order_kind:order.order_kind,
      version:order.version,occurred_at:new Date(at).toISOString(),amounts:{...amounts,currency_code:order.currency_code},...routing,...cause})
    const {rows:inserted}=await db.query(`INSERT INTO d4u_order_event
      (business_env,order_id,event_type,cause_key,event_id,occurred_at,payload) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT DO NOTHING RETURNING event_id`,[...key,event.event_type,String(causeKey),event_id,event.occurred_at,JSON.stringify(event)])
    if (!inserted.length) return
    for (const target of orderTargets) {
      const sender=orderSender(target)
      const hold=!sender?'TARGET_UNCONFIGURED':Date.parse(event.occurred_at)<sender.start?'BEFORE_ACTIVATION':null
      await db.query(`INSERT INTO d4u_order_delivery(id,event_id,business_env,target,destination_hash,state,last_error)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,[newId('odel'),event_id,environment,target,sender?.hash??null,hold?'held':'pending',hold])
    }
  }
  for (const r of rows) {
    const amount_minor=Number(r.amount)
    await emit(r.refund ? {event_type:'order.refund_settled',refund_id:r.id,amount_minor}
      : {event_type:'order.payment_recorded',allocation_id:r.id,amount_minor},r.at,
      r.crm_contact_id || r.crm_conversation_id ? context(r) : crm)
  }
  if (cancelled) {
    if (order.order_kind!=='custom' || row.custom_status==='cancelled')
      await emit({event_type:'order.cancelled',cancellation_id:id})
    return true
  }
  if (amounts.due_minor>0) {
    await db.query(`INSERT INTO d4u_order_settlement AS s (business_env,order_id) VALUES ($1,$2)
      ON CONFLICT (business_env,order_id) DO UPDATE SET was_due=true,updated_at=now() WHERE NOT s.was_due`,key)
    return true
  }
  if (order.payment_status!=='settled' || !amounts.total_minor || row.busy_id || row.open_authorization ||
      row.reasons.some((r:string)=>r!=='INVOICE_MANUAL') || !['none','partial'].includes(order.refund_status) ||
      (order.refund_status==='partial' && !row.reductions_only)) return true
  // An initially captured order has an implicit positive issue balance. Never
  // re-arm the edge just because risk flags, address or read version changed.
  const {rows:[edge]}=await db.query(`INSERT INTO d4u_order_settlement AS s
    (business_env,order_id,was_due,settlement_sequence) VALUES ($1,$2,false,1)
    ON CONFLICT (business_env,order_id) DO UPDATE SET was_due=false,
      settlement_sequence=s.settlement_sequence+1,updated_at=now() WHERE s.was_due RETURNING settlement_sequence`,key)
  if (edge) await emit({event_type:'order.fully_paid',settlement_sequence:edge.settlement_sequence})
  if (readyForFulfillment(row)) {
    const task_id='ready:'+id+':unit'
    const task=await db.query(`INSERT INTO d4u_order_task(order_id,kind,reference,cause)
      VALUES ($1,'fulfillment_ready','unit',$2) ON CONFLICT DO NOTHING RETURNING cause`,[id,task_id])
    if (task.rows.length) await emit({event_type:'order.fulfillment_ready',task_id})
  }
  return true
}

export async function reconcileOrderEvents(rt:CustomizationRuntime,logger:{warn(message:string):void}) {
  const cutoff=Date.parse(process.env.ORDER_CENTER_EVENTS_START_AT??'')
  if (!Number.isFinite(cutoff)) {
    logger.warn('Order event backfill disabled: ORDER_CENTER_EVENTS_START_AT missing')
    return
  }
  return scanNotifications(rt.reader,'order-events',`SELECT o.id,o.created_at,
    greatest(o.updated_at,c.updated_at,p.changed,h.changed)::text AS revision FROM "order" o
    LEFT JOIN d4u_custom_order c ON c.medusa_order_id=o.id AND c.deleted_at IS NULL
    LEFT JOIN LATERAL (SELECT max(pc.updated_at) AS changed FROM order_payment_collection l
      JOIN payment_collection pc ON pc.id=l.payment_collection_id WHERE l.order_id=o.id AND l.deleted_at IS NULL) p ON true
    LEFT JOIN LATERAL (SELECT max(updated_at) AS changed FROM d4u_order_action
      WHERE business_env=$1 AND order_id=o.id) h ON true
    WHERE o.deleted_at IS NULL AND NOT o.is_draft_order AND o.status<>'draft'
      AND greatest(o.updated_at,c.updated_at,p.changed,h.changed)>=$5::timestamptz`,[new Date(cutoff).toISOString()],
    async row=>{
      const ok=await rt.transaction(tx=>recordOrderEvents(tx,row.id))
      if (!ok) throw new Quarantine('UNVERIFIED_ORDER_LEDGER')
    },logger)
}
