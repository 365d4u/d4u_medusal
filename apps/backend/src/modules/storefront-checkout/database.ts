import type { AccountWork } from '../customer-account/database'
import { accountDatabase } from '../customer-account/database'
import { database } from '../payment-shared/security'

function storefrontLocks() {
  // Workflow/provider queries must be able to obtain a connection even while
  // multiple requests are queued on the same cart advisory lock.
  const url = new URL(process.env.DATABASE_URL!)
  url.searchParams.set('application_name','d4u_storefront_locks')
  return accountDatabase(database(url.href))
}

export function lockCart(db: AccountWork, cartId: string) {
  return db.lock('storefront-cart:'+cartId)
}

export function withCartLock<T>(cartId: string, fn: (db: AccountWork) => Promise<T>) {
  return storefrontLocks().run(async db=>{
    await lockCart(db,cartId)
    return fn(db)
  })
}

// Always acquire the customer first. Use the same session for every cart
// lock, including while the workflow engine commits on its own connection.
export function withMemberCartLock<T>(customerId: string, fn: (db: AccountWork) => Promise<T>) {
  return storefrontLocks().run(async db=>{
    await db.lock('storefront-member-cart:'+customerId)
    return fn(db)
  })
}

export class CheckoutError extends Error {
  constructor(readonly status: number, readonly code: string, readonly cart_revision?: string) { super(code) }
}
