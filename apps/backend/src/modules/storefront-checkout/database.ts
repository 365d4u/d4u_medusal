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

export function lockCart(db: AccountWork, cartId: string) {
  return db.lock('storefront-cart:'+cartId)
}

export function withCartLock<T>(cartId: string, fn: (db: AccountWork) => Promise<T>) {
  return withStorefrontLocks(async db=>{
    await lockCart(db,cartId)
    return fn(db)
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
