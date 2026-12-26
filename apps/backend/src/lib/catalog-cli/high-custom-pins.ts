import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { z } from 'zod'
import { pinScope } from '../../shared/contracts/high-custom-pins'
import type HighCustomPinsService from '../../modules/high-custom-pins/service'
import type { Audit, Change } from '../../modules/high-custom-pins/service'
import { PinsError } from '../../modules/high-custom-pins/validation'
import { contentAudit, markAuditCommitted } from '../staff-audit'
import { cliActor } from './auth'
import { revalidateStorefront } from './revalidate'

export function pinsRoute(action:Change|'list'|'get'|'validate'|'diff'|'history') {
  return async (req:MedusaRequest,res:MedusaResponse) => {
    const start = performance.now()
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({message:'CLI authentication required'})
    const service = req.scope.resolve<HighCustomPinsService>('highCustomPins')
    if (action === 'list') return res.json(await service.list())
    const scope = pinScope(req.params.scope)
    if (!scope) return res.status(400).json({code:'INVALID_PIN_SCOPE'})
    const audit:Audit = async (db,{version,revision,count,summary},previous)=>{
      const row = contentAudit(req,start,{scope,version,revision,count,summary,
        previous_version:previous.version,previous_revision:previous.revision})
      await db.query(`INSERT INTO public.d4u_staff_audit_log
        SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1::jsonb)`,[JSON.stringify(row)])
    }
    try {
      if (action === 'get') return res.json(await service.detail(scope))
      if (action === 'history') return res.json(await service.history(scope))
      if (action === 'diff') return res.json(await service.diff(scope))
      if (action === 'validate') return res.json(await service.validate(scope,req.body))
      const result = await service.change(scope,action,req.body,actor.user_id,audit)
      if (!result.dry_run && !result.replayed) {
        markAuditCommitted(req)
        if (result.publish) result.revalidation = (await revalidateStorefront({
          tags:['high-custom-pins'],paths:['/product-category/high-custom'],
        })).status
      }
      return res.json(result)
    } catch (error) {
      if (error instanceof z.ZodError)
        return res.status(400).json({code:'INVALID_PINS',message:'Invalid pins request',
          issues:error.issues.map(({code,path})=>({code,path}))})
      if (error instanceof PinsError)
        return res.status(error.status).json({code:error.code,message:error.message,...error.details})
      throw error
    }
  }
}
