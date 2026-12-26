import type { Connection } from '../customization/store'
import { businessEnvironment } from './environment'
import { blockedByUnified, customKeys, hasUnifiedPayments, lockTarget } from './target'

async function hasEvidence(db:Connection) {
  try {
    return (await db.query("SELECT to_regclass('d4u_payment_gateway_evidence') IS NOT NULL AS installed")).rows[0]?.installed===true
  } catch (error) {
    if ((error as {code?:string}).code==='42P01') return false
    throw error
  }
}

// A posted tranche consumes the card but must leave the next balance payable.
// Hold linked orders until the original allocation is durably accounted for.
function evidence(card:string,ids:string) {
  return `EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e
    LEFT JOIN d4u_custom_payment_intent p ON p.intent_no=e.session_id AND p.deleted_at IS NULL
    WHERE e.business_env=$1 AND e.target_type='custom_order'
      AND e.allocation_status IN ('allocated','manual_resolution_required')
      AND (e.target_ref=${card} OR (
        (e.target_ref=ANY(${ids}) OR p.selected_order_ids_json ?| ${ids} OR EXISTS (
          SELECT 1 FROM d4u_custom_payment_card linked WHERE linked.id=e.target_ref AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(linked.items_json) item
            WHERE coalesce(item->>'custom_order_id',item->>'shipping_fee_bill_id',item->>'progress_link_item_id')=ANY(${ids}))))
        AND (e.allocation_status='manual_resolution_required' OR p.status IS DISTINCT FROM 'settled'
          OR p.provider_payment_id IS DISTINCT FROM e.psp_transaction_id))))`
}

export async function customPaymentBlocked(db:Connection,card:string|null,ids:string[]) {
  const keys=customKeys(card,ids)
  if (!keys.length) return false
  await lockTarget(db,keys)
  if (await blockedByUnified(db,keys,undefined,false,false)) return true
  if (!await hasEvidence(db)) return false
  return (await db.query(`SELECT ${evidence('$2::text','$3::text[]')} AS held`,[businessEnvironment(),card,ids])).rows[0]?.held===true
}

// Both staff list filtering/counts and the anonymous read use this predicate.
// Only a boolean leaves the database. No intent IDs, contacts or gateway data.
export async function protectedCardSQL(db:Connection,bind=1,includeRetryable=false) {
  const ids=`(ARRAY(SELECT coalesce(item->>'custom_order_id',item->>'shipping_fee_bill_id',item->>'progress_link_item_id')
    FROM jsonb_array_elements(c.items_json) item))`
  const predicates:string[]=[]
  if (await hasUnifiedPayments(db)) predicates.push(`EXISTS (SELECT 1 FROM d4u_payment_intent u
    WHERE u.business_env=$1 AND ((u.status='settled' AND u.target_type='payment_card' AND u.target_id=c.id)
      OR ((u.status IN (${includeRetryable?"'created','awaiting_customer',":''}'awaiting_clearing','captured_pending_fulfillment','manual_review_required')
          OR (u.status='capturing' AND (u.capture_lease_until IS NULL OR u.capture_lease_until>now())))
        AND u.resource_keys && (ARRAY['card:'||c.id] || ARRAY(SELECT 'custom:'||id FROM unnest(${ids}) AS ids(id))))))`)
  if (await hasEvidence(db)) predicates.push(evidence('c.id',ids))
  if (!predicates.length) return {sql:'false',params:[]}
  const sql='('+predicates.join(' OR ')+')'
  return {sql:sql.replaceAll('$1',()=>'$'+bind),params:[businessEnvironment()]}
}

export async function protectedCard(db:Connection,id:string) {
  const {sql,params}=await protectedCardSQL(db)
  if (!params.length) return false
  return (await db.query(`SELECT ${sql} AS held FROM d4u_custom_payment_card c WHERE c.id=$2`,[...params,id])).rows[0]?.held===true
}
