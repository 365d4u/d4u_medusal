import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { accountDatabase } from '../customer-account/database'
import type { Connection } from '../customization/store'
import { businessEnvironment } from './environment'

export const cartKey=(id:string)=>'cart:'+id
export const invoiceKey=(id:string)=>'invoice:'+id
export function customKeys(card:string|null,ids:string[]) {
  return [...new Set([...(card?['card:'+card]:[]),...ids.map(id=>'custom:'+id)])].sort()
}

// Always acquire the complete sorted set before any attempt, intent or business
// row lock. A separate statement after acquiring it gets a fresh READ COMMITTED snapshot.
export async function lockTarget(db:Connection,keys:string[]) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1||resource,0))
    FROM unnest($2::text[]) WITH ORDINALITY AS k(resource,n) ORDER BY n`,
    ['d4u:pay-target:'+businessEnvironment()+':',[...new Set(keys)].sort()])
}

// Never issue SQL referencing a missing relation in an open legacy transaction.
// No negative cache: a rolling migration must take effect for the next request.
export async function hasUnifiedPayments(db:Connection) {
  try {
    return (await db.query("SELECT to_regclass('d4u_payment_intent') IS NOT NULL AS installed")).rows[0]?.installed===true
  } catch (error) {
    if ((error as {code?:string})?.code==='42P01') return false
    throw error
  }
}

export interface UnifiedPaymentSchema {
  installed: boolean
  hasIntentNo: boolean
  hasGatewayOrderNo: boolean
  hasOrderCart: boolean
}

export async function unifiedPaymentSchema(db:Connection):Promise<UnifiedPaymentSchema> {
  try {
    const [{rows:meta},{rows:cols}]=await Promise.all([
      db.query(`SELECT to_regclass('d4u_payment_intent') IS NOT NULL AS installed,
        to_regclass('order_cart') IS NOT NULL AS has_order_cart`),
      db.query(`SELECT attname FROM pg_attribute
        WHERE attrelid=to_regclass('d4u_payment_intent') AND attnum>0 AND NOT attisdropped
          AND attname IN ('intent_no','gateway_order_no')`),
    ])
    const names=new Set(cols.map((r:{attname:string})=>r.attname))
    return {
      installed:meta[0]?.installed===true,
      hasIntentNo:names.has('intent_no'),
      hasGatewayOrderNo:names.has('gateway_order_no'),
      hasOrderCart:meta[0]?.has_order_cart===true,
    }
  } catch (error) {
    if ((error as {code?:string})?.code==='42P01')
      return {installed:false,hasIntentNo:false,hasGatewayOrderNo:false,hasOrderCart:false}
    throw error
  }
}

export async function blockedByUnified(db:Connection,keys:string[],except?:string,lock=false,includeUnpaid=true) {
  if (!await hasUnifiedPayments(db)) return false
  if (lock) await lockTarget(db,keys)
  // A settled order tranche only consumes its original order version. A
  // settled card, invoice or cart cannot be paid a second time.
  const activeStatuses=includeUnpaid
    ? "status IN ('created','awaiting_customer','capturing','awaiting_clearing','captured_pending_fulfillment','manual_review_required')"
    : "(status IN ('awaiting_clearing','captured_pending_fulfillment','manual_review_required') OR (status='capturing' AND (capture_lease_until IS NULL OR capture_lease_until>now())))"
  return (await db.query(`SELECT 1 FROM d4u_payment_intent u WHERE business_env=$1
    AND resource_keys && $2::text[] AND id IS DISTINCT FROM $3 AND (
      ${activeStatuses}
      OR (status='settled' AND (target_type IN ('cart','invoice')
        OR (target_type='payment_card' AND ('card:'||target_id)=ANY($2::text[]))
        OR (target_type='custom_order' AND NOT EXISTS (
          SELECT 1 FROM d4u_custom_order o WHERE o.id=u.target_id AND o.deleted_at IS NULL
          AND o.version>(u.plan_json->'versions'->>u.target_id)::bigint))))) LIMIT 1`,
    [businessEnvironment(),keys,except??null])).rows.length>0
}

export const legacyClaimKey=(key:string)=>'legacy-payment-claim:'+businessEnvironment()+':'+key

export async function claimLegacy(db:Connection,key:string) {
  const claim=legacyClaimKey(key),owner=randomUUID()
  // Caller holds the target lock. An expired owner cannot remove a new
  // writer's claim when it eventually finishes.
  await db.query(`DELETE FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL
    AND (payload->>'until')::timestamptz<=clock_timestamp()`,[claim])
  const {rows}=await db.query(`INSERT INTO d4u_content_record(id,key,payload)
    SELECT $1,$2,jsonb_build_object('owner',$1::text,'until',clock_timestamp()+interval '2 minutes')
    WHERE NOT EXISTS (SELECT 1 FROM d4u_content_record WHERE key=$2 AND deleted_at IS NULL) RETURNING id`,[owner,claim])
  if (!rows.length) return
  return (connection:Connection)=>connection.query(
    "DELETE FROM d4u_content_record WHERE key=$1 AND payload->>'owner'=$2",[claim,owner])
}

// Native writes and invoice method changes have no v1 intent to fence the
// interval before Medusa persists the session. Publish an expiring claim,
// release the transaction, then run the workflow (which can contact the PSP).
export async function withLegacyClaim<T>(pool:Pool,key:string,busy:()=>never,work:()=>Promise<T>,
  check?:(db:Connection)=>Promise<void>,includeUnpaid=true) {
  if (!await hasUnifiedPayments(pool)) {
    await check?.(pool)
    return work()
  }
  const release=await accountDatabase(pool).run(w=>w.transaction(async db=>{
    if (await blockedByUnified(db,[key],undefined,true,includeUnpaid)) busy()
    await check?.(db)
    return await claimLegacy(db,key)??busy()
  }))
  try {return await work()}
  finally {await release(pool)}
}

// Also fence a native provider call from an already-issued session (including
// PayPal approvals without an attempt_ref). Never trust client-supplied target IDs.
export async function assertNativeSessionAvailable(pool:Pool,id:string) {
  if (!await hasUnifiedPayments(pool)) return
  await accountDatabase(pool).run(w=>w.transaction(async db=>{
    const {rows:[link]}=await db.query(`SELECT c.cart_id,l.order_id FROM payment_session s
      LEFT JOIN cart_payment_collection c ON c.payment_collection_id=s.payment_collection_id AND c.deleted_at IS NULL
      LEFT JOIN order_payment_collection l ON l.payment_collection_id=s.payment_collection_id AND l.deleted_at IS NULL
      WHERE s.id=$1 AND s.deleted_at IS NULL`,[id])
    if (!link) throw new Error('Payment session retired')
    const ref=link.cart_id??link.order_id
    if (!ref) throw new Error('Payment session is detached')
    if (await blockedByUnified(db,[link.cart_id?cartKey(ref):invoiceKey(ref)],undefined,true) ||
        !(await db.query(`SELECT 1 FROM payment_session s WHERE s.id=$1 AND s.deleted_at IS NULL
          AND s.status NOT IN ('canceled','error') AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence
            WHERE business_env=$2 AND target_type=$3 AND target_ref=$4
            AND allocation_status IN ('allocated','manual_resolution_required'))`,
          [id,businessEnvironment(),link.cart_id?'storefront_checkout':'invoice',ref])).rows.length)
      throw new Error('Payment target is already in use')
    // Persist the decision BEFORE releasing the target lock. An interrupted
    // legacy capture is not proof of nonpayment, even after a network timeout.
    const marker='paypal-capture-started:'+id
    await db.query(`INSERT INTO d4u_content_record(id,key,payload) VALUES($1,$1,'{}')
      ON CONFLICT (key) WHERE deleted_at IS NULL DO NOTHING`,[marker])
  }))
}
