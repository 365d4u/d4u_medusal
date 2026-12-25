import { requireLegacyImport } from '../lib/legacy-import'
import fs from 'node:fs'
import { Pool } from 'pg'
import { importWooSnapshots } from '../lib/woocommerce-snapshot'

// Explicit maintenance command; never runs on startup or during an HTTP request.
// Input is private Woo REST JSON, not a payment instruction. No Medusa workflow is invoked.
export default async function importWooContract(){
  requireLegacyImport('import-woocommerce-contract')
  const file=process.env.WORDPRESS_ORDER_API_SNAPSHOT
  if(!file)throw Error('WORDPRESS_ORDER_API_SNAPSHOT is required.')
  const input=JSON.parse(fs.readFileSync(file,'utf8'))
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1})
  try{const count=await importWooSnapshots(pool,input);console.log(`Enriched ${count} historical order API snapshots; no payments or notifications created.`)}finally{await pool.end()}
}
