import { database } from '../modules/payment-shared/security'
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { parseAttributionV1, StorefrontInputError } from '../shared/contracts'
import { validateAccountAccess } from './account-http'

export async function validateCartBearer(req: MedusaRequest, res: MedusaResponse, next: (err?: unknown) => void) {
  const identity = (req as AuthenticatedMedusaRequest).auth_context
  if (!/^Bearer\b/i.test(req.headers.authorization ?? '') && identity?.actor_type !== 'customer') return next()
  if (!identity?.actor_id || identity.actor_type !== 'customer') {
    res.status(401).json({ code: 'AUTH_REQUIRED' })
    return
  }
  return validateAccountAccess()(req,res,next)
}

export function protectCartMetadata(req: MedusaRequest, res: MedusaResponse, next: (err?: unknown) => void) {
  const metadata = (req.body as { metadata?: Record<string,unknown> })?.metadata
  if (!metadata) return next()
  if (Object.keys(metadata).some(k => /^(?:d4u_ledger_authority|order_kind|custom_order_id|source|legacy_id|is_invoice|no_ocean_limit|woo_compat|source_type|is_crm_order|is_respond_order)$|^(?:d4u_custom_|invoice_)/i.test(k))) {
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

// Storefront-managed sessions can only be replaced or completed through the
// capability-bearing facade. Verified gateway webhooks call native workflows directly.
export async function protectManagedCheckout(req: MedusaRequest, res: MedusaResponse, next: (err?:unknown)=>void) {
  const key = req.params.id
  const byCart = /\/store\/carts\//i.test(req.originalUrl)
  try {
    const {rows} = await database(process.env.DATABASE_URL!).query(`SELECT 1 FROM d4u_storefront_checkout_attempt
      WHERE ${byCart ? 'cart_id' : 'payment_collection_id'}=$1 AND deleted_at IS NULL AND state NOT IN ('declined','cancelled') LIMIT 1`,[key])
    if (rows.length) { res.status(409).json({code:'USE_CHECKOUT_ATTEMPT'}); return }
    next()
  } catch(err) { next(err) }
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
