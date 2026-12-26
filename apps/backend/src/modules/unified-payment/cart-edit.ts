import type { MedusaContainer } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import type { AccountWork } from '../customer-account/database'
import { lockPaymentTargets, protectedCart } from '../payment-shared/cart-protection'
import { cartKey, lockTarget } from '../payment-shared/target'
import { CheckoutError } from '../storefront-checkout/database'
import { proveUnpaid, type LegacyBatch } from './legacy-retirement'
import { retireCartSessions } from './posting'
import { guardLegacy, transaction } from './store'
import { PaymentError } from './types'

// A native price refresh can delete a live session and call its provider.
// Finish that cutover BEFORE taking the long-lived cart edit barrier.
export async function retireBeforeCartEdit(pool:Pool,scope:MedusaContainer,id:string) {
  const started=performance.now()
  const acquire=(proof?:LegacyBatch)=>transaction(pool,async db=>{
    await lockPaymentTargets(db,[cartKey(id)])
    if (await protectedCart(db,id)) throw new CheckoutError(409,'PAYMENT_IN_PROGRESS')
    return guardLegacy(db,{type:'cart',id,plan:{}},{
      started,proof,retireSessions:sessions=>retireCartSessions(scope,sessions),
    })
  })
  try {
    const batch=await acquire()
    if (batch) await acquire(await proveUnpaid(batch))
  } catch (error) {
    if (error instanceof PaymentError) throw new CheckoutError(error.status,error.code)
    throw error
  }
}

// Offline-only cleanup for leftover terminal (canceled/error) native sessions
// on a cart already locked by the caller (e.g. member cart merge or refresh).
export async function retireTerminalCartSessions(work:AccountWork,scope:MedusaContainer,id:string) {
  const started=performance.now()
  try {
    await work.transaction(async db=>{
      await lockTarget(db,[cartKey(id)])
      if (await protectedCart(db,id)) throw new CheckoutError(409,'PAYMENT_IN_PROGRESS')
      const batch=await guardLegacy(db,{type:'cart',id,plan:{}},{
        started,retireSessions:sessions=>retireCartSessions(scope,sessions),
      })
      if (batch) throw new CheckoutError(409,'LEGACY_PAYMENT_IN_PROGRESS')
    })
  } catch (error) {
    if (error instanceof PaymentError) throw new CheckoutError(error.status,error.code)
    throw error
  }
}
