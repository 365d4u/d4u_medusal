import { freezeCartContact } from '../modules/payment-shared/payment-contact'
import { recordCartSource } from './storefront-order-source'
import { accountDatabase } from '../modules/customer-account/database'
import { checkStandardItem, reserveSales } from '../modules/storefront-checkout/holds'
import { importedStockAvailable, standardVariant } from './storefront-pricing'
import { hasActiveCategorySql, highCustomTree } from './storefront-categories'
import type { Connection } from '../modules/customization/store'
import {database} from '../modules/payment-shared/security'
import {MedusaError} from '@medusajs/framework/utils'
import { container } from '@medusajs/framework'
import type { MedusaContainer } from '@medusajs/framework/types'
import { checkoutVariants } from '../modules/storefront-checkout/variants'
import { CheckoutError } from '../modules/storefront-checkout/database'

type StandardCartLine = {
 cart_id: string; product_id: string | null; variant_id: string | null; unit_price: string; quantity: number
 status: string | null; title: string | null; sku: string | null; product_metadata: Record<string,any> | null
 pricing_mode: string | null; variant_metadata: Record<string,any> | null; allow_backorder: boolean; manage_inventory: boolean; has_native_categories: boolean; is_high_custom: boolean; in_cart_channel: boolean
 options: {value:string; option:{title:string}}[]
 currency_code?: string; managed_checkout?: boolean
}

async function standardCartLines(db: Connection, key: string, source: 'cart' | 'collection' | 'session') {
 const link = source==='cart' ? '' : 'JOIN cart_payment_collection cp ON cp.cart_id=i.cart_id AND cp.deleted_at IS NULL'
 const session = source==='session' ? 'JOIN payment_session s ON s.payment_collection_id=cp.payment_collection_id AND s.deleted_at IS NULL' : ''
 const selector = {cart:'i.cart_id',collection:'cp.payment_collection_id',session:'s.id'}[source]
 const {rows} = await db.query<StandardCartLine>(`WITH RECURSIVE ${highCustomTree}
   SELECT i.quantity,i.cart_id,i.product_id,i.unit_price,spec.pricing_mode,p.status,p.metadata AS product_metadata,${hasActiveCategorySql('p.id')},
     v.id AS variant_id,v.metadata AS variant_metadata,v.title,v.sku,v.allow_backorder,v.manage_inventory,
     (c.sales_channel_id IS NULL OR EXISTS(SELECT 1 FROM product_sales_channel sc WHERE sc.product_id=p.id
       AND sc.sales_channel_id=c.sales_channel_id AND sc.deleted_at IS NULL)) AS in_cart_channel,
     ${source==='session' ? `s.currency_code, EXISTS(SELECT 1 FROM d4u_storefront_checkout_attempt a WHERE a.cart_id=i.cart_id
       AND a.deleted_at IS NULL AND a.state IN ('initiating','awaiting_provider','verifying','captured_order_pending')) AS managed_checkout,` : ''}
     EXISTS(SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
       WHERE pc.product_id=p.id) AS is_high_custom,
     ARRAY(SELECT jsonb_build_object('value',val.value,'option',jsonb_build_object('title',opt.title))
       FROM product_variant_option vo JOIN product_option_value val ON val.id=vo.option_value_id AND val.deleted_at IS NULL
       JOIN product_option opt ON opt.id=val.option_id AND opt.deleted_at IS NULL WHERE vo.variant_id=v.id) AS options
   FROM cart_line_item i JOIN cart c ON c.id=i.cart_id AND c.deleted_at IS NULL
   ${link} ${session} LEFT JOIN product_variant v ON v.id=i.variant_id AND v.deleted_at IS NULL
   LEFT JOIN product p ON p.id=v.product_id AND p.id=i.product_id AND p.deleted_at IS NULL
   LEFT JOIN d4u_custom_product_spec spec ON spec.product_id=p.id AND spec.deleted_at IS NULL
   WHERE ${selector}=$1 AND i.deleted_at IS NULL`,[key])
 return rows
}

function eligible(row: StandardCartLine) {
 return row.status==='published' && row.in_cart_channel && !!row.variant_id &&
   importedStockAvailable({...row,metadata:row.variant_metadata}) && standardVariant(
   {title:row.title,sku:row.sku,metadata:row.variant_metadata,options:row.options},
   {metadata:row.product_metadata,has_native_categories:row.has_native_categories,is_high_custom:row.is_high_custom,product_spec:row.pricing_mode && {pricing_mode:row.pricing_mode}})
}

export async function standardCartItemsEligible(db: Connection, key: string, source: 'cart' | 'collection') {
 return (await standardCartLines(db,key,source)).every(eligible)
}

// Run at provider initiation too, so native Store API callers cannot bypass it.
// Invoices have no cart and keep their existing, separately validated pricing.
export async function assertCatalogSession(url:string,sessionId:string,storefront = false,initiating = false,scope: MedusaContainer = container){
 const db=database(url)
 const rows=await standardCartLines(db,sessionId,'session')
 if (!rows.every(eligible))
  throw new MedusaError(MedusaError.Types.CONFLICT,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
 // Verified storefront attempts already validated this revision and reserved its quota.
 if (!storefront && rows.length) {
  if (rows.some(r=>r.managed_checkout)) throw new MedusaError(MedusaError.Types.CONFLICT,'USE_CHECKOUT_ATTEMPT')
  const {data:[cart]}=await scope.resolve('query').graph({entity:'cart',filters:{id:rows[0].cart_id},
    fields:['id','region_id','currency_code','sales_channel_id','customer.groups.id']})
  if (!cart || cart.currency_code!==rows[0].currency_code || rows.some(r=>r.cart_id!==cart.id))
    throw new MedusaError(MedusaError.Types.CONFLICT,'CART_CHANGED')
  const ids=[...new Set(rows.map(r=>r.variant_id!))]
  const {variants,stock,managed}=await checkoutVariants(scope,cart,ids)
  const quantities=new Map<string,number>()
  try {
    const offers=rows.flatMap(r=>{
      const variant=variants.get(r.variant_id!)
      if (!variant || variant.product_id!==r.product_id) throw new CheckoutError(409,'CART_CHANGED')
      const quantity=(quantities.get(variant.id) ?? 0)+Number(r.quantity)
      quantities.set(variant.id,quantity)
      if (managed.includes(variant.id) && quantity>Number(stock[variant.id]?.availability ?? 0))
        throw new CheckoutError(409,'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT')
      const item={...r,variant,product:{status:r.status,metadata:r.product_metadata,is_high_custom:r.is_high_custom,
        has_native_categories:r.has_native_categories,product_spec:r.pricing_mode && {pricing_mode:r.pricing_mode}}}
      return checkStandardItem(item,cart.currency_code) ? [item] : []
    })
    if (offers.length) await accountDatabase(db).run(work=>work.transaction(tx=>
      reserveSales(tx,{...cart,items:offers},'native:'+sessionId,new Date(Date.now()+15*60_000),false)))
  } catch (err) {
    if (err instanceof CheckoutError) throw new MedusaError(MedusaError.Types.CONFLICT,err.code)
    throw err
  }
 }
 if (initiating && rows.length) {
  // Native contact snapshots use the cart timestamp as their version.
  await recordCartSource(db,rows[0].cart_id,sessionId)
  await freezeCartContact(db,sessionId)
 }
}
