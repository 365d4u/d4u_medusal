import { AsyncLocalStorage } from 'node:async_hooks'
import { accountDatabase } from '../customer-account/database'
import { PayPalRefundDeclined } from '../paypal/client'
import { database, sha256 } from './security'
import { minorUnits, paymentCurrency } from './money-amount'
import { businessEnvironment } from './environment'

interface Refund {
  session: string
  capture: string
  currency: string
  key: string
  amount: string
  total: string
  fullyRefunded: boolean
  previous: {id: string, amount: {value: string, currency_code: string}, status: string}[]
}

// Recovery can invoke Medusa's restore-by-key API, but must never authorize
// a fresh provider request if the guard changes between the two reads.
const restore = new AsyncLocalStorage<{key:string;id:string}>()
export function restoreGuardedRefund<T>(key:string,id:string,run:()=>Promise<T>) {
  return restore.run({key,id},run)
}

// Commit the reservation before network I/O. A crashed writer leaves an
// in_progress row, which is also visible in the finance reconciliation queue.
export async function guardedPayPalRefund(url: string, r: Refund, send: (requestId: string)=>Promise<any>) {
  const env = businessEnvironment()
  const amount = minorUnits(r.amount)
  const key = sha256(r.key)
  const pool = database(url)
  const replay = await accountDatabase(pool).run(work=>work.transaction(async db=>{
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['refund:'+env+':'+r.capture])
    const {rows} = await db.query(`SELECT * FROM d4u_payment_refund_guard WHERE business_env=$1
      AND (capture_id=$2 OR request_key=$3) FOR UPDATE`,[env,r.capture,key])
    const same = rows.find(row=>row.request_key===key)
    const expected=restore.getStore()
    if (expected && (expected.key!==r.key || same?.status!=='succeeded' || same.psp_refund_id!==expected.id))
      throw new Error('Refund evidence changed during restoration')
    if (same) {
      if (same.capture_id!==r.capture || same.session_id!==r.session || same.currency_code!==r.currency ||
          BigInt(same.amount_minor)!==amount) throw new Error('Refund idempotency conflict')
      if (same.status==='succeeded') return same.psp_refund_id as string
      throw new Error(same.status==='failed_confirmed' ? 'Refund was declined' : 'Refund requires reconciliation')
    }
    if (rows.some(row=>['in_progress','pending_reconciliation'].includes(row.status)))
      throw new Error('Refund requires reconciliation')
    let reserved = rows.reduce((total,row)=>row.status==='succeeded' ? total+BigInt(row.amount_minor) : total,0n)
    // Include portal and pre-upgrade refunds returned by PayPal, exactly once.
    for (const old of r.previous) {
      if (rows.some(row=>row.psp_refund_id===old.id) || ['FAILED','CANCELLED'].includes(old.status)) continue
      if (old.status!=='COMPLETED') throw new Error('Refund requires reconciliation')
      paymentCurrency(old.amount.currency_code,r.currency)
      reserved += minorUnits(old.amount.value)
    }
    if (r.fullyRefunded || reserved+amount > minorUnits(r.total)) throw new Error('Refund exceeds capture')
    await db.query(`INSERT INTO d4u_payment_refund_guard
      (business_env,request_key,capture_id,session_id,amount_minor,currency_code,status)
      VALUES($1,$2,$3,$4,$5,$6,'in_progress')`,[env,key,r.capture,r.session,amount.toString(),r.currency])
  }))
  if (replay) return replay

  let id: string | null = null
  let status = 'pending_reconciliation'
  try {
    const result = await send(key.slice(0,32))
    if (typeof result?.id === 'string' && result.id.trim()) id = result.id
    const parents = result?.links?.filter(link=>link.rel==='up') ?? []
    paymentCurrency(result?.amount?.currency_code,r.currency)
    if (!id || minorUnits(result.amount?.value)!==amount ||
        (result.capture_id && result.capture_id!==r.capture) ||
        parents.some(link=>new URL(link.href).pathname!=='/v2/payments/captures/'+encodeURIComponent(r.capture)))
      throw new Error('PayPal refund mismatch')
    if (result.status!=='COMPLETED') {
      if (['FAILED','CANCELLED'].includes(result.status)) status = 'failed_confirmed'
      throw new Error('PayPal refund is not completed')
    }
    status = 'succeeded'
    return id
  } catch (error) {
    if (error instanceof PayPalRefundDeclined) status = 'failed_confirmed'
    throw error
  } finally {
    const updated = await pool.query(`UPDATE d4u_payment_refund_guard SET status=$3,psp_refund_id=$4,updated_at=now()
      WHERE business_env=$1 AND request_key=$2 AND status='in_progress' RETURNING request_key`,[env,key,status,id])
    if (!updated.rows.length) throw new Error('Refund requires reconciliation')
  }
}
