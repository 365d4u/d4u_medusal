import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { z } from 'zod'
import {
  StoryPlacementSchema, StoriesMediaPrepareRequestSchema, StoriesMediaCompleteRequestSchema,
  StoriesValidateRequestSchema, type StoryPlacement,
} from '../../shared/contracts/stories'
import StoriesService, { StoriesError, type Audit, type Change } from '../../modules/stories/service'
import { markAuditCommitted, storiesAudit } from '../staff-audit'
import { UploadError } from '../r2-direct-upload'
import { storyUpload } from '../r2-story-upload'
import { cliActor } from './auth'
import { revalidateStorefront } from './revalidate'

type Action = Change|'list'|'get'|'validate'|'history'|'diff'|'prepare'|'complete'

export async function storeStories(req:MedusaRequest,res:MedusaResponse) {
  const placement = StoryPlacementSchema.safeParse(req.params.placement)
  if (!placement.success) return res.status(404).json({code:'UNKNOWN_PLACEMENT'})
  return res.json(await req.scope.resolve<StoriesService>('stories').store(placement.data))
}

async function invalidate(placement:StoryPlacement) {
  const paths = [placement === 'homepage' ? '/' : '/product-category/high-custom']
  return (await revalidateStorefront({ tags:['stories:'+placement],paths })).status
}

export function storiesRoute(action:Action) {
  return async (req:MedusaRequest,res:MedusaResponse) => {
    const start = performance.now()
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({ message:'CLI authentication required' })
    const service = req.scope.resolve<StoriesService>('stories')
    const audit:Audit = async (db,{ placement,version,revision,count,summary },previous_version) => {
      const row = storiesAudit(req,start,{placement,version,revision,count,summary,previous_version})
      await db.query(`INSERT INTO public.d4u_staff_audit_log
        SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1::jsonb)`,[JSON.stringify(row)])
    }
    try {
      if (action === 'list') return res.json(await service.list())
      if (action === 'prepare' || action === 'complete') {
        const input = action === 'prepare' ? StoriesMediaPrepareRequestSchema.parse(req.body)
          : StoriesMediaCompleteRequestSchema.parse(req.body)
        const result = await storyUpload(actor.user_id,input)
        if ('url' in result) {
          const { placement,version,revision } = await service.detail(input.placement)
          await audit(service.db,{ placement,version,revision,count:1,
            summary:'Complete '+input.kind+' '+result.url.split('/').pop() },version)
          markAuditCommitted(req)
        }
        return res.json(result)
      }
      const placement = StoryPlacementSchema.parse(req.params.placement)
      if (action === 'get') return res.json(await service.detail(placement))
      if (action === 'history') return res.json(await service.history(placement))
      if (action === 'diff') return res.json(await service.diff(placement))
      if (action === 'validate') {
        const { items } = StoriesValidateRequestSchema.parse(req.body)
        return res.json({ valid:true,items,count:items.length })
      }
      const result = await service.change(placement,action,req.body,actor.user_id,audit)
      if ('dry_run' in result && (result.dry_run || result.replayed)) return res.json(result)
      markAuditCommitted(req)
      if (action === 'rollback' || action === 'publish' || ('publish' in result && result.publish))
        result.revalidation = await invalidate(placement)
      return res.json(result)
    } catch (error) {
      if (error instanceof z.ZodError)
        return res.status(400).json({ code:'INVALID_STORIES',message:'Invalid stories request',issues:error.issues })
      if (error instanceof StoriesError)
        return res.status(error.status).json({ code:error.code,message:error.message,...error.details })
      if (error instanceof UploadError)
        return res.status(error.status).json({ code:error.code,message:error.message })
      throw error
    }
  }
}
