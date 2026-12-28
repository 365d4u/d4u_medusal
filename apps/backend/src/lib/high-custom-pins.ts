import type { MedusaContainer } from '@medusajs/framework/types'
import type { StoreHighCustomPinsResponse } from '../shared/contracts'
import { highCustomProductCards } from './storefront-catalog'
import { mergePins, projectPins, publicCard, type ProjectedPin, type ValidPin } from './high-custom-pins-projection'
import type HighCustomPinsService from '../modules/high-custom-pins/service'
import { mediaHosts } from '../modules/high-custom-pins/validation'
import { pinScope, type PinScope } from '../shared/contracts/high-custom-pins'

export const storePinSubcategories = [
  'pendant','chain','bracelet','group-product','earrings','ring','grillz','watch','glasses',
] as const satisfies readonly Exclude<PinScope,'all'>[]
const byteBudget = 960 * 1024

function boundedResponse(base:StoreHighCustomPinsResponse, items:StoreHighCustomPinsResponse['items']) {
  function prefix(length:number) {
    const kept = items.slice(0,length)
    const products = kept.filter(item=>item.kind === 'product')
    return {...base,items:kept,pinned_product_ids:products.map(p=>p.product.id),
      pinned_product_handles:products.map(p=>p.product.handle)}
  }
  const bytes = (payload:StoreHighCustomPinsResponse)=>Buffer.byteLength(JSON.stringify(payload),'utf8')
  const payload = prefix(items.length)
  if (bytes(payload) <= byteBudget) return payload

  // Serialized size increases with each item. Find the longest complete prefix,
  // including both product exclusion lists, without re-encoding every suffix.
  let low = 0, high = items.length
  while (high-low > 1) {
    const mid = Math.floor((low+high)/2)
    if (bytes(prefix(mid)) <= byteBudget) low = mid
    else high = mid
  }
  const result = prefix(low)
  console.warn(JSON.stringify({event:'high_custom_pins_truncated',scope:base.category ?? 'all',
    truncated_count:items.length-low,byte_length:bytes(result)}))
  return result
}

export function createHighCustomPinsReader(env:NodeJS.ProcessEnv) {
  const enabled = env.HIGH_CUSTOM_PINS_SOURCE === 'native'
  const hosts = mediaHosts(env)
  return async (scope: MedusaContainer, channels:string[], category:string | null):Promise<StoreHighCustomPinsResponse> => {
    const result: StoreHighCustomPinsResponse = {enabled,degraded:false,category,pinned_product_ids:[],pinned_product_handles:[],items:[]}
    const key = pinScope(category ?? 'all')
    if (!enabled || !key) return result
    const aggregate = category === null
    const sources:PinScope[] = aggregate ? ['all',...storePinSubcategories] : [key]
    let buckets:ProjectedPin[][]
    try {
      const service = scope.resolve<HighCustomPinsService>('highCustomPins')
      const live = aggregate ? await service.storeAllScopes(hosts) : new Map([[key,await service.store(key,hosts)]])
      buckets = sources.map(source=>projectPins(live.get(source) ?? [],category,hosts))
    } catch { return {...result,degraded:true} }

    const refs = buckets.flat().filter(p=>p.kind === 'product')
    const {products,pinScopes} = await highCustomProductCards(scope,channels,{
      category,ids:refs.flatMap(p=>p.product_id ?? []),handles:refs.flatMap(p=>p.product_handle ?? []),
    }).catch(()=>{ result.degraded = true; return null }) ?? {products:[],pinScopes:undefined}
    const byId = new Map(products.map(p=>[p.id,p]))
    const byHandle = new Map(products.map(p=>[p.handle,p]))
    const valid = buckets.map((bucket,index)=>bucket.flatMap((pin):ValidPin[]=>{
      if (pin.kind === 'daily_story') return [pin]
      const product = pin.product_id ? byId.get(pin.product_id) : byHandle.get(pin.product_handle ?? '')
      if (!product) return []
      const source = sources[index]
      if (aggregate && source !== 'all' && !pinScopes?.get(product.id)?.has(source)) return []
      const card = publicCard(product,hosts)
      if (!card) return []
      return [{key:product.id,item:{pin_id:pin.pin_id,position:pin.position,kind:'product',product:card}}]
    }))
    return boundedResponse(result,mergePins(valid,aggregate))
  }
}

export const highCustomPins = createHighCustomPinsReader(process.env)
