import {database} from '../modules/payment-shared/security'
import {MedusaError} from '@medusajs/framework/utils'
import {activeSale,isDeposit,isSemiFullPaymentOnly,variantPrice} from './catalog-pricing'

// Run at provider initiation too, so native Store API callers cannot bypass it.
// Invoices have no cart and keep their existing, separately validated pricing.
export async function assertCatalogSession(url:string,sessionId:string){
 const db=database(url)
 const {rows}=await db.query(`SELECT i.quantity,i.unit_price,v.title,v.metadata AS variant_metadata,p.metadata AS product_metadata
  FROM payment_session s JOIN cart_payment_collection cp ON cp.payment_collection_id=s.payment_collection_id AND cp.deleted_at IS NULL
  JOIN cart_line_item i ON i.cart_id=cp.cart_id AND i.deleted_at IS NULL
  JOIN product_variant v ON v.id=i.variant_id AND v.deleted_at IS NULL
  JOIN product p ON p.id=v.product_id AND p.deleted_at IS NULL
  WHERE s.id=$1 AND s.deleted_at IS NULL`,[sessionId])
 const quantities=new Map<string,number>()
 for(const row of rows){
  const legacy=row.product_metadata?.legacy,variant=row.variant_metadata?.catalog_pricing
  if(!legacy?.parity_version||!variant)continue
  if(isSemiFullPaymentOnly(legacy)&&isDeposit(variant))throw new MedusaError(MedusaError.Types.INVALID_DATA,'This product requires full payment. Please update your shopping bag.')
  const expected=variantPrice(variant,legacy.seckill)
  if(Math.abs(Number(row.unit_price)-expected)>.005)throw new MedusaError(MedusaError.Types.INVALID_DATA,'The offer or product price has changed. Please refresh your shopping bag before payment.')
  if(activeSale(legacy.seckill)&&!isDeposit(variant)&&expected<Number(variant.regular_price)){
   const count=(quantities.get(String(legacy.id))||0)+Number(row.quantity);quantities.set(String(legacy.id),count)
   const remaining=variant.sale?.total??legacy.seckill.total
   if(remaining!=null&&count>remaining)throw new MedusaError(MedusaError.Types.INVALID_DATA,'The requested quantity exceeds the remaining special offer. Please update your shopping bag.')
  }
 }
}
