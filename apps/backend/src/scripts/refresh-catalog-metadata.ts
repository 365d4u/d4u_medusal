import fs from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
export default async function refreshMetadata({container}:ExecArgs){
  const source=JSON.parse(fs.readFileSync(process.env.WORDPRESS_IMPORT_FILE!,"utf8"))
  const service=container.resolve(Modules.PRODUCT),products=await service.listProducts({},{take:2000})
  const mapping=new Map(source.products.map((p:any)=>[Number(p.legacy_id),p.legacy]))
  let count=0
  for(const product of products){const legacy:any=mapping.get(Number(product.metadata?.legacy_id));if(!legacy)continue
    const previous:any=product.metadata?.legacy||{}
    await service.updateProducts(product.id,{metadata:{...product.metadata,legacy:{...previous,brands:legacy.brands,brand_slugs:legacy.brand_slugs,brand_ids:legacy.brand_ids}}})
    count++
  }
  console.log(`Refreshed brand mapping for ${count} products`)
}
