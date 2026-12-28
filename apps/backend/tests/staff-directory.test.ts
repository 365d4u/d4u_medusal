import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Migration20261214150000 } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261214210000 } from '../src/modules/staff-iam/migrations/Migration20261214210000'
import { Migration20261216210000 } from '../src/modules/staff-iam/migrations/Migration20261216210000'
import { Migration20261220180000 } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { iamConfig } from '../src/modules/staff-iam/config'
import { departmentTree, effective, hasAdminAccess, readDirectory, syncStatus, type Directory, type Person } from '../src/modules/staff-iam/access'
import { parseSnapshot, syncDirectory } from '../src/modules/staff-iam/directory'
import { AccessError, changeAccess, changeInput } from '../src/modules/staff-iam/management'
import { login, validateSession } from '../src/modules/staff-iam/sessions'
import { pool } from '../src/modules/staff-iam/store'
import { currentStaffGrant, STAFF_PAGES } from '../src/lib/staff-access'
import { bootstrap } from '../src/scripts/bootstrap-staff-iam-admins'
import { STAFF_PERMISSION_CODES, type StaffChange, type StaffPreview } from '../src/shared/contracts'

test('content, catalog and Stories CLI grants cannot enable browser login', () => {
  const access = { enabled:true, isSuperAdmin:false, sources:{} }
  assert.equal(hasAdminAccess({...access,permissions:['content-read','catalog-read']}),false)
  const stories = ['stories-read','stories-edit','stories-publish'] as const
  for (const code of stories) {
    assert.equal(hasAdminAccess({...access,permissions:[code]}),false)
    assert.equal(hasAdminAccess({...access,permissions:[code,'content-read','catalog-read']}),false)
    assert.equal(hasAdminAccess({...access,permissions:[code,'orders']}),true)
  }
  assert.equal(hasAdminAccess({...access,permissions:[...stories,'catalog-read','content-read']}),false)
  assert.equal(hasAdminAccess({...access,isSuperAdmin:true,permissions:[...stories]}),true)
  assert.equal(hasAdminAccess({...access,permissions:['content-read','landing-preview']}),true)
  assert.equal(hasAdminAccess({...access,permissions:['content-read','landing-edit']}),true)
})

const env = {
  STAFF_IAM_ENABLED:'true',IAM_CLIENT_ID:'client',IAM_CLIENT_SECRET:'local:fixture', IAM_SCOPES:'profile',
  IAM_ISSUER:'https://iam.test/auth',IAM_RESOURCE:'https://store.test/resource',IAM_INTERNAL_RESOURCE:'https://iam.test/internal',
  IAM_REDIRECT_URI:'https://store.test/auth/staff/iam/callback',STAFF_IAM_TOKEN_ENCRYPTION_KEY:'a'.repeat(64),
  STAFF_IAM_UPSTREAM_APP_ID:'app',BUSINESS_ENVIRONMENT:'test',FEISHU_ENABLED:'false',STAFF_LEGACY_SSO_SECRET:'retired',
}
const config = iamConfig(env)
test('For You management inherits selection per direct, person and ancestor source without console access',()=>{
  const person:Person = {openId:'editor',name:'Editor',avatarUrl:null,status:'active',userId:null,lastLoginAt:null,
    permissionVersion:null,membershipsKnown:true,departmentIds:['child'],ancestorDepartmentIds:['root'],
    directGrant:{isSuperAdmin:false,permissions:[]}}
  const directory:Directory = {revision:'1',people:new Map(),roles:[],
    sync:syncStatus({directory_fresh:true,last_trusted_at:new Date().toISOString()},config),
    departments:new Map([['child',{id:'child',name:'Child',parentId:'root',directMemberCount:1,totalMemberCount:1}],
      ['root',{id:'root',name:'Root',parentId:null,directMemberCount:0,totalMemberCount:1}]])}
  const select = 'for-you-select', manage = 'for-you-manage'
  assert(!STAFF_PAGES.some(page=>[select,manage].includes(page.id)))
  function check() {
    const result = effective(directory,person)
    assert.deepEqual(result.permissions,[select,manage])
    assert.equal(hasAdminAccess(result),false)
    return result.sources[select]
  }
  person.directGrant.permissions=[manage]
  assert.deepEqual(check(),[{type:'direct'}])
  person.directGrant.permissions=[select,manage]
  assert.deepEqual(check(),[{type:'direct'}])
  person.directGrant.permissions=[]
  const role = {id:'curators',name:'Curators',description:''}
  directory.roles=[{...role,permissions:[manage],subjects:[{type:'person',id:'editor'}]}]
  assert.deepEqual(check(),[{type:'person',roleId:role.id}])
  directory.roles[0].subjects=[{type:'department',id:'root'}]
  const dept = {type:'department',roleId:role.id,departmentId:'root',viaDepartmentId:'child'}
  assert.deepEqual(check(),[dept])
  person.directGrant.permissions=[select]
  assert.deepEqual(check(),[{type:'direct'},dept])
  directory.roles=[]
  const remaining = effective(directory,person)
  assert.deepEqual(remaining.permissions,[select])
  assert.deepEqual(remaining.sources[select],[{type:'direct'}])
  assert.equal(hasAdminAccess(remaining),false)
})

const member = (openId:string,dept='child') => ({
  openId,name:'Same',avatarUrl:null,employmentStatus:'active',eligible:true,membershipsKnown:true,
  departmentIds:dept ? [dept] : [],ancestorDepartmentIds:dept === 'child' ? ['0'] : dept === '0' ? ['child'] : [],
})
let timestamp = Date.now()-50000
function snapshot(dept='child',known=true) {
  const active = {...member('person',known ? dept : ''),membershipsKnown:known}
  return {
    upstreamProvider:'feishu',upstreamAppId:'app',snapshotAt:new Date(++timestamp).toISOString(),directoryFresh:true,
    departments:[
      {id:'0',name:'Parent',parentId:'child',archived:false,directMemberCount:0,totalMemberCount:+(known && dept==='child')},
      {id:'child',name:'Child',parentId:'0',archived:false,directMemberCount:+(known && dept==='child'),totalMemberCount:+(known && dept==='child')},
      {id:'other',name:'Other',parentId:null,archived:false,directMemberCount:+(known && dept==='other'),totalMemberCount:+(known && dept==='other')},
    ],
    people:[member('admin',''),member('none',''),active],departedOpenIds:[] as string[],
  }
}

function multiDepartmentSnapshot() {
  const sample=snapshot('')
  sample.departments=[
    {id:'0',name:'Root',parentId:null,archived:false,directMemberCount:0,totalMemberCount:2},
    {id:'ops',name:'Ops',parentId:'0',archived:false,directMemberCount:0,totalMemberCount:2},
    {id:'warehouse',name:'Warehouse',parentId:'ops',archived:false,directMemberCount:2,totalMemberCount:2},
    {id:'sales',name:'Sales',parentId:'0',archived:false,directMemberCount:0,totalMemberCount:1},
    {id:'shop',name:'Shop',parentId:'sales',archived:false,directMemberCount:1,totalMemberCount:1},
  ]
  sample.people[1]={...member('none','warehouse'),ancestorDepartmentIds:['0','ops']}
  sample.people[2]={...member('person'),departmentIds:['warehouse','shop'],ancestorDepartmentIds:['0','sales','ops']}
  return sample
}

test('ancestor order is immaterial but duplicates, omissions and non-ancestors are rejected',()=>{
  const sample=multiDepartmentSnapshot()
  assert.doesNotThrow(()=>parseSnapshot(sample,config))
  for (const ids of [['0','ops','sales','ops'],['0','ops'],['0','ops','warehouse'],['0','ops','unknown']]) {
    sample.people[2].ancestorDepartmentIds=ids
    assert.throws(()=>parseSnapshot(sample,config),/invalid_membership/)
  }
})

test('snapshot validation rejects broken scopes, times, duplicates, counts and forged ancestry',()=>{
  const good = snapshot()
  assert.deepEqual(parseSnapshot(good,config),good)
  for (const value of [
    {upstreamAppId:null},{upstreamAppId:'other'},{upstreamProvider:'other'},{directoryFresh:null},
    {snapshotAt:'invalid'},{snapshotAt:new Date(Date.now()+360000).toISOString()},
    {departedOpenIds:['person']},{departedOpenIds:['x','x']},{people:[member('person'),member('person')]},
    {departments:[...good.departments,good.departments[0]]},{people:[{...member('person'),membershipsKnown:false}]},
    {people:[{...member('person'),ancestorDepartmentIds:[]}]},{people:[member('person','missing')]},
    {people:[{...member('person'),avatarUrl:'http://unsafe.test'}]},{people:[]},
  ]) assert.throws(()=>parseSnapshot({...good,...value},config))
  assert.throws(()=>parseSnapshot(good,config,new Date()))
  assert.equal(config.intervalSeconds,900)
  assert.equal(config.maxAgeSeconds,2700)
  assert(STAFF_PAGES.every(page=>STAFF_PERMISSION_CODES.some(code=>code===page.id)))
  const change = {action:'createRole',revision:'rev',role:{name:'New',description:'',permissions:[],subjects:[]}}
  for (const extra of [{permissions:['super_admin']},{permissions:['orders','orders']},
    {subjects:[{type:'department',id:'0',children:false}]},{deny:true}])
    assert(!changeInput.safeParse({...change,role:{...change.role,...extra}}).success)
})

if (process.env.STAFF_IAM_TEST_PG_URL) test('PG17 staff directory and authorization lifecycle',async t=>{
  const url = new URL(process.env.STAFF_IAM_TEST_PG_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.equal(url.search,'')
  assert(Number(url.port)>10000)
  const schema = 'staff_iam_'+randomUUID().replace(/-/g,'')
  url.searchParams.set('options','-c search_path='+schema)
  const previous = {...process.env}
  Object.assign(process.env,env,{ DATABASE_URL:url.href })
  const db = pool()
  t.after(async()=>{
    process.env=previous
    try { await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE') } finally { await db.end() }
  })
  assert.match((await db.query('SHOW server_version')).rows[0].server_version,/^17\./)
  await db.query('CREATE SCHEMA '+schema)
  await db.query(`CREATE TABLE "user"(id text PRIMARY KEY,email text,first_name text,metadata jsonb,deleted_at timestamptz)`)
  for (const Migration of [Migration20261214150000,Migration20261214210000,Migration20261216210000,Migration20261220180000]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  const read = () => readDirectory(db,config)
  const reset = () => db.query("UPDATE d4u_staff_directory_state SET next_sync_at=NULL,manual_sync_after=NULL WHERE upstream_app_id='app'")
  let next = snapshot(), status = 200, requests = 0, created = 0
  const mock = t.mock.method(globalThis,'fetch',async (path,options)=>{
    requests++
    assert.equal(path,'https://iam.test/api/application-management/v1/directory/snapshot')
    assert.equal(options.method,'GET')
    assert.deepEqual(options.headers,{Accept:'application/json',Authorization:'Basic '+Buffer.from('client:local:fixture').toString('base64')})
    return Response.json(next,{status,headers:{'Retry-After':'180'}})
  })
  async function pull(input: ReturnType<typeof snapshot>) {
    await reset()
    next=input
    const result=await syncDirectory(config)
    assert.equal(result.status,200)
    return result.result
  }
  const scope:any = {resolve:()=>({
    async createUsers(input:any) {
      created++
      await db.query('INSERT INTO "user"(id,email,first_name,metadata) VALUES($1,$2,$3,$4)',
        [input.id,input.email,input.first_name,input.metadata])
      return {id:input.id}
    },
    async updateUsers() {},
  })}
  const signIn = (openId:string,subject='iam-'+openId,sessionId:string=randomUUID()) =>
    login(scope,config,{subject,sessionId,clientId:'client',scopes:[],expiresAt:new Date(Date.now()+3600000).toISOString(),
      user:{name:'Same',image:null,email:null},upstreamIdentity:{subject:openId,provider:'feishu'}},
      {access_token:'discarded',expires_in:3600})
  await t.test('shared cooldown, unchanged watermark, cyclic tree and isolated preauthorization',async()=>{
    const results=await Promise.all(Array.from({length:6},()=>syncDirectory(config)))
    assert.equal(results.filter(r=>r.status===200).length,1)
    assert.equal(requests,1)
    assert.equal((await syncDirectory(config,'operator')).status,429)
    const first=await read()
    assert.equal(first.people.size,3)
    assert.equal(departmentTree(first.departments).length,2)
    assert.deepEqual(first.people.get('person')?.ancestorDepartmentIds,['0'])
    assert.equal((await readDirectory(db,{...config,appId:'another'})).people.size,0)
    assert.equal((await pull(snapshot())).changed,false)
    const unchanged=await read()
    assert.equal(unchanged.revision,first.revision)
    assert.notEqual(unchanged.sync.snapshotAt,first.sync.snapshotAt)
    process.env.STAFF_IAM_INITIAL_GRANTS=JSON.stringify([{openId:'admin',isSuperAdmin:true,permissions:[]}])
    assert.equal((await bootstrap(['--dry-run'])).changed,1)
    assert.equal((await db.query('SELECT * FROM d4u_staff_iam_binding')).rows.length,0)
    assert.equal((await bootstrap(['--apply'])).changed,1)
    assert.equal((await bootstrap(['--apply'])).changed,0)
    const cleanup=await bootstrap(['--dry-run','--cleanup-dry-run'])
    assert('duplicate_user_links' in cleanup && cleanup.duplicate_user_links===0)
    await assert.rejects(bootstrap(['--apply','--cleanup-dry-run']))
    const { rows:[pending] }=await db.query('SELECT * FROM d4u_staff_iam_binding')
    assert.equal(pending.subject,null)
    assert.equal(pending.user_id,null)
    assert.equal(await signIn('none'),null)
    assert.equal(created,0)
    assert.equal((await db.query('SELECT * FROM d4u_staff_iam_binding')).rows.length,1)
    assert.equal((await db.query("SELECT * FROM d4u_staff_access_audit WHERE action='login.denied'")).rows.length,1)
    assert((await Promise.all(Array.from({length:6},()=>signIn('admin')))).every(Boolean))
    assert.equal(created,1)
  })
  const actor=(await read()).people.get('admin')!.userId!
  const save=async(change:StaffChange,preview=false)=>changeAccess(config,actor,change,preview)
  const create=async(name:string,dept:string):Promise<StaffChange>=>({action:'createRole',revision:(await read()).revision,
    role:{name,description:'',permissions:['orders'],subjects:[{type:'department',id:dept}]}})
  let personId:string, sid:string
  await t.test('impact excludes overlapping grants, concurrent edits conflict and first login uses all three unique indexes',async()=>{
    const change=await create('A','0')
    const preview=await save(change,true) as StaffPreview
    assert.equal(preview.totalGained,1)
    assert.deepEqual(preview.affected[0].added,['orders'])
    const outcomes=await Promise.allSettled([save(change),save(change)])
    assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1)
    assert(outcomes.some(r=>r.status==='rejected' && r.reason instanceof AccessError && r.reason.status===409))
    const other=await create('B','child')
    assert.equal((await save(other,true) as StaffPreview).totalAffected,0)
    await save(other)
    const sessions=await Promise.all(Array.from({length:8},()=>signIn('person')))
    assert(sessions.every(Boolean))
    sid=sessions[0]!
    assert.equal(created,2)
    const directory=await read()
    const person=directory.people.get('person')!
    personId=person.userId!
    const sources=effective(directory,person).sources.orders!
    assert.equal(sources.length,2)
    assert(sources.some(s=>s.type==='department' && s.departmentId==='0' && s.viaDepartmentId==='child'))
    assert.equal(await signIn('person','wrong'),null)
    assert.equal(await signIn('admin','iam-person'),null)
    for(const [subject,open,user] of [['new','person',null],['iam-person','new',null],['new','new',personId]])
      await assert.rejects(db.query(`INSERT INTO d4u_staff_iam_binding
        (id,issuer,subject,upstream_provider,upstream_app_id,upstream_subject,user_id,display_name)
        VALUES($1,$2,$3,'feishu','app',$4,$5,'Same')`,[randomUUID(),config.issuer,subject,open,user]),{code:'23505'})
    assert.deepEqual((await currentStaffGrant(personId))?.pages,['orders'])
    const changed:StaffChange={action:'updateRole',revision:directory.revision,roleId:directory.roles[0].id,
      role:{name:'A',description:'',permissions:['products'],subjects:[{type:'department',id:'0'}]}}
    const delta=await save(changed,true) as StaffPreview
    assert.deepEqual(delta.affected[0].removed,[])
    assert.deepEqual(delta.affected[0].added,['products','catalog-read'])
    await save(changed)
    assert.deepEqual((await currentStaffGrant(personId))?.pages,['orders','products'])
    assert(await validateSession(config,sid,false,true))
    assert.equal(mock.mock.callCount(),2)
  })
  await t.test('three-level and multi-department sync accepts unordered ancestors without spurious version bumps',async()=>{
    const sample=multiDepartmentSnapshot()
    sample.people[2].departmentIds.reverse()
    await pull(sample)
    const directory=await read()
    const person=directory.people.get('person')!
    assert.deepEqual(directory.people.get('none')!.ancestorDepartmentIds,['ops','0'])
    assert.deepEqual(new Set(person.ancestorDepartmentIds),new Set(['ops','0','sales']))
    assert.equal(directory.departments.get('0')!.totalMemberCount,2)
    assert.equal(effective(directory,person).sources.products?.length,2)
    const reordered=multiDepartmentSnapshot()
    reordered.people[2].name='Updated'
    await pull(reordered)
    const updated=(await read()).people.get('person')!
    assert.equal(updated.name,'Updated')
    assert.equal(updated.permissionVersion,person.permissionVersion)
  })
  await t.test('transfers, unknown memberships, loss of freshness, disconnect and stale explicit denial',async()=>{
    const version=(await read()).people.get('person')!.permissionVersion!
    await pull(snapshot('other'))
    assert.equal((await currentStaffGrant(personId))?.enabled,false)
    assert((await read()).people.get('person')!.permissionVersion!>version)
    await pull(snapshot())
    assert.equal((await currentStaffGrant(personId))?.enabled,true)
    await pull(snapshot('',false))
    assert.equal((await currentStaffGrant(personId))?.enabled,false)
    await pull(snapshot())
    await db.query("UPDATE d4u_staff_directory_state SET last_trusted_at=now()-interval '1 hour'")
    assert.equal((await currentStaffGrant(personId))?.enabled,false)
    assert.equal((await currentStaffGrant(actor))?.super_admin,true)
    await pull(snapshot())
    await pull({...snapshot('',false),directoryFresh:false})
    assert.equal((await read()).people.get('person')!.membershipsKnown,false)
    assert.deepEqual((await read()).people.get('person')!.departmentIds,[])
    assert.equal((await currentStaffGrant(personId))?.enabled,false)
    assert.equal((await currentStaffGrant(actor))?.super_admin,true)
    const departed={...snapshot(''),directoryFresh:false,departedOpenIds:['person']}
    departed.people.pop()
    await pull(departed)
    assert.equal((await read()).people.get('person')!.status,'departed')
    assert.equal(await validateSession(config,sid,false,true),null)
    const old=(await db.query('SELECT * FROM d4u_staff_iam_session WHERE user_id=$1',[personId])).rows
    assert.equal(old.length,8)
    assert(old.every(s=>s.revoked_reason==='departed' && !s.access_token_enc))
    await pull({...snapshot(),directoryFresh:false})
    assert.equal(await signIn('person'),null)
    await pull(snapshot())
    assert.equal(await validateSession(config,sid,false,true),null)
    assert.equal(await signIn('person','iam-person',old[0].iam_session_id),null)
    assert(await signIn('person'))
    assert.equal(created,2)
  })
  await t.test('invalid and delayed results preserve previous data and 429 enforces server backoff',async()=>{
    const before=await read()
    for(const sample of [{...snapshot(),upstreamAppId:'wrong'},{...snapshot(),snapshotAt:new Date(0).toISOString()}]) {
      await reset()
      next=sample
      assert.equal((await syncDirectory(config)).status,503)
      assert.equal((await read()).revision,before.revision)
    }
    await reset()
    status=429
    const error=await syncDirectory(config)
    assert(error.status===503 && error.retryAfter>=180)
    const count=requests
    assert.equal((await syncDirectory(config,actor)).status,429)
    assert.equal(requests,count)
    assert.equal((await read()).sync.consecutiveFailures,3)
    status=200
    const empty=snapshot('')
    empty.people=[]
    await pull(empty)
    assert.equal((await read()).people.get('person')!.status,'unlisted')
    assert.equal((await currentStaffGrant(actor))?.super_admin,true)
    assert.equal((await db.query('SELECT * FROM d4u_staff_iam_session WHERE user_id=$1 AND revoked_at IS NULL',[personId])).rows.length,1)
  })
  await t.test('large previews cap only the sample and include simultaneous net gains and losses',async()=>{
    const many=snapshot()
    for(let i=0;i<111;i++) many.people.push(member('p-'+i))
    many.departments[0].totalMemberCount+=111
    many.departments[1].totalMemberCount+=111
    many.departments[1].directMemberCount+=111
    await pull(many)
    const directory=await read()
    const role=directory.roles.find(r=>r.name==='A')!
    const preview=await save({action:'updateRole',revision:directory.revision,roleId:role.id,
      role:{name:'A',description:'',permissions:['inventory'],subjects:role.subjects}},true) as StaffPreview
    assert.equal(preview.totalAffected,112)
    assert.equal(preview.totalLost,112)
    assert.equal(preview.totalGained,112)
    assert.equal(preview.affected.length,100)
    assert.deepEqual(preview.affected[0].removed,['products','catalog-read'])
    assert.deepEqual(preview.affected[0].added,['inventory'])
  })
  await t.test('legacy shared accounts stay untouched, explicit grants and department roles union safely',async()=>{
    await pull(snapshot())
    const directory=await read()
    await save({action:'updateEmployee',openId:'none',revision:directory.revision,employee:{
      roleIds:[directory.roles[0].id],directGrant:{isSuperAdmin:false,
        permissions:['custom-orders','custom_order.finance','custom_order.supervisor']}}})
    await db.query(`INSERT INTO "user"(id,email,first_name) VALUES('support','support@365d4u.com','System')`)
    await db.query(`INSERT INTO d4u_staff_iam_binding
      (id,issuer,subject,user_id,upstream_provider,upstream_subject,display_name)
      VALUES ('legacy',$1,'iam-none','support','feishu','none','Historic')`,[config.issuer])
    assert(await signIn('none'))
    const linked=(await read()).people.get('none')!
    assert.notEqual(linked.userId,'support')
    const grant=await currentStaffGrant(linked.userId!)
    assert.equal(grant?.custom_order_role,'finance')
    assert.equal(grant?.can_supervise,true)
    assert.equal(grant?.super_admin,false)
    assert(grant?.pages.includes('products'))
    assert.equal((await db.query(`SELECT first_name FROM "user" WHERE id='support'`)).rows[0].first_name,'System')
    assert.equal(await currentStaffGrant('support'),null)
  })
  await t.test('a separate user service commit survives binding rollback without duplicate users',async()=>{
    const sample=snapshot()
    sample.people.push(member('retry',''))
    await pull(sample)
    await save({action:'updateEmployee',openId:'retry',revision:(await read()).revision,employee:{
      roleIds:[],directGrant:{isSuperAdmin:false,permissions:['orders']}}})
    const before=created
    const original=scope.resolve
    scope.resolve=()=>({
      ...original(),async createUsers(input:any) {
        await original().createUsers(input)
        throw Error('lost response')
      },
    })
    await assert.rejects(signIn('retry'),/lost response/)
    assert.equal((await read()).people.get('retry')!.userId,null)
    scope.resolve=original
    assert(await signIn('retry'))
    assert.equal(created,before+1)
    assert((await read()).people.get('retry')!.userId)
  })
})
