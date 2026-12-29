import { cartEditKey as editKey, protectedCart } from '../payment-shared/cart-protection'
import { setTimeout as wait } from 'node:timers/promises'
import { blockedByUnified, cartKey, claimLegacy, legacyClaimKey, lockTarget } from '../payment-shared/target'
import type { AccountWork } from '../customer-account/database'
import { accountDatabase } from '../customer-account/database'
import { database } from '../payment-shared/security'

async function withStorefrontLocks<T>(fn: (db: AccountWork) => Promise<T>) {
  // Workflow/provider queries must be able to obtain a connection even while
  // multiple requests are queued on the same cart advisory lock.
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set('application_name','d4u_storefront_locks')
  const pool = database(url.href)
  // Bound both pool checkout and advisory/row lock waits on this dedicated pool.
  // Never race the workflow against a timer: it may still commit after a timeout.
  pool.options.connectionTimeoutMillis = 5000
  try {
    return await accountDatabase(pool).run(async db => {
      await db.query("SET lock_timeout = '10s'")
      return fn(db)
    })
  } catch (err) {
    if ((err as {code?:string})?.code === '55P03' ||
        (err instanceof Error && /timeout exceeded when trying to connect|connection timeout/i.test(err.message))) {
      throw new CheckoutError(503, 'CART_BUSY')
    }
    throw err
  }
}

// The receipt store predates the unified table. A rolling migration must
// not reintroduce an advisory lock spanning provider I/O on old workers.
async function hasReceiptStore(db:AccountWork) {
  return !!(await db.query(`SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('d4u_content_record')
    AND attname='payload' AND NOT attisdropped`)).rows.length
}
export async function lockCart(db: AccountWork, cartId: string, readOnly=false) {
  await db.lock(editKey(cartId))
  const receiptStore=await hasReceiptStore(db)
  // Edits/merges still serialize on the existing session lock. A checkout
  // releases that lock after publishing its claim and needs no lock to clear it.
  const deadline=Date.now()+10000
  while (receiptStore && (await db.query(`SELECT 1 FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL
    AND (payload->>'until')::timestamptz>clock_timestamp()`,[legacyClaimKey(cartKey(cartId))])).rows.length) {
    if (Date.now()>=deadline) throw new CheckoutError(503,'CART_BUSY')
    await wait(30)
  }
  if (!readOnly && await db.transaction(tx=>protectedCart(tx,cartId))) throw new CheckoutError(409,'PAYMENT_IN_PROGRESS')
}

export function withCartLock<T>(cartId: string, fn: (db: AccountWork) => Promise<T>, payment=true) {
  return withStorefrontLocks(async db=>{
    if (!payment || !await hasReceiptStore(db)) {
      await lockCart(db,cartId)
      return fn(db)
    }
    // Fixed order: edit barrier -> target -> lease. No advisory lock or
    // transaction survives into a checkout workflow or a provider callback.
    const deadline=Date.now()+10000
    const key=cartKey(cartId)
    do {
      const release=await db.transaction(async tx=>{
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['d4u-account:'+editKey(cartId)])
        await lockTarget(tx,[key])
        if (await blockedByUnified(tx,[key])) throw new CheckoutError(409,'PAYMENT_IN_PROGRESS')
        return claimLegacy(tx,key)
      })
      if (release) {
        try {return await fn(db)}
        finally {await release(db)}
      }
      await wait(30)
    } while (Date.now()<deadline)
    throw new CheckoutError(503,'CART_BUSY')
  })
}

// Always acquire the customer first. Use the same session for every cart
// lock, including while the workflow engine commits on its own connection.
export function withMemberCartLock<T>(customerId: string, fn: (db: AccountWork) => Promise<T>) {
  return withStorefrontLocks(async db=>{
    await db.lock('storefront-member-cart:'+customerId)
    return fn(db)
  })
}

export class CheckoutError extends Error {
  constructor(readonly status: number, readonly code: string, readonly cart_revision?: string) { super(code) }
}
