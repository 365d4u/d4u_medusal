import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { importCroperMedia, parseCroperMedia } from '../src/modules/customer-account/croper-stage-media-import'
import { storedFlowDetail } from '../src/modules/customer-account/flow-order-staging-projection'
import { mirrorDetail, mirrorListSql } from '../src/modules/customer-account/flow-products-read'
import { Migration20261223051700 } from '../src/modules/customer-account/migrations/Migration20261223051700'
import { Migration20261223010000 } from '../src/modules/customer-account/migrations/Migration20261223010000'
import { Migration20261223050600 } from '../src/modules/customer-account/migrations/Migration20261223050600'

const cdn = 'https://img.3654u.top/'
const snapshot_at = '2026-12-23T01:00:00Z'
const flat = { source_report_id:'1', product_no:'CD1', folder_type:'flat', media_type:'image', url:cdn+'ring.jpg', snapshot_at }
const cad = { ...flat, source_report_id:'2', folder_type:'3d', url:cdn+'whole.webp' }
const wax = { ...flat, source_report_id:'3', folder_type:'prod', prod_subtype:'wax', url:cdn+'wax.png' }
const silver = { ...wax, source_report_id:'4', prod_subtype:'silver', media_type:'video', url:cdn+'casting.mp4' }
const badUrls = [
  'http://img.3654u.top/x.png','https://img.365d4u.cn/x.jpg','https://img.3654u.top.invalid/x.jpg',
  'https://me@img.3654u.top/x.jpg','https://img.3654u.top:443/x.jpg',
  ...['signed?token=x.jpg','fragment#x.jpg','a b.jpg','a\nb.jpg','a\\b.jpg','a\u007fb.jpg','a\u00a0b.jpg',
    'x.svg','x.mp4','x'.repeat(2048)+'.jpg'].map(path => cdn+path),
]

test('strict snapshot projection accepts only the four production stages and typed R2 URLs', () => {
  for (const url of badUrls) assert.equal(parseCroperMedia({...flat,url}),'rejected_url')
  for (const row of [null, [], { ...flat, note:'secret' }, { ...flat, folder_type:'preview' },
    { ...flat, folder_type:'shipment' }, { ...flat, prod_subtype:'silver' }, { ...wax, prod_subtype:null },
    { ...cad, crop_index:1.1 }, { ...cad, crop_index:-1 }, { ...flat, captured_at:'2026-02-30T00:00:00Z' },
    { ...flat, snapshot_at:'today' }, { ...flat, source_report_id:42 }, { ...silver, media_type:'image' }])
    assert.equal(parseCroperMedia(row),'rejected_row')
  for (const ext of ['jpg','JPEG','png','webp','gif','avif','mp4','MOV','m4v','webm']) {
    const source = /^(mp4|MOV|m4v|webm)$/.test(ext) ? silver : flat
    assert.equal(typeof parseCroperMedia({ ...source,url:cdn+'file.'+ext }),'object')
  }
  assert.doesNotMatch(mirrorListSql,/join|stage_media|detail_json/i)
  const projected = storedFlowDetail({galleries:[{kind:'cad',media:[
    {type:'image',url:cad.url},{type:'image',url:cad.url+'?secret'},
  ]}]}, Array.from({length:60},(_,i) => ({gallery_kind:'cad',media_url:cdn+i+'.jpg'})))
  assert.equal(projected.galleries[0].media.length,48)
  assert.deepEqual(projected.galleries[0].media[0],{ type:'image',url:cad.url })
})

test('stage imports preserve IDs, ownership, round order and hidden state across replays', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  for (const Migration of [Migration20261223010000, Migration20261223050600, Migration20261223050600]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) {
      assert.match(String(sql),/^CREATE (TABLE|INDEX) IF NOT EXISTS /)
      await db.query(String(sql))
    }
  }
  const directory = new Migration20261223051700(null!,null!)
  await directory.up()
  for (const sql of directory.getQueries()) await db.query(String(sql))
  const rollback = new Migration20261223050600(null!,null!)
  await rollback.down()
  assert.deepEqual(rollback.getQueries(),[])
  const key = 'FS_'+'A'.repeat(32)
  await db.exec(`CREATE TABLE customer(id text,email text,deleted_at timestamptz);
    INSERT INTO customer VALUES ('owner','buyer@example.test',NULL);
    INSERT INTO public.d4u_flow_order_staging
      (id,source_key,flow_product_no,order_no,status,link_source,linked_customer_id,flow_email_normalized,audit_bucket,detail_json)
    VALUES ('${key}','one','CD1','CD1','生产阶段','auto_email','owner','buyer@example.test','A1_LINKED',
      '{"galleries":[{"kind":"sketch","media":[{"url":"https://img.365d4u.cn/first.jpg"},{"url":"${flat.url}"}]}]}'),
      ('FS_'||repeat('B',32),'two','MULTI','CD2','','admin_manual','owner',NULL,'B1_NO_EMAIL','{}'),
      ('FS_'||repeat('C',32),'three','MULTI','CD2','','admin_manual','other',NULL,'B1_NO_EMAIL','{}')`)
  const table = 'public.d4u_flow_order_stage_media'
  const input = [silver, wax, { ...cad, source_report_id:'5', crop_index:10, url:cdn+'10.jpg' },
    { ...cad, source_report_id:'6', crop_index:0, url:cdn+'0.jpg' }, cad, flat,
    { ...cad, source_report_id:'7', captured_at:snapshot_at, url:cdn+'revision.webp' }]
  const extra = [null, { ...flat,url:cdn+'x.jpg?private' }, { ...flat, source_report_id:'8',product_no:'unknown' },
    { ...flat,source_report_id:'9',product_no:'MULTI' }, { ...flat,source_report_id:'10',product_no:'TEST_WEB_1' }]
  const dry = await importCroperMedia(db,[...input,...extra])
  assert.equal(dry.matched_rows,7)
  assert.equal(dry.matched_products,1)
  assert.equal(dry.unmatched_products,2)
  assert.equal(dry.rejected_url,1)
  assert.equal(dry.rejected_row,1)
  assert.equal(dry.excluded_test,1)
  assert.doesNotMatch(JSON.stringify(dry),/CD1|MULTI|img\.|private|buyer|TEST_WEB/)
  const rows = async () => (await db.query<{id:string}>(`SELECT * FROM ${table} ORDER BY source_report_id`)).rows
  assert.equal((await rows()).length,0)
  const first = await importCroperMedia(db,[...input,...extra],{apply:true})
  assert.equal(first.inserted,9)
  assert.equal(first.unlinked_pending_staging,2)
  assert.equal((await mirrorDetail(db,'other',null,'CD2'))?.galleries.length,0)
  assert.deepEqual(first.by_kind,{sketch:3,cad:4,wax:1,casting:1})
  assert.deepEqual(first.by_media_type,{image:8,video:1})
  const before = await rows()
  const replay = await importCroperMedia(db,[...input].reverse(),{apply:true})
  assert.deepEqual([replay.inserted,replay.updated,replay.unchanged],[0,0,7])
  assert.deepEqual(await rows(),before)
  const detail = () => mirrorDetail(db,'owner','buyer@example.test',key)
  const order = await detail()
  assert.equal(order?.status,'')
  assert.deepEqual(order?.galleries.map(g => g.kind),['sketch','cad','wax','casting'])
  assert.deepEqual(order?.galleries[0].media.map(m => m.url),['https://img.365d4u.cn/first.jpg',flat.url])
  assert.deepEqual(order?.galleries[1].media.map(m => m.url),[cad.url,cdn+'0.jpg',cdn+'10.jpg',cdn+'revision.webp'])
  assert.deepEqual(order?.galleries[3].media,[{type:'video',url:silver.url}])
  assert.doesNotMatch(JSON.stringify(order),/FSM_|report_id|staging_id|croper|media_role|crop_index/)
  assert.equal(await mirrorDetail(db,'other','buyer@example.test',key),null)
  assert.equal(await mirrorDetail(db,'owner','changed@example.test',key),null)
  const changed = { ...flat,url:cdn+'new.jpg',snapshot_at:'2026-12-24T01:00:00Z' }
  assert.equal((await importCroperMedia(db,[changed],{apply:true})).updated,1)
  assert.equal((await rows())[0].id,before[0].id)
  const options = {apply:true,hideMissing:true}
  for (const partial of [[],[changed,null],[changed,wax]]) {
    assert.equal((await importCroperMedia(db,partial,options)).hide_skipped,true)
    assert.equal((await detail())?.galleries.length,4)
  }
  assert.equal((await importCroperMedia(db,[changed],options)).hidden,8)
  assert.equal((await importCroperMedia(db,[changed],options)).hidden,0)
  assert.equal((await importCroperMedia(db,input,{apply:true})).updated,0)
  assert.deepEqual((await detail())?.galleries.map(g => g.kind),['sketch'])
  for (const url of badUrls) await assert.rejects(db.query(`UPDATE ${table} SET media_url=$1 WHERE source_report_id='1'`,[url]))
  await db.query('DELETE FROM public.d4u_flow_order_staging WHERE id=$1',[key])
  assert.equal((await rows()).length,9)
  assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE staging_id IS NOT NULL`)).rows.length,0)
})
