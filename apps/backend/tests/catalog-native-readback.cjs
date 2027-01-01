// Invoked only by medusa exec in the disposable native test project.
const { Modules, QueryContext, getVariantAvailability } = require('@medusajs/framework/utils')
const { writeFileSync } = require('node:fs')

exports.default = async ({ container }) => {
  const query = container.resolve('query')
  const context = { currency_code: 'usd', region_id: 'reg_test', customer: { groups: [] } }
  const { data: products } = await query.graph({
    entity: 'product',
    filters: { id: JSON.parse(process.env.PRODUCT_IDS) },
    fields: [
      'id',
      'title',
      'handle',
      'metadata',
      'status',
      'images.*',
      'categories.handle',
      'collection.handle',
      'tags.value',
      'sales_channels.id',
      'shipping_profile.id',
      'options.id',
      'options.title',
      'options.values.*',
      'variants.id',
      'variants.title',
      'variants.sku',
      'variants.options.*',
      'variants.price_set.id',
      'variants.inventory_items.*',
    ],
  })
  const variant_ids = products.flatMap(p => p.variants.map(v => v.id))
  const { data: variants } = await query.graph({
    entity: 'variant',
    filters: { id: variant_ids },
    fields: [
      'id',
      'sku',
      'product_id',
      'title',
      'metadata',
      'calculated_price.*',
      'manage_inventory',
      'allow_backorder',
      'options.value',
      'options.option_id',
      'product.sales_channels.id',
      'product.id',
      'product.metadata',
      'product.status',
      'product.options.id',
      'product.options.title',
    ],
    context: { calculated_price: QueryContext(context) },
    pagination: { take: variant_ids.length },
  })
  const id = products.flatMap(p => p.variants.map(v => v.price_set.id))
  const prices = await container.resolve(Modules.PRICING).calculatePrices({ id }, { context })
  const stock = await getVariantAvailability(query, { sales_channel_id: 'sc_test', variant_ids })
  writeFileSync('readback.json', JSON.stringify({ products, variants, prices, stock }))
}
