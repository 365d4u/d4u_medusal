import type {SubscriberArgs,SubscriberConfig} from '@medusajs/framework'
import {Modules,PriceListStatus} from '@medusajs/framework/utils'
import {updatePriceListsWorkflow} from '@medusajs/medusa/core-flows'
import {database} from '../modules/payment-shared/security'
import {invoiceOrder} from '../lib/invoices'

export async function deactivateSalePriceLists(container:any,priceListIds:Iterable<string>){
 const ids=[...new Set(Array.from(priceListIds).filter((id):id is string=>typeof id==='string'&&id.length>0))]
 if(!ids.length)return
 const pricing=container.resolve(Modules.PRICING)
 const existing=await pricing.listPriceLists({id:ids})
 const toDeactivate=(existing||[])
  .filter((priceList:any)=>priceList?.id&&priceList.status!==PriceListStatus.DRAFT)
  .map((priceList:any)=>({id:priceList.id,status:PriceListStatus.DRAFT}))
 if(!toDeactivate.length)return
 await updatePriceListsWorkflow(container).run({input:{price_lists_data:toDeactivate}})
}

export default async function catalogSalesHandler({event,container}:SubscriberArgs<{id:string}>){
 const db=database(process.env.DATABASE_URL!)
 const settings=(await db.query(`SELECT payload FROM d4u_content_record WHERE key='settings:catalog-parity' AND deleted_at IS NULL`)).rows[0]?.payload
 if(!settings?.enabled)return
 const ids=event.name==='order.placed'?[event.data.id]:(await db.query(`SELECT order_id FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id WHERE p.id=$1 AND l.deleted_at IS NULL AND p.deleted_at IS NULL`,[event.data.id])).rows.map(r=>r.order_id)
 for(const id of ids){
  const order=await invoiceOrder(container,{order_id:id})
  if(Date.parse(order.created_at)<Date.parse(settings.activated_at)||Number(order.total)<=0||(order.payment_collections||[]).reduce((n:number,c:any)=>n+Number(c.captured_amount||0),0)<Number(order.total))continue
  const quantities=new Map<string,number>()
  for(const item of order.items||[])if(item.product_id)quantities.set(item.product_id,(quantities.get(item.product_id)||0)+Number(item.quantity))
  if(!quantities.size)continue
  const client=await db.connect()
  const priceListsToDeactivate=new Set<string>()
  try{
   await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['catalog-paid:'+id])
   if((await client.query(`SELECT id FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL`,['catalog-paid:'+id])).rowCount){await client.query('ROLLBACK');continue}
   for(const [productId,quantity] of [...quantities].sort((a,b)=>a[0].localeCompare(b[0]))){
    const row=(await client.query('SELECT metadata FROM product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[productId])).rows[0]
    const legacy=row?.metadata?.legacy;if(!legacy?.parity_version)continue
    const sale={...legacy.seckill,sold:Number(legacy.seckill?.sold||0)+quantity}
    if(sale.enabled&&sale.total!=null)sale.total=Math.max(0,Number(sale.total)-quantity)
    if(sale.total===0)sale.enabled=false
    await client.query('UPDATE product SET metadata=$2,updated_at=now() WHERE id=$1',[productId,JSON.stringify({...row.metadata,legacy:{...legacy,seckill:sale}})])
    if(!sale.enabled&&legacy.sale_price_list_id)priceListsToDeactivate.add(String(legacy.sale_price_list_id))
   }
   await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())`,['catalog-paid_'+id,'catalog-paid:'+id,JSON.stringify({order_id:id})])
   await client.query('COMMIT')
  }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
  if(priceListsToDeactivate.size)await deactivateSalePriceLists(container,priceListsToDeactivate)
 }
}
export const config:SubscriberConfig={event:['order.placed','payment.captured'],context:{subscriberId:'d4u-catalog-sales'}}
