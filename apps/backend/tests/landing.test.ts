import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import Ajv from 'ajv'
import { PGlite } from '@electric-sql/pglite'
import { database } from '../src/modules/payment-shared/security'
import { Migration20261223180000 } from '../src/modules/landing/migrations/Migration20261223180000'
import LandingService, { active, LandingError } from '../src/modules/landing/service'
import { LandingSnapshots } from '../src/lib/catalog-cli/landing-snapshot'
import { validateLandingDraftStructure, landingDraftJsonSchema, type LandingPageDraftInput,
  type StorefrontConfigResponse } from '../src/shared/contracts'

const draft: LandingPageDraftInput = { key:'rings',blocks:[{type:'stories',handles:['summer']},{type:'waterfall'}] }
const alice = { user_id:'a',name:'Alice' }
const bob = { user_id:'b',name:'Bob' }

test('landing JSON schema and runtime only accept bounded plain text and explicitly supported fields',()=>{
  const validate = new Ajv().compile(landingDraftJsonSchema())
  assert(validate(draft))
  assert(validate({key:'rings',blocks:[{type:'stories',handles:['钻石']}] }))
  assert.equal(landingDraftJsonSchema().additionalProperties,false)
  assert.deepEqual(validateLandingDraftStructure(draft),{valid:true,errors:[],warnings:[]})
  for (const [field,value] of Object.entries({ key:'x',site_key:'external',title:'<img src=x onerror=alert(1)>',
    description:'JaVaScRiPt:alert(1)',html:'hello',url:'https://other.test' })) {
    const result=validateLandingDraftStructure({...draft,[field]:value})
    assert(!validate({...draft,[field]:value}))
    assert.equal(result.valid,false)
    assert.equal(result.errors[0].path,field)
    assert(result.errors[0].suggestion && result.errors[0].code)
  }
  for (const block of [{type:'script'},{type:'stories',title:'//evil.test'},{type:'waterfall',limit:49},
    {type:'waterfall',title:'HTTPS://other.test'},{type:'stories',ids:['a'],handles:['b']},
    {type:'stories',handles:['../redirect']},{type:'stories',limit:0},{type:'waterfall',sort:'random'},
    {type:'waterfall',tag_ids:['a','<script>']},{type:'stories',src:'data:text/html,boom'}]) {
    const result=validateLandingDraftStructure({...draft,blocks:[block]})
    assert(!validate({...draft,blocks:[block]}))
    assert.match(result.errors[0].path,/^blocks\[0\]\./)
    assert.deepEqual(result,validateLandingDraftStructure({...draft,blocks:[block]}))
  }
  for (const blocks of [[],Array(13).fill({type:'stories'})]) assert(!validateLandingDraftStructure({...draft,blocks}).valid)
})

async function fixture(t: TestContext, scope: 'owner' | 'team') {
  const pg = new PGlite()
  const migration = new Migration20261223180000(null!,null!)
  await migration.up()
  for (const sql of migration.getQueries()) await pg.query(scope==='team' ? String(sql).replace(
    '(site_key, created_by, page_key)','(site_key, page_key)') : String(sql))
  const db = database('postgres://landing-test-'+scope)
  t.mock.method(db,'query',pg.query.bind(pg))
  // PGlite has a single connection. Queue concurrent transaction leases like a pool of size one.
  let tail = Promise.resolve()
  t.mock.method(db,'connect',async ()=>{
    const before = tail
    let release!: () => void
    tail = new Promise<void>(done=>{ release=done })
    await before
    return { query:pg.query.bind(pg),release }
  })
  const service = new class extends LandingService {
    override get db() { return db }
    override get keyScope() { return scope }
  }()
  t.after(async ()=>{
    const down = new Migration20261223180000(null!,null!)
    await down.down()
    for (const sql of down.getQueries()) await pg.query(String(sql))
    assert.equal((await pg.query<{name:string | null}>("SELECT to_regclass('d4u_landing_draft') AS name")).rows[0].name,null)
    await pg.close()
  })
  return { pg,service }
}

for (const scope of ['owner','team'] as const) test('landing migration, audit, optimistic lock and expiry under '+scope,async t=>{
  const {pg,service} = await fixture(t,scope)
  const first = await service.createOrUpdateDraft({ draft },alice)
  assert(Math.abs(Date.parse(first.expires_at)-Date.now()-86400000)<5000)
  assert.equal(first.revision,1)
  const conflict = (error: unknown) => error instanceof LandingError && error.status===409 && error.details?.expected_revision===null
  await assert.rejects(service.createOrUpdateDraft({draft},alice),conflict)
  if (scope==='team') await assert.rejects(service.createOrUpdateDraft({draft},bob),conflict)
  else assert.notEqual((await service.createOrUpdateDraft({draft},bob)).draft_id,first.draft_id)
  const input = { draft_id:first.draft_id,draft,revision:1 }
  const race = await Promise.allSettled([service.createOrUpdateDraft(input,bob),service.createOrUpdateDraft(input,alice)])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  const loser=race.find(r=>r.status==='rejected') as PromiseRejectedResult
  assert.equal(loser.reason.details.code,'REVISION_CONFLICT')
  assert.equal(loser.reason.details.current_revision,2)
  assert.equal(loser.reason.details.updated_by_name,'Bob')
  const edited = await service.getDraftById(first.draft_id)
  assert.equal(edited.created_by,'a')
  assert.equal(edited.updated_by,'b')
  const refreshed = await service.refreshProductRevision(edited)
  assert.deepEqual([refreshed.revision,refreshed.product_revision],[2,2])
  await pg.query("UPDATE d4u_landing_draft SET expires_at=now()-interval '1 second' WHERE id=$1",[first.draft_id])
  await assert.rejects(service.createOrUpdateDraft(input,bob),{status:410})
  const next = await service.createOrUpdateDraft({draft},alice)
  assert.notEqual(next.draft_id,first.draft_id)
  assert.equal(next.revision,1)
  assert.equal((await service.getDraftById(first.draft_id)).status,'revoked')
  await service.revokeDraft(next.draft_id,alice)
  const saved = await service.getDraftById(next.draft_id)
  assert.deepEqual(saved.draft_json,draft)
  assert.throws(()=>active(saved),{status:410})
  await assert.rejects(service.refreshProductRevision(next),{status:410})
})

test('42s single flight, changed products, explicit refresh and stale-on-error retain the original data timestamp',async t=>{
  const {service} = await fixture(t,'owner')
  const first = await service.createOrUpdateDraft({draft},alice)
  let time = Date.now(), calls=0, title='A', unavailable=false
  const snapshots = new LandingSnapshots(()=>time)
  const load = async ()=>{
    calls++
    if (unavailable) throw new Error('upstream')
    return { config:{} as StorefrontConfigResponse,blocks:[{ type:'stories' as const,title,items:[] }] }
  }
  const read = async (force=false)=>snapshots.get(service,await service.getDraftById(first.draft_id),'key',load,force)
  const parallel = await Promise.all(Array.from({length:8},()=>snapshots.get(service,first,'key',load)))
  assert.equal(calls,1)
  assert.equal(parallel[0].response.etag,'"1:1"')
  time+=41999
  assert.equal((await read()).hit,true)
  title='B'
  time++
  assert.equal((await read()).response.etag,'"1:2"')
  assert.equal(calls,2)
  const fresh = (await read(true)).response
  assert.equal(fresh.etag,'"1:3"')
  assert.equal(calls,3)
  time+=42000
  unavailable=true
  assert.equal((await read()).response.stale_over_60s,false)
  time+=18001
  const stale = (await read()).response
  assert.equal(stale.stale,true)
  assert.equal(stale.stale_over_60s,true)
  assert.deepEqual(stale.blocks,fresh.blocks)
  assert.equal(stale.etag,fresh.etag)
  assert.equal(stale.data_as_of,fresh.data_as_of)
  await assert.rejects(read(true))
  assert.equal((await service.getDraftById(first.draft_id)).product_revision,3)
})
