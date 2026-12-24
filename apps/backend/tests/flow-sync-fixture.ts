import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { masterRouter } from './master-iam-fixture'
import { database } from '../src/modules/payment-shared/security'

export async function localSite(t:import('node:test').TestContext,name:string) {
  const url=new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.equal(url.pathname,'/'+name)
  assert.ok(+url.port>10000 && !url.password && !url.search)
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const db=database(url.href)
  t.after(()=>db.end())
  const {rows:[info]}=await db.query("SELECT current_setting('data_directory') dir,current_setting('server_version_num')::int v")
  assert.equal(Math.floor(info.v/10000),17)
  assert.equal(await realpath(info.dir),await realpath(process.env.FLOW_SYNC_TEST_PG_DIR!))
  const base='/admin/internal/flow-sync'
  const {origin}=await masterRouter(t,base)
  process.env.FLOW_SYNC_API_URL=origin
  process.env.FLOW_SYNC_API_TOKEN=randomBytes(32).toString('hex')
  process.env.R2_PUBLIC_URL='https://img.3654u.top'
  await db.query(`INSERT INTO product(id,title,handle,status,metadata)
    VALUES ('generic','Generic','d4u-custom-jewelry-generic','draft','{"internal_only":true,"d4u_generic_custom_product":true}');
    INSERT INTO product_variant(id,title,product_id,sku) VALUES ('variant','Generic','generic','CUSTOM-JEWELRY-GENERIC')`)
  const request=async(path:string,body?:unknown,status=200)=>{
    const response=await fetch(origin+base+'/'+path,{method:body?'POST':'GET',
      headers:{'X-Flow-Sync-Token':process.env.FLOW_SYNC_API_TOKEN!,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    const result=await response.json()
    assert.equal(response.status,status,path+' '+(result.code??''))
    return result
  }
  return {db,request}
}
