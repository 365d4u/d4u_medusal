import { accountDatabase } from '../modules/customer-account/database'
import { reserveSales } from '../modules/storefront-checkout/holds'
import { catalogOffer } from './storefront-pricing'
import {database} from '../modules/payment-shared/security'
import {MedusaError} from '@medusajs/framework/utils'
import {activeSale,isDeposit,isSemiFullPaymentOnly,variantPrice} from './catalog-pricing'

// Run at provider initiation too, so native Store API callers cannot bypass it.
// Invoices have no cart and keep their existing, separately validated pricing.
export async function assertCatalogSession(url:string,sessionId:string,storefront = false){
 const db=database(url)
 const {rows}=await db.query(`SELECT i.quantity,i.cart_id,i.product_id,i.variant_id,s.currency_code,i.unit_price,v.title,v.metadata AS variant_metadata,p.metadata AS product_metadata,
  EXISTS(SELECT 1 FROM d4u_storefront_checkout_attempt a WHERE a.cart_id=cp.cart_id AND a.deleted_at IS NULL
    AND a.state IN ('initiating','awaiting_provider','verifying','captured_order_pending')) AS managed_checkout
  FROM payment_session s JOIN cart_payment_collection cp ON cp.payment_collection_id=s.payment_collection_id AND cp.deleted_at IS NULL
  JOIN cart_line_item i ON i.cart_id=cp.cart_id AND i.deleted_at IS NULL
  JOIN product_variant v ON v.id=i.variant_id AND v.deleted_at IS NULL
  JOIN product p ON p.id=v.product_id AND p.deleted_at IS NULL
  WHERE s.id=$1 AND s.deleted_at IS NULL`,[sessionId])
 const quantities=new Map<string,number>()
 for(const row of rows){
  if(!storefront && row.managed_checkout)throw new MedusaError(MedusaError.Types.CONFLICT,'USE_CHECKOUT_ATTEMPT')
  const legacy=row.product_metadata?.legacy,variant=row.variant_metadata?.catalog_pricing
  if(!legacy?.parity_version||!variant)continue
  if(isSemiFullPaymentOnly(legacy)&&isDeposit(variant))throw new MedusaError(MedusaError.Types.INVALID_DATA,'This product requires full payment. Please update your shopping bag.')
  if(storefront && row.currency_code!=='usd')continue
  const expected=variantPrice(variant,legacy.seckill)
  if(Math.abs(Number(row.unit_price)-expected)>.005)throw new MedusaError(MedusaError.Types.INVALID_DATA,'The offer or product price has changed. Please refresh your shopping bag before payment.')
  if(activeSale(legacy.seckill)&&!isDeposit(variant)&&expected<Number(variant.regular_price)){
   const count=(quantities.get(String(legacy.id))||0)+Number(row.quantity);quantities.set(String(legacy.id),count)
   const remaining=variant.sale?.total??legacy.seckill.total
   if(remaining!=null&&count>remaining)throw new MedusaError(MedusaError.Types.INVALID_DATA,'The requested quantity exceeds the remaining special offer. Please update your shopping bag.')
  }
 }
 if (!storefront && rows.length) {
  const cart = {id:rows[0].cart_id,currency_code:rows[0].currency_code,items:rows.map(r=>({...r,
    product:{metadata:r.product_metadata},variant:{metadata:r.variant_metadata,title:r.title}}))}
  const offers = cart.items.filter(i=>!isDeposit(i.variant.metadata?.catalog_pricing ?? i.variant) &&
    catalogOffer(i.product,i.variant,Number(i.unit_price),cart.currency_code ?? 'usd')?.active)
  if (offers.length) await accountDatabase(db).run(work=>work.transaction(tx=>
    reserveSales(tx,{...cart,items:offers},'native:'+sessionId,new Date(Date.now()+15*60_000),false)))
 }
}
