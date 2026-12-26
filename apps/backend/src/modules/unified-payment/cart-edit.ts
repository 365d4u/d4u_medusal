import type { MedusaContainer } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import { lockPaymentTargets, protectedCart } from '../payment-shared/cart-protection'
import { cartKey } from '../payment-shared/target'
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
