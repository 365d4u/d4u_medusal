import type { MedusaContainer } from '@medusajs/framework/types'
import { QueryContext, getVariantAvailability } from '@medusajs/framework/utils'

export async function checkoutVariants(scope: MedusaContainer, cart: any, ids: string[]) {
  const query = scope.resolve('query')
  const {data} = await query.graph({entity:'variant',filters:{id:ids},fields:['id','product_id','title','sku','metadata','calculated_price.*','manage_inventory',
    'allow_backorder','options.value','options.option_id','product.sales_channels.id','product.id','product.metadata','product.status',
    'product.options.id','product.options.title'],pagination:{take:ids.length},
    context:{calculated_price:QueryContext({currency_code:cart.currency_code,region_id:cart.region_id,
      customer:{groups:cart.customer?.groups ?? []}})}})
  const managed = data.filter(v=>v.manage_inventory && !v.allow_backorder).map(v=>v.id)
  const stock = managed.length ? await getVariantAvailability(query,{sales_channel_id:cart.sales_channel_id,variant_ids:managed}) : {}
  return {variants:new Map(data.map(v=>[v.id,v])),stock,managed}
}
