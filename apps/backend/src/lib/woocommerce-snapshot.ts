import { positiveId,wooStatuses } from './woocommerce-contract'

// Import only actual Woo REST responses; do not invent missing payment metadata.
export function validateWooSnapshots(input:any){
  if(!Array.isArray(input)||!input.length||input.length>10000)throw Error('Expected 1–10000 WooCommerce order objects.')
  const ids=new Set<number>()
  for(const o of input){
    if(!o||!positiveId(o.id)||ids.has(Number(o.id)))throw Error('Invalid or duplicate snapshot order ID.')
    ids.add(Number(o.id))
    if(!wooStatuses.includes(o.status)||typeof o.order_key!=='string'||!Array.isArray(o.meta_data)||!Array.isArray(o.refunds)||!o.billing||!o.shipping||!/^\d+(\.\d+)?$/.test(String(o.total))||!o.currency)throw Error('Incomplete WooCommerce REST order snapshot.')
    for(const name of ['date_created_gmt','date_modified_gmt'])if(typeof o[name]!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(o[name])||!Number.isFinite(Date.parse(o[name]+'Z')))throw Error('Missing or invalid snapshot timestamp.')
  }
  return input
}
export async function importWooSnapshots(pool:any,input:any){
  const snapshots=validateWooSnapshots(input),client=await pool.connect()
  try{
    await client.query('BEGIN')
    for(const o of snapshots){
      const result=await client.query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL FOR UPDATE",['order:'+o.id])
      if(!result.rows.length)throw Error('Snapshot has no matching historical archive. Import history first.')
      const old=result.rows[0].payload
      if(Number(old.id)!==Number(o.id)||old.type!=='shop_order')throw Error('Snapshot does not match an archived shop order.')
      const previous=old.woo_rest?.date_modified_gmt||old.date_updated_gmt
      if(previous&&Date.parse(String(previous).replace(' ','T').replace(/Z$/,'')+'Z')>Date.parse(o.date_modified_gmt+'Z'))throw Error('Refusing a snapshot older than the archived order.')
      await client.query("UPDATE d4u_content_record SET payload=jsonb_set(payload,'{woo_rest}',$2::jsonb),updated_at=now() WHERE key=$1 AND deleted_at IS NULL",['order:'+o.id,JSON.stringify(o)])
    }
    await client.query('COMMIT')
    return snapshots.length
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
