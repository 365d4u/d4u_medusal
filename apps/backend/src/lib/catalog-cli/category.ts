import { createHmac } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { MedusaRequest, MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { Modules } from '@medusajs/framework/utils'
import { z } from 'zod'
import {
  CategoryEntityPatchSchema, CategoryHandleSchema, CategoryMediaSlotSchema, CategoryPageConfigV1,
  categoryPageJsonSchema, CARD_STYLE_PRESETS, defaultCategoryPage,
} from '../../shared/contracts/category-page'
import CategoryPageService, { CategoryError, draftId, draftInput, type Draft, type Entity } from '../../modules/category-page/service'
import { categoryCache } from '../landing-preview-redis'
import { directImageUpload } from '../r2-media-upload'
import { handleR2VideoUpload } from '../r2-video-upload'
import { categoryAudit, categoryPreview, cliActor } from './auth'
import { checkReferences, resolveCarousels } from './category-catalog'
import { storefrontUrl } from './landing-catalog'

type Action = 'schema'|'page'|'history'|'diff'|'prepare'|'complete'|'validate'|'draft'|'revoke'|'publish'|'rollback'|'reset'|'revalidate'
const lookup = z.string().regex(/^[\w-]{1,160}$/)
const media = z.object({
  width:z.number().int().min(1).max(8192).optional(),height:z.number().int().min(1).max(8192).optional(),
  category: CategoryHandleSchema, slot: CategoryMediaSlotSchema, kind: z.enum(['image','video']),
})
const prepare = media.extend({
  content_type:z.string(),content_length:z.number().int().positive(),filename:z.string().max(255),
}).strict()
const complete = media.extend({upload_ticket:z.string().max(2100)}).strict()

async function upload(action: 'prepare'|'complete', req: MedusaRequest, res: MedusaResponse, actor: string) {
  const { category,slot,kind,...data } = action === 'prepare' ? prepare.parse(req.body) : complete.parse(req.body)
  const page = await req.scope.resolve<CategoryPageService>('categoryPage').page(category)
  categoryAudit(req,{target_id:page.category.id,target_handle:category})
  if (page.category.handle !== category || slot.includes('video') !== (kind === 'video'))
    throw new CategoryError(400,'INVALID_CATEGORY_SLOT')
  const asset = category+'-'+slot
  const owner = 'category-cli:'+actor
  if (kind === 'image') return directImageUpload(data,res,{scope:'admin-category',actor_id:owner,asset},action)
  if ('content_type' in data && data.content_type !== 'video/mp4') throw new CategoryError(400,'INVALID_VIDEO')
  return handleR2VideoUpload('upload_ticket' in data ? { action,receipt:data.upload_ticket,width:data.width,height:data.height } : { action,bytes:data.content_length },
    { kind:'category',actorId:owner,asset },res,'catalog')
}

export async function revalidateCategory({id,handle}: Entity) {
  const url = process.env.STOREFRONT_REVALIDATE_URL?.trim()
  const secret = process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET?.trim()
  const start = Date.now()
  const body = JSON.stringify({ tags:['category-page:'+id,'category-index'], paths:['/product-category/'+encodeURIComponent(handle)] })
  if (url && secret) for (let attempt=0; attempt<2; attempt++) {
    try {
      const timestamp = String(Date.now())
      const signature = createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex')
      const response = await fetch(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(3000),headers:{
        'Content-Type':'application/json','X-D4U-Revalidate-Internal-Secret':secret,
        'X-D4U-Revalidate-Timestamp':timestamp,'X-D4U-Revalidate-Signature':signature,
      }})
      if (response.ok) return { status:'succeeded',elapsed_ms:Date.now()-start }
    } catch { /* A committed release must remain successful even when the storefront is down. */ }
  }
  return { status:'degraded',hint:'Run d4u category page revalidate '+handle+' or wait for cache expiry' }
}

function metadata(draft: Draft) {
  const { draft_id,revision,expires_at,updated_by } = draft
  return { draft_id,revision,expires_at,updated_by,preview_url:storefrontUrl()+'/preview/category/'+draft_id }
}

function failure(res: MedusaResponse, error: unknown) {
  if (error instanceof CategoryError) return res.status(error.status).json({ code:error.code,...error.details })
  if (error instanceof z.ZodError) return res.status(400).json({ code:'VALIDATION_FAILED',valid:false,errors:error.issues })
  throw error
}

export function categoryRoute(action: Action) {
  return async (req: MedusaRequest,res: MedusaResponse) => {
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({code:'CLI_LOGIN_REQUIRED'})
    const preview = actor.is_super_admin || categoryPreview.some(p => actor.permissions.includes(p))
    const { scope,body,query } = req
    try {
      if (action === 'schema') return res.json({
        schema_version:1, schema:categoryPageJsonSchema(), entity_patch:z.toJSONSchema(CategoryEntityPatchSchema,{io:'input'}),
        presets:CARD_STYLE_PRESETS, default_config:defaultCategoryPage(), media_slots:CategoryMediaSlotSchema.options,
      })
      if (action === 'prepare' || action === 'complete') return await upload(action,req,res,actor.user_id)
      const service = scope.resolve<CategoryPageService>('categoryPage')
      const key = action === 'revoke' && req.params.handle === '_draft'
        ? (await service.getDraftById(draftId.parse(req.params.draftId))).category_id : lookup.parse(req.params.handle)
      const page = await service.page(key)
      const {category} = page
      categoryAudit(req,{target_id:category.id,target_handle:category.handle})
      const check = (config: CategoryPageConfigV1) => checkReferences(scope,category,config)
      switch (action) {
        case 'history': {
          const limit = z.coerce.number().int().min(1).max(100).default(20).parse(query.limit)
          return res.json({live_version:page.live_version,history:await service.history(category.id,limit)})
        }
        case 'page':
        case 'diff': {
          const source = z.enum(['draft','live','version']).default('live').parse(query.source)
          if (source === 'draft' || action === 'diff') {
            if (!preview) throw new CategoryError(403,'CATEGORY_PREVIEW_REQUIRED')
            const draft = await service.getDraftById(draftId.parse(query.draft_id),category.id)
            const live = page.config ?? defaultCategoryPage()
            const config = draft.draft_json
            const entity_patch = draft.entity_patch_json
            const info = { ...metadata(draft),live_version:page.live_version }
            if (action === 'page') return res.json({ ...info,category:{...category,...entity_patch},entity_patch,config })
            const keys = ['seo','header','sections','filters','card_style'] as const
            return res.json({ ...info,entity_patch,entity:{ before:category,after:{...category,...entity_patch} },
              changes:keys.filter(k => !isDeepStrictEqual(live[k],config[k])).map(k => ({field:k,before:live[k],after:config[k]})) })
          }
          if (source === 'version') return res.json(await service.version(category.id,z.coerce.number().int().positive().parse(query.version)))
          const active_drafts = preview ? await service.drafts(category.id) : []
          const {rows} = await service.db.query(`SELECT id,name,handle,parent_category_id FROM product_category
            WHERE deleted_at IS NULL AND NOT is_internal AND is_active AND (parent_category_id=$1 OR id=$2) ORDER BY rank,id`,
            [category.id,category.parent_category_id])
          return res.json({ ...page,active_drafts,parent:rows.find(r=>r.id===category.parent_category_id) ?? null,
            children:rows.filter(r=>r.parent_category_id===category.id) })
        }
        case 'validate': {
          const input = draftInput.parse(body && typeof body==='object' && 'schema_version' in body ? {config:body} : body)
          if (input.config) await check(input.config)
          return res.json({valid:true,errors:[],warnings:[]})
        }
        case 'draft': {
          storefrontUrl()
          const draft = await service.save(category,body,actor,check)
          categoryAudit(req,{draft_id:draft.draft_id,draft_revision:draft.revision,
            changed_entity_fields:Object.keys(draft.entity_patch_json ?? {})})
          return res.json({ ...metadata(draft),live_version:page.live_version,entity_patch:draft.entity_patch_json,warnings:[] })
        }
        case 'revoke': {
          const id = draftId.parse(req.params.draftId)
          categoryAudit(req,{draft_id:id})
          await service.revoke(category.id,id,actor)
          // Database revocation is authoritative even when Redis is unavailable.
          await categoryCache.revoke(id).catch(() => undefined)
          return res.json({draft_id:id,revoked:true})
        }
        case 'revalidate': return res.json({revalidation:await revalidateCategory(category)})
        default: {
          const live_url = storefrontUrl()+'/product-category/'+encodeURIComponent(category.handle)
          const result = await service.change(scope.resolve(Modules.PRODUCT),category,action,body,actor,check)
          categoryAudit(req,{draft_id:result.draft_id,draft_revision:result.revision,dry_run:result.dry_run,
            from_version:result.from_version,to_version:result.version,config_sha256:result.config_sha256,
            changed_entity_fields:Object.keys(result.entity_patch)})
          if (result.dry_run) return res.json(result)
          if (result.draft_id) await categoryCache.revoke(result.draft_id).catch(() => undefined)
          return res.json({ ...result,live_url,revalidation:await revalidateCategory(category) })
        }
      }
    } catch (error) { return failure(res,error) }
  }
}

export async function storeCategoryPage(req: MedusaStoreRequest,res: MedusaResponse) {
  try {
    const page = await req.scope.resolve<CategoryPageService>('categoryPage').page(lookup.parse(req.params.id),true)
    if (!page.config) return res.json({live_version:null,config:null})
    const config = CategoryPageConfigV1.parse(page.config)
    const featured_carousels = await resolveCarousels(req.scope,page.category,config,req.publishable_key_context?.sales_channel_ids ?? [])
    return res.json({...page,config,featured_carousels})
  } catch (error) { return failure(res,error) }
}
