import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createStockLocationsWorkflow, linkSalesChannelsToStockLocationWorkflow, updateRegionsWorkflow, createShippingOptionsWorkflow, createInventoryLevelsWorkflow, updateStoresWorkflow } from "@medusajs/medusa/core-flows"

export const minimumShippingRule = (zoneName: string) => zoneName === 'International'
  ? [{attribute:'d4u_minimum_met',operator:'eq' as const,value:'true'}] : []

export default async function configure({ container }: ExecArgs) {
  const fulfillment=container.resolve(Modules.FULFILLMENT), locations=container.resolve(Modules.STOCK_LOCATION)
  const query=container.resolve(ContainerRegistrationKeys.QUERY),link=container.resolve(ContainerRegistrationKeys.LINK)
  const [channel]=await container.resolve(Modules.SALES_CHANNEL).listSalesChannels({name:"365D4U Storefront"})
  const regions=container.resolve(Modules.REGION)
  const [region]=await regions.listRegions({name:"365D4U International"},{relations:["countries"]})
  const countries=await regions.listCountries({},{take:300})
  const providers=(await container.resolve(Modules.PAYMENT).listPaymentProviders({is_enabled:true})).map(p=>p.id).filter(id=>id!=="pp_system_default")
  // Verified WooCommerce allowed_countries=all and ship_to_countries="".
  await updateRegionsWorkflow(container).run({input:{selector:{id:region.id},update:{countries:countries.map(c=>c.iso_2!),payment_providers:providers,automatic_taxes:false}}})
  let [location]=await locations.listStockLocations({name:"365D4U Warehouse"})
  if(!location) [location]=(await createStockLocationsWorkflow(container).run({input:{locations:[{name:"365D4U Warehouse"}]}})).result
  await linkSalesChannelsToStockLocationWorkflow(container).run({input:{id:location.id,add:[channel.id]}})
  const [store]=await container.resolve(Modules.STORE).listStores()
  const useDefaultName = !store.name || ["Medusa Store", "365D4U Commerce"].includes(store.name)
  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        ...(useDefaultName ? { name: "365d4u Store" } : {}),
        default_location_id: location.id,
      },
    },
  })
  const [profile]=await fulfillment.listShippingProfiles({type:"default"})
  let [set]=await fulfillment.listFulfillmentSets({name:"365D4U Delivery"},{relations:["service_zones"]})
  if(!set){
    set=await fulfillment.createFulfillmentSets({name:"365D4U Delivery",type:"shipping",service_zones:[
      {name:"United States",geo_zones:[{type:"country",country_code:"us"}]},
      {name:"International",geo_zones:countries.filter(c=>c.iso_2!=="us").map(c=>({type:"country" as const,country_code:c.iso_2!}))},
    ]})
    await link.create({[Modules.STOCK_LOCATION]:{stock_location_id:location.id},[Modules.FULFILLMENT]:{fulfillment_set_id:set.id}})
    await link.create({[Modules.STOCK_LOCATION]:{stock_location_id:location.id},[Modules.FULFILLMENT]:{fulfillment_provider_id:"manual_manual"}})
  }
  for(const zone of set.service_zones){
    if(zone.name==="International"){
      const [fresh]=await fulfillment.listServiceZones({id:zone.id},{relations:["geo_zones"]})
      const existing=fresh.geo_zones
      const missing=countries.filter(c=>c.iso_2!=="us"&&!existing.some(g=>g.country_code===c.iso_2))
      if(missing.length)await fulfillment.createGeoZones(missing.map(c=>({service_zone_id:zone.id,type:"country",country_code:c.iso_2!})))
    }
    if((await fulfillment.listShippingOptions({service_zone:{id:zone.id}})).length)continue
    await createShippingOptionsWorkflow(container).run({input:[{name:zone.name==="International"?"Free shipping (orders $300+)":"Free shipping",service_zone_id:zone.id,shipping_profile_id:profile.id,provider_id:"manual_manual",price_type:"flat",type:{label:"Standard delivery",description:"365D4U standard delivery",code:"standard"},prices:[{currency_code:"usd",amount:0}],rules:[{attribute:"enabled_in_store",operator:"eq",value:"true"},{attribute:"is_return",operator:"eq",value:"false"},...minimumShippingRule(zone.name)]}]})
  }
  const {data:variants}=await query.graph({entity:"product_variant",fields:["id","manage_inventory","metadata","inventory_items.inventory_item_id"],pagination:{take:10000}})
  let levels=0
  const inventory=container.resolve(Modules.INVENTORY)
  for(const variant of variants){
    if(!variant.manage_inventory)continue
    for(const item of variant.inventory_items||[]){
      if(!item)continue
      if((await inventory.listInventoryLevels({inventory_item_id:item.inventory_item_id,location_id:location.id})).length)continue
      await createInventoryLevelsWorkflow(container).run({input:{inventory_levels:[{inventory_item_id:item.inventory_item_id,location_id:location.id,stocked_quantity:Math.max(0,Number(variant.metadata?.source_stock)||0)}]}})
      levels++
    }
  }
  container.resolve(ContainerRegistrationKeys.LOGGER).info(`Store configured: ${providers.length} payment providers, ${levels} new inventory levels`)
}
