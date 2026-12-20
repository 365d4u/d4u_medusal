import { endpoint } from '../../../../../lib/customization-http'
import { productQuoteContexts } from '../../../../../lib/storefront-categories'
import { quoteOnlyProduct } from '../../../../../lib/storefront-pricing'
import { getProductSpecByProductId, upsertProductSpec } from '../../../../../modules/customization/product-specs'
import { notFound, staff } from '../../../../../modules/customization/store'
import { formatCustomProductPricingDisplay, normalizeCustomProductPricingInput, type StoreCustomProductPricing } from '../../../../../shared/contracts'

export const AUTHENTICATE = false

function display(pricing: StoreCustomProductPricing) {
  return pricing.pricing_mode === 'custom_quote' ? formatCustomProductPricingDisplay(pricing) : null
}

export const GET = endpoint('staff', async ({reader}, {id:product_id}) => {
  if (!product_id) notFound()
  const product = (await productQuoteContexts(reader,[product_id])).get(product_id) ?? notFound()
  const spec = await getProductSpecByProductId(reader,product_id)
  const legacy = quoteOnlyProduct(product)
  const resolved_pricing = normalizeCustomProductPricingInput(spec ?? {pricing_mode:legacy ? 'custom_quote' : 'standard'})
  return {product_id, spec, resolved_pricing, display:display(resolved_pricing),
    source:spec ? 'spec' : legacy ? 'legacy_heuristic' : 'default_standard'}
})

export const PUT = endpoint('staff', async ({reader}, {id:product_id,body,actor}) => {
  if (!product_id || !(await productQuoteContexts(reader,[product_id])).has(product_id)) notFound()
  // Admin may clear a deposit with a nonpositive integer. Persist an absent
  // amount so the public pricing contract stays positive-cents-or-null.
  const pricing = normalizeCustomProductPricingInput(Number.isSafeInteger(body.deposit_cents) && body.deposit_cents <= 0
    ? { ...body, deposit_cents: null } : body)
  const spec = await upsertProductSpec(reader, {...pricing, product_id, updated_by:staff(actor).id})
  return {product_id, spec, display:display(spec)}
})
