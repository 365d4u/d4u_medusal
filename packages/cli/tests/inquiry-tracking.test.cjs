const {test} = require('node:test')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

function runCli(t) {
  const home=mkdtempSync(join(tmpdir(),'inquiry-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const hook=join(home,'transport.cjs')
  writeFileSync(hook,`
    globalThis.fetch=async(url,init)=>{
      const u=new URL(url)
      if (process.env.NO_NETWORK || u.pathname!=='/admin/catalog-cli/tracking/inquiry-summary' ||
          init.headers['x-d4u-actor-mode']!=='ai' || init.method!=='GET' ||
          init.headers['X-D4U-CLI-Command']!=='tracking summary' ||
          u.searchParams.get('ads')!=='20001,20002' || u.searchParams.get('check')!=='true' ||
          u.searchParams.get('group_by')!=='component' || u.searchParams.get('landing_page')!=='/custom365d')
        process.exit(77)
      if (process.env.DENY) return Response.json({message:'private'}, {status:403})
      const from=u.searchParams.get('from'),until=u.searchParams.get('until')
      const empty={visitors:0,click_visitors:0}
      return Response.json({
        schema:'d4u-inquiry-summary/v1',environment:'test',timezone:'Asia/Shanghai',rule_version:'v2',from,until,
        as_of:until,available_since:from,anonymous_id:'private',session_id:'private',
        coverage:{status:'complete',available_since:from,gaps:[],data_source:'d4u_site_behavior_event'},
        history:{window_days:90,anonymous_ttl_days:null,late_wait_minutes:60,session_idle_minutes:30},
        total:{...empty,continued_visitors:0,clicks:0,secret:'private'},
        paths:{first_screen:0,same_page:0,cross_page:0,unknown:0},groups:[],
        other_actions:{panel_open:0,copy:0,social_profile:0,live_stream:0,video:0,phone:0,email:0,unknown_target:0},
        revisit_groups:{prior_inquiry_click:empty,prior_browse_only:empty,first_identifiable:empty,history_unknown:empty},
        unidentified_actions:{count:0,reason:'missing_anonymous_id'}
      })
    }
  `)
  return (args,env={})=>spawnSync(process.execPath,['--require',hook,join(__dirname,'../dist/bin.js'),'tracking',...args,'--json'],
    {encoding:'utf8',env:{HOME:home,D4U_API_URL:'http://localhost',D4U_ACTOR_MODE:'ai',D4U_TOKEN:'fake-token',...env}})
}
test('preview is local, review-only, sanitized, and accepts 3 × 4 items',t=>{
  const run=runCli(t)
  const result=run(['preview','--file',join(__dirname,'../examples/inquiry-tracking-v2.json'),'--offline'],{NO_NETWORK:'1',D4U_API_URL:'invalid'})
  assert.equal(result.status,0,result.stderr)
  const p=JSON.parse(result.stdout)
  assert.deepEqual([p.pages,p.items.length,p.delivery,p.pii],[3,12,false,false])
  for (const args of [['preview','--file','private'],['preview','--file','private','--offline']]) {
    const bad=run(args,{NO_NETWORK:'1'})
    assert.equal(bad.status,1)
    assert.deepEqual(JSON.parse(bad.stdout),{code:'INVALID_PREVIEW'})
  }
})
test('AI summary only issues a scoped GET and strips unexpected fields and error messages',t=>{
  const run=runCli(t)
  const args=['summary','--environment','test','--from','2026-12-21','--until','2026-12-28','--account','10001',
    '--ads','20001,20002','--landing-page','/custom365d','--group-by','component','--check']
  const success=run(args)
  assert.equal(success.status,0,success.stdout)
  assert.doesNotMatch(success.stdout,/private|"session_id"/)
  assert.equal(JSON.parse(success.stdout).from,'2026-12-20T16:00:00.000Z')
  const denied=run(args,{DENY:'1'})
  assert.equal(denied.status,1)
  assert.deepEqual(JSON.parse(denied.stdout),{code:'FORBIDDEN'})
  for (const flag of ['--secret','--unrecognized','--channel','--account','--limit']) {
    const invalid=run([...args,flag,'private'],{NO_NETWORK:'1'})
    assert.equal(invalid.status,1)
    assert.deepEqual(JSON.parse(invalid.stdout),{code:'UNSUPPORTED_FILTER'})
  }
})
