import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { PGlite } from '@electric-sql/pglite'
import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'

type Request = (path:string,status:number,jar:string,body:unknown,headers:Record<string,string>,method?:string)=>Promise<{data:any}>

export async function exerciseStories(t:TestContext,pg:PGlite,request:Request,adminId:string,root:string,
  bearer:Record<string,string>,version:Record<string,string>) {
  const original = process.env
  process.env = { ...original, MEDUSA_MEDIA_PROVIDER:'r2',BUSINESS_ENVIRONMENT:'test',
    R2_ENDPOINT:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',R2_BUCKET:'fixture',
    R2_ACCESS_KEY_ID:'fixture',R2_SECRET_ACCESS_KEY:'fixture',STOREFRONT_URL:'http://localhost',
    PUBLIC_BACKEND_URL:'http://localhost',R2_PREFIX:'test_c365/medusa/' }
  t.after(()=>{process.env=original})
  const stories = '/admin/catalog-cli/stories'
  const storyHeaders = {...bearer,...version,'x-d4u-cli-command':'stories draft'}
  const initial = {expected_revision:0,expected_live_version:null}
  await request(stories,426,'',undefined,{...storyHeaders,'x-d4u-cli-version':'0.9.0'})
  await request(stories,401,root,undefined,version)
  assert.equal((await request(stories,200,'',undefined,storyHeaders)).data.placements.length,2)
  await request(stories+'/homepage/draft',200,'',{...initial,items:[]},storyHeaders,'PUT')
  await request(stories+'/homepage/draft',409,'',{...initial,items:[]},storyHeaders,'PUT')
  await request(stories+'/homepage/draft',200,'',{...initial,expected_revision:1},
    {...storyHeaders,'x-d4u-cli-command':'stories revoke'},'DELETE')
  const storyRows = await pg.query<any>("SELECT * FROM d4u_staff_audit_log WHERE resource_type='stories' ORDER BY occurred_at")
  assert.deepEqual(storyRows.rows.map(r=>[r.actor_id,r.resource_id,r.cli_command,r.safe_summary_json.revision]),
    [[adminId,'homepage','stories draft',1],[adminId,'homepage','stories revoke',2]])
  const hot = stories+'/high-custom'
  const detail = (await request(hot,200,'',undefined,storyHeaders)).data
  assert.equal(detail.baseline_items.length,53)
  const items = [{...detail.baseline_items[0],id:'hot-54'}]
  const run = async (action:string,body:object,status=200) => (await request(hot+'/'+action,status,'',body,
    {...storyHeaders,'x-d4u-cli-command':'stories '+action})).data
  await run('validate',{items})
  await run('prepend',{items:[items[0],items[0]]},400)
  const batch = {items,...initial,idempotency_key:'secret-retry-key'}
  assert.equal((await run('prepend',{...batch,dry_run:true})).count,54)
  assert.equal((await run('prepend',batch)).revision,1)
  assert.ok((await run('prepend',batch)).replayed)
  assert.deepEqual((await request(hot+'/diff',200,'',undefined,storyHeaders)).data.added,['hot-54'])
  await run('publish',initial,409)
  const hook = createServer(async (req,res)=>{
    const chunks:Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    const timestamp = req.headers['x-d4u-revalidate-timestamp']
    assert.equal(req.headers['x-d4u-revalidate-signature'],createHmac('sha256','local-key').update(timestamp+'.'+body).digest('hex'))
    assert.deepEqual(JSON.parse(body),{ tags:['stories:high-custom'],paths:['/product-category/high-custom'] })
    hooks++
    res.end()
  })
  let hooks = 0
  hook.listen(0,'127.0.0.1')
  await once(hook,'listening')
  t.after(()=>{hook.closeAllConnections();hook.close()})
  process.env.STOREFRONT_REVALIDATE_URL = 'http://127.0.0.1:'+(hook.address() as AddressInfo).port
  process.env.STOREFRONT_REVALIDATE_INTERNAL_SECRET = 'local-key'
  const published = await run('publish',{...initial,expected_revision:1})
  assert.equal(published.version,2)
  assert.equal(published.revalidation,'succeeded')
  assert.equal((await run('rollback',{expected_revision:2,expected_live_version:2,version:1})).version,3)
  assert.equal((await request(hot+'/history',200,'',undefined,storyHeaders)).data.versions.length,3)
  assert.equal(hooks,2)
  const writes = await pg.query<any>("SELECT * FROM d4u_staff_audit_log WHERE resource_id='high-custom' ORDER BY occurred_at")
  assert.deepEqual(writes.rows.map(r=>[r.cli_command,r.safe_summary_json.version]),
    [['stories prepend',null],['stories publish',2],['stories rollback',3]])
  assert.doesNotMatch(JSON.stringify(writes.rows),/secret-retry-key|videoUrl|posterUrl/)
  for (const phase of ['prepare','complete']) await request(stories+'/media/'+phase,400,'',{},storyHeaders)
  const headers = {...storyHeaders,'x-d4u-cli-command':'stories media upload'}
  const binding = {placement:'homepage',kind:'poster'}
  const signed = await request(stories+'/media/prepare',200,'',{...binding,content_type:'image/webp',content_length:30},headers)
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF....WEBPVP8X')
  bytes.writeUInt32LE(22,4)
  bytes.writeUInt32LE(10,16)
  t.mock.method(S3Client.prototype,'send',async command=>{
    const meta = { ETag:'tag',ContentLength:30,ContentType:'image/webp' }
    if (command instanceof HeadObjectCommand) {
      if (command.input.Key?.includes('/stories/')) throw {$metadata:{httpStatusCode:404}}
      return meta
    }
    if (command instanceof GetObjectCommand)
      return {...meta,ContentRange:'bytes 0-29/30',Body:Readable.from([bytes])}
    return {}
  })
  await request(stories+'/media/complete',200,'',{...binding,upload_ticket:signed.data.upload_ticket},headers)
  const {rows:[media]} = await pg.query<any>("SELECT * FROM d4u_staff_audit_log WHERE cli_command='stories media upload'")
  assert.equal(media.actor_id,adminId)
  assert.equal(media.resource_id,'homepage')
  assert.match(media.safe_summary_json.summary,/Complete poster story-.*webp/)
  assert.ok(!JSON.stringify(media).includes(signed.data.upload_ticket))
}
