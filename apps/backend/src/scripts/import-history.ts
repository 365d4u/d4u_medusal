import { requireLegacyImport } from '../lib/legacy-import'
import { lockAccountOwners, silentOwner } from "../modules/customer-account/silent-accounts"
import { ensureWebsiteCustomerProfile } from "../modules/customer-account/customer-master"
import { emailLocalPart } from "../modules/customer-account/customer-name"
import fs from "node:fs"
import path from "node:path"
import { Pool } from "pg"
import type { ExecArgs } from "@medusajs/framework/types"
import { Modules, ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { accountDatabase } from "../modules/customer-account/database"
import { database } from "../modules/payment-shared/security"
import { LEGACY_CONTENT } from "../modules/legacy-content"

// Historical customer files may contain password_hash. Never import that
// credential into Medusa. Existing WordPress identities remain archival only.
export default async function importHistory({container}:ExecArgs){
  requireLegacyImport('import-history')
  if(!process.env.WORDPRESS_HISTORY_DIR)throw new Error("WORDPRESS_HISTORY_DIR required")
  const read=(file:string)=>JSON.parse(fs.readFileSync(path.join(process.env.WORDPRESS_HISTORY_DIR!,file+".json"),"utf8"))
  const customers=container.resolve(Modules.CUSTOMER)
  const logger=container.resolve(ContainerRegistrationKeys.LOGGER),content:any=container.resolve(LEGACY_CONTENT)
  const meta:Record<string,any>={}
  for(const m of read("customer_meta"))(meta[m.user_id]||={})[m.key]=m.value
  const mapping:Record<string,string>={}
  const accounts = accountDatabase(database(process.env.DATABASE_URL!))
  let count=0
  for(const c of read("customers")){
    const email=c.email.trim().toLowerCase(),m=meta[c.id]||{}
    await accounts.run(async work => {
      await work.lock("email:"+email)
      const owner=silentOwner(await lockAccountOwners(work,[email],[],false),email)
      if(owner.status!=="ok")throw new Error("Historical mailbox conflict")
      let customer=owner.member?await customers.retrieveCustomer(owner.member.id):undefined
      if(customer&&Number(customer.metadata?.legacy_id)!==Number(c.id))throw new Error(`Customer mapping collision for legacy ID ${c.id}`)
      if(!customer){
        // An archive does not prove ownership of an existing or disputed grant.
        const blocked=await work.query(`SELECT 1 FROM public.d4u_customer_identity i
          JOIN public.d4u_customer_profile p USING(customer_no) WHERE i.email_normalized=$1
            AND (i.status<>'active' OR p.status<>'active' OR i.medusa_customer_id IS NOT NULL)
          UNION ALL SELECT 1 FROM public.d4u_flow_customer_email WHERE email_normalized=$1
            AND (email_status<>'active' OR linked_customer_id IS NOT NULL)
          UNION ALL SELECT 1 FROM public.d4u_flow_order_staging
            WHERE flow_email_normalized=$1 AND audit_bucket='C1_MULTI_CUS' LIMIT 1`,[email])
        if(blocked.rows.length)throw new Error("Historical mailbox conflict")
        const addresses=["billing","shipping"].filter(kind=>m[kind+"_address_1"]).map(kind=>({
          address_name:kind,first_name:m[kind+"_first_name"]||"",last_name:m[kind+"_last_name"]||"",phone:m[kind+"_phone"]||null,
          address_1:m[kind+"_address_1"],address_2:m[kind+"_address_2"]||null,city:m[kind+"_city"]||null,province:m[kind+"_state"]||null,
          postal_code:m[kind+"_postcode"]||null,country_code:(m[kind+"_country"]||"").toLowerCase()||null,is_default_shipping:kind==="shipping",is_default_billing:kind==="billing",
        }))
        customer=await customers.createCustomers({email,first_name:emailLocalPart(email),last_name:null,phone:m.billing_phone||null,has_account:true,addresses,metadata:{legacy_id:c.id,source:"wordpress",registered_at:c.registered_at}})
      }
      if(customer.has_account)await work.transaction(tx=>ensureWebsiteCustomerProfile(tx,{
        email,medusa_customer_id:customer.id,display_name:[customer.first_name,customer.last_name].filter(Boolean).join(" ")
      }))
      mapping[c.id]=customer.id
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
      await pool.query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at) SELECT id,key,payload,now(),now() FROM jsonb_to_recordset($1::jsonb) AS x(id text,key text,payload jsonb) ON CONFLICT DO NOTHING`,[JSON.stringify(batch)])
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
