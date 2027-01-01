import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { ContractValidationError, validateCatalogCliHandle, type CliDomain, type ContentDomain } from '../../shared/contracts'
import { directImageUpload } from '../r2-media-upload'
import { handleR2VideoUpload } from '../r2-video-upload'
import { cliActor } from './auth'
import { loadProducts, productDetail, productList, origins, snapshots, taxonomy } from './reads'
import { CatalogConflict, CatalogValidationError } from '../catalog/pg-product-writes'
import { PublicationDenied, publish, upsert } from './products'
import { reviews } from './reviews'
import { daily } from './daily'

const scopes = { catalog: 'admin-product', reviews: 'store-review', daily: 'admin-daily' } as const
const kinds = { catalog: 'admin', reviews: 'review', daily: 'daily' } as const

function mediaUpload(domain: CliDomain, action: 'prepare' | 'complete', userId: string, body: unknown, res: MedusaResponse) {
  const { kind, ...data } = (body ?? {}) as Record<string, unknown>
  const owner = (domain === 'catalog' ? 'catalog-cli:' : 'catalog-cli-' + domain + ':') + userId
  if (kind === 'image') return directImageUpload(data, res, { scope: scopes[domain], actor_id: owner }, action)
  if (kind === 'video' && (action === 'complete' || data.content_type === 'video/mp4')) {
    return handleR2VideoUpload({ action, bytes: data.content_length, receipt: data.upload_ticket, width:data.width, height:data.height },
      { kind: kinds[domain], actorId: owner }, res, 'catalog')
  }
  return res.status(400).json({ message: 'Expected image or MP4 video' })
}

type ContentAction = 'policy' | 'save-policy' | 'list' | 'status' | 'upsert' | 'moderate' | 'publish' | 'unpublish' | 'prepare' | 'complete'
export function contentRoute(domain: ContentDomain, action: ContentAction) {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({ message: 'CLI authentication required' })
    if (action === 'prepare' || action === 'complete') return mediaUpload(domain, action, actor.user_id, req.body, res)
    try {
      const handler = domain === 'reviews' ? reviews : daily
      return res.json(await handler(action, actor, req.body, req.query))
    } catch (error) {
      if (error instanceof ContractValidationError || (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA))
        return res.status(400).json({ message: error.message })
      throw error
    }
  }
}

export function catalogRoute(action: 'list' | 'whoami' | 'taxonomy' | 'prepare' | 'complete' | 'upsert' | 'status' | 'publish') {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    const actor = cliActor(req)
    if (!actor) return res.status(401).json({ message: 'Catalog authentication required' })
    const { body } = req
    try {
      switch (action) {
        case 'whoami':
          return res.json({ ...actor, ...origins() })
        case 'taxonomy':
          return res.json(await taxonomy())
        case 'prepare':
        case 'complete':
          return mediaUpload('catalog', action, actor.user_id, body, res)
        case 'upsert':
          return res.json(await upsert(actor, body))
        case 'publish':
          return res.json(await publish(actor, body))
        case 'list':
          return res.json(await productList(req.query))
        case 'status': {
          if (req.query.lookup !== undefined) {
            const product = await productDetail(req.query.lookup)
            return product ? res.json({ product }) : res.status(404).json({ message: 'Product not found' })
          }
          if (typeof req.query.handles !== 'string') return res.status(400).json({ message: 'Specify handles' })
          const handle = req.query.handles.split(',').map(validateCatalogCliHandle)
          const items = await snapshots(await loadProducts({ handle }))
          return res.json({ products: items.map(s => s.item), missing: handle.filter(h => !items.some(s => s.item.handle === h)) })
        }
      }
    } catch (error) {
      if (error instanceof CatalogConflict || ['23505','21000'].includes((error as {code?:string})?.code ?? ''))
        return res.status(409).json({ message: error instanceof CatalogConflict ? error.message : 'Conflicting catalog record' })
      if (error instanceof PublicationDenied || (error instanceof MedusaError && error.type === MedusaError.Types.FORBIDDEN))
        return res.status(403).json({ message: error.message })
      if (error instanceof CatalogValidationError || error instanceof ContractValidationError || (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA))
        return res.status(400).json({ message: error.message })
      throw error
    }
  }
}
