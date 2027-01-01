import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { GET as suggestions } from '../../api/admin/products/option-suggestions/route'
import { GET as governance } from '../../api/admin/products/option-governance/route'
import { GET as products } from '../../api/admin/products/option-governance/products/route'
import { POST as preview } from '../../api/admin/products/option-governance/merge/preview/route'
import { sharedPool } from '../../db/pool'
import { productQuoteContexts } from '../../lib/storefront-categories'
import { quoteOnlyProduct } from '../../lib/storefront-pricing'
import { getProductSpecByProductId, listProductSpecsByProductIds } from '../../modules/customization/product-specs'
import { CustomizationError, notFound } from '../../modules/customization/store'
import { ContractValidationError, formatCustomProductPricingDisplay, normalizeCustomProductPricingInput } from '../../shared/contracts'
import { runExpressHandler } from '../core/express-bridge'

// Admin IAM + allowsStaffRequest already enforce products OR custom-orders.
// Keep endpoint('staff') read/error semantics without constructing a payment runtime.
async function specs(request: FastifyRequest, reply: FastifyReply) {
  reply.header('cache-control', 'private, no-store')
  try {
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
  app.get('/admin/custom-orders/product-specs', specs)
  app.get('/admin/custom-orders/product-specs/:product_id', specs)
}
