import type { Pool } from 'pg'
import { accountDatabase } from '../customer-account/database'
import type { Connection } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import { freezePaymentContact } from '../payment-shared/payment-contact'
import { formatCentsToMajorString } from '../../shared/contracts'
import { absent, isCustom, provider, PaymentError, type Intent, type Quote } from './types'

export function transaction<T>(pool:Pool,work:(db:Connection)=>Promise<T>) {
  return accountDatabase(pool).run(session=>session.transaction(work))
}

export async function lockTarget(db:Connection,keys:string[]) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1||resource,0))
    FROM unnest($2::text[]) AS resource ORDER BY resource`,['d4u:pay-target:'+businessEnvironment()+':',keys])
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
export async function guardLegacy(db:Connection,q:Pick<Quote,'type'|'id'|'plan'>) {
  const conflict=isCustom(q.type)?await db.query(`SELECT 1 FROM d4u_custom_payment_intent i
    WHERE i.deleted_at IS NULL AND (payment_card_id=$1 OR custom_order_id=ANY($2::text[]) OR
      selected_order_ids_json ?| $2::text[]) AND
      (status IN ('captured_pending_allocation','unallocated_needs_refund') OR
       (status='settled' AND payment_card_id=$1) OR (status<>'settled' AND
       (provider_payment_id IS NOT NULL OR capture_lease_until IS NOT NULL OR
        gateway_session_json#>>'{recovery,authorized}'='true' OR
        (status='pending_gateway' AND provider_session_id IS NOT NULL)))) LIMIT 1`,
    [q.type==='payment_card'?q.id:null,q.plan.selected]):await db.query(`
    WITH linked AS (
      SELECT payment_collection_id AS id FROM cart_payment_collection WHERE $1='cart' AND cart_id=$2 AND deleted_at IS NULL
      UNION SELECT payment_collection_id FROM order_payment_collection WHERE $1='invoice' AND order_id=$2 AND deleted_at IS NULL
    )
    SELECT 1 FROM d4u_storefront_checkout_attempt a WHERE $1='cart' AND a.cart_id=$2 AND a.deleted_at IS NULL
      AND (a.state IN ('captured_order_pending','completed','verifying') OR a.gateway_binding->>'clearing'='true')
    UNION ALL SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$3 AND target_type=$4
      AND (target_ref=$2 OR target_ref IN (SELECT id FROM linked)) AND allocation_status<>'resolved'
    UNION ALL SELECT 1 FROM linked l JOIN payment_collection c ON c.id=l.id
      LEFT JOIN payment_session s ON s.payment_collection_id=c.id
      LEFT JOIN d4u_content_record r ON r.key IN ('ocean-receipt:'||s.id,'paypal-receipt:'||s.id) AND r.deleted_at IS NULL
      WHERE c.captured_amount>0 OR c.authorized_amount>0 OR s.status IN ('authorized','captured','pending_authorization')
        OR r.payload->>'status' IN ('pending','completed') OR r.payload->>'payment_status'='1'
        OR (coalesce(r.payload->>'payment_status','-1')<>'0' AND s.status NOT IN ('canceled','error') AND
          EXISTS (SELECT 1 FROM d4u_content_record k WHERE k.deleted_at IS NULL AND
            k.key IN ('klarna-approval:'||s.id,'afterpay-approval:'||s.id) AND k.payload->>'environment'=$3))
    LIMIT 1`,[q.type,q.id,businessEnvironment(),q.type==='cart'?'storefront_checkout':'invoice'])
  if (conflict.rows.length) throw new PaymentError('LEGACY_PAYMENT_IN_PROGRESS')
}

export async function freeze(db:Connection,q:Quote,i:Intent) {
  const contact=q.contact!
  await freezePaymentContact(db,{
    session_id:i.intent_no,collection_id:q.type==='payment_card'?'card/'+q.id:q.plan.collection??'intent/'+i.id,
    ...((q.type==='cart'||q.type==='invoice')?{target_type:q.type}:
      {target_type:'payment_card',same_address:contact.same_address}),
    target_id:q.id,provider_id:q.type==='payment_card'?provider(i.channel):i.provider_id,
    payment_version:q.type==='payment_card'?'v1/'+i.id:String(q.plan.paymentVersion??q.revision),
    customer_id:q.customer,owner_email:q.owner,...contact,
    amount:formatCentsToMajorString(q.cents),currency_code:q.currency,
  })
}

export async function retire(db:Connection,i:Intent,status:'cancelled'|'expired'|'failed',reason?:string) {
  const {rows}=await db.query<Intent>(`UPDATE d4u_payment_intent SET status=$3, failure_code=$4,action_ciphertext=NULL,
    capture_seq=capture_seq+CASE WHEN $3='failed' THEN 1 ELSE 0 END,
    capture_lease_token=NULL,capture_lease_until=NULL,next_recovery_at=NULL,version=version+1,updated_at=now()
    WHERE id=$1 AND version=$2 AND status IN ('created','awaiting_customer','capturing','awaiting_clearing')
    RETURNING *`,[i.id,i.version,status,reason??null])
  if (rows.length && i.target_type==='cart') await db.query(`UPDATE d4u_catalog_sale_hold SET status=$2,updated_at=now()
    WHERE attempt_id=$1 AND status='held' AND deleted_at IS NULL`,[i.id,status==='expired'?'expired':'released'])
  return rows[0]??intent(db,i.id)
}
