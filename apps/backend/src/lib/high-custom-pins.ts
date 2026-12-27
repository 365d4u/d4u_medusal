import type { MedusaContainer } from '@medusajs/framework/types'
import type { CatalogProductCard, StoreHighCustomPinsResponse } from '../shared/contracts'
import { highCustomProductCards } from './storefront-catalog'
import { projectPins, publicCard, type Pin } from './high-custom-pins-projection'
import type HighCustomPinsService from '../modules/high-custom-pins/service'
import { mediaHosts } from '../modules/high-custom-pins/validation'
import { pinScope } from '../shared/contracts/high-custom-pins'

export function createHighCustomPinsReader(env:NodeJS.ProcessEnv) {
  const enabled = env.HIGH_CUSTOM_PINS_SOURCE === 'native'
  const hosts = mediaHosts(env)
  return async (scope: MedusaContainer, channels:string[], category:string | null):Promise<StoreHighCustomPinsResponse> => {
    const result: StoreHighCustomPinsResponse = {enabled,degraded:false,category,pinned_product_ids:[],pinned_product_handles:[],items:[]}
    const key = pinScope(category ?? 'all')
    if (!enabled || !key) return result
    let pins: Pin[]
    try {
      const service = scope.resolve<HighCustomPinsService>('highCustomPins')
      pins = projectPins(await service.store(key,hosts),category,hosts)
    } catch { return {...result,degraded:true} }
    const refs = pins.filter(p=>p.kind === 'product')
    const cards: CatalogProductCard[] = await highCustomProductCards(scope,channels,{
      category,ids:refs.flatMap(p=>p.product_id ?? []),handles:refs.flatMap(p=>p.product_handle ?? []),
    }).catch(()=>{ result.degraded = true; return [] })
    const byId = new Map(cards.map(p=>[p.id,p]))
    const byHandle = new Map(cards.map(p=>[p.handle,p]))
    for (const pin of pins) {
      if (pin.kind === 'daily_story') {
        result.items.push(pin)
        continue
      }
      const product = pin.product_id ? byId.get(pin.product_id) : byHandle.get(pin.product_handle ?? '')
      if (!product || result.pinned_product_ids.includes(product.id)) continue
      const card = publicCard(product,hosts)
      if (!card) continue
      result.items.push({pin_id:pin.pin_id,position:pin.position,kind:'product',product:card})
      result.pinned_product_ids.push(product.id)
      result.pinned_product_handles.push(product.handle)
    }
    return result
  }
}

export const highCustomPins = createHighCustomPinsReader(process.env)
