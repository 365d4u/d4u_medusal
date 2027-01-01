import type { Pool } from 'pg'
import { enqueueWebsiteJob, websiteTransaction } from '../../worker/enqueue'
import { PRIORITY_CRITICAL, PRIORITY_HIGH } from '../../worker/priorities'
import { CustomizationError, type Connection, type CustomizationRuntime } from './store'

export const CUSTOM_TASK = 'custom_outbox.deliver_event'
export const ORDER_TASK = 'order_center.deliver_event'
export const graphileCustom = () => process.env.CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE==='graphile_worker'
export const graphileOrders = () => process.env.ORDER_CENTER_EVENTS_DELIVERY_ENGINE==='graphile_worker'
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const customId=new RegExp('^(evt|delivery)_'+uuid+'$')
export const deliveryId=new RegExp('^odel_'+uuid+'$')

// Use the existing transaction connection, including the Medusa adapter's
// bound query wrapper. Never check out a second client from the pool.
export async function queueCustom(tx:Connection,id:string,channel:string,runAt?:Date) {
  if (!graphileCustom()) return
  if (!customId.test(id)) throw new Error('Invalid custom outbox ID')
  await enqueueWebsiteJob(tx,CUSTOM_TASK,{event_id:id},{
    runAt,jobKey:'custom_outbox:'+id,maxAttempts:3,
    priority:channel==='customer_email'?PRIORITY_CRITICAL:PRIORITY_HIGH,
  })
}

export async function queueOrder(tx:Connection,id:string) {
  if (!graphileOrders()) return
  if (!deliveryId.test(id)) throw new Error('Invalid order delivery ID')
  await enqueueWebsiteJob(tx,ORDER_TASK,{delivery_id:id},{
    jobKey:'order_center:'+id,maxAttempts:3,priority:PRIORITY_HIGH,
  })
}

// The standalone worker has no Medusa container. Only expose the read and
// lease operations needed by delivery, including a read-only shipping owner lookup.
export interface DeliveryRuntime {
  reader: CustomizationRuntime['reader']
  transaction<T>(work:(tx:Connection)=>Promise<T>):Promise<T>
  acl: Pick<CustomizationRuntime['acl'],'resolveOrEnsureCustomer'>
}

export function deliveryRuntime(db:Pool):DeliveryRuntime {
  return {
    reader:{
      query:db.query.bind(db),
      snapshot:work=>websiteTransaction(db,async tx=>{
        await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return work(tx)
      }),
    },
    transaction:work=>websiteTransaction(db,work),
    acl:{
      async resolveOrEnsureCustomer({customer_id}) {
        const {rows:[owner]}=await db.query('SELECT id,email FROM customer WHERE id=$1 AND deleted_at IS NULL',[customer_id])
        if (!owner?.email) throw new CustomizationError(422,'INVALID_CUSTOMER','Customer identity mismatch')
        return owner
      },
    },
  }
}
