import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type LandingService from '../../modules/landing/service'
import { active } from '../../modules/landing/service'
import { LANDING_COMPONENTS, LANDING_DRAFT_SCHEMA, LANDING_SCHEMA_VERSION, type LandingPreviewRequest } from '../../shared/contracts'
import { landingFailure } from '../landing-preview'
import { landingCache } from '../landing-preview-redis'
import { cliActor } from './auth'
import { catalogList, identifier, invalid, landingContext, parseSelection, storefrontConfig, storefrontUrl } from './landing-catalog'
import { landingSnapshot, metadata, validateLanding, waterfallQuery } from './landing-snapshot'

type Action = 'config' | 'list' | 'product' | 'schema' | 'validate' | 'preview' | 'get' | 'status' | 'refresh' | 'revoke'

function request(body: unknown): LandingPreviewRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid()
  const { draft_id,revision,...rest } = body as LandingPreviewRequest
  if (draft_id !== undefined) identifier(draft_id)
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision<1)) invalid()
  if ('draft' in rest && Object.keys(rest).length !== 1) invalid()
  return { draft_id,revision,draft:rest.draft ?? rest }
}

export function landingRoute(action: Action) {
  return async (req: MedusaRequest,res: MedusaResponse) => {
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({ code:'CLI_LOGIN_REQUIRED' })
    try {
      const { scope,query } = req
      switch (action) {
        case 'config': return res.json(await storefrontConfig(await landingContext(scope)))
        case 'schema': return res.json({ schema_version:LANDING_SCHEMA_VERSION,schema:LANDING_DRAFT_SCHEMA,components:LANDING_COMPONENTS })
        case 'list': {
          const selection = parseSelection(query)
          const { filters,...page } = await catalogList(await landingContext(scope),selection)
          return res.json(page)
        }
        case 'product': {
          const handle = identifier(req.params.handle)
          const { products:[product] } = await catalogList(await landingContext(scope),{ handles:[handle],limit:1,offset:0 })
          return res.status(product.availability_status === 'not_found' ? 404 : 200).json({ product })
        }
        case 'validate': return res.json(await validateLanding(scope,req.body))
        case 'preview': {
          const input = request(req.body)
          const result = await validateLanding(scope,input.draft)
          if (!result.valid) return res.status(400).json(result)
          storefrontUrl()
          const draft = await scope.resolve<LandingService>('landing').createOrUpdateDraft(input,actor)
          return res.json({ ...metadata(draft),warnings:result.warnings })
        }
      }
      const id = identifier(req.params.id)
      const service = scope.resolve<LandingService>('landing')
      if (action==='revoke') {
        const draft = await service.revokeDraft(id,actor)
        await landingCache.revoke(id)
        return res.json(metadata(draft))
      }
      const draft = await service.getDraftById(id)
      if (action==='refresh') {
        const { response } = await landingSnapshot(scope,active(draft),waterfallQuery({}),true)
        return res.json(response.draft)
      }
      return res.json({ ...metadata(draft),...(action==='get' && { draft:draft.draft_json }) })
    } catch (e) { return landingFailure(res,e) }
  }
}
