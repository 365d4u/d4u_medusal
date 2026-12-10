import type { AccountWork } from '../customer-account/database'
import { accountDatabase } from '../customer-account/database'
import { database } from '../payment-shared/security'

export function withCartLock<T>(cartId: string, fn: (db: AccountWork) => Promise<T>) {
  // Workflow/provider queries must be able to obtain a connection even while
  // multiple requests are queued on the same cart advisory lock.
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set('application_name','d4u_storefront_locks')
  return accountDatabase(database(url.href)).run(async db=>{
    await db.lock('storefront-cart:'+cartId)
    return fn(db)
  })
}

export class CheckoutError extends Error {
  constructor(readonly status: number, readonly code: string, readonly cart_revision?: string) { super(code) }
}
