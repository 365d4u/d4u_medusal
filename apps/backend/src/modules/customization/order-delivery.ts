import { deliveryId, graphileOrders, queueOrder, type DeliveryRuntime } from './outbox-queue'
import { orderSender, orderTargets, type OrderTarget, type OrderTransport } from '../../adapters/order-event-targets'
import { PublishUnknown } from '../../adapters/custom-outbox-amqp'
import { assertOrderCenterEvent, ContractValidationError } from '../../shared/contracts'
import { businessEnvironment } from '../payment-shared/environment'
import { authoritativeOrder, internalAccess } from './order-authority'
import { safeRoutingPayload } from './crm'
import { fulfillmentEligibility, holdDisabledTarget } from './order-events'
import { conflict, newId, type CustomizationRuntime, type Row } from './store'

async function holdExpired(rt:Pick<CustomizationRuntime,'reader'>,env:string,target:OrderTarget,id?:string) {
  // Timed-out leases may have reached the consumer. Only an audited
  // operator replay after checking the remote receipt can release them.
  await rt.reader.query(`UPDATE d4u_order_delivery SET state='held',lease=NULL,
    last_error='DELIVERY_OUTCOME_UNKNOWN',updated_at=now()
    WHERE business_env=$1 AND target=$2 AND state='sending' AND next_at<=now()
      AND ($3::text IS NULL OR id=$3)`,[env,target,id??null])
}

export async function dispatchOrderEvents(rt:Pick<DeliveryRuntime,'reader'|'transaction'>,logger:{warn(message:string):void},transport:OrderTransport={}) {
  const env=businessEnvironment()
  const results=await Promise.allSettled(orderTargets.map(async target=>{
    const sender=orderSender(target,transport)
    await holdExpired(rt,env,target)
    if (!sender) {
      await holdDisabledTarget(rt.reader,env,target)
      logger.warn(`Order event ${target} disabled or invalid for ${env}`)
      return
    }
    if (graphileOrders()) {
      await rt.transaction(async tx=>{
        const {rows}=await tx.query(`SELECT id FROM d4u_order_delivery d
          WHERE business_env=$1 AND target=$2 AND state='pending' AND next_at<=now() AND id ~ $3
            AND NOT EXISTS (SELECT FROM graphile_worker.jobs j WHERE j.key='order_center:'||d.id
              AND (j.locked_at IS NOT NULL OR j.attempts<j.max_attempts))
          ORDER BY created_at,id LIMIT 20 FOR UPDATE SKIP LOCKED`,[env,target,deliveryId.source])
        for (const row of rows) await queueOrder(tx,row.id)
      })
      return
    }
    const {failed,total}=await deliver(rt,env,target,sender)
    if (failed) logger.warn(`Order event ${target} ${env}: ${failed} of ${total} not delivered`)
  }))
  for (const result of results) if (result.status==='rejected') throw result.reason
}

export async function consumeOrderDelivery(rt:Pick<CustomizationRuntime,'reader'>,id:string) {
  if (!graphileOrders() || !deliveryId.test(id)) return
  const env=businessEnvironment()
  const {rows:[row]}=await rt.reader.query(`SELECT target,state FROM d4u_order_delivery
    WHERE id=$1 AND business_env=$2 AND state IN ('pending','sending') AND next_at<=now()`,[id,env])
  if (!row) return
  if (row.state==='sending') return holdExpired(rt,env,row.target,id)
  const sender=orderSender(row.target)
  if (!sender) {
    await rt.reader.query(`UPDATE d4u_order_delivery SET state='held',last_error='TARGET_UNCONFIGURED',updated_at=now()
      WHERE id=$1 AND business_env=$2 AND state='pending'`,[id,env])
    return
  }
  await deliver(rt,env,row.target,sender,id)
}

async function deliver(rt:Pick<CustomizationRuntime,'reader'>,env:string,target:OrderTarget,
  sender:NonNullable<ReturnType<typeof orderSender>>,id?:string) {
  const lease=newId('lease')
  const {rows}=await rt.reader.query(`WITH batch AS (
    SELECT id FROM d4u_order_delivery WHERE business_env=$1 AND target=$2 AND state='pending'
      AND next_at<=now() AND ($4::text IS NULL OR id=$4) ORDER BY created_at,id LIMIT 20 FOR UPDATE SKIP LOCKED
  ) UPDATE d4u_order_delivery d SET state='sending',lease=$3,attempts=d.attempts+1,
      next_at=now()+interval '2 minutes',updated_at=now() FROM batch b,d4u_order_event e
    WHERE d.id=b.id AND e.event_id=d.event_id RETURNING d.*,e.payload,e.order_id,e.occurred_at,e.event_type`,[env,target,lease,id??null])
  const attempts=await Promise.allSettled(rows.map(async d=>{
    let state='sent',reason:string|null=null
    try {
      const event=assertOrderCenterEvent(await safeRoutingPayload(rt.reader,d.payload,d.event_id,d.target))
      if (event.environment!==env || event.event_id!==d.event_id || event.order_id!==d.order_id ||
          event.event_type!==d.event_type || event.occurred_at!==d.occurred_at.toISOString()) {
        state='dead_letter'; reason='INVALID_EVENT_BINDING'
      } else if (d.destination_hash!==sender.hash || Date.parse(event.occurred_at)<sender.start) {
        state='held'; reason='TARGET_CHANGED'
      } else if (d.attempts>8) {
        state='dead_letter'; reason='DELIVERY_UNCONFIRMED'
      } else {
        if (event.event_type==='order.fulfillment_ready') {
          const eligibility=await rt.reader.snapshot(async db=>
            fulfillmentEligibility(db,await authoritativeOrder(db,event.order_id,internalAccess)))
          if (eligibility==='closed') {
            state='suppressed'; reason='FULFILLMENT_CLOSED'
          } else if (eligibility==='waiting') {
            state='held'; reason='WAITING_FOR_FULFILLMENT'
          }
        }
        if (!reason) await sender.send(event)
      }
    } catch (error) {
      const bad=error instanceof ContractValidationError || error instanceof URIError
      if (error instanceof PublishUnknown) {
        state='held'; reason='DELIVERY_OUTCOME_UNKNOWN'
      } else {
        state=bad || d.attempts>=8?'dead_letter':'pending'
        reason=bad?'INVALID_EVENT_PAYLOAD':'DELIVERY_UNCONFIRMED'
      }
    }
    await rt.reader.query(`UPDATE d4u_order_delivery SET state=$3,last_error=$4,lease=NULL,
      attempts=attempts-CASE WHEN $4='WAITING_FOR_FULFILLMENT' THEN 1 ELSE 0 END,
      sent_at=CASE WHEN $3='sent' THEN now() END,next_at=now()+interval '1 second'*$5::integer,updated_at=now()
      WHERE id=$1 AND state='sending' AND lease=$2`,[d.id,lease,state,reason,Math.min(3600,10*2**(d.attempts-1))])
    return state
  }))
  const failed=attempts.filter(r=>r.status==='rejected' || r.value!=='sent').length
  // Do not acknowledge an infrastructure failure. The lease still fences a
  // retry after an ambiguous commit, and the sweep holds expired sends.
  if (id && attempts.some(r=>r.status==='rejected')) throw new Error('Order delivery write failed')
  return {failed,total:rows.length}
}

// The HTTP boundary supplies the authorized staff ID. A single event, target,
// environment and <=24h occurrence window are mandatory, including for held rows.
export async function replayOrderEvent(rt:CustomizationRuntime,actor:string,input:Row) {
  const {environment,event_id,target,from,to,reason}=input??{}
  const start=Date.parse(from),end=Date.parse(to)
  if (!actor?.trim() || environment!==businessEnvironment() || !orderTargets.includes(target) ||
      typeof event_id!=='string' || !event_id.trim() || typeof reason!=='string' || !reason.trim() || reason.length>500 ||
      typeof from!=='string' || typeof to!=='string' || !Number.isFinite(end-start) || end<=start || end-start>86400000)
    throw new ContractValidationError('INVALID_ORDER_ACTION','Specify an event, target, environment, window and reason')
  const sender=orderSender(target)
  if (!sender) conflict('Target not configured')
  return rt.transaction(async tx=>{
    const {rows:[d]}=await tx.query(`SELECT d.* FROM d4u_order_delivery d JOIN d4u_order_event e USING(event_id,business_env)
      WHERE d.business_env=$1 AND d.event_id=$2 AND d.target=$3 AND d.state IN ('held','dead_letter')
        AND d.last_error IS DISTINCT FROM 'UNKNOWN_OCCURRENCE'
        AND e.occurred_at>=$4 AND e.occurred_at<$5 AND e.occurred_at>=$6 FOR UPDATE OF d`,
      [environment,event_id,target,new Date(start),new Date(end),new Date(sender.start)])
    if (!d) conflict('No matching held or failed event')
    const id=newId('replay')
    await tx.query(`INSERT INTO d4u_order_replay(id,delivery_id,actor_id,business_env,window_start,window_end,
      reason,previous_state,previous_error,previous_attempts,previous_destination,destination_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id,d.id,actor,environment,new Date(start),new Date(end),reason,d.state,d.last_error,d.attempts,d.destination_hash,sender.hash])
    await tx.query(`UPDATE d4u_order_delivery SET state='pending',attempts=0,next_at=now(),updated_at=now(),
      destination_hash=$2,last_error=NULL WHERE id=$1`,[d.id,sender.hash])
    await queueOrder(tx,d.id)
    return {replay_id:id,event_id,target}
  })
}
