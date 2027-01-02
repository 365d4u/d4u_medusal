import { submittedCardContact } from '../modules/customization/card-contact'
import type { Connection, Row } from '../modules/customization/store'
import { websiteTransaction } from '../worker/enqueue'
import { graphilePaid } from './paid-notifications-queue'
import { customizedMail } from './email-management'
import { Quarantine, scanNotifications } from './notification-scan'
import { chinaTime, notificationTargets, paidEmail, saveInternalNotification } from './payment-notification-outbox'

const methods = new Map([
  ['paypal_ppcp','ppcp-gateway'], ['paypal_pay_in_4','ppcp-gateway'],
  ['ocean_card','oceancreditcardonepage'], ['ocean_applepay','oceanapplepay'],
  ['klarna','oceanpayment_klarana'], ['afterpay','oceanpayment_afterpay'],
])

// A card may pay several orders. The gateway proof covers the whole payment,
// while the receipt binds exactly one allocation to this order and tranche.
export async function selfServeEvent(db: Connection, id: string) {
  const { rows } = await db.query(`SELECT t.id,t.custom_order_id,t.payment_card_id,t.provider,t.provider_payment_id,
    t.amount_cents,t.paid_at,coalesce(n.id,c.id) AS order_id,coalesce(n.display_id::text,nullif(to_jsonb(c)->>'display_id','')) AS order_no,
    coalesce(n.created_at,c.created_at) AS created_at,
    i.customer_email,coalesce(nullif(trim(c.spec_json->>'product_title'),''),c.title) AS title,
    t.metadata_json->'receipt'->'progress'->'is_fully_paid' AS fully_paid,
    coalesce(t.metadata_json->'storefront_payment_sequence',to_jsonb(
      (SELECT count(*)::int FROM d4u_custom_payment_tranche prev WHERE prev.custom_order_id=t.custom_order_id
        AND (prev.created_at,prev.id)<=(t.created_at,t.id)))) AS sequence
    FROM d4u_custom_payment_tranche t
    JOIN d4u_custom_order c ON c.id=t.custom_order_id AND c.deleted_at IS NULL
      AND c.source='storefront_self_serve' AND c.promoted_at IS NOT NULL AND c.status NOT IN ('draft','cancelled','canceled')
    LEFT JOIN "order" n ON n.id=c.medusa_order_id AND n.deleted_at IS NULL AND n.customer_id=c.customer_id
      AND n.metadata->>'custom_order_id'=c.id AND n.metadata->>'is_invoice' IS DISTINCT FROM 'true'
      AND NOT n.is_draft_order AND n.status::text NOT IN ('draft','canceled','cancelled')
    JOIN d4u_custom_payment_intent i ON i.id=t.metadata_json->>'payment_intent_id'
      AND i.deleted_at IS NULL AND i.status='settled' AND i.captured_at IS NOT NULL
      AND i.customer_id=c.customer_id AND i.provider_payment_id=t.provider_payment_id
      AND i.currency_code=t.currency_code AND c.currency_code=i.currency_code
      AND t.provider=CASE WHEN i.payment_provider='ocean_card' AND i.payment_method IN ('klarna','afterpay')
        THEN i.payment_method ELSE i.payment_provider END
    JOIN d4u_payment_gateway_evidence e ON e.target_type='custom_order' AND e.business_env=$2
      AND e.target_ref=coalesce(i.payment_card_id,i.custom_order_id) AND e.session_id=i.intent_no
      AND e.psp_transaction_id=i.provider_payment_id AND e.amount_minor=i.amount_cents
      AND e.currency_code=i.currency_code AND e.allocation_status='allocated'
      AND e.gateway_family=CASE WHEN t.provider LIKE 'paypal%' THEN 'paypal' ELSE 'ocean' END
    WHERE t.id=$1 AND t.deleted_at IS NULL AND t.status='captured' AND lower(t.currency_code)='usd'
      AND t.amount_cents>0 AND t.amount_cents<=i.amount_cents AND t.provider_payment_id<>''
      AND ((c.medusa_order_id IS NOT NULL AND n.id IS NOT NULL)
        OR (c.medusa_order_id IS NULL AND nullif(to_jsonb(c)->>'display_id','') IS NOT NULL))
      AND ((i.target_type='payment_card' AND i.payment_card_id=t.payment_card_id)
        OR (i.target_type='custom_order' AND t.payment_card_id IS NULL AND i.custom_order_id=c.id
          AND i.amount_cents=t.amount_cents AND i.settlement_receipt_json->>'tranche_id'=t.id))
      AND NOT EXISTS (SELECT 1 FROM d4u_custom_refund r WHERE r.tranche_id=t.id AND r.deleted_at IS NULL
        AND r.status='succeeded') LIMIT 2`, [id,notificationTargets().environment])
  if (rows.length !== 1) throw new Quarantine('SELF_SERVE_CAPTURE_NOT_VERIFIED')
  const row=rows[0]
  const contact=row.payment_card_id ? await submittedCardContact(db,row.custom_order_id,id,null) : null
  if (contact?.source==='conflict') throw new Quarantine('SELF_SERVE_CARD_CONFLICT')
  const frozen=contact?.source==='payment_card_frozen' ? contact : null
  return { orderId:row.order_id, event:buildSelfServeEvent(row,frozen) }
}

export function buildSelfServeEvent(row:Row, contact:Row|null) {
  const method=methods.get(row.provider)
  if (!method || !Number.isSafeInteger(row.sequence) || row.sequence<1 || !row.title?.trim() ||
      typeof row.fully_paid!=='boolean' || !/^[1-9]\d{0,19}$/.test(row.order_no) ||
      !row.provider_payment_id || !(row.amount_cents>0)) throw new Quarantine('INVALID_SELF_SERVE_CAPTURE')
  const address=(a:Row={})=>({
    firstName:a.first_name||'',lastName:a.last_name||'',address1:a.address_1||'',address2:a.address_2||'',
    company:a.company||'',city:a.city||'',country:(a.country_code||'').toUpperCase(),
    state:a.province||'',postCode:a.postal_code||'',phone:a.phone||'',
  })
  const txn=row.provider_payment_id, paypal=method==='ppcp-gateway', amount=row.amount_cents/100
  const stage=row.sequence===1 ? 'deposit' : row.fully_paid ? 'balance' : 'installment'
  return {
    order_kind:'custom_tranche', source_type:'storefront_self_serve', order_no:row.order_no, method,
    payment_tranche_id:row.id, payment_sequence:row.sequence, payment_stage:stage,
    amount, transaction_id:txn, paypal_transaction_id:paypal?txn:'', ocean_transaction_id:paypal?'':txn,
    pay_time:chinaTime(row.paid_at), order_date:chinaTime(row.created_at),
    email:contact?.email || row.customer_email, billing:address(contact?.billing_address),
    shipping:address(contact?.shipping_address),
    website_order:{checkout:'storefront_self_serve',products:[row.title]},
    crm_payment_evidence:{
      schema:'medusa-self-serve-payment-v1', websiteOrigin:new URL(process.env.STOREFRONT_URL!).origin,
      row:{order_id:row.order_no,type:'custom_tranche',status:'captured',currency:'USD',tranche_id:row.id,
        total_amount:amount.toFixed(2),transaction_id:txn,payment_method:method,date_paid_gmt:new Date(row.paid_at).toISOString()},
    },
  }
}

export async function enqueueSelfServe(db:Connection,{orderId,event}:Awaited<ReturnType<typeof selfServeEvent>>) {
  const targets=notificationTargets()
  const notice={order_no:event.order_no, self_serve_tranche_id:event.payment_tranche_id, payload:event}
  const queued=graphilePaid()
  const relay=(client:Connection)=>saveInternalNotification(client,targets,orderId,{...notice,channel:'queue'})
  if (!queued) await relay(db)
  const label=`INV-${event.order_no} · ${event.payment_stage} #${event.payment_sequence}`
  const email=await customizedMail('paid_notification',{
    ORDER_ID:event.order_no, EMAIL:event.email, AMOUNT:'USD '+event.amount.toFixed(2),
  },paidEmail(event,'USD',process.env.STOREFRONT_URL!,null))
  const mail=(client:Connection)=>saveInternalNotification(client,targets,orderId,{...notice,channel:'email',
    email_body:{...email,subject:email.subject+' · '+label}})
  if (!queued) return mail(db)
  await websiteTransaction(db,async tx=>{ await relay(tx); await mail(tx) })
}

export async function verifySelfServe(db:Connection,p:Row) {
  if (!['queue','email'].includes(p.channel)) return 'INVALID_SELF_SERVE_CHANNEL'
  const {orderId,event}=await selfServeEvent(db,p.self_serve_tranche_id)
  if (orderId!==p.order_id || event.order_no!==p.order_no ||
      (['transaction_id','order_no','amount','payment_tranche_id','payment_sequence','payment_stage','method','email'] as const)
        .some(k=>event[k]!==p.payload?.[k])) return 'SELF_SERVE_CAPTURE_CHANGED'
  if (p.channel==='queue') p.payload=event
  return null
}

export async function reconcileSelfServe(db:Connection,cutoff:string,logger:{warn(message:string):void}) {
  // The marker is part of the original ledger transaction. Never sweep old
  // orders when enabling this job, even when the ordinary cutoff predates them.
  return scanNotifications(db,'self-serve-paid',`SELECT t.id,t.created_at,t.updated_at::text AS revision
    FROM d4u_custom_payment_tranche t JOIN d4u_custom_order c ON c.id=t.custom_order_id
    WHERE t.metadata_json ? 'storefront_payment_sequence' AND t.status='captured' AND t.deleted_at IS NULL
      AND t.paid_at >= $5::timestamptz AND c.source='storefront_self_serve' AND c.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM (VALUES ('email'),('queue')) AS ch(name)
        WHERE NOT EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.deleted_at IS NULL
        AND r.key='paid-notification:'||$1||':'||coalesce(c.medusa_order_id,c.id)||':'||ch.name||':'||t.id))`,
    [cutoff],async row=>enqueueSelfServe(db,await selfServeEvent(db,row.id)),logger)
}
