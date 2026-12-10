import fs from "node:fs"
import path from "node:path"
import { Pool } from "pg"
import type { ExecArgs, IAuthModuleService } from "@medusajs/framework/types"
import { Modules, ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { medusaAccount } from '../adapters/medusa-account'
import { accountDatabase, type AccountWork } from "../modules/customer-account/database"
import { credentialState } from "../modules/customer-account/credentials"
import { database } from "../modules/payment-shared/security"
import { LEGACY_CONTENT } from "../modules/legacy-content"

// The import and account writers use the same normalized email/customer lock order.
export async function importHistoricalPassword(work: AccountWork, native: ReturnType<typeof medusaAccount>,
  auth: Pick<IAuthModuleService,'listProviderIdentities'|'createAuthIdentities'>, id: string, email: string, passwordHash: string) {
  await work.lock('email:'+email)
  await work.lock('customer:'+id)
  const state = await credentialState(work,id)
  if (state?.wp_password_retired_at) return
  const linked = await native.passwordProviders(id)
  if (linked.some(p => p.provider === 'customer-emailpass')) return
  const existing = await auth.listProviderIdentities({provider:'wordpress',entity_id:email},{ take: 1 })
  if (existing.length && !linked.some(p => p.id === existing[0].id)) throw new Error('Historical credential ownership conflict')
  if (!existing.length) await auth.createAuthIdentities({app_metadata:{customer_id:id},provider_identities:[
    {provider:'wordpress',entity_id:email,provider_metadata:{password_hash:passwordHash}},
  ]})
  await work.query(`INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source) VALUES($1,'wp_imported')
    ON CONFLICT(customer_id) DO UPDATE SET password_verified_source='wp_imported',updated_at=now()
    WHERE d4u_customer_credential_state.password_verified_source='none'`,[id])
}

export default async function importHistory({container}:ExecArgs){
  if(!process.env.WORDPRESS_HISTORY_DIR)throw new Error("WORDPRESS_HISTORY_DIR required")
  const read=(file:string)=>JSON.parse(fs.readFileSync(path.join(process.env.WORDPRESS_HISTORY_DIR!,file+".json"),"utf8"))
  const customers=container.resolve(Modules.CUSTOMER),auth=container.resolve(Modules.AUTH)
  const logger=container.resolve(ContainerRegistrationKeys.LOGGER),content:any=container.resolve(LEGACY_CONTENT)
  const meta:Record<string,any>={}
  for(const m of read("customer_meta"))(meta[m.user_id]||={})[m.key]=m.value
  const mapping:Record<string,string>={}
  const accounts = accountDatabase(database(process.env.DATABASE_URL!))
  const native = medusaAccount(container)
  let count=0
  for(const c of read("customers")){
    const email=c.email.trim().toLowerCase(),m=meta[c.id]||{}
    await accounts.run(async work => {
      await work.lock("email:"+email)
      let [customer]=await customers.listCustomers({email})
      if(customer&&Number(customer.metadata?.legacy_id)!==Number(c.id))throw new Error(`Customer mapping collision for legacy ID ${c.id}`)
      if(!customer){
        const addresses=["billing","shipping"].filter(kind=>m[kind+"_address_1"]).map(kind=>({
          address_name:kind,first_name:m[kind+"_first_name"]||"",last_name:m[kind+"_last_name"]||"",phone:m[kind+"_phone"]||null,
          address_1:m[kind+"_address_1"],address_2:m[kind+"_address_2"]||null,city:m[kind+"_city"]||null,province:m[kind+"_state"]||null,
          postal_code:m[kind+"_postcode"]||null,country_code:(m[kind+"_country"]||"").toLowerCase()||null,is_default_shipping:kind==="shipping",is_default_billing:kind==="billing",
        }))
        customer=await customers.createCustomers({email,first_name:m.first_name||m.billing_first_name||"",last_name:m.last_name||m.billing_last_name||"",phone:m.billing_phone||null,has_account:true,addresses,metadata:{legacy_id:c.id,source:"wordpress",registered_at:c.registered_at}})
      }
      mapping[c.id]=customer.id
      await importHistoricalPassword(work,native,auth,customer.id,email,c.password_hash)
    })
    if(++count%500===0)logger.info(`Migrated ${count} customer accounts`)
  }
  const addresses:Record<string,any[]>={},items:Record<string,any[]>={},itemMeta:Record<string,any>={}
  for(const m of read("order_itemmeta"))(itemMeta[m.item_id]||={})[m.key]=m.value
  for(const a of read("order_addresses"))(addresses[a.order_id]||=[]).push(a)
  for(const i of read("order_items"))(items[i.order_id]||=[]).push({...i,metadata:itemMeta[i.id]||{}})
  const orders=read("orders")
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:2})
  try{
    for(let start=0;start<orders.length;start+=500){
      const batch=orders.slice(start,start+500).map((o:any)=>({id:`legacy_order_${o.id}`,key:`order:${o.id}`,payload:{...o,legacy_customer_id:o.customer_id,customer_id:mapping[o.customer_id]||null,addresses:addresses[o.id]||[],items:items[o.id]||[]}}))
      await pool.query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at) SELECT id,key,payload,now(),now() FROM jsonb_to_recordset($1::jsonb) AS x(id text,key text,payload jsonb) ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE SET payload=excluded.payload,updated_at=now()`,[JSON.stringify(batch)])
      if(start%5000===0)logger.info(`Archived ${Math.min(start+500,orders.length)} historical orders`)
    }
    await pool.query(`CREATE INDEX IF NOT EXISTS d4u_legacy_order_customer ON d4u_content_record ((payload->>'customer_id')) WHERE key LIKE 'order:%' AND deleted_at IS NULL`)
  }finally{await pool.end()}
  const media:Record<string,any[]>={}
  for(const m of read("review_media"))(media[m.review_id]||=[]).push({url:m.media_url,type:m.media_type})
  const reviews=read("reviews").map((r:any)=>({...r,media:media[r.id]||[]}))
  for(const [key,payload] of Object.entries({reviews:{reviews,total:reviews.length},history_migration:{customers:count,orders:orders.length,reviews:reviews.length,completed_at:new Date().toISOString()}})){
    const [record]=await content.listContentRecords({key})
    if(record)await content.updateContentRecords({id:record.id,payload});else await content.createContentRecords({key,payload})
  }
  logger.info(`History migration complete: ${count} customers, ${orders.length} orders, ${reviews.length} reviews`)
}
