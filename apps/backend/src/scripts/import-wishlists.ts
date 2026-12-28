import { requireLegacyImport } from '../lib/legacy-import'
import fs from "node:fs"
import path from "node:path"
import type { ExecArgs } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { database } from "../modules/payment-shared/security"
export default async function importWishlists({container}:ExecArgs){
  requireLegacyImport('import-wishlists')
  const source=JSON.parse(fs.readFileSync(path.join(process.env.WORDPRESS_HISTORY_DIR!,"wishlists.json"),"utf8"))
  const customers=await container.resolve(Modules.CUSTOMER).listCustomers({},{take:10000}),products=await container.resolve(Modules.PRODUCT).listProducts({},{take:2000})
  const customerMap=new Map(customers.map(c=>[Number(c.metadata?.legacy_id),c.id])),productMap=new Map(products.map(p=>[Number(p.metadata?.legacy_id),p.id]))
  const db=database(process.env.DATABASE_URL!)
  for(const row of source){const customer=customerMap.get(Number(row.user_id));if(!customer)continue
    const ids=[...new Set(row.products.map((id:any)=>productMap.get(Number(id))).filter(Boolean))]
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,[`wish_${customer}`,`wishlist:${customer}`,JSON.stringify({ids})])
  }
  console.log(`Wishlist migration complete: ${source.length} source lists processed`)
}
