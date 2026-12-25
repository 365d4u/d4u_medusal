import { recordShippingOverride, shippingGuard, UnpaidShippingBills, type ShippingOverride } from '../modules/customization/shipping-guard'
import { randomUUID } from 'node:crypto'
import type { RequestHandler } from 'express'
import type { AuthenticatedMedusaRequest } from '@medusajs/framework/http'
import { AUTOMATIC_PSP_REFUND_DISABLED, denyAutomaticRefund } from '../modules/payment-shared/refund-guard'
import { accountDatabase } from '../modules/customer-account/database'
import { database, sha256 } from '../modules/payment-shared/security'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { conflict, CustomizationError, type Connection, type Row } from '../modules/customization/store'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import { summary } from '../modules/customization/order-center'
import { requireUnpaidCancellation, requirePackage, requireStock } from '../adapters/order-center-native'
import { isCustomNativeOrder } from './custom-native-order'

export const nativeOrderPaths=/^\/(?:admin\/(?:orders|draft-orders|payment-collections|payments|order-changes|order-edits|returns|claims|exchanges|fulfillments)|store\/(?:orders|returns|payment-collections))(?:\/.*)?$/i

const sources={
  'order-changes':'SELECT order_id FROM order_change WHERE id=ANY($1)',
  'order-edits':'SELECT order_id FROM order_change WHERE id=ANY($1)',
  returns:'SELECT order_id FROM "return" WHERE id=ANY($1)',
  claims:'SELECT order_id FROM order_claim WHERE id=ANY($1)',
  exchanges:'SELECT order_id FROM order_exchange WHERE id=ANY($1)',
  fulfillments:'SELECT order_id FROM order_fulfillment WHERE fulfillment_id=ANY($1)',
  payments:`SELECT l.order_id FROM payment p JOIN order_payment_collection l ON l.payment_collection_id=p.payment_collection_id
    WHERE p.id=ANY($1)`,
  'payment-collections':'SELECT order_id FROM order_payment_collection WHERE payment_collection_id=ANY($1)',
  lines:'SELECT order_id FROM order_item WHERE item_id=ANY($1)',
  carts:'SELECT order_id FROM order_cart WHERE cart_id=ANY($1)',
}
type Source=keyof typeof sources | 'orders'
const foreign: Record<string,Source>={order_id:'orders',order_ids:'orders',orderId:'orders',orderIds:'orders',
  payment_collection_id:'payment-collections',payment_id:'payments',fulfillment_id:'fulfillments',
  return_id:'returns',claim_id:'claims',exchange_id:'exchanges',order_change_id:'order-edits',line_item_id:'lines',
  cart_id:'carts'}

export async function resolveNativeTargets(db: Connection,path: string,body: Row) {
  const [,area,kind,target,rawOperation,pack]=path.split('/')
  const operation=rawOperation?.toLowerCase()
  const family=kind.toLowerCase()
  const refs=new Map<Source,Set<string>>()
  function add(source: Source,value: unknown) {
    if (typeof value!=='string' || !value.trim() || value.length>256) conflict('Invalid order reference')
    if (!refs.has(source)) refs.set(source,new Set())
    refs.get(source)!.add(value)
  }
  const bulk=['batch','bulk'].includes(target?.toLowerCase())
  if (target && !bulk && !(family==='orders' && target.toLowerCase()==='export')) {
    add(family==='draft-orders'?'orders':family as Source,target)
    if (operation==='fulfillments' && pack) add('fulfillments',pack)
  }
  function collect(value: unknown,depth=0) {
    if (depth>20) conflict('Invalid order references')
    if (Array.isArray(value)) { for(const entry of value) collect(entry,depth+1); return }
    if (!value || typeof value!=='object') return
    for (const [key,field] of Object.entries(value)) {
      if (['custom_order_id','d4u_ledger_authority','order_kind','is_invoice','d4u_package','d4u_action'].includes(key))
        conflict('Protected order identity')
      if (Object.hasOwn(foreign,key) && field!=null) {
        for (const entry of Array.isArray(field)?field:[field]) add(foreign[key],entry)
      } else if (bulk && ['ids','orders','id'].includes(key)) {
        for (const entry of Array.isArray(field)?field:[field]) add('orders',entry?.id??entry)
      } else collect(field,depth+1)
    }
  }
  collect(body)
  const orders=refs.get('orders')??new Set<string>()
  for (const [source,values] of refs) {
    if (source==='orders') continue
    const {rows}=await db.query(sources[source],[[...values]])
    for (const row of rows) addResolved(row.order_id)
  }
  function addResolved(id:string) {
    if (!id) conflict('Unresolved order')
    orders.add(id)
  }
  if (orders.size>500 || (bulk && !orders.size)) conflict('Unresolved batch')
  if (orders.size>1 && !bulk) conflict('Mixed order references')
  return {ids:[...orders].sort(),area,family,target,operation,pack}
}

export async function requireOrdinary(db: Connection,ids: string[]) {
  if (!ids.length) return
  const {rows}=await db.query(`SELECT o.id,o.metadata,
      EXISTS(SELECT 1 FROM d4u_custom_order c WHERE c.medusa_order_id=o.id) AS linked,
      EXISTS(SELECT 1 FROM d4u_order_action a WHERE a.order_id=o.id AND a.business_env=$2
        AND (a.state IN ('running','uncertain')
          OR a.action='refund' AND a.state='applied' AND a.result->>'status'='pending')) AS busy
    FROM "order" o WHERE o.id=ANY($1::text[]) AND o.deleted_at IS NULL`,[ids,businessEnvironment()])
  if (rows.length!==ids.length || rows.some(o=>o.busy || o.linked || isCustomNativeOrder(o.metadata)))
    conflict('Order requires reconciliation')
}

function nativeMinor(value: unknown,digits:number) {
  const match=/^(\d+)(?:\.(\d+))?$/.exec(String(value))
  if (!match || !Number.isInteger(digits) || digits<0 || digits>12 || /[1-9]/.test((match[2]??'').slice(digits)))
    conflict('Invalid payment precision')
  const amount=Number(match[1]+(match[2]??'').slice(0,digits).padEnd(digits,'0'))
  if (!Number.isSafeInteger(amount) || amount<=0) conflict('Invalid payment amount')
  return amount
}

// Raw Medusa writes keep their normal auth and workflow. They must not turn a
// physical anchor into a second sales ledger or ship against stale approval.
export async function guardNativeOperation(db: Connection,path: string,body: Row,lock?: (id:string)=>Promise<void>) {
  if (/^\/admin\/payments\/[^/]+\/refund\/?$/i.test(path)) denyAutomaticRefund()
  const {ids,family,target,operation,pack}=await resolveNativeTargets(db,path,body)
  if (!ids.length) return // Unbound cart collection or a standalone resource, no order target.
  for (const id of ids) await lock?.(id)
  await requireOrdinary(db,ids)
  if (family==='fulfillments') conflict('Use the order fulfillment workflow')
  const lowerPath=path.toLowerCase().replace(/\/+$/,'')
  const charge=(family==='payments' && operation==='capture') ||
    (family==='payment-collections' && ['mark-as-paid','payment-sessions'].includes(operation)) ||
    (family==='orders' && operation==='payment-sessions')
  const action=family!=='orders' ? null : operation==='fulfillments' ?
      !pack ? 'fulfill' : lowerPath.endsWith('/shipments') ? 'ship' : lowerPath.endsWith('/mark-as-delivered') ? 'complete' : null
      : operation==='cancel' ? 'cancel' : null
  if (!action && !charge) return
  for (const id of ids) {
    const row=await authoritativeOrder(db,id,internalAccess)
    if (charge) {
      const due=Number(row.total)-Number(row.net)
      if (!row.priced || row.order_status!=='active' || row.refund_status!=='none' || due<=0 ||
        row.reasons.some((r:string)=>r!=='INVOICE_MANUAL')) conflict('Payment requires review')
      if (family==='payments') {
        const {rows}=await db.query(`SELECT p.amount-coalesce(sum(c.amount),0) AS remaining FROM payment p
          LEFT JOIN capture c ON c.payment_id=p.id AND c.deleted_at IS NULL
          WHERE p.id=$1 AND p.deleted_at IS NULL AND p.canceled_at IS NULL AND p.captured_at IS NULL
            AND lower(p.currency_code)=$2 GROUP BY p.id`,[target,row.currency_code])
        if (rows.length!==1) conflict('Payment is not authorized')
        const remaining=nativeMinor(rows[0].remaining,row.minor_digits)
        const amount=body.amount===undefined?remaining:nativeMinor(body.amount,row.minor_digits)
        if (amount>Math.min(due,remaining)) conflict('Capture exceeds authorized balance')
      } else if (operation==='mark-as-paid' && (row.open_authorization || Number(row.net)>0)) {
        conflict('Existing payment requires review')
      }
      continue
    }
    if (action==='cancel' && row.order_kind!=='custom') requireUnpaidCancellation(row)
    if (!action || !summary(row,internalAccess).allowed_actions.includes(action)) conflict('Blocked order operation')
    if (action==='fulfill') {
      if (body.delivery_address || !body.location_id || !Array.isArray(body.items) || !body.items.length ||
        body.items.some((i:Row)=>!i.id || !Number.isSafeInteger(i.quantity) || i.quantity<=0)) conflict('Invalid fulfillment')
      await requireStock(db,row,{action,location_id:body.location_id,items:body.items,package_id:'',version:'',idempotency_key:''})
    }
    if (action==='ship' || action==='complete') await requirePackage(db,id,pack,action==='complete')
  }
}

export const protectNativeOrders: RequestHandler=async(req,res,next)=>{
  if (!['POST','DELETE','PATCH','PUT'].includes(req.method)) return next()
  let path: string
  try {
    path=req.originalUrl.split('?')[0].replace(/\/+$/,'').split('/').map(segment=>{
      const decoded=decodeURIComponent(segment)
      if (/[\/\\\0]/.test(decoded)) throw new Error()
      return decoded
    }).join('/')
  } catch { res.status(400).json({code:'INVALID_ORDER_ACTION'}); return }
  // Includes standalone payments with no order link. Never fall through
  // to the built-in Medusa refund handler.
  if (/^\/admin\/payments\/[^/]+\/refund$/i.test(path)) {
    res.status(403).json({code:AUTOMATIC_PSP_REFUND_DISABLED})
    return
  }
  const pool=database(process.env.DATABASE_URL!)
  try {
    const shipping=req.method==='POST' && /^\/admin\/orders\/[^/]+\/fulfillments(?:\/[^/]+\/shipments)?$/i.test(path)
    let override: ShippingOverride | undefined
    const claims=await accountDatabase(pool).run(work=>work.transaction(async db=>{
      const ids:string[]=[]
      const request=randomUUID()
      const actor=(req as AuthenticatedMedusaRequest).auth_context
      // Strip only these two fields before Medusa's native body validation.
      const body=req.body ?? {}
      const fields={ force_ship_with_unpaid_shipping_bill:body.force_ship_with_unpaid_shipping_bill,
        force_ship_reason:body.force_ship_reason }
      if (shipping) {
        delete body.force_ship_with_unpaid_shipping_bill
        delete body.force_ship_reason
      }
      await guardNativeOperation(db,path,req.body??{},async id=>{
        const lock=await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['oc:'+id])
        if (!lock.rows[0].acquired) conflict('Order is busy')
        if (shipping) override=await shippingGuard(db,'native_order',id,fields,actor?.actor_id,
          path.toLowerCase().endsWith('/shipments')?'ship':'fulfill','ocn_'+request+':'+id)
        ids.push(id)
      })
      if (!ids.length || res.destroyed) return []
      // Hold a durable slot for each member of a native write or batch.
      // Only the claim transaction needs a pool connection, not the handler.
      const staff=path.toLowerCase().startsWith('/admin/')
      const key=typeof req.body?.idempotency_key==='string'?req.body.idempotency_key:request
      const hash=sha256(JSON.stringify([req.method,path,req.body]))
      const {rows}=await db.query(`INSERT INTO d4u_order_action
        (id,business_env,order_id,actor_type,actor_id,request_key,request_hash,action,previous_version,state)
        SELECT 'ocn_'||$1||':'||o.id,$2,o.id,$3,$4,
          CASE WHEN cardinality($7::text[])=1 THEN $5 ELSE $5||':'||o.id END,$6,'native_write',o.version::text,'running'
        FROM "order" o WHERE o.id=ANY($7) AND o.deleted_at IS NULL RETURNING id`,
        [request,businessEnvironment(),staff?'staff':'customer',actor?.actor_id||'anonymous:'+request,key,hash,ids])
      if (rows.length!==ids.length) conflict('Native target changed')
      return rows.map(r=>r.id)
    }))
    if (!claims.length) {
      if (!res.destroyed) next()
      return
    }
    async function settle(state:string) {
      if (override && state==='applied' && res.statusCode>=200 && res.statusCode<300) {
        return accountDatabase(pool).run(work=>work.transaction(async db=>{
          const {rows}=await db.query(`UPDATE d4u_order_action SET state='applied',updated_at=clock_timestamp()
            WHERE id=ANY($1) AND state='running' AND action='native_write' RETURNING id`,[claims])
          if (rows.length) await recordShippingOverride(db,override)
        }))
      }
      await pool.query(`UPDATE d4u_order_action SET state=$2,updated_at=clock_timestamp()
        WHERE id=ANY($1) AND state='running' AND action='native_write'`,[claims,state])
    }
    if (res.destroyed) {
      await settle('rejected') // The native handler has not started.
      return
    }
    // Express next() returns before the async route settles. Its awaited
    // handler (or error handler) calls end even after a socket close. If the
    // process dies first, leave the durable slot for reconciliation.
    const end=res.end.bind(res)
    res.end=function(...args: Parameters<typeof end>) {
      const state=res.statusCode>=500?'uncertain':res.statusCode>=400?'rejected':'applied'
      void settle(state).then(()=>end(...args),()=>res.destroy())
      return res
    } as typeof res.end
    next()
  } catch (error) {
    if (error instanceof CustomizationError && error.code===AUTOMATIC_PSP_REFUND_DISABLED)
      res.status(403).json({code:error.code})
    else if (error instanceof UnpaidShippingBills) res.status(409).json(error.response())
    else if (error instanceof CustomizationError || (error as Row)?.code==='23505')
      res.status(409).json({code:'ORDER_ACTION_CONFLICT'})
    else res.status(503).json({code:'ORDER_SOURCE_UNAVAILABLE'})
  }
}
