import { requireLegacyImport } from '../lib/legacy-import'
import fs from 'node:fs'
import type {ExecArgs} from '@medusajs/framework/types'
import {Modules} from '@medusajs/framework/utils'
import {activeSale,isDeposit,variantPrice} from '../lib/catalog-pricing'
import { legacyContentService } from '../modules/legacy-content'

// Explicit catalog-only migration. No orders, reviews, payments, or outbound jobs.
export default async function migrate({container}:ExecArgs){
  requireLegacyImport('import-storefront-parity')
 const input=JSON.parse(fs.readFileSync(process.env.STOREFRONT_PARITY_FILE!,'utf8'))
 const product:any=container.resolve(Modules.PRODUCT),pricing:any=container.resolve(Modules.PRICING),query:any=container.resolve('query'),content=legacyContentService(container)
 const {data:products}=await query.graph({entity:'product',fields:['id','metadata','variants.id','variants.title','variants.metadata','variants.price_set.id','variants.price_set.prices.*'],pagination:{take:2000}})
 let count=0,lists=0
 for(const p of products){
  const legacy=p.metadata?.legacy;if(!legacy||!input.metadata[String(legacy.id)])continue
  const m=input.metadata[String(legacy.id)],number=(v:any)=>v==null||v===''?null:Number(v)
  const rawSale={enabled:m._home365d_seckill_enabled==='yes',price:number(m._home365d_seckill_price),total:number(m._home365d_seckill_total),sold:Number(m._home365d_sold_count||0),end_ts:Number(m._home365d_seckill_end_ts||0),for_live:m._home365d_seckill_for_live==='yes'}
  // Preserve post-migration sales and staff edits on subsequent runs.
  const sale=legacy.parity_version?legacy.seckill:rawSale
  const variants:any[]=[]
  for(const v of p.variants){
   const vm=input.metadata[String(v.metadata?.legacy_id)]||{},old=(legacy.variants||[]).find((x:any)=>x.legacy_id===v.metadata?.legacy_id)||{}
   const regular=number(vm._regular_price)??number(v.metadata?.source_regular_price)??number(old.regular_price)
   const data={...old,title:v.title,id:v.id,legacy_id:v.metadata?.legacy_id,regular_price:regular,price:regular,sale:{price:number(vm._home365d_seckill_price),total:number(vm._home365d_seckill_total),end_ts:Number(vm._home365d_seckill_end_ts||0)}}
   variants.push(data)
   await product.updateProductVariants(v.id,{metadata:{...v.metadata,catalog_pricing:data}})
   // Restore the real regular base price. Native price lists apply the offer.
   const base=v.price_set?.prices?.filter((x:any)=>!x.price_list_id&&x.currency_code==='usd')||[]
   if(regular!=null&&v.price_set?.id&&base.some((x:any)=>Number(x.amount)!==regular))await pricing.updatePriceSets(v.price_set.id,{prices:[{currency_code:'usd',amount:regular}]})
  }
  const prices=variants.filter(v=>!isDeposit(v)&&v.regular_price!=null&&variantPrice(v,sale)<v.regular_price).map(v=>({price_set_id:p.variants.find((x:any)=>x.id===v.id).price_set?.id,currency_code:'usd',amount:variantPrice(v,sale)})).filter(v=>v.price_set_id)
  let listId=legacy.sale_price_list_id
  if(!listId&&prices.length&&activeSale(sale)){
   const existing=await pricing.listPriceLists({title:'365D source offer '+legacy.id},{take:1})
   listId=existing[0]?.id
   if(!listId){const [created]=await pricing.createPriceLists([{title:'365D source offer '+legacy.id,description:'Migrated WooCommerce limited offer; deposit variants excluded.',type:'sale',status:'active',ends_at:sale.end_ts?new Date(sale.end_ts*1000).toISOString():null,prices,metadata:{d4u_product_id:p.id}}]);listId=created.id;lists++}
  }
  const labels=input.labels||{}
  const semiFullPaymentOnly=m._myshop_semi_full_payment_only==='1'||m._myshop_semi_full_payment_only==='yes'
  await product.updateProducts(p.id,{metadata:{...p.metadata,legacy:{...legacy,parity_version:1,seckill:sale,sale_price_list_id:listId||null,pricing_variants:variants,option_labels:labels,semi_full_payment_only:semiFullPaymentOnly,full_payment_only:semiFullPaymentOnly,specifications:m._myshop_specifications??legacy.specifications,checkout_summary:m._checkout_summary||'',personal_summary:m._personal_summary||'',tags:(legacy.tags||[]).map((t:any)=>({...t,type:Number(t.display_type||0)}))}}})
  count++
 }
 for(const [key,payload] of Object.entries({global_policies:input.policies,'settings:catalog-parity':{enabled:true,activated_at:new Date().toISOString()}})){
  const [old]=await content.listContentRecords({key})
  if(key==='settings:catalog-parity'&&old)continue
  if(old)await content.updateContentRecords({id:old.id,payload});else await content.createContentRecords({key,payload})
 }
 console.log(JSON.stringify({products:count,created_price_lists:lists,orders_changed:0}))
}
