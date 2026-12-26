const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { once } = require('node:events')
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const exec = require('node:util').promisify(execFile)
const bin = join(__dirname,'../dist/bin.js')
const item = {kind:'product',pin_id:'a',product_id:'prod_1',product_handle:'ring-ct26jan1',position:1}
async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'pins-'))
  const file = join(home,'items.json')
  writeFileSync(file,JSON.stringify([item]))
  const requests = []
  const server = createServer(async(req,res)=>{
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    assert.equal(req.headers.authorization,'Bearer local-test')
    assert.equal(req.headers['x-d4u-cli-version'],'0.11.0')
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    const path = req.url.replace('/admin/catalog-cli/high-custom-pins','')
    requests.push({ path,body,method:req.method,command:req.headers['x-d4u-cli-command'] })
    const result = req.method === 'PUT' ? {revision:3,version:1}
      : {scope:'ring',revision:2,version:1,items:[],draft:{items:[item]}}
    res.end(JSON.stringify(result))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const env = {...process.env,HOME:home,USERPROFILE:home,D4U_TOKEN:'local-test',D4U_API_URL:'http://127.0.0.1:'+server.address().port}
  t.after(()=>{server.close();rmSync(home,{recursive:true,force:true})})
  async function run(args,code=0) {
    const result = await exec(process.execPath,[bin,'pins',...args,'--json'],{env}).catch(e=>e)
    assert.equal(result.code ?? 0,code,result.stdout+result.stderr)
    assert.equal(result.stderr,'')
    return JSON.parse(result.stdout)
  }
  return { file,run,requests }
}

test('pins routes, draft precedence, exact removal, retry key and reviewed publish locks',async t=>{
  const {file,run,requests} = await fixture(t)
  const last = ()=>requests.at(-1)
  await run(['list'])
  assert.equal(last().path,'')
  await run(['get'])
  assert.equal(last().path,'/all')
  assert.deepEqual((await run(['get','--draft'])).draft.items,[item])
  await run(['validate',file])
  assert.deepEqual(last().body,{items:[item]})
  await run(['set',file,'--expected-revision','0','--expected-live-version','none','--publish'])
  assert.deepEqual(requests.at(-2).body,{expected_revision:0,expected_live_version:null,items:[item]})
  assert.deepEqual(last().body,{expected_revision:3,expected_live_version:1})
  assert.equal(last().path,'/all/publish')
  await run(['prepend',file,'--dry-run','--publish','--idempotency-key','batch','--category','ring'])
  assert.deepEqual(last(),{method:'POST',command:'pins prepend',path:'/ring/prepend',
    body:{items:[item],publish:true,dry_run:true,idempotency_key:'batch',expected_revision:2,expected_live_version:1}})
  for (const id of ['a','prod_1',item.product_handle]) {
    await run(['remove','--id',id])
    assert.equal(last().method,'PUT')
    assert.deepEqual(last().body.items,[])
  }
  await run(['remove','--id','missing'],1)
  assert.equal(last().method,'GET')
  await run(['clear'])
  assert.deepEqual(last().body.items,[])
  await run(['clear','--publish'])
  assert.equal(last().path,'/all/reset')
  for (const action of ['history','diff','publish']) {
    await run([action])
    assert.equal(last().path,'/all/'+action)
  }
  await run(['revoke'])
  assert.equal(last().method,'DELETE')
  await run(['rollback','--version','2'])
  assert.equal(last().body.version,2)
  await run(['rollback','--version','0'],1)
  await run(['get','--category','foo'],1)
})
