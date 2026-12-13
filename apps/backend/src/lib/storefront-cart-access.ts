import { CheckoutError, withCartLock } from '../modules/storefront-checkout/database'
import { database } from '../modules/payment-shared/security'
import type { AuthenticatedMedusaRequest, MedusaStoreRequest, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { parseAttributionV1, StorefrontInputError, type AttributionV1 } from '../shared/contracts'
import { validateAccountAccess } from './account-http'
import { standardCartItemsEligible } from './catalog-checkout'
import type { Connection } from '../modules/customization/store'
import { authenticate } from '@medusajs/framework/http'

export async function validateCartBearer(req: MedusaRequest, res: MedusaResponse, next: (err?: unknown) => void) {
  const identity = (req as AuthenticatedMedusaRequest).auth_context
  if (/^Bearer\b/i.test(req.headers.authorization ?? '')) {
    // Store auth also accepts sessions and prioritizes those over the header.
    // Verify the bearer independently before using its identity or revocation state.
    return authenticate('customer','bearer')(req,res,err=>err ? next(err) : validateAccountAccess()(req,res,next))
  }
  return identity?.actor_type === 'customer' ? validateAccountAccess()(req,res,next) : next()
}

export function protectCartMetadata(req: MedusaRequest, res: MedusaResponse, next: (err?: unknown) => void) {
  const metadata = (req.body as { metadata?: Record<string,unknown> })?.metadata
  if (!metadata) return next()
  if (Object.keys(metadata).some(k => /^(?:d4u_ledger_authority|order_kind|custom_order_id|source|legacy_id|is_invoice|no_ocean_limit|woo_compat|source_type|is_crm_order|is_respond_order)$|^(?:d4u_custom_|d4u_cart_merge_|invoice_)/i.test(k))) {
    res.status(400).json({code:'INVALID_INPUT'})
    return
  }
  try {
    if (Object.hasOwn(metadata,'d4u_attribution_v1')) {
      const attribution = parseAttributionV1(metadata.d4u_attribution_v1)
      metadata.d4u_attribution_v1 = attribution
      const validated = (req.validatedBody as {metadata?: Record<string,unknown>} | undefined)?.metadata
      if (validated) validated.d4u_attribution_v1 = attribution
    }
    next()
  } catch (err) {
    if (!(err instanceof StorefrontInputError)) return next(err)
    res.status(400).json({code:'INVALID_INPUT'})
  }
}

export function cartOwnerConflict(cart: { customer_id?: string | null; customer?: { has_account?: boolean } | null }, actor?: string) {
  return !!cart.customer_id && cart.customer?.has_account === true && cart.customer_id !== actor
}

async function variantsOutsideChannel(db: Connection, ids: string[], channel: string) {
  if (!ids.length) return false
  const {rows} = await db.query(`SELECT 1 FROM product_variant v WHERE v.id=ANY($1::text[]) AND v.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM product_sales_channel sc WHERE sc.product_id=v.product_id AND sc.sales_channel_id=$2 AND sc.deleted_at IS NULL)
    LIMIT 1`,[ids,channel])
  return rows.length > 0
}

export async function verifyCartCreationChannel(req: MedusaRequest, res: MedusaResponse, next: ()=>void) {
  const channels = (req as MedusaStoreRequest).publishable_key_context?.sales_channel_ids
  const body = req.body as {sales_channel_id?:string; items?:{variant_id:string}[]}
  const channel = body?.sales_channel_id ?? (channels?.length===1 ? channels[0] : undefined)
  if (!channels?.length || (channel && !channels.includes(channel))) { res.status(403).json({code:'SALES_CHANNEL_REQUIRED'}); return }
  if (channel && Array.isArray(body?.items) && await variantsOutsideChannel(database(process.env.DATABASE_URL!),body.items.map(i=>i.variant_id),channel)) {
    res.status(409).json({code:'CART_SALES_CHANNEL_MISMATCH'}); return
  }
  next()
}

export async function cartAccessError(req: MedusaRequest, id: string, db: Connection = database(process.env.DATABASE_URL!)) {
  const bind = req.method==='POST' && /^\/store\/carts\/[^/]+\/customer\/?$/i.test(req.originalUrl.split('?')[0])
  const {rows:[cart]} = await db.query(`SELECT c.sales_channel_id,c.customer_id,c.deleted_at,u.has_account,
      c.metadata ? 'd4u_cart_merge_pending' AS pending FROM cart c
    LEFT JOIN customer u ON u.id=c.customer_id AND u.deleted_at IS NULL WHERE c.id=$1
    AND (c.deleted_at IS NULL OR c.metadata ? 'd4u_cart_merge_into')`,[id])
  const channels = (req as MedusaStoreRequest).publishable_key_context?.sales_channel_ids
  if (!cart?.sales_channel_id || !channels?.includes(cart.sales_channel_id) ||
      (cart.customer_id && cart.has_account == null)) return [404,'CART_NOT_FOUND'] as const
  // A stale read queued during sign-in must not erase the new cart cookie.
  // Only the bind endpoint can resolve a retired ID, after checking ownership.
  if (cart.deleted_at && !bind) return [404,'CART_RETIRED'] as const
  if (cart.has_account) {
    const actor = (req as AuthenticatedMedusaRequest).auth_context
    if (!/^Bearer\s+\S+/i.test(req.headers.authorization ?? '') || actor?.actor_type !== 'customer' || !actor.actor_id)
      return [401,'AUTHENTICATION_REQUIRED'] as const
    if (actor.actor_id !== cart.customer_id) return [bind ? 409 : 403,'CART_OWNERSHIP_CONFLICT'] as const
  }
  if (cart.pending && !bind) return [409,'CART_REFRESH_REQUIRED'] as const
  const body = req.body as {sales_channel_id?: string | null; variant_id?:string}
  if (body && Object.hasOwn(body,'sales_channel_id') && cart.sales_channel_id !== body.sales_channel_id)
    return [409,'CART_SALES_CHANNEL_MISMATCH'] as const
  if (req.method === 'POST' && /\/line-items\/?$/i.test(req.originalUrl.split('?')[0]) &&
      typeof body?.variant_id === 'string' && await variantsOutsideChannel(db,[body.variant_id],cart.sales_channel_id))
    return [409,'CART_SALES_CHANNEL_MISMATCH'] as const
}

export function requireCartAccess(source: 'path' | 'query' | 'body' | 'collection') {
  return async (req: MedusaRequest, res: MedusaResponse, next: (err?:unknown)=>void) => {
    try {
      let id: unknown
      if (source === 'collection') {
        id = await collectionCart(database(process.env.DATABASE_URL!), req.params.id)
      } else if (source === 'path') id = req.params.id
      else id = (source === 'query' ? req.query : req.body as Record<string,unknown>)?.cart_id
      if (id === undefined && source !== 'path') return next()
      if (typeof id !== 'string' || !id) { res.status(400).json({code:'INVALID_INPUT'}); return }
      const error = await cartAccessError(req,id)
      if (error) { res.status(error[0]).json({code:error[1]}); return }
      next()
    } catch (err) { next(err) }
  }
}

// Historical carts can contain a private path in just one of the touches.
function persistedTouch(key: keyof AttributionV1, touch: unknown) {
  try {
    return parseAttributionV1({[key]:touch})[key]
  } catch (error) {
    if (!(error instanceof StorefrontInputError)) throw error
    return undefined
  }
}

// The update route holds the cart advisory lock through Medusa's independent
// workflow transaction. A waiting writer sees the last committed first touch.
export function mergeCartAttribution(previous: Partial<Record<keyof AttributionV1,unknown>> | null, incoming: AttributionV1): AttributionV1 {
  const first = persistedTouch('first_touch',previous?.first_touch) ?? incoming.first_touch
  const oldLast = persistedTouch('last_touch',previous?.last_touch), nextLast = incoming.last_touch
  const last = !oldLast || (nextLast?.captured_at && (!oldLast.captured_at ||
    Date.parse(nextLast.captured_at) > Date.parse(oldLast.captured_at))) ? nextLast : oldLast
  return {...(first && {first_touch:first}),...(last && {last_touch:last})}
}

// Storefront-managed sessions can only be replaced or completed through the
// capability-bearing facade. Verified gateway webhooks call native workflows directly.
async function managedCheckoutError(db: Connection, key: string, source: 'cart' | 'collection') {
  const {rows} = await db.query(`SELECT 1 FROM d4u_storefront_checkout_attempt
    WHERE ${source === 'cart' ? 'cart_id' : 'payment_collection_id'}=$1 AND deleted_at IS NULL AND state NOT IN ('declined','cancelled') LIMIT 1`,[key])
  if (rows.length) return 'USE_CHECKOUT_ATTEMPT'
  if (!await standardCartItemsEligible(db,key,source)) return 'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'
}

async function collectionCart(db: Connection, id: string): Promise<string | undefined> {
  const {rows} = await db.query(
    'SELECT cart_id FROM cart_payment_collection WHERE payment_collection_id=$1 AND deleted_at IS NULL',[id])
  return rows[0]?.cart_id
}

// Express next() does not await the route, and a disconnected client can close
// before a workflow commits. Hold the lock around the handler promise itself.
// Single-cart writers never enter the member -> source -> target bind path.
export function cartWriteRoute<Req extends MedusaRequest<any,any>, Res extends MedusaResponse<any>>(
  write: (req: Req, res: Res, db: Connection) => Promise<unknown>,
  source: 'path' | 'complete' | 'body' | 'collection' = 'path'
) {
  return async (req: Req, res: Res) => {
    const id = source === 'collection' ? await collectionCart(database(process.env.DATABASE_URL!),req.params.id)
      : source === 'body' ? req.body?.cart_id : req.params.id
    const execute = async (db: Connection) => {
      if (source === 'collection' && await collectionCart(db,req.params.id) !== id)
        return res.status(409).json({code:'CART_CHANGED'})
      if (id) {
        const error = await cartAccessError(req,id,db)
        if (error) return res.status(error[0]).json({code:error[1]})
      }
      if (source === 'complete' || source === 'collection') {
        const code = await managedCheckoutError(db,req.params.id,source === 'complete' ? 'cart' : 'collection')
        if (code) return res.status(409).json({code})
      }
      return write(req,res,db)
    }
    // Invoice payment collections have no associated cart.
    if (!id && source === 'collection') return execute(database(process.env.DATABASE_URL!))
    if (typeof id !== 'string' || !id) return res.status(400).json({code:'INVALID_INPUT'})
    try {
      return await withCartLock(id,execute)
    } catch (error) {
      if (error instanceof CheckoutError) return res.status(error.status).json({code:error.code})
      throw error
    }
  }
}

// Native projections can include the signed fields. Keep those available to
// the capability-bearing facade without mutating native DTOs or legacy data.
function publicCollection(collection: any) {
  const copy = {...collection}
  for (const key of ['payment_sessions','payments']) {
    if (!Array.isArray(collection[key])) continue
    copy[key] = collection[key].map(session=>{
      if (session?.data?.return_profile !== 'next_storefront' && !session?.data?.binding?.attempt_ref) return session
      const {data,context,...publicSession} = session
      return publicSession
    })
  }
  return copy
}
export function protectSessionProjection(_req: MedusaRequest, res: MedusaResponse, next: ()=>void) {
  const send = res.json.bind(res)
  res.json = (body: any) => {
    if (body?.payment_collection) return send({...body,payment_collection:publicCollection(body.payment_collection)})
    for (const key of ['cart','parent']) {
      const cart = body?.[key]
      if (cart?.payment_collection) return send({...body,[key]:{...cart,payment_collection:publicCollection(cart.payment_collection)}})
    }
    const publicOrder = (order: any) => Array.isArray(order?.payment_collections)
      ? {...order,payment_collections:order.payment_collections.map(publicCollection)} : order
    if (body?.order) return send({...body,order:publicOrder(body.order)})
    if (Array.isArray(body?.orders)) return send({...body,orders:body.orders.map(publicOrder)})
    return send(body)
  }
  next()
}
