import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { POST as sync } from '../../api/admin/products/[id]/options/[optionId]/sync/route'
import { POST as apply } from '../../api/admin/products/option-governance/merge/apply/route'
import { canPublishProducts } from '../../lib/staff-access'
import { safeCatalogWrite } from '../../lib/admin-product-status'
import { POST as status } from '../../api/admin/products/[id]/status/route'
import { PUT as library } from '../../api/admin/products/option-governance/library/route'
import { issueCategory, issueLanding } from '../../lib/landing-preview'
import { GET as suggestions } from '../../api/admin/products/option-suggestions/route'
import { GET as governance } from '../../api/admin/products/option-governance/route'
import { GET as products } from '../../api/admin/products/option-governance/products/route'
import { POST as preview } from '../../api/admin/products/option-governance/merge/preview/route'
import { sharedPool } from '../../db/pool'
import { productQuoteContexts } from '../../lib/storefront-categories'
import { quoteOnlyProduct } from '../../lib/storefront-pricing'
import { getProductSpecByProductId, listProductSpecsByProductIds, upsertProductSpec } from '../../modules/customization/product-specs'
import { CustomizationError, notFound } from '../../modules/customization/store'
import { ContractValidationError, formatCustomProductPricingDisplay, normalizeCustomProductPricingInput } from '../../shared/contracts'
import { getExpressRequest, runExpressHandler } from '../core/express-bridge'

// The Admin hook applies allowsStaffRequest, including the custom-order admin
// requirement for writes. Mirror endpoint('staff') without a payment runtime.
async function specs(request: FastifyRequest, reply: FastifyReply) {
  reply.header('cache-control', 'private, no-store')
  try {
    const body = (request.body ?? {}) as Record<string, unknown>
    if (request.method === 'PUT' && (typeof body !== 'object' || Array.isArray(body))) {
      throw new CustomizationError(400, 'INVALID_BODY', 'Expected a JSON object')
    }
    const db = sharedPool()
    const { product_id } = request.params as { product_id?: string }
    if (!product_id) {
      const { product_ids } = request.query as { product_ids?: unknown }
      const ids = typeof product_ids === 'string' ? product_ids.split(',').map(id => id.trim()) : []
      if (!ids.length || ids.length > 100 || ids.some(id => !id || id.length > 255 || id.includes('\0'))) {
        throw new CustomizationError(400, 'INVALID_INPUT', 'Provide 1 to 100 comma-separated product_ids')
      }
      return reply.send({ specs: Object.fromEntries(await listProductSpecsByProductIds(db, ids)) })
    }
    const product = (await productQuoteContexts(db, [product_id])).get(product_id) ?? notFound()
    if (request.method === 'PUT') {
      const updated_by = getExpressRequest(request).auth_context?.actor_id
      if (!updated_by) throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
      const pricing = normalizeCustomProductPricingInput(
        Number.isSafeInteger(body.deposit_cents) && Number(body.deposit_cents) <= 0 ? { ...body, deposit_cents: null } : body)
      const spec = await upsertProductSpec(db, { ...pricing, product_id, updated_by })
      return reply.send({ product_id, spec, display: spec.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(spec) : null })
    }
    const spec = await getProductSpecByProductId(db, product_id)
    const legacy = quoteOnlyProduct(product)
    const resolved_pricing = normalizeCustomProductPricingInput(spec ?? { pricing_mode: legacy ? 'custom_quote' : 'standard' })
    return reply.send({
      product_id, spec, resolved_pricing,
      display: resolved_pricing.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(resolved_pricing) : null,
      source: spec ? 'spec' : legacy ? 'legacy_heuristic' : 'default_standard',
    })
  } catch (err) {
    if (err instanceof ContractValidationError) return reply.code(err.httpStatus).send(err.toJSON())
    if (err instanceof CustomizationError) return reply.code(err.httpStatus).send({ code: err.code, message: err.message })
    if ((err as { code?: string } | null)?.code === '23505') {
      return reply.code(409).send({ code: 'CONFLICT', message: 'Resource or payment already exists' })
    }
    return reply.code(500).send({ code: 'CUSTOMIZATION_UNAVAILABLE', message: 'Request could not be completed' })
  }
}

export async function registerAdminProductsRoutes(app: FastifyInstance) {
  for (const [path, handler] of [
    ['/admin/products/option-suggestions', suggestions],
    ['/admin/products/option-governance', governance],
    ['/admin/products/option-governance/products', products],
  ] as const) {
    app.get(path, async (request, reply) => {
      await runExpressHandler(handler, request, reply)
    })
  }
  app.post('/admin/products/option-governance/merge/preview', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    await runExpressHandler(preview, request, reply)
  })
  app.post('/admin/products/:id/options/:optionId/sync', { bodyLimit: 64 * 1024 }, async (request, reply) => {
    const req = getExpressRequest(request)
    req.body = request.body
    if (!await safeCatalogWrite(req, canPublishProducts(req.staff_grant))) {
      return reply.code(403).send({type:'forbidden',message:'Protected product or field'})
    }
    return runExpressHandler(sync, request, reply)
  })
  app.post('/admin/products/option-governance/merge/apply', { bodyLimit: 32 * 1024 },
    (request, reply) => runExpressHandler(apply, request, reply))
  app.post('/admin/category-preview/handoff', { bodyLimit: 2 * 1024 },
    (request, reply) => runExpressHandler(issueCategory, request, reply))
  app.post('/admin/landing-preview/handoff', { bodyLimit: 2 * 1024 },
    (request, reply) => runExpressHandler(issueLanding, request, reply))
  app.post('/admin/products/:id/status', { bodyLimit: 2 * 1024 },
    (request, reply) => runExpressHandler(status, request, reply))
  app.put('/admin/products/option-governance/library', { bodyLimit: 256 * 1024 },
    (request, reply) => runExpressHandler(library, request, reply))
  app.put('/admin/custom-orders/product-specs/:product_id', { bodyLimit: 100 * 1024 }, specs)
  app.get('/admin/custom-orders/product-specs', specs)
  app.get('/admin/custom-orders/product-specs/:product_id', specs)
}
