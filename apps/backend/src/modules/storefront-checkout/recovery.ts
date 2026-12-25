import { paymentAlert } from '../../lib/payment-alerts'
import { checkoutOceanData } from '../oceanpayment/checkout-binding'
import { randomUUID } from 'node:crypto'
import type { Connection, Row } from '../customization/store'
import type { AccountWork } from '../customer-account/database'
import { businessEnvironment } from '../payment-shared/environment'
import { decimal, equal, seal } from '../payment-shared/security'
import { minorUnits } from '../payment-shared/money-amount'
import { recordEvidence } from '../payment-shared/evidence'
import { oceanFinality } from '../payment-shared/ocean-finality'
import { cartRevision, type CheckoutNative } from './cart'
import { CheckoutError, withCartLock } from './database'
import { lockHeldSaleProducts, lostSaleHold, settleCapturedHolds } from './holds'
import { validateAllocatedLines } from './validation'

const attempts = 'd4u_storefront_checkout_attempt'
const open = "state='captured_order_pending' AND order_id IS NULL AND recovery_status='pending' AND deleted_at IS NULL"
const maxRetries = 6

// One statement commits the lease before any workflow, including on a pool.
export async function claimRecoveries(db: Connection, attemptId?:string) {
  const {rows} = await db.query(`WITH due AS (
    SELECT id FROM ${attempts} WHERE ${open} AND ($2::text IS NULL OR id=$2)
      AND (next_recovery_at IS NULL OR next_recovery_at<=now())
      AND (recovery_lease_until IS NULL OR recovery_lease_until<=now())
    ORDER BY next_recovery_at NULLS FIRST,id LIMIT 10 FOR UPDATE SKIP LOCKED
  ) UPDATE ${attempts} a SET recovery_lease_token=$1,recovery_lease_until=now()+interval '2 minutes' FROM due WHERE a.id=due.id RETURNING a.*`,[randomUUID(),attemptId ?? null])
  return rows
}

async function allocated(db: Connection, row: Row) {
  const {rows} = await db.query(`SELECT * FROM d4u_payment_gateway_evidence WHERE business_env=$1
    AND session_id=$2 AND target_type='storefront_checkout' AND target_ref=$3 AND allocation_status='allocated'`,
    [businessEnvironment(),row.payment_session_id,row.cart_id])
  return rows[0]
}

// Pre-migration attempts can predate the shared ledger. Only persisted native
// captures or the existing verified Ocean receipt can supply historical IDs.
async function verified(db: AccountWork, native: CheckoutNative, row: Row) {
  const {rows:[session]} = await db.query(`SELECT s.provider_id,s.payment_collection_id,s.deleted_at,s.data,
    p.data AS payment,r.payload FROM payment_session s
    LEFT JOIN payment p ON p.payment_session_id=s.id AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL
    LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL WHERE s.id=$1`,[row.payment_session_id])
  const paypal = row.provider_id==='pp_paypal_paypal'
  let evidence = await allocated(db,row)
  if (!evidence && session) {
    const id = paypal ? session.payment?.capture_id : oceanFinality('notification',session.payload,session.data?.binding)==='captured' && session.payload.payment_id
    if (id) {
      await db.transaction(tx=>recordEvidence(tx,{family:paypal?'paypal':'ocean',id,session:row.payment_session_id,
        targetType:'storefront_checkout',targetRef:row.cart_id,amount:minorUnits(row.amount_major),currency:row.currency_code}))
    } else if (paypal && session.data?.binding) {
      await native.paypalEvidence(session.data,row.payment_session_id)
    }
    evidence = await allocated(db,row)
  }
  const original=(!session || session.deleted_at) && row.gateway_binding?.binding ? row.gateway_binding : session?.data
  const saved=paypal ? original : checkoutOceanData(row,original,process.env.COOKIE_SECRET!)
  const binding = saved?.binding
  if ((session && (session.provider_id!==row.provider_id || session.payment_collection_id!==row.payment_collection_id)) ||
      !binding || binding.session_id!==row.payment_session_id || binding.attempt_ref!==row.attempt_ref ||
      binding.amount!==row.amount_major || binding.currency!==row.currency_code.toUpperCase() ||
      !equal(saved.seal ?? '',seal(binding,process.env.COOKIE_SECRET!)))
    throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
  if (!evidence || evidence.gateway_family!==(paypal?'paypal':'ocean') ||
      BigInt(evidence.amount_minor)!==minorUnits(row.amount_major) || evidence.currency_code!==row.currency_code.toLowerCase())
    throw new Error('Payment evidence unavailable')
}

async function closeAttempt(db: AccountWork, row: Row, orderId?: string, reason?: string) {
  const manual = !orderId && (!!reason || row.recovery_attempts>=maxRetries)
  const code = reason ?? (manual?'RECOVERY_EXHAUSTED':null)
  await db.transaction(async tx=>{
    await lockHeldSaleProducts(tx,row.attempt_ref)
    const result = await tx.query(`UPDATE ${attempts} SET recovery_lease_token=NULL,recovery_lease_until=NULL,
      recovery_status=$3,order_id=$4,state=CASE WHEN $4::text IS NULL THEN state ELSE 'completed' END,
      failure_code=$5,next_recovery_at=CASE WHEN $3='pending' THEN now()+$6*interval '1 minute' END,
      updated_at=now(),action_ciphertext=NULL WHERE id=$1 AND recovery_lease_token=$2 AND ${open} RETURNING id`,
      [row.id,row.recovery_lease_token,orderId?'completed':manual?'manual_resolution_required':'pending',
        orderId ?? null,code,2**Math.min(row.recovery_attempts-1,5)])
    if (!result.rows.length) return
    if (!orderId) paymentAlert(manual?'manual_resolution_required':'captured_order_pending',row.payment_session_id ?? row.id,{
      session:row.payment_session_id,ref:row.cart_id,channel:row.provider_id,amount:row.amount_major,currency:row.currency_code,
    })
    if (orderId) await settleCapturedHolds(tx,row.id)
    if (!manual) return
    await tx.query(`UPDATE d4u_payment_gateway_evidence SET allocation_status='manual_resolution_required',note=$4,updated_at=now()
      WHERE business_env=$1 AND target_type='storefront_checkout' AND target_ref=$2 AND session_id=$3
      AND allocation_status='allocated'`,[businessEnvironment(),row.cart_id,row.payment_session_id,code])
    await tx.query(`UPDATE d4u_catalog_sale_hold SET status='released',updated_at=now()
      WHERE attempt_id=$1 AND status IN ('held','converted') AND deleted_at IS NULL`,[row.id])
  })
}

async function recover(db: AccountWork, native: CheckoutNative, claim: Row) {
  const {rows:[row]} = await db.query(`UPDATE ${attempts} SET recovery_attempts=recovery_attempts+1
    WHERE id=$1 AND recovery_lease_token=$2 AND recovery_lease_until>now() AND ${open} RETURNING *`,[claim.id,claim.recovery_lease_token])
  if (!row) return
  // Check the native link even if the graph projection is temporarily unavailable.
  const linked = async () => (await db.query(`SELECT order_id FROM order_cart
    WHERE cart_id=$1 AND deleted_at IS NULL LIMIT 1`,[row.cart_id])).rows[0]?.order_id
  const existing = await linked()
  if (existing) return closeAttempt(db,row,existing)
  let reason: string | undefined
  try {
    await verified(db,native,row)
    const cart = await native.cart(row.cart_id)
    let sessions = cart.payment_collection?.payment_sessions ?? []
    if (cart.completed_at || cartRevision(cart)!==row.cart_revision) throw new CheckoutError(409,'CART_CHANGED')
    if (cart.payment_collection?.id!==row.payment_collection_id) {
      // A cart recalculation may replace its collection. Post the original
      // evidence only to a linked collection for the same revision and amount.
      if (row.provider_id==='pp_paypal_paypal' || !cart.payment_collection?.id ||
          decimal(cart.payment_collection.amount)!==decimal(row.amount_major) || cart.currency_code!==row.currency_code ||
          !(await db.query(`SELECT 1 FROM cart_payment_collection WHERE cart_id=$1 AND payment_collection_id=$2
            AND deleted_at IS NULL`,[row.cart_id,cart.payment_collection.id])).rows.length)
        throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
      row.payment_collection_id=cart.payment_collection.id
    }
    const matches=()=>sessions.length===1 && sessions[0].provider_id===row.provider_id &&
      [row.payment_session_id,row.gateway_binding?.posting_session].includes(sessions[0].id)
    if (!matches()) {
      if (!row.gateway_binding?.binding) throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
      const alias=async()=> (await db.query(`SELECT id FROM payment_session WHERE payment_collection_id=$1
        AND provider_id=$2 AND data#>>'{posting,session_id}'=$3 AND deleted_at IS NULL`,
        [row.payment_collection_id,row.provider_id,row.payment_session_id])).rows[0]?.id
      if (!await alias()) await native.restoreCapturedSession(row)
      const posting=await alias()
      if (!posting) throw new Error('Checkout posting session unavailable')
      await db.query(`UPDATE ${attempts} SET gateway_binding=gateway_binding || jsonb_build_object('posting_session',$2::text)
        WHERE id=$1 AND recovery_lease_token=$3`,[row.id,posting,row.recovery_lease_token])
      row.gateway_binding.posting_session=posting
      sessions=(await native.cart(row.cart_id)).payment_collection?.payment_sessions ?? []
      if (!matches()) throw new Error('Checkout posting session changed')
    }
    await db.transaction(async tx=>{
      await lockHeldSaleProducts(tx,row.attempt_ref)
      const owned = await tx.query(`SELECT id FROM ${attempts} WHERE id=$1 AND recovery_lease_token=$2
        AND recovery_lease_until>now() AND ${open} FOR UPDATE`,[row.id,row.recovery_lease_token])
      if (!owned.rows.length) throw new Error('Lease lost')
      if (!await settleCapturedHolds(tx,row.id)) throw new CheckoutError(409,lostSaleHold)
      const {rows} = await tx.query(`SELECT *,status='converted' AND updated_at<=expires_at AS converted_in_time
        FROM d4u_catalog_sale_hold WHERE attempt_id=$1 AND deleted_at IS NULL`,[row.id])
      validateAllocatedLines(cart,cart.items,rows,true)
    })
    // The provider can observe this session only. beginStorefrontCapture
    // explicitly excludes captured_order_pending, even on an APPROVED readback.
    if (row.recovery_attempts<=maxRetries) await native.finish(row.cart_id)
  } catch (error) {
    if (error instanceof CheckoutError && error.status<500) reason=error.code
    if (error instanceof Error && error.message==='SALE_QUOTA_EXHAUSTED') reason=error.message
  }
  const orderId = await linked()
  await closeAttempt(db,row,orderId,orderId?undefined:reason)
}

// The caller already holds the cart lock. Reuse the job's lease and
// validation without claiming unrelated carts or acquiring the lock twice.
export async function recoverCapturedAttempt(db:AccountWork,native:CheckoutNative,id:string) {
  const [claim]=await claimRecoveries(db,id)
  if (claim) await recover(db,native,claim)
}

export async function recoverStorefrontCheckouts(db: Connection, native: CheckoutNative, lock = withCartLock) {
  for (const row of await claimRecoveries(db)) {
    try { await lock(row.cart_id,work=>recover(work,native,row)) }
    catch { console.warn('Checkout recovery unavailable, lease will expire') }
  }
}
