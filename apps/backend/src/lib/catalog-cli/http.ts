import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { ContractValidationError, validateCatalogCliHandle } from '../../shared/contracts'
import { directImageUpload } from '../r2-media-upload'
import { handleR2VideoUpload } from '../r2-video-upload'
import { catalogActor } from './auth'
import { loadProducts, origins, snapshots, taxonomy } from './reads'
import { publish, upsert } from './products'

export function catalogRoute(action: 'whoami' | 'taxonomy' | 'prepare' | 'complete' | 'upsert' | 'status' | 'publish') {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    const actor = catalogActor(req)
    if (!actor) return res.status(401).json({ message: 'Catalog authentication required' })
    const { scope, body } = req
    try {
      switch (action) {
        case 'whoami':
          return res.json({ actor, scopes: ['catalog:read','catalog:write','catalog:publish'], ...origins() })
        case 'taxonomy':
          return res.json(await taxonomy(scope))
        case 'prepare':
        case 'complete': {
          const { kind, ...data } = (body ?? {}) as Record<string, unknown>
          const owner = 'catalog-cli:' + actor
          if (kind === 'image') return directImageUpload(data, res, { scope: 'admin-product', actor_id: owner }, action)
          if (kind === 'video' && (action === 'complete' || data.content_type === 'video/mp4')) {
            return handleR2VideoUpload({ action, bytes: data.content_length, receipt: data.upload_ticket },
              { kind: 'admin', actorId: owner }, res, 'catalog')
          }
          return res.status(400).json({ message: 'Expected image or MP4 video' })
        }
        case 'upsert':
          return res.json(await upsert(scope, actor, body))
        case 'publish':
          return res.json(await publish(scope, actor, body))
        case 'status': {
          if (typeof req.query.handles !== 'string') return res.status(400).json({ message: 'Specify handles' })
          const handle = req.query.handles.split(',').map(validateCatalogCliHandle)
          const items = await snapshots(scope, await loadProducts(scope, { handle }))
          return res.json({ products: items.map(s => s.item), missing: handle.filter(h => !items.some(s => s.item.handle === h)) })
        }
      }
    } catch (error) {
      if (error instanceof ContractValidationError || (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA))
        return res.status(400).json({ message: error.message })
      throw error
    }
  }
}
