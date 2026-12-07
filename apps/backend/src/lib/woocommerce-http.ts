import { randomUUID,createHash } from 'node:crypto'
import { authenticateWoo,createInput,listOptions,positiveId,statusIds,WooError,wooError } from './woocommerce-contract'
import { WooRepository } from './woocommerce-repository'
import { createInvoice,invoiceRecord,invoiceCompatKey } from './invoices'

export type WooAction='list'|'detail'|'status'|'create'
export const wooDependencies={
  repository:(scope:any)=>new WooRepository(scope),
  createInvoice,invoiceRecord,
}
export function createRequestId(header:any){
  if(header===undefined||header==='')return randomUUID()
  if(typeof header!=='string'||header.length>200)throw wooError('rest_invalid_param','Invalid idempotency key.')
  const h=createHash('sha256').update('woocommerce-compat:'+header).digest('hex')
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20,32)}`
}
export function wooHandler(action:WooAction,deps=wooDependencies,env:NodeJS.ProcessEnv=process.env){
  return async(req:any,res:any)=>{
    res.setHeader('Cache-Control','no-store')
    try{
      const query=req.query||{},headers=req.headers||{}
      if(action==='list'||action==='detail')authenticateWoo(headers,query,env)
      if(action==='list'){
        const options=listOptions(query,env.WOO_COMPAT_TIMEZONE||'UTC'),result=await deps.repository(req.scope).list(options)
        res.setHeader('X-WP-Total',String(result.total));res.setHeader('X-WP-TotalPages',String(result.pages))
        if(result.partial)res.setHeader('X-D4U-Legacy-Partial','true')
        return res.status(200).json(result.orders)
      }
      if(action==='detail'){
        if(!positiveId(req.params.id))throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid ID.',404)
        const result=await deps.repository(req.scope).detail(String(Number(req.params.id)))
        if(result.partial)res.setHeader('X-D4U-Legacy-Partial','true')
        return res.status(200).json(result.order)
      }
      if(action==='status'){
        const ids=statusIds(req.body?.order_ids??query.order_ids??query['order_ids[]'])
        return res.status(200).json({success:true,data:ids.length?await deps.repository(req.scope).status(ids):[]})
      }
      if(env.WOO_COMPAT_CREATE_ENABLED!=='true')throw wooError('woocommerce_not_ready','Compatibility order creation is not enabled.',503)
      const input=createInput({...query,...req.body}),origin=env.STOREFRONT_URL
      if(!origin||!/^https?:\/\/[^/]+\/?$/.test(origin))throw wooError('woocommerce_not_ready','Storefront URL is not configured.',503)
      // Metadata is server-selected, included in the invoice idempotency fingerprint,
      // and persisted in the same create workflow. Never trust an input actor/metadata.
      const invoice=await deps.createInvoice(req.scope,{items:[{title:input.name,quantity:1,unit_price:input.amount}],note:input.note},'api:woocommerce-compat',createRequestId(headers['idempotency-key']),{metadata:input.metadata,suppressEmail:true})
      // Do not hand out a link if a legacy number has collided with this display ID.
      await deps.repository(req.scope).summaries([String(invoice.display_id)])
      const record=await deps.invoiceRecord(String(invoice.display_id))
      return res.status(200).json({success:true,order_id:Number(invoice.display_id),payment_url:origin.replace(/\/$/,'')+`/payit/${invoice.display_id}/${invoiceCompatKey(record.token)}`,source:input.source})
    }catch(error){
      const e=error instanceof WooError?error:error?.type==='invalid_data'&&error?.message==='This request ID was already used for a different invoice.'?wooError('woocommerce_idempotency_conflict','This idempotency key was already used for a different order.',409):null
      if(!e){try{req.scope?.resolve('logger')?.error('WooCommerce compatibility request failed (details withheld).')}catch{/* Do not let logging change the REST error contract. */}}
      return res.status(e?.status||500).json({code:e?.code||(action==='create'?'create_order_failed':'woocommerce_rest_error'),message:e?.message||'The order request could not be completed.',data:{status:e?.status||500}})
    }
  }
}
