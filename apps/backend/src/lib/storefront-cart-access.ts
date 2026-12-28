import { retireBeforeCartEdit } from '../modules/unified-payment/cart-edit'
import { blockedByUnified, cartKey, invoiceKey, withLegacyClaim } from '../modules/payment-shared/target'
import { CheckoutError, withCartLock } from '../modules/storefront-checkout/database'
import { requirePaymentDetails } from '../modules/storefront-checkout/payment-details'
import { database } from '../modules/payment-shared/security'
import type { AuthenticatedMedusaRequest, MedusaStoreRequest, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { buildOrderNotificationConsentRecord, parseAndNormalizePaymentPhone, parseAttributionV1, StorefrontInputError, type AttributionV1 } from '../shared/contracts'
import { validateAccountAccess } from './account-http'
import { hasActiveCategorySql, highCustomTree } from './storefront-categories'
import { standardVariant } from './storefront-pricing'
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
  const body = req.body as Record<string, unknown> | undefined
  const validatedBody = req.validatedBody as Record<string, unknown> | undefined
  for (const addressKey of ['shipping_address', 'billing_address'] as const) {
    const rawAddr = body?.[addressKey]
    if (!rawAddr || typeof rawAddr !== 'object' || Array.isArray(rawAddr)) continue
    const addr = rawAddr as Record<string, unknown>
    if (!Object.hasOwn(addr, 'phone') || addr.phone === undefined || addr.phone === null) continue
    if (typeof addr.phone !== 'string') {
      res.status(400).json({ code: 'INVALID_INPUT', message: 'Enter a valid phone number.' })
      return
    }
    if (!addr.phone.trim()) continue
    const countryCode = typeof addr.country_code === 'string' ? addr.country_code : undefined
    const parsedPhone = parseAndNormalizePaymentPhone(addr.phone, countryCode)
    if (!parsedPhone.ok) {
      res.status(400).json({ code: 'INVALID_INPUT', message: parsedPhone.error })
      return
    }
    addr.phone = parsedPhone.value.e164
    const validatedAddr = validatedBody?.[addressKey]
    if (validatedAddr && typeof validatedAddr === 'object' && !Array.isArray(validatedAddr)) {
      ;(validatedAddr as Record<string, unknown>).phone = parsedPhone.value.e164
    }
  }
  const metadata = (req.body as { metadata?: Record<string,unknown> })?.metadata
  if (!metadata) return next()
  if (Object.hasOwn(metadata,'checkout_note') && (typeof metadata.checkout_note!=='string' ||
      metadata.checkout_note.length>500 || /[<>\u0000]/.test(metadata.checkout_note))) {
    res.status(400).json({code:'INVALID_INPUT'})
    return
  }
  if (Object.hasOwn(metadata,'order_notification_consent')) {
    const rawConsent = metadata.order_notification_consent
    const granted = typeof rawConsent === 'boolean'
      ? rawConsent
      : (rawConsent && typeof rawConsent === 'object' && !Array.isArray(rawConsent) && typeof (rawConsent as Record<string,unknown>).granted === 'boolean')
        ? (rawConsent as Record<string,unknown>).granted as boolean
        : null
    if (granted === null) {
      res.status(400).json({code:'INVALID_INPUT'})
      return
    }
    const normalizedConsent = buildOrderNotificationConsentRecord(granted, { sourcePath: '/checkout' })
    metadata.order_notification_consent = normalizedConsent
    const validated = (req.validatedBody as {metadata?: Record<string,unknown>} | undefined)?.metadata
    if (validated) validated.order_notification_consent = normalizedConsent
  }
  if (Object.keys(metadata).some(k => /^(?:d4u_ledger_authority|order_kind|custom_order_id|source|legacy_id|is_invoice|no_ocean_limit|woo_compat|source_type|is_crm_order|is_respond_order|_wc_order_attribution_source_type|_crm|_respond|_payment_link_token|_cus365d_fee_id|_cus365d_fee_key|_?payment_stage|(?:pa_)?payment-type)$|^(?:d4u_custom_|d4u_cart_merge_|invoice_|woo_mobile_)/i.test(k))) {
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

async function variantAccessError(db: Connection, ids: string[], channel?: string) {
  if (!ids.length) return
  const {rows} = await db.query(`WITH RECURSIVE ${highCustomTree}
    SELECT v.title,v.metadata,v.sku,p.metadata AS product_metadata,${hasActiveCategorySql('p.id')},spec.pricing_mode,
      EXISTS (SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
        WHERE pc.product_id=p.id) AS is_high_custom,
      EXISTS (SELECT 1 FROM product_sales_channel sc WHERE sc.product_id=p.id
        AND sc.sales_channel_id=$2 AND sc.deleted_at IS NULL) AS in_channel,
      ARRAY(SELECT jsonb_build_object('value',val.value,'option',jsonb_build_object('title',opt.title))
        FROM product_variant_option vo JOIN product_option_value val ON val.id=vo.option_value_id AND val.deleted_at IS NULL
        JOIN product_option opt ON opt.id=val.option_id AND opt.deleted_at IS NULL WHERE vo.variant_id=v.id) AS options
    FROM product_variant v JOIN product p ON p.id=v.product_id AND p.deleted_at IS NULL
    LEFT JOIN d4u_custom_product_spec spec ON spec.product_id=p.id AND spec.deleted_at IS NULL
    WHERE v.id=ANY($1::text[]) AND v.deleted_at IS NULL`,[ids,channel ?? null])
  if (channel && rows.some(r=>!r.in_channel)) return 'CART_SALES_CHANNEL_MISMATCH'
  if (rows.some(r=>!standardVariant(r,{metadata:r.product_metadata,is_high_custom:r.is_high_custom,has_native_categories:r.has_native_categories,
    product_spec:r.pricing_mode && {pricing_mode:r.pricing_mode}}))) return 'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'
}

export async function verifyCartCreationChannel(req: MedusaRequest, res: MedusaResponse, next: ()=>void) {
  const channels = (req as MedusaStoreRequest).publishable_key_context?.sales_channel_ids
  const body = req.body as {sales_channel_id?:string; items?:{variant_id:string}[]}
  const channel = body?.sales_channel_id ?? (channels?.length===1 ? channels[0] : undefined)
  if (!channels?.length || (channel && !channels.includes(channel))) { res.status(403).json({code:'SALES_CHANNEL_REQUIRED'}); return }
  if (Array.isArray(body?.items)) {
    const code = await variantAccessError(database(process.env.DATABASE_URL!),body.items.map(i=>i?.variant_id),channel)
    if (code) { res.status(409).json({code}); return }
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
      (req.headers['x-unified-sales-channel'] && req.headers['x-unified-sales-channel']!==cart.sales_channel_id) ||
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
  if (req.method === 'POST' && /\/line-items(?:\/[^/]+)?\/?$/i.test(req.originalUrl.split('?')[0])) {
    const variantId = req.params.line_id && (body as {quantity?:number})?.quantity !== 0
      ? (await db.query('SELECT variant_id FROM cart_line_item WHERE cart_id=$1 AND id=$2 AND deleted_at IS NULL',[id,req.params.line_id])).rows[0]?.variant_id
      : body?.variant_id
    if (typeof variantId === 'string') {
      const code = await variantAccessError(db,[variantId],cart.sales_channel_id)
      if (code) return [409,code] as const
    }
  }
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
export async function managedCheckoutError(db: Connection, key: string, source: 'cart' | 'collection') {
  const cart=source==='cart'?key:await collectionCart(db,key)
  if (cart && await blockedByUnified(db,[cartKey(cart)])) return 'PAYMENT_IN_PROGRESS'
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

export async function hasNativeSession(db:Connection,id:string) {
  return !!(await db.query(`SELECT 1 FROM cart_payment_collection c JOIN payment_session s
    ON s.payment_collection_id=c.payment_collection_id AND s.deleted_at IS NULL
    WHERE c.cart_id=$1 AND c.deleted_at IS NULL LIMIT 1`,[id])).rows.length
}

export async function hasActiveNativeSession(db:Connection,id:string) {
  return !!(await db.query(`SELECT 1 FROM cart_payment_collection c JOIN payment_session s
    ON s.payment_collection_id=c.payment_collection_id AND s.deleted_at IS NULL
    WHERE c.cart_id=$1 AND c.deleted_at IS NULL AND s.status NOT IN ('canceled','error') LIMIT 1`,[id])).rows.length
}

// Both account transfer and Store edits can refresh a collection. Run
// retirement before either the customer lock or the cart edit barrier.
export async function prepareCartEdit(req:MedusaRequest,id:string) {
  const pool=database(process.env.DATABASE_URL!)
  if (!await hasNativeSession(pool,id)) return
  const error=await cartAccessError(req,id,pool)
  if (error) throw new CheckoutError(error[0],error[1])
  await retireBeforeCartEdit(pool,req.scope,id)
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
    const cutover=source==='path' && process.env.UNIFIED_PAYMENT_CART_ENABLED==='true'
    const execute = async (db: Connection) => {
      if (source === 'collection' && await collectionCart(db,req.params.id) !== id)
        return res.status(409).json({code:'CART_CHANGED'})
      if (id) {
        const error = await cartAccessError(req,id,db)
        if (error) return res.status(error[0]).json({code:error[1]})
        // A legacy writer could have won the interval between the preflight and this lock.
        if (cutover && await hasNativeSession(db,id))
          return res.status(409).json({code:'LEGACY_PAYMENT_IN_PROGRESS'})
        if (source !== 'path') {
          // Native cart collections, session creation/update and completion can
          // bypass the managed attempts endpoint. Leave unlinked invoices alone.
          const { data: [cart] } = await req.scope.resolve('query').graph({
            entity: 'cart', filters: { id },
            fields: ['email', 'shipping_address.*', 'billing_address.*', 'shipping_methods.shipping_option_id'],
          })
          requirePaymentDetails(cart)
        }
      }
      if (source === 'complete' || source === 'collection') {
        const code = await managedCheckoutError(db,req.params.id,source === 'complete' ? 'cart' : 'collection')
        if (code) return res.status(409).json({code})
        const pool=database(process.env.DATABASE_URL!)
        const busy=():never=>{throw new CheckoutError(409,'PAYMENT_IN_PROGRESS')}
        if (!id && source==='collection') {
          const {rows:[order]}=await pool.query('SELECT order_id FROM order_payment_collection WHERE payment_collection_id=$1 AND deleted_at IS NULL',[req.params.id])
          if (order) return withLegacyClaim(pool,invoiceKey(order.order_id),busy,()=>write(req,res,db))
        }
      }
      return write(req,res,db)
    }
    try {
      if (!id && source==='collection') return await execute(database(process.env.DATABASE_URL!))
      if (typeof id !== 'string' || !id) return res.status(400).json({code:'INVALID_INPUT'})
      if (cutover) await prepareCartEdit(req,id)
      return await withCartLock(id,execute,source!=='path')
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
