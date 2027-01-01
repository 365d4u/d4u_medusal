import type { PaymentIntent } from '../../adapters/custom-payment-gateway'
import { blocked, eligibleLegacyIntent, needsProbe, retireAttempts, retireCustom, type Cutover, type LegacyBatch } from './legacy-retirement'
import type { Pool } from 'pg'
import type { TrackingClient } from '../tracking/service'
import { accountDatabase } from '../customer-account/database'
import { cartKey, invoiceKey, legacyClaimKey } from '../payment-shared/target'
import type { Connection, Row } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import { oceanDeclinedSql } from '../payment-shared/ocean-finality'
import { freezePaymentContact } from '../payment-shared/payment-contact'

// Declined or query-closed Ocean receipts and explicitly retryable PayPal
// failure receipts never hold funds and must not lock cutover or posting.
// Use IS NOT TRUE so empty/malformed JSON payloads (NULL comparisons) fail closed.
export function blockingLegacyReceiptSql(sessionCol:string,r='r') {
  return `((${r}.key='ocean-receipt:'||${sessionCol} AND (${oceanDeclinedSql(`${r}.payload`,sessionCol)}
      OR (${r}.payload->>'query_closed'='true' AND ${r}.payload->>'payment_status' IS DISTINCT FROM '1'
        AND coalesce(${r}.payload->>'payment_details','') NOT LIKE '80000%')) IS NOT TRUE)
    OR (${r}.key='paypal-receipt:'||${sessionCol} AND (${r}.payload->>'status'='failed'
      AND ${r}.payload->>'safe_to_retry'='true') IS NOT TRUE)
    OR ${r}.key IN ('paypal-capture-started:'||${sessionCol},'klarna-approval:'||${sessionCol},'afterpay-approval:'||${sessionCol}))`
}
import { formatCentsToMajorString, type OrderNotificationConsentRecord } from '../../shared/contracts'
import { legacyPaymentStatus } from '../../lib/woo-payment-status'
import { absent, isCustom, provider, type Intent, type Quote } from './types'

export function transaction<T>(pool:Pool,work:(db:Connection)=>Promise<T>) {
  return accountDatabase(pool).run(session=>session.transaction(work))
}

export async function intent(db:Connection,id:string,lock=false) {
  return (await db.query<Intent>('SELECT * FROM d4u_payment_intent WHERE business_env=$1 AND id=$2'+(lock?' FOR UPDATE':''),
    [businessEnvironment(),id])).rows[0]??absent()
}

export async function current(db:Connection,q:Quote,key?:string) {
  return (await db.query<Intent>(`SELECT * FROM d4u_payment_intent WHERE business_env=$1
    AND ((target_type=$2 AND target_id=$3 AND (idempotency_key=$4 OR
      (target_type<>'custom_order' AND status='settled'))) OR
      (resource_keys && $5::text[] AND status NOT IN ('failed','expired','cancelled','settled')))
    ORDER BY (idempotency_key=$4 AND target_type=$2 AND target_id=$3) DESC NULLS LAST,
      (status IN ('settled','captured_pending_fulfillment','manual_review_required','awaiting_clearing')) DESC,
      created_at DESC LIMIT 1`,[businessEnvironment(),q.type,q.id,key??null,q.resources])).rows[0]
}

// The selected card items and direct tranches share the same resource namespace.
// Settled direct tranches have already reduced the outstanding balance.
export async function guardLegacy(db:Connection,q:Pick<Quote,'type'|'id'|'plan'>,
  cutover?:Cutover):Promise<LegacyBatch|undefined> {
  // A v1 action published during this request (or still being delivered
  // in the preceding second) is not a leftover. Compare elapsed time on
  // the database clock so a slow resolve cannot reopen a creation race.
  const minimumAge=cutover ? 1000+performance.now()-cutover.started : 0
  if (isCustom(q.type)) {
    const card=q.type==='payment_card'?q.id:null
    const {rows}=await db.query<PaymentIntent>(`SELECT i.*,i.xmin::text AS intent_version,
      i.updated_at<now()-interval '2 minutes' AS stale,
      i.updated_at>statement_timestamp()-$4*interval '1 millisecond' AS publishing,
      (EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence WHERE session_id=i.intent_no)
       OR EXISTS (SELECT 1 FROM d4u_custom_payment_card c WHERE c.id=i.payment_card_id
         AND (c.status='paid' OR c.paid_at IS NOT NULL OR c.receipt_json IS NOT NULL OR c.provider_payment_id IS NOT NULL))
       OR EXISTS (SELECT 1 FROM d4u_custom_payment_tranche t WHERE t.payment_card_id=i.payment_card_id)
       OR EXISTS (SELECT 1 FROM d4u_custom_refund r WHERE r.payment_intent_id=i.id)) AS protected
      FROM d4u_custom_payment_intent i
      WHERE i.deleted_at IS NULL AND (payment_card_id=$1 OR custom_order_id=ANY($2::text[]) OR
        selected_order_ids_json ?| $2::text[]) AND
        (status IN ('created','pending_gateway','pending','awaiting_customer','captured_pending_allocation','unallocated_needs_refund') OR
         (status='failed' AND COALESCE(failure_code,'') NOT IN ('SESSION_LOCAL_FAILED','PAYMENT_FAILED')) OR
         (status='settled' AND (payment_card_id=$1 OR EXISTS (
           SELECT 1 FROM unnest($2::text[]) AS t(id) WHERE i.selected_order_ids_json ? t.id
             AND COALESCE((i.order_versions_json->>t.id)::bigint>=($3::jsonb->>t.id)::bigint,true)))) OR (status<>'settled' AND
         (provider_payment_id IS NOT NULL OR capture_lease_until IS NOT NULL OR captured_at IS NOT NULL
          OR verified_capture_json IS NOT NULL OR settlement_receipt_json IS NOT NULL OR
          gateway_session_json#>>'{recovery,authorized}'='true' OR
          gateway_session_json#>>'{recovery,manual_review}'='true' OR
          (status='expired' AND provider_session_id IS NOT NULL AND gateway_session_json#>>'{recovery,retired}' IS DISTINCT FROM 'true'))))
        AND NOT (
          i.payment_card_id IS NOT NULL AND i.payment_card_id IS DISTINCT FROM $1
          AND i.status IN ('expired','failed','cancelled')
          AND i.provider_payment_id IS NULL AND i.capture_lease_until IS NULL AND i.captured_at IS NULL
          AND i.verified_capture_json IS NULL AND i.settlement_receipt_json IS NULL
          AND i.gateway_session_json#>>'{recovery,authorized}' IS DISTINCT FROM 'true'
          AND i.gateway_session_json#>>'{recovery,manual_review}' IS DISTINCT FROM 'true'
          AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.session_id=i.intent_no)
          AND NOT EXISTS (SELECT 1 FROM d4u_custom_refund r WHERE r.payment_intent_id=i.id)
          AND EXISTS (SELECT 1 FROM d4u_custom_payment_card paid_card WHERE paid_card.id=i.payment_card_id AND paid_card.status='paid')
        )
      ORDER BY i.id FOR UPDATE OF i`,[card,q.plan.selected,q.plan.versions,minimumAge])
    if (rows.some(i=>!eligibleLegacyIntent(i))) blocked()
    const evidence=await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence e WHERE business_env=$3 AND target_type='custom_order'
        AND ((target_ref=$1 AND allocation_status<>'resolved') OR
          (target_ref=ANY($2::text[]) AND (allocation_status='manual_resolution_required' OR
            (allocation_status='allocated' AND NOT EXISTS (
              SELECT 1 FROM d4u_custom_payment_intent p WHERE p.intent_no=e.session_id AND p.deleted_at IS NULL
                AND p.status='settled' AND p.provider_payment_id=e.psp_transaction_id AND p.custom_order_id=e.target_ref
                AND (p.order_versions_json->>e.target_ref)::bigint<($4::jsonb->>e.target_ref)::bigint))))) LIMIT 1`,
      [card,q.plan.selected,businessEnvironment(),q.plan.versions])
    if (evidence.rows.length) blocked()
    const batch={custom:rows,native:[]}
    if (needsProbe(batch,cutover)) return batch
    if (rows.length) await retireCustom(db,batch)
    return
  }
  const cart=q.type==='cart'
  if (!cart && (q.id.startsWith('inv_') || q.plan?.storage === 'd4u_invoice')) {
    const {rows}=await db.query(`
      SELECT 1 FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL AND (payload->>'until')::timestamptz>now()
      UNION ALL SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$2 AND target_type='invoice'
        AND target_ref=$3 AND allocation_status<>'resolved'
      LIMIT 1`,[legacyClaimKey(invoiceKey(q.id)),businessEnvironment(),q.id])
    if (rows.length) blocked()
    if (q.plan?.legacyWoo) {
      const { rows: [invRow] } = await db.query<{ display_id: string }>(
        `SELECT display_id::text AS display_id FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL`,
        [q.id],
      )
      if (!invRow) blocked()
      const { rows: [legacy] } = await db.query<{ payload: Row }>(
        `SELECT payload FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
        ['order:' + invRow.display_id],
      )
      if (!legacy || legacyPaymentStatus(legacy.payload) !== 'unpaid') blocked()
    }
    return
  }
  const sessions:Row[]=cutover?.retireSessions?(await db.query(`SELECT s.id,s.provider_id,s.data,s.status,s.amount,s.currency_code,
      s.payment_collection_id,NOT $2 AS invoice,s.xmin::text AS session_version,s.updated_at<now()-interval '2 minutes' AS stale,
      a.id AS attempt_id,a.state,a.xmin::text AS attempt_version,
      greatest(s.updated_at,a.updated_at)>statement_timestamp()-$3*interval '1 millisecond' AS publishing,
      s.status='pending' AND NOT coalesce(a.state IN ('cancelled','expired','declined'),false) AS probe
    FROM ${cart?'cart':'order'}_payment_collection c
    JOIN payment_session s ON s.payment_collection_id=c.payment_collection_id AND s.deleted_at IS NULL
    LEFT JOIN d4u_storefront_checkout_attempt a ON $2 AND a.payment_session_id=s.id AND a.deleted_at IS NULL
      AND a.cart_id=$1 AND a.payment_collection_id=c.payment_collection_id AND a.provider_id=s.provider_id
    WHERE c.${cart?'cart':'order'}_id=$1 AND c.deleted_at IS NULL AND ($2 OR s.status='pending') ORDER BY s.id`,
    [q.id,cart,minimumAge])).rows:[]
  if (sessions.some(s=>s.probe && s.publishing)) blocked()
  const {rows}=await db.query(`WITH linked AS (
      SELECT payment_collection_id AS id FROM cart_payment_collection WHERE $1 AND cart_id=$2 AND deleted_at IS NULL
      UNION SELECT payment_collection_id FROM order_payment_collection WHERE NOT $1 AND order_id=$2 AND deleted_at IS NULL
    )
    SELECT 1 FROM d4u_storefront_checkout_attempt a WHERE $1 AND a.cart_id=$2 AND a.deleted_at IS NULL
      AND (a.state IN ('initiating','captured_order_pending','completed','verifying')
        OR (a.state='awaiting_provider' AND (NOT (a.id=ANY($7::text[])) OR a.order_id IS NOT NULL
          OR a.recovery_status<>'pending' OR (a.recovery_lease_until IS NOT NULL AND a.recovery_lease_until>now())))
        OR a.gateway_binding->>'clearing'='true' OR a.recovery_status='manual_resolution_required'
        OR EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.deleted_at IS NULL AND
          r.key IN ('klarna-approval:'||a.payment_session_id,'afterpay-approval:'||a.payment_session_id)))
    UNION ALL SELECT 1 FROM d4u_content_record WHERE key=$5 AND deleted_at IS NULL AND (payload->>'until')::timestamptz>now()
    UNION ALL SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$3 AND target_type=$4
      AND (target_ref=$2 OR target_ref IN (SELECT id FROM linked)) AND allocation_status<>'resolved'
    UNION ALL SELECT 1 FROM linked l JOIN payment_collection c ON c.id=l.id
      LEFT JOIN payment_session s ON s.payment_collection_id=c.id AND s.deleted_at IS NULL
      LEFT JOIN d4u_storefront_checkout_attempt a ON a.payment_session_id=s.id AND a.deleted_at IS NULL
        AND a.cart_id=$2 AND a.payment_collection_id=c.id AND a.provider_id=s.provider_id
      WHERE c.captured_amount>0 OR c.authorized_amount>0 OR c.refunded_amount>0
        OR EXISTS (SELECT 1 FROM payment p WHERE p.payment_collection_id=c.id AND p.deleted_at IS NULL)
        OR (s.id IS NOT NULL AND (
          ($1 AND NOT (s.id=ANY($6::text[]))) OR s.authorized_at IS NOT NULL
          OR s.data ?| ARRAY['authorization_id','capture_id','ocean_payment_id','unified_posting','posting',
            'receipt','authorized_at','captured_at','provider_payment_id','pending_authorization']
          OR s.data->>'authorized'='true' OR s.data->>'captured'='true'
          OR s.data->>'installment_approved'='true' OR s.data->>'klarna_80000'='true'
          OR s.data->>'payment_details' LIKE '80000%' OR s.data->>'status' IN ('authorized','captured','pending_authorization')
          OR (s.data#>>'{binding,attempt_ref}' IS NOT NULL AND s.data#>>'{binding,attempt_ref}' IS DISTINCT FROM a.attempt_ref)
          OR NOT (s.status IN ('canceled','error') OR (s.status='pending' AND s.id=ANY($6::text[])))
          OR EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.session_id=s.id AND e.business_env=$3)
          OR EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.deleted_at IS NULL AND ${blockingLegacyReceiptSql('s.id','r')})))
    LIMIT 1`,[cart,q.id,businessEnvironment(),cart?'storefront_checkout':'invoice',legacyClaimKey(cart?cartKey(q.id):invoiceKey(q.id)),sessions.map(s=>s.id),
      sessions.filter(s=>s.probe && s.attempt_id).map(s=>s.attempt_id)])
  if (rows.length) blocked()
  const batch={native:sessions,custom:[]}
  if (needsProbe(batch,cutover)) return batch
  if (sessions.length) {
    if (!cutover?.retireSessions) return blocked()
    await retireAttempts(db,sessions)
    await cutover.retireSessions(sessions)
    // A module deletion uses its own connection. Re-read the entire fence
    // under the same target lock before publishing any PSP action.
    await guardLegacy(db,q)
  }
}

export async function freeze(db:Connection,q:Quote,i:Intent,payerClient?:TrackingClient,consent?:OrderNotificationConsentRecord) {
  const contact=q.contact!
  await freezePaymentContact(db,{
    session_id:i.intent_no,collection_id:q.type==='payment_card'?'card/'+q.id:q.plan.collection??'intent/'+i.id,
    ...(q.type==='invoice'?{target_type:q.type,payerClient}:q.type==='cart'?{target_type:q.type}:
      {target_type:'payment_card',same_address:contact.same_address}),
    target_id:q.id,provider_id:q.type==='payment_card'?provider(i.channel):i.provider_id,
    payment_version:q.type==='payment_card'?'v1/'+i.id:String(q.plan.paymentVersion??q.revision),
    customer_id:q.customer,owner_email:q.owner,...contact,
    ...(consent && {order_notification_consent:consent}),
    amount:formatCentsToMajorString(q.cents),currency_code:q.currency,
  })
}

export async function retire(db:Connection,i:Intent,status:'cancelled'|'expired'|'failed',reason?:string) {
  if (i.status==='awaiting_clearing' && (status!=='failed' || !reason)) return intent(db,i.id)
  const {rows}=await db.query<Intent>(`UPDATE d4u_payment_intent SET status=$3, failure_code=$4,action_ciphertext=NULL,
    capture_seq=capture_seq+CASE WHEN $3='failed' THEN 1 ELSE 0 END,
    capture_lease_token=NULL,capture_lease_until=NULL,next_recovery_at=NULL,version=version+1,updated_at=now()
    WHERE id=$1 AND version=$2 AND (
      status IN ('created','awaiting_customer','capturing')
      OR (status='awaiting_clearing' AND $3::text='failed' AND $4::text IS NOT NULL)
    )
    RETURNING *`,[i.id,i.version,status,reason??null])
  if (rows.length && i.target_type==='cart') await db.query(`UPDATE d4u_catalog_sale_hold SET status=$2,updated_at=now()
    WHERE attempt_id=$1 AND status='held' AND deleted_at IS NULL`,[i.id,status==='expired'?'expired':'released'])
  return rows[0]??intent(db,i.id)
}
