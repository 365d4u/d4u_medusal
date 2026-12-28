import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { z } from 'zod'
import type HighCustomPinsService from '../../modules/high-custom-pins/service'
import type { Change } from '../../modules/high-custom-pins/service'
import { PinsError } from '../../modules/high-custom-pins/validation'
import { marketingHubRequests as input, marketingHubResponses as output } from '../../shared/contracts/marketing-hub'
import { markAuditCommitted } from '../staff-audit'
import { pinAudit } from '../pin-audit'
import { revalidateStorefront } from '../catalog-cli/revalidate'
import { authorize, capabilities, hubActor, type HubAction } from './auth'
import { daily, detail, diff, history, logs, products } from './reads'

function mutation(req:MedusaRequest,action:Change):{body:object;summary?:string;target?:number} {
  if (action==='revoke') {
    if (!req.rawBody?.length) return {body:input.revokeQuery.parse(req.query)}
    if (Object.keys(req.query).length) throw new PinsError(400,'INVALID_PINS')
    return {body:input.revoke.parse(req.body)}
  }
  if (action==='rollback') {
    const {target_version,summary,...locks} = input.rollback.parse(req.body)
    return {body:{...locks,version:target_version},summary,target:target_version}
  }
  const {summary,...body} = input[action].parse(req.body)
  return {body,summary}
}

export function marketingHubRoute(action:HubAction|'capabilities') {
  return async (req:MedusaRequest,res:MedusaResponse)=>{
    const start = performance.now()
    const actor = hubActor(req)
    if (!actor) return res.status(401).json({code:'MARKETING_HUB_AUTH_REQUIRED'})
    const send = (schema:z.ZodType,data:unknown)=>{
      const response = schema.safeParse(data)
      if (!response.success) throw new PinsError(500,'INVALID_HUB_RESPONSE')
      return res.json(response.data)
    }
    try {
      if (action==='capabilities') return send(output.capabilities,capabilities(actor))
      authorize(actor,action,req.body)
      const service = req.scope.resolve<HighCustomPinsService>('highCustomPins')
      if (action==='list') {
        const {scopes} = await service.list()
        return send(output.list,{scopes:scopes.map(({version,...state})=>({...state,live_version:version}))})
      }
      if (action==='products') return send(output.products,await products(service.db,input.products.parse(req.query)))
      if (action==='daily') return send(output.daily,await daily(service.db,input.daily.parse(req.query)))
      if (action==='logs') return send(output.logs,await logs(service.db,input.logs.parse(req.query)))
      const scope = input.scope.parse(req.params.scope)
      if (action==='detail') return send(output.detail,await detail(service,scope))
      if (action==='diff') return send(output.diff,await diff(service,scope))
      if (action==='history') return send(output.history,await history(service.db,scope,input.history.parse(req.query)))
      if (action==='version') return send(output.version,await history(service.db,scope,
        {limit:1,offset:0,include_items:true},input.version.parse(req.params.version)))
      if (action==='validate') return send(output.validate,await service.validate(scope,input.validate.parse(req.body),true))
      const {summary,body,target} = mutation(req,action)
      const result = await service.change(scope,action,body,actor.actor_id,
        pinAudit(req,start,action,target),{hub:true,summary,can_manage:actor.manage})
      if (!result.dry_run && !result.replayed) {
        markAuditCommitted(req)
        if (result.publish) result.revalidation = (await revalidateStorefront({
          tags:['high-custom-pins'],paths:['/product-category/high-custom'],
        })).status
      }
      return send(output.mutation,result)
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({code:'INVALID_PINS'})
      if (error instanceof PinsError) return res.status(error.status).json({code:error.code,...error.details})
      return res.status(500).json({code:'MARKETING_HUB_ERROR'})
    }
  }
}
