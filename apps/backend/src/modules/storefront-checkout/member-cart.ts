import { openCartSelector } from '../../lib/storefront-order-source'
import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { defaultStoreCartFields } from '@medusajs/medusa/api/store/carts/query-config'
import { refreshCartItemsWorkflowId, transferCartCustomerWorkflowId } from '@medusajs/medusa/core-flows'
import type { ActiveCartResponse, AttributionV1, CartBindResponse } from '../../shared/contracts'
import { hasActiveNativeSession, hasNativeSession, mergeCartAttribution } from '../../lib/storefront-cart-access'
import { retireTerminalCartSessions } from '../unified-payment/cart-edit'
import type { AccountWork } from '../customer-account/database'
import type { Connection } from '../customization/store'
import { CheckoutError, lockCart } from './database'
import { planCartMerge } from './cart-merge'

// Medusa's Store HTTP parser translates prefix stars to graph relation syntax.
const cartFields = defaultStoreCartFields.map(field=>field.startsWith('*') ? field.slice(1)+'.*' : field)

interface CartHeader {
  id: string
  sales_channel_id: string
  region_id: string | null
  currency_code: string
  customer_id: string | null
  email: string | null
  has_account: boolean | null
  deleted_at: Date | null
  retired_to: string | null
  pending: string[] | null
  attribution: AttributionV1 | null
  in_checkout: boolean
}

// Never change the contents behind an outstanding provider authorization.
// A verified order link also excludes carts whose completed_at write is pending.
const unconverted = `c.completed_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM order_cart oc WHERE oc.cart_id=c.id AND oc.deleted_at IS NULL)`
const inCheckout = `EXISTS (SELECT 1 FROM d4u_storefront_checkout_attempt a
    WHERE a.cart_id=c.id AND a.deleted_at IS NULL AND a.state NOT IN ('declined','cancelled','expired'))
  OR EXISTS (SELECT 1 FROM cart_payment_collection cp JOIN payment_session s
    ON s.payment_collection_id=cp.payment_collection_id AND s.deleted_at IS NULL
    WHERE cp.cart_id=c.id AND cp.deleted_at IS NULL AND s.status NOT IN ('canceled','error'))`

async function cartHeader(db: Connection, id: string, channels: string[], forUpdate = false) {
  const {rows:[cart]} = await db.query<CartHeader>(`SELECT c.id,c.sales_channel_id,c.region_id,c.currency_code,
      c.customer_id,c.email,u.has_account,c.deleted_at,c.metadata->>'d4u_cart_merge_into' AS retired_to,
      c.metadata->'d4u_cart_merge_pending' AS pending,c.metadata->'d4u_attribution_v1' AS attribution,
      (${inCheckout}) AS in_checkout
    FROM cart c LEFT JOIN customer u ON u.id=c.customer_id AND u.deleted_at IS NULL
    WHERE c.id=$1 AND c.sales_channel_id=ANY($2::text[]) AND ${unconverted}
    AND (c.deleted_at IS NULL OR c.metadata ? 'd4u_cart_merge_into')
    AND (c.customer_id IS NULL OR u.has_account IS NOT NULL) ${forUpdate ? 'FOR UPDATE OF c' : ''}`,[id,channels])
  return cart
}

async function candidates(db: Connection, actor: string, channels: string[], guest?: CartHeader) {
  const {rows} = await db.query<{id:string}>(`SELECT c.id FROM cart c
    WHERE c.customer_id=$1 AND c.sales_channel_id=ANY($2::text[]) AND c.deleted_at IS NULL AND ${unconverted}
    AND EXISTS (SELECT 1 FROM cart_line_item i WHERE i.cart_id=c.id AND i.deleted_at IS NULL AND i.quantity>0)
    AND NOT (${inCheckout})
    ${guest ? 'AND c.id<>$3 AND c.currency_code=$4 AND c.region_id IS NOT DISTINCT FROM $5' : ''}
    ORDER BY c.updated_at DESC,c.id DESC`,guest
    ? [actor,[guest.sales_channel_id],guest.id,guest.currency_code,guest.region_id] : [actor,channels])
  return rows
}

function checkOwner(cart: CartHeader | undefined, actor: string): asserts cart is CartHeader {
  if (!cart) throw new CheckoutError(404,'CART_NOT_FOUND')
  if (cart.has_account && cart.customer_id !== actor) throw new CheckoutError(409,'CART_OWNERSHIP_CONFLICT')
}

export async function memberCarts(db: AccountWork, scope: MedusaContainer, actor: string, channels: string[]) {
  const query = scope.resolve('query')
  const {data:[customer]} = await query.graph({entity:'customer',filters:{id:actor},fields:['id','email','has_account','groups.id']})
  if (customer?.id !== actor || customer.has_account !== true) throw new CheckoutError(401,'AUTH_REQUIRED')
  if (!channels.length) throw new CheckoutError(403,'SALES_CHANNEL_REQUIRED')

  // A legacy session may have appeared after the source preflight, or be
  // attached to a different candidate. Never invoke its provider on refresh,
  // but safely clear leftover terminal (canceled/error) sessions offline.
  const ensureNoNativeSession = async (id:string) => {
    if (process.env.UNIFIED_PAYMENT_CART_ENABLED!=='true') return true
    if (await hasActiveNativeSession(db,id)) return false
    if (!await hasNativeSession(db,id)) return true
    try {
      await retireTerminalCartSessions(db,scope,id)
      return !await hasNativeSession(db,id)
    } catch {
      return false
    }
  }

  // The native force-refresh runs on independent connections. A durable marker
  // fences checkout until prices, tax, promotions, shipping and payment totals
  // are current. A crash or timeout retries only the refresh, never the union.
  async function refresh(id: string, codes: string[]) {
    if (!await ensureNoNativeSession(id)) throw new CheckoutError(409,'LEGACY_PAYMENT_IN_PROGRESS')
    const {data} = codes.length ? await query.graph({entity:'promotion',fields:['code'],filters:{code:codes}}) : {data:[]}
    const promo_codes = codes.filter(code=>data.some(p=>p.code===code))
    await scope.resolve(Modules.WORKFLOW_ENGINE).run(refreshCartItemsWorkflowId,{
      input:{cart_id:id,force_refresh:true,promo_codes},
    })
    // Medusa mergeMetadata removes keys whose patch value is the empty string.
    const updated = await scope.resolve(Modules.CART).updateCarts(openCartSelector(id,{customer_id:actor}),
      {metadata:{d4u_cart_merge_pending:''}})
    if (updated.length !== 1) throw new CheckoutError(409,'CART_CHANGED')
  }

  async function project(id: string, extraFields: string[] = []) {
    const fields = [...new Set([...cartFields,'customer_id','shipping_methods.name',...extraFields])]
    const {data:[cart]} = await query.graph({entity:'cart',filters:{id,customer_id:actor},fields})
    if (!cart || cart.id !== id || cart.customer_id !== actor || cart.completed_at ||
        !channels.includes(cart.sales_channel_id!)) throw new CheckoutError(404,'CART_NOT_FOUND')
    return {cart_id:id,cart}
  }

  async function active(): Promise<ActiveCartResponse> {
    for (const {id} of await candidates(db,actor,channels)) {
      await lockCart(db,id,true)
      const cart = await cartHeader(db,id,channels)
      if (!cart || cart.deleted_at || cart.customer_id!==actor || cart.in_checkout) continue
      if (cart.pending) {
        await lockCart(db,id)
        await refresh(id,cart.pending)
      }
      const result = await project(id)
      if (result.cart.items?.length) return result
    }
    return {cart_id:null,cart:null}
  }

  async function merge(guest: CartHeader, id: string) {
    await lockCart(db,id)
    const member = await cartHeader(db,id,[guest.sales_channel_id])
    if (!member || member.deleted_at || member.customer_id!==actor || member.in_checkout || !await ensureNoNativeSession(id)) return
    if (member.pending) await refresh(id,member.pending)
    return db.transaction(async tx=>{
      const source = await cartHeader(tx,guest.id,channels,true)
      checkOwner(source,actor)
      const dest = await cartHeader(tx,id,[source.sales_channel_id],true)
      if (source.deleted_at || source.has_account || source.in_checkout) throw new CheckoutError(409,'CART_CHANGED')
      if (!dest || dest.deleted_at || dest.customer_id!==actor || dest.in_checkout ||
          dest.currency_code!==source.currency_code || dest.region_id!==source.region_id) return

      const plan = await planCartMerge(tx,scope,{...dest,customer},guest.id)
      if (!plan.hasMemberItems) return
      const {data} = await query.graph({entity:'cart',filters:{id:[guest.id,id]},
        fields:['id','promotions.code','promotions.is_automatic']})
      const manualCodes = (cartId: string) => data.find(c=>c.id===cartId)?.promotions
        ?.flatMap(p=>p?.code && !p.is_automatic ? [p.code] : []) ?? []
      const local = manualCodes(guest.id)
      const codes = local.length ? local : manualCodes(id)
      const attribution = mergeCartAttribution(dest.attribution,mergeCartAttribution(source.attribution,{}))
      const metadata = {d4u_cart_merge_pending:codes,
        ...(Object.keys(attribution).length && {d4u_attribution_v1:attribution})}

      // Atomic merge exception (Medusa 2.23). The Cart module accepts a
      // MikroORM transaction manager, not the pg client holding both cart
      // and line FOR UPDATE locks. Independent module calls would wait on
      // these locks or expose moved lines before guest retirement. Keep
      // only the move, retirement and refresh fence in this transaction.
      await tx.query(`UPDATE cart_line_item i SET cart_id=$1,quantity=x.quantity,updated_at=now()
        FROM jsonb_to_recordset($2::jsonb) AS x(id text,quantity integer)
        WHERE i.id=x.id AND i.deleted_at IS NULL`,[id,JSON.stringify(plan.changes)])
      await tx.query(`UPDATE cart_line_item SET deleted_at=now(),updated_at=now()
        WHERE cart_id=ANY($1::text[]) AND deleted_at IS NULL AND NOT(id=ANY($2::text[]))`,
        [[id,guest.id],plan.changes.map(x=>x.id)])
      await tx.query(`UPDATE cart SET customer_id=$2,deleted_at=now(),updated_at=now(),
        metadata=jsonb_build_object('d4u_cart_merge_into',$3::text) WHERE id=$1`,[guest.id,actor,id])
      await tx.query(`UPDATE cart SET updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||$2::jsonb WHERE id=$1`,
        [id,JSON.stringify(metadata)])
      return {codes,summary:plan.summary}
    })
  }

  async function bind(id: string, fields: string[], additional_data?: Record<string,unknown>): Promise<CartBindResponse> {
    await lockCart(db,id)
    const cart = await cartHeader(db,id,channels)
    checkOwner(cart,actor)
    if (cart.customer_id===actor) {
      let current = cart
      if (cart.deleted_at) {
        if (!cart.retired_to) throw new CheckoutError(404,'CART_NOT_FOUND')
        await lockCart(db,cart.retired_to)
        current = await cartHeader(db,cart.retired_to,[cart.sales_channel_id])
        if (!current || current.deleted_at || current.customer_id!==actor) throw new CheckoutError(404,'CART_NOT_FOUND')
      }
      if (current.pending) await refresh(current.id,current.pending)
      if (!current.in_checkout && !current.email?.trim() && typeof customer.email === 'string' && customer.email.trim()) {
        await scope.resolve(Modules.CART).updateCarts(openCartSelector(current.id,
          {customer_id:actor,email:current.email}), {email:customer.email.trim()})
      }
      return {...await project(current.id,fields),merged:false}
    }
    if (cart.deleted_at) throw new CheckoutError(404,'CART_NOT_FOUND')
    if (cart.in_checkout || !await ensureNoNativeSession(id)) throw new CheckoutError(409,'CHECKOUT_ALREADY_IN_PROGRESS')
    for (const candidate of await candidates(db,actor,channels,cart)) {
      const result = await merge(cart,candidate.id)
      if (!result) continue
      await refresh(candidate.id,result.codes)
      return {...await project(candidate.id,fields),merged:true,merged_from_cart_id:id,merge_summary:result.summary}
    }
    await scope.resolve(Modules.WORKFLOW_ENGINE).run(transferCartCustomerWorkflowId,{input:{id,customer_id:actor,additional_data}})
    return {...await project(id,fields),merged:false}
  }
  return {active,bind}
}
