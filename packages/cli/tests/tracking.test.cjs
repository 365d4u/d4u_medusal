const {test} = require('node:test')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'tracking-cli-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const file = join(home,'public.json')
  writeFileSync(file,JSON.stringify({enabled:true,pixel_id:'123456'}))
  const mock = join(home,'transport.cjs')
  writeFileSync(mock,`
    globalThis.fetch = async (url,init)=>{
      const assert = require('node:assert/strict')
      assert.equal(init.headers.Authorization,'Bearer test-auth')
      assert.ok(init.headers['x-d4u-cli-version'])
      assert.equal(init.headers['x-d4u-actor-mode'],process.env.D4U_ACTOR_MODE || undefined)
      const path = new URL(url).pathname
      const body = init.body && JSON.parse(init.body)
      if (path.endsWith('/secret')) {
        assert.equal(init.method,'PUT')
        assert.equal(body.access_token,'sensitive-test-key')
        if (process.env.FAIL) return Response.json({message:body.access_token},{status:400})
        return Response.json({has_secret:true,secret_hint:'••••-key',unexpected:body.access_token})
      }
      if (path.endsWith('/rules') && init.method==='GET')
        return Response.json({revision:'a'.repeat(64),draft:{version:4},published:{version:2},history:[]})
      if (path.endsWith('/channels')) return Response.json({channels:[{channel:'site_verifications',version:3,
        public_config:[{name:'p:domain_verify',content:'verify-token'}]}]})
      return Response.json({path,query:new URL(url).search,method:init.method,command:init.headers['X-D4U-CLI-Command'],body})
    }`)
  function run(args,code=0,input='',extra={}) {
    const result = spawnSync(process.execPath,['-r',mock,join(__dirname,'../dist/bin.js'),'tracking',...args,'--json'],
      {env:{...process.env,HOME:home,USERPROFILE:home,D4U_TOKEN:'test-auth',D4U_API_URL:'https://test.invalid',
        D4U_ACTOR_MODE:'',...extra},input,encoding:'utf8'})
    assert.doesNotMatch(result.stdout+result.stderr,/sensitive-test-key|test-auth/)
    assert.equal(result.status,code,result.stderr+result.stdout)
    return JSON.parse(result.stdout)
  }
  return {run,file}
}

test('tracking dispatch, version and AI headers, production and domain verification locks',t=>{
  const {run,file} = fixture(t)
  const ai = {D4U_ACTOR_MODE:'ai'}
  assert.equal(run(['channels','list'],0,'',ai).channels.length,1)
  const args = ['channel','set','meta','--public-json',file]
  assert.match(run([...args,'--mode','production'],1).error,/confirm-production/)
  assert.match(run([...args,'--mode','production','--confirm-production'],1,'',ai).error,/AI_PRODUCTION/)
  assert.equal(run([...args,'--mode','production','--confirm-production']).body.mode,'production')
  const set = run([...args,'--engine','direct','--mode','test','--test-code','TEST','--expected-version','0'],0,'',ai)
  assert.equal(set.method,'PUT')
  assert.equal(set.path,'/admin/catalog-cli/tracking/channels/meta')
  assert.equal(set.command,'tracking channel set')
  assert.deepEqual(set.body,{public_config:{enabled:true,pixel_id:'123456',advanced_matching_enabled:false},
    delivery_engine:'direct',mode:'test',test_event_code:'TEST',expected_version:0})
  assert.equal(run(['verify-meta','list'])[0].content,'verify-token')
  assert.equal(run(['verify-meta','set','msvalidate.01','safe-token']).body.public_config.length,2)
  assert.deepEqual(run(['verify-meta','rm','p:domain_verify']).body,{public_config:[],expected_version:3})
  assert.match(run(['verify-meta','set','script','bad'],1).error,/Invalid/)
  assert.equal(run(['events','list','--status','failed','--channel','meta']).query,'?limit=20&channel=meta&status=failed')
  assert.equal(run(['test-event','ga4','--event','lead']).body.event,'lead')
  assert.match(run(['replay','std_pay_1']).path,/events\/std_pay_1\/replay$/)
  assert.equal(run(['attribution','show','session_1']).query,'?id=session_1')
})

test('stdin sends credentials over HTTPS only and suppresses reflected errors, malformed JSON and argv',t=>{
  const {run} = fixture(t)
  const args = ['secret','set','meta','--stdin']
  const input = JSON.stringify({access_token:'sensitive-test-key'})
  assert.deepEqual(run(args,0,input),{has_secret:true,secret_hint:'••••-key'})
  assert.match(run(args,1,input,{FAIL:'true'}).error,/HTTP 400/)
  assert.match(run(args,1,input,{D4U_ACTOR_MODE:'ai'}).error,/AI_SECRET_WRITE_FORBIDDEN/)
  assert.match(run(args,1,input,{D4U_API_URL:'http://localhost'}).error,/HTTPS_REQUIRED/)
  assert.match(run(args,1,'sensitive-test-key').error,/JSON/)
  for (const flag of ['--secret','--token']) assert.match(run([...args,flag+'=sensitive-test-key'],1).error,/stdin/)
})

const customRule = {id:'case-click',name:'Case click',enabled:true,trigger:{type:'click',track_id:'case_item'},
  emit:{event_name:'case_click',targets:['first_party']}}

test('tracking schema and audit use read routes and bound hours',t=>{
  const {run} = fixture(t)
  const schema = run(['schema'])
  assert.equal(schema.path,'/admin/catalog-cli/tracking/schema')
  assert.equal(schema.command,'tracking schema')
  assert.equal(schema.method,'GET')
  const audit = run(['audit'])
  assert.equal(audit.query,'?hours=24')
  assert.equal(audit.command,'tracking audit')
  assert.equal(run(['audit','--hours','48']).query,'?hours=48')
  assert.match(run(['audit','--hours','0'],1).error,/integer/)
})

test('tracking rules list selects a state, set supports replace, upsert and explicit revisions',t=>{
  const {run,file} = fixture(t)
  assert.deepEqual(run(['rules','list','--state','draft']),{revision:'a'.repeat(64),draft:{version:4}})
  assert.equal(run(['rules','list','--state','published']).published.version,2)
  assert.deepEqual(run(['rules','list']).history,[])
  const set = ['rules','set','--file',file]
  writeFileSync(file,JSON.stringify([customRule]))
  const result = run(set)
  assert.equal(result.command,'tracking rules set')
  assert.equal(result.method,'PUT')
  assert.deepEqual(result.body,{expected_revision:'a'.repeat(64),rules:[customRule]})
  assert.deepEqual(run([...set,'--rule-id',customRule.id]).body.upsert,customRule)
  writeFileSync(file,JSON.stringify(customRule))
  assert.deepEqual(run([...set,'--expected-revision','b'.repeat(64)]).body,{expected_revision:'b'.repeat(64),upsert:customRule})
  assert.match(run([...set,'--rule-id','wrong'],1).error,/rule-id/)
})

test('tracking rules validate locally or on draft and preview with safe campaign overrides',t=>{
  const {run,file} = fixture(t)
  const validate = ['rules','validate']
  assert.equal(run(validate).command,'tracking rules validate')
  writeFileSync(file,JSON.stringify([customRule]))
  assert.deepEqual(run([...validate,'--file',file]),{valid:true,warnings:[],errors:[]})
  const args = ['rules','preview','--url','https://www.365d4u.com/products/ring?secret=hidden&utm_source=meta',
    '--ad-id','ad7','--campaign-id','id8','--utm-campaign','spring','--file',file]
  const preview = run(args)
  assert.equal(preview.command,'tracking rules preview')
  assert.deepEqual(preview.body,{url:'/products/ring?utm_source=meta',ad_id:'ad7',campaign_id:'id8',utm_campaign:'spring',rules:[customRule]})
  writeFileSync(file,JSON.stringify({...customRule,emit:{event_name:'purchase'}}))
  assert.equal(run([...validate,'--file',file],1).valid,false)
  assert.match(run(['rules','preview','--url','/sms-consent'],1).error,/Restricted/)
})

test('tracking rules publish and rollback require human confirmation and preserve --version',t=>{
  const {run} = fixture(t)
  for (const action of ['publish','rollback']) {
    const args = ['rules',action]
    assert.match(run(args,1).error,/confirm-production/)
    assert.match(run([...args,'--confirm-production'],1,'',{D4U_ACTOR_MODE:'ai'}).error,/AI_PRODUCTION/)
    const result = run([...args,'--confirm-production',...(action==='rollback' ? ['--version','2'] : ['--note','approved'])])
    assert.equal(result.method,'POST')
    assert.equal(result.command,'tracking rules '+action)
    assert.equal(result.path,'/admin/catalog-cli/tracking/rules/'+action)
    assert.deepEqual(result.body,{confirm_production:true,expected_revision:'a'.repeat(64),
      ...(action==='rollback' ? {target_version:2} : {note:'approved'})})
  }
})
