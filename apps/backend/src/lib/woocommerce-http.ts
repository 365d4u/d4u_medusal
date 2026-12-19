import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { authenticateWoo,listOptions,positiveId,statusIds,WooError,wooError } from './woocommerce-contract'
import { WooRepository } from './woocommerce-repository'

export type WooAction='list'|'detail'|'status'
export const wooDependencies={
  repository:(scope:any)=>new WooRepository(scope),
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
    }catch(error){
      const e=error instanceof WooError?error:null
      if(!e){try{req.scope?.resolve('logger')?.error('WooCommerce compatibility request failed (details withheld).')}catch{/* Do not let logging change the REST error contract. */}}
      return res.status(e?.status||500).json({code:e?.code||'woocommerce_rest_error',message:e?.message||'The order request could not be completed.',data:{status:e?.status||500}})
    }
  }
}

export async function retiredWooOrderCreation(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control','no-store')
  return res.status(410).json({
    code:'LEGACY_WOO_RETIRED',
    message:'Legacy WooCommerce order creation endpoint is retired.',
  })
}
