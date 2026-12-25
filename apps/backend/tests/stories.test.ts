import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { Migration20261225071200 } from '../src/modules/stories/migrations/Migration20261225071200'
import StoriesService, { type Change } from '../src/modules/stories/service'
import { GET } from '../src/api/store/stories/[placement]/route'
import seed from '../src/modules/stories/high-custom.json'
import { StoryItemsSchema } from '../src/shared/contracts/stories'

async function fixture(t:TestContext) {
  const pg = new PGlite()
  t.after(()=>pg.close())
  const ddl = new Migration20261225071200(null!,null!)
  await ddl.up()
  for (const sql of ddl.getQueries()) {
    assert.match(String(sql),/^CREATE TABLE IF NOT EXISTS d4u_story_/)
    await pg.query(String(sql))
    await pg.query(String(sql))
  }
  const service = new StoriesService()
  const query = pg.query.bind(pg)
  t.mock.method(service.db,'query',query)
  // PGlite has one socket. Give each transaction exclusive use until release.
  let available = Promise.resolve()
  t.mock.method(service.db,'connect',async ()=>{
    const previous = available
    let release!:()=>void
    available = new Promise<void>(done=>{release=done})
    await previous
    return { query,release }
  })
  const events:object[] = []
  const change = (action:Change,body:object) => service.change('high-custom',action,body,'alice',
    async (_,result)=>{ events.push(result) })
  async function store(placement='high-custom') {
    const res = { status(n:number) { assert.equal(n,404); return this },json:(v:any)=>v }
    return await GET({ params:{placement},scope:{resolve:()=>service} } as any,res as any) as any
  }
  return { pg,service,change,events,store }
}

const locks = (expected_revision:number,expected_live_version:number|null=null)=>({expected_revision,expected_live_version})
const items = ['new-1','new-2'].map(id=>({...seed[0],id}))
const prepend = { items,idempotency_key:'batch-1',...locks(0) }

test('Stories dry run, bootstrap, transactional prepend, retry after publish, independent CAS and rollback',async t=>{
  const { pg,service,change,events,store } = await fixture(t)
  assert.deepEqual(StoryItemsSchema.parse(seed),seed)
  assert.equal(seed.length,53)
  assert.deepEqual(await store(),{ placement:'high-custom',status:'uninitialized',version:null,updated_at:null,items:[] })
  assert.equal((await store('../bad')).code,'UNKNOWN_PLACEMENT')
  assert.equal((await service.detail('high-custom')).draft,null)
  assert.deepEqual(await change('prepend',{...prepend,dry_run:true}),{
    placement:'high-custom',version:null,revision:0,count:55,summary:'Prepend 2 to draft',dry_run:true,publish:false,
    replayed:false,added:2,previous_count:53,first_id:'new-1',last_id:'hot-26',previous_first_id:'hot-40',
    previous_last_id:'hot-26',order_preserved:true,
  })
  for (const table of ['placement','version','draft','prepend_receipt'])
    assert.equal((await pg.query('SELECT * FROM d4u_story_'+table)).rows.length,0)
  await assert.rejects(change('prepend',{items:[seed[0]]}),{status:409})
  await assert.rejects(change('prepend',{items:[items[0],items[0]]}),/Duplicate/)
  await assert.rejects(service.change('high-custom','prepend',{...prepend,publish:true},'alice',
    async ()=>{ throw Error('audit offline') }),/audit offline/)
  assert.equal((await store()).version,null)
  assert.equal((await service.history('high-custom')).versions.length,0)
  const result = await change('prepend',prepend)
  assert.equal(result.revision,1)
  assert.equal((await store()).status,'uninitialized')
  assert.deepEqual((await service.detail('high-custom')).draft?.items,[...items,...seed])
  assert.deepEqual((await service.diff('high-custom')).added,['new-1','new-2'])
  await assert.rejects(change('prepend',{items}),{status:409,code:'DUPLICATE_STORY_ID'})
  await assert.rejects(change('prepend',{...prepend,publish:true}),{status:409,code:'IDEMPOTENCY_CONFLICT'})
  await assert.rejects(change('publish',locks(0)),{status:409})
  await assert.rejects(change('publish',locks(1,1)),{status:409})
  assert.equal((await change('publish',locks(1))).version,2)
  const live = await store()
  assert.deepEqual(Object.keys(live).sort(),['items','placement','status','updated_at','version'])
  assert.deepEqual(live.items,[...items,...seed])
  assert.deepEqual(await change('prepend',prepend),{...result,replayed:true})
  assert.equal(events.length,2)
  assert.equal((await change('rollback',{...locks(2,2),version:1})).version,3)
  assert.deepEqual((await store()).items,seed)
  const batch = {...prepend,idempotency_key:'direct',publish:true,...locks(2,3)}
  const [first,retry] = await Promise.all([change('prepend',batch),change('prepend',batch)])
  assert.equal(first.version,4)
  assert.deepEqual(retry,{...first,replayed:true})
  assert.deepEqual((await store()).items,[...items,...seed])
  assert.equal((await service.detail('high-custom')).draft,null)
  assert.deepEqual((await service.history('high-custom')).versions.map(v=>v.version),[4,3,2,1])
  assert.equal((await store('homepage')).status,'uninitialized')
})

test('Stories explicit bootstrap is idempotent, draft revisions survive revoke, and published empty stays empty',async t=>{
  const { service,change,store } = await fixture(t)
  assert.equal(await service.bootstrap('alice'),1)
  assert.equal(await service.bootstrap('alice'),1)
  const writes = await Promise.allSettled([1,2].map(()=>change('draft',{...locks(0,1),items:[]})))
  assert.deepEqual(writes.map(r=>r.status).sort(),['fulfilled','rejected'])
  assert.equal((await store()).items.length,53)
  assert.equal((await change('revoke',locks(1,1))).revision,2)
  await assert.rejects(change('draft',{...locks(0,1),items}),{status:409})
  await assert.rejects(change('publish',locks(2,1)),{status:404})
  await change('draft',{...locks(2,1),items:[]})
  await change('publish',locks(3,1))
  assert.equal(await service.bootstrap('alice'),2)
  assert.equal((await store()).status,'published')
  assert.deepEqual((await store()).items,[])
  assert.equal((await change('prepend',{items})).count,2)
  assert.deepEqual((await store()).items,[])
  assert.equal((await service.list()).placements[0].draft_count,2)
})
