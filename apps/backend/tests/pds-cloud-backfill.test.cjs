const {test} = require('node:test')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {runBackfill,parseStandardRecovery} = require('../.medusa/server/src/lib/pds-media/cloud-backfill')

test('recovery targets one exact 1070 order and stage',()=>{
  assert.equal(parseStandardRecovery('CD26DEC1667:sketch'),'CD26DEC1667:sketch')
  for (const value of ['','CD26DEC1667','CD26DEC1667:finished','CD26DEC1667:cad:extra','CD26DEC1667*.jpg:wax'])
    assert.throws(()=>parseStandardRecovery(value))
})

test('CLI requires an explicit mode and bounded options, redacts bad values',()=>{
  for (const args of [[],['--months','2026-08'],['--months','2026-08','--dry-run','--apply'],
    ['--months','2026-08','--concurrency','14','--apply'],['--months','private-value','--dry-run'],
    ['--months','2026-08','--limit-orders','0','--apply']]) {
    const result=spawnSync(process.execPath,['scripts/pds-cloud-backfill.mjs',...args],
      {encoding:'utf8',env:{PATH:process.env.PATH}})
    assert.equal(result.status,2)
    assert.equal(result.stderr,'')
    assert.deepEqual(JSON.parse(result.stdout),{event:'backfill_failed',help:'--help'})
  }
})

test('2026 month pagination, order limit, and fail closed on repeated markers',async t=>{
  process.env.PDS_BASE_URL='https://pds.test'
  process.env.PDS_API_KEY='fixture'
  const folder=(name,file_id)=>({name,file_id,type:'folder'})
  const pages={root:[folder('2026年','year')],year:[folder('8月AUG','month')],
    month:[folder('CD26AUG001','first'),folder('CD26AUG002','second')],first:[]}
  let repeat=false
  const calls=[]
  t.mock.method(global,'fetch',async (url,init)=>{
    assert.equal(url.href,'https://pds.test/v2/file/list')
    const {marker,parent_file_id:id}=JSON.parse(init.body)
    calls.push(id)
    assert.ok(pages[id])
    if (id==='month' && (!marker || repeat)) return Response.json({items:[],next_marker:'page2'})
    return Response.json({items:pages[id]})
  })
  const db={query:async sql=>{assert.match(sql,/^(SELECT|WITH)/); return {rows:[]}}}
  const run=()=>runBackfill(db,{months:['2026-08'],kinds:['stages'],limitOrders:1,concurrency:13,apply:false},()=>{})
  await run()
  assert.deepEqual(calls,['root','year','month','month','first'])
  repeat=true
  await assert.rejects(run,/Repeated marker/)
})
