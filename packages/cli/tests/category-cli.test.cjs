const assert = require('node:assert/strict')
const { execFile, spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const { test } = require('node:test')
const { promisify } = require('node:util')
const sharp = require('sharp')
const bin = join(__dirname,'../dist/bin.js')

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'category-cli-'))
  const file = join(home,'page.json')
  const calls = []
  const commands = []
  let revision = 0
  const server = createServer(async (req,res)=>{
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.method === 'PUT') {
      assert.equal(req.headers.authorization,undefined)
      assert.equal(req.headers['x-d4u-cli-command'],undefined)
      assert.equal((await sharp(Buffer.concat(chunks)).metadata()).width,1200)
      res.end()
      return
    }
    assert.equal(req.headers.authorization,'Bearer local-cli-test')
    assert.equal(req.headers['x-d4u-cli-version'],'0.10.0')
    commands.push(req.headers['x-d4u-cli-command'])
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    const path = req.url.replace('/admin/catalog-cli/categories/','')
    calls.push({path,body,method:req.method})
    const result = path === 'schema' ? {schema_version:1} :
      path === 'media/prepare' ? {upload_url:env.D4U_API_URL+'/put',upload_ticket:'ticket',headers:{'Content-Type':'image/webp'}} :
      path === 'media/complete' ? {url:'https://img.3654u.top/test_c365/medusa/category-assets/rings-banner-mobile-123.webp'} :
      path.endsWith('/draft') ? {draft_id:'cpd_test',revision:++revision,preview_url:'https://local.test/preview/category/cpd_test'} :
      {valid:true,config:null,live_version:null}
    res.end(JSON.stringify(result))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const env = {...process.env,HOME:home,USERPROFILE:home,D4U_TOKEN:'local-cli-test',D4U_API_URL:'http://127.0.0.1:'+server.address().port}
  t.after(()=>{server.close();rmSync(home,{recursive:true,force:true})})
  async function run(args,code=0) {
    const before = commands.length
    const result = await promisify(execFile)(process.execPath,[bin,'category',...args,'--json'],{env}).catch(e=>e)
    assert.equal(result.code ?? 0,code,result.stdout+result.stderr)
    assert.equal(result.stderr,'')
    const expected = 'category ' + args.slice(0,['page','media'].includes(args[0]) ? 2 : 1).join(' ')
    for (const cmd of commands.slice(before)) assert.equal(cmd,expected)
    return JSON.parse(result.stdout)
  }
  return {home,file,env,run,calls,commands}
}

test('schema, local template, validation, draft, entity-only changes and guarded releases',async t=>{
  const {run,file,calls} = await fixture(t)
  assert.equal((await run(['schema'])).schema_version,1)
  await run(['page','init','rings','--out',file,'--from','default'])
  assert.equal(JSON.parse(readFileSync(file)).sections[0].type,'product_collection')
  await run(['page','validate',file,'--category','rings'])
  assert.equal(calls.at(-1).path,'rings/validate')
  const draft = ['page','draft','rings','--file',file]
  assert.equal((await run([...draft,'--dry-run'])).dry_run,true)
  assert.equal(calls.length,2)
  await run(['page','init','rings','--out',file+'.live','--from','live'])
  assert.equal(calls.at(-1).path,'rings/page')
  assert.equal((await run(draft)).revision,1)
  const edit = ['update','rings','--draft-id','cpd_test','--revision','1','--name','Wedding Rings','--seo-description','Bespoke','--active','false']
  await run(edit)
  assert.deepEqual(calls.at(-1),{path:'rings/draft',method:'POST',body:{draft_id:'cpd_test',revision:1,
    entity_patch:{name:'Wedding Rings',description:'Bespoke',is_active:false}}})
  await run([...edit,'--handle','wrong'],1)
  await run(['page','get','rings','--source','draft','--draft-id','cpd_test'])
  assert.equal(calls.at(-1).path,'rings/page?source=draft&draft_id=cpd_test')
  await run(['page','diff','rings','--draft-id','cpd_test'])
  assert.equal(calls.at(-1).path,'rings/diff?draft_id=cpd_test')
  const publish = ['page','publish','rings','--draft-id','cpd_test','--revision','2','--expected-live-version','none']
  const rollback = ['page','rollback','rings','--version','1','--restore-entity']
  for (const args of [publish,rollback,['page','reset','rings']]) {
    const count = calls.length
    assert.match((await run(args,1)).error,/confirm-publish/)
    assert.equal(calls.length,count)
    await run([...args,'--dry-run'])
    assert.equal(calls.at(-1).body.confirm_publish,undefined)
    await run([...args,'--confirm-publish'])
    const {body,path} = calls.at(-1)
    assert.equal(body.confirm_publish,true)
    assert.equal(path,'rings/'+args[1])
    if (args === rollback) assert.deepEqual(body,{confirm_publish:true,version:1,restore_entity:true})
    if (args === publish) assert.equal(body.expected_live_version,null)
  }
  await run(['page','history','rings','--limit','5'])
  assert.equal(calls.at(-1).path,'rings/history?limit=5')
  await run(['page','revalidate','rings'])
  assert.equal(calls.at(-1).path,'rings/revalidate')
  await run(['page','revoke','cpd_test','--category','rings'])
  assert.equal(calls.at(-1).path,'rings/draft/cpd_test/revoke')
  writeFileSync(file,'{"schema_version":1,"sections":[]}')
  await run(draft,1)
  assert.equal(calls.at(-1).path,'rings/draft/cpd_test/revoke')
})

test('watch carries draft identity and revision across saves', {timeout:15000},async t=>{
  const {file,run,env,calls,commands} = await fixture(t)
  await run(['page','init','rings','--out',file,'--from','default'])
  const child = spawn(process.execPath,[bin,'category','page','draft','rings','--file',file,'--watch','--json'],{env})
  t.after(()=>child.kill())
  const stream = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  assert.equal(JSON.parse((await stream.next()).value).revision,1)
  const config = JSON.parse(readFileSync(file))
  config.header.display_title='Wedding'
  writeFileSync(file,JSON.stringify(config))
  assert.equal(JSON.parse((await stream.next()).value).revision,2)
  assert.deepEqual(commands,['category page draft','category page draft'])
  assert.equal(calls[1].body.revision,1)
  assert.equal(calls[1].body.draft_id,'cpd_test')
})

test('mobile image compression, dry run and unauthenticated direct PUT',async t=>{
  const {home,run,calls} = await fixture(t)
  const file = join(home,'hero.png')
  await sharp({create:{width:1800,height:900,channels:3,background:'white'}}).png().toFile(file)
  const args = ['media','upload',file,'--category','rings','--slot','banner-mobile']
  await run([...args,'--dry-run'])
  assert.equal(calls.length,0)
  await run(args)
  assert.deepEqual(calls.map(c=>c.path),['media/prepare','media/complete'])
  assert.equal(calls[0].body.content_type,'image/webp')
  assert.deepEqual(calls[1].body,{category:'rings',slot:'banner-mobile',kind:'image',width:1200,height:600,upload_ticket:'ticket'})
})
