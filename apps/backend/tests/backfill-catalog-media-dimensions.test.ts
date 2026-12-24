import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { backfill,options } from '../src/scripts/backfill-catalog-media-dimensions'

test('dry run is read only, apply merges just missing pairs, deduplicates and skips racing URLs',async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec('CREATE TABLE product(id text,handle text,thumbnail text,status text,metadata jsonb,deleted_at timestamptz,updated_at timestamptz)')
  const origin = 'https://img.365d4u.com/'
  const image = origin+'a.jpg',cover = origin+'b.mp4',video = origin+'d.mp4'
  const original = {catalog_cover_video:cover,image_width:99999,image_height:2,
    legacy:{price:100,video,gallery_images:[{url:image,alt:'gold'}]},custom:{note:'keep'}}
  for (const id of ['one','two','draft']) await db.query('INSERT INTO product VALUES ($1,$1,$2,$3,$4)',[
    id,id==='two' ? origin+'%61.jpg' : image,id==='draft'?'draft':'published',original])
  const row = async(id:string)=>(await db.query<{metadata:any}>('SELECT metadata FROM product WHERE id=$1',[id])).rows[0].metadata
  const probes:string[] = []
  const probe = async(url:string)=>{probes.push(url);return {width:480,height:720}}
  const dry = await backfill(db,options([]),probe)
  assert.deepEqual([dry.scanned,dry.missing,dry.unique_urls,dry.would_update,dry.updated],[2,2,3,2,0])
  assert.equal(probes.length,3)
  assert.deepEqual(await row('one'),original)
  const apply = await backfill(db,options(['--apply','--handle','one,two','--concurrency','1']),async url=>{
    if (url===cover) {
      await db.query("UPDATE product SET metadata=jsonb_set(metadata,'{legacy,price}','150') WHERE id='one'")
      await db.query("UPDATE product SET thumbnail='changed.jpg' WHERE id='two'")
    }
    return probe(url)
  })
  assert.deepEqual([apply.updated,apply.skipped,apply.failed],[1,1,0])
  assert.match(apply.details[0].reason,/CAS/)
  assert.deepEqual(await row('two'),original)
  assert.deepEqual(await row('one'),{...original,catalog_cover_video_width:480,catalog_cover_video_height:720,
    image_width:480,image_height:720,legacy:{price:150,video,video_width:480,video_height:720,
    gallery_images:[{url:image,alt:'gold',width:480,height:720}]}})
  const again = await backfill(db,options(['--handle','one','--apply']),probe)
  assert.equal(again.unique_urls,0)
  assert.equal(again.updated,0)
  assert.equal((await backfill(db,options(['--force','--handle','one']),probe)).unique_urls,3)
  assert.equal((await backfill(db,options(['--status','all','--limit','1']),probe)).scanned,1)
  assert.throws(()=>options(['--dry-run','--apply']))
  assert.throws(()=>options(['--concurrency','0']))
})
