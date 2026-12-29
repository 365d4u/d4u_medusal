import test from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluateOrderStageMediaAccess, ORDER_STAGE_MEDIA_BUCKETS, orderStageMediaCommitRequest,
  orderStageMediaPresignRequest, orderStageMediaVersionRequest, orderStageMediaVisibilityRequest,
  orderStageMediaVersionVisibilityRequest, orderStageMediaVersionVisibilityResponse,
  MAX_STAGE_MEDIA_PER_VERSION, remainingStageMediaSlots, orderStageMediaKey, type StageMediaOrder,
} from '../src/order-master'

const order:StageMediaOrder = {fulfillment_mode:'bespoke',status:'active',current_stage:null}
const file = (gallery_kind:string,version_no=1,is_visible=true)=>({gallery_kind,version_no,is_visible})

test('all order media is independent of order stage, status and previous uploads',()=>{
  for (const fulfillment_mode of ['standard','bespoke'] as const) for (const current_stage of [null,'sketch','cad','production','ready','shipping','delivered'] as const) {
    for (const status of ['active','cancelled','canceled','completed']) {
      const input = {fulfillment_mode,current_stage,status}
      const access = evaluateOrderStageMediaAccess(input)
      assert.deepEqual(access.map(a=>a.bucket),ORDER_STAGE_MEDIA_BUCKETS)
      assert.ok(access.every(a=>a.unlocked && !a.lock_reason_code && !a.lock_reason_message))
      for (const bucket of ORDER_STAGE_MEDIA_BUCKETS)
        assert.ok(evaluateOrderStageMediaAccess(input,[file(bucket)]).find(a=>a.bucket===bucket)?.can_create_version)
    }
  }
})

test('standard orders share every bucket and keep visibility guards',()=>{
  const standard={...order,fulfillment_mode:'standard' as const}
  const access=evaluateOrderStageMediaAccess(standard,[file('cad'),file('finished')])
  assert.deepEqual(access.map(a=>a.bucket),ORDER_STAGE_MEDIA_BUCKETS)
  assert.ok(access.every(a=>a.unlocked))
  assert.deepEqual(access.filter(a=>a.can_create_version).map(a=>[a.bucket,a.media_count]),[['cad',1],['finished',1]])
  assert.equal(evaluateOrderStageMediaAccess(standard,[file('finished',1,false)])[4].can_create_version,false)
})

test('only visible files in the newest version enable a revision of that bucket',()=>{
  const production = {...order,current_stage:'production' as const}
  const access = evaluateOrderStageMediaAccess(production,[file('wax'),file('wax',2,false),file('casting',1,false)],
    [{stage_bucket:'wax',version_no:2}])
  assert.equal(access[2].media_count,1)
  assert.equal(access[2].latest_version_no,2)
  assert.equal(access[2].can_create_version,false)
  assert.equal(access[3].unlocked,true)
  assert.equal(access[4].lock_reason_code,null)
  assert.equal(evaluateOrderStageMediaAccess(production,[file('wax',1,false)])[3].unlocked,true)
  assert.equal(evaluateOrderStageMediaAccess(order,[file('sketch')])[0].can_create_version,true)
})

test('every group exposes the per-version cap and historical over-cap versions have zero slots',()=>{
  assert.equal(MAX_STAGE_MEDIA_PER_VERSION,9)
  for (const fulfillment_mode of ['bespoke','standard'] as const) {
    for (const group of evaluateOrderStageMediaAccess({...order,fulfillment_mode})) {
      const limit = group.bucket === 'finished' ? 15 : 9
      assert.equal(group.max_items_per_version,limit)
      assert.deepEqual([0,limit-1,limit,limit+1].map(n=>remainingStageMediaSlots(n,limit)),[limit,1,0,0])
    }
  }
})

test('strict upload requests enforce type, size, ownership path, exact URL and no injected actor',()=>{
  const target = {stage_bucket:'sketch',version_no:1,media_type:'image'}
  const content_sha256 = 'a1'+'b'.repeat(62)
  const input = {...target,byte_size:15*1024*1024,content_type:'image/webp',filename:'sample.webp',content_sha256}
  for (const bad of [undefined,null,'',content_sha256.toUpperCase(),'g'.repeat(64),'0'.repeat(63),'0'.repeat(65),content_sha256+'\n'])
    assert.ok(!orderStageMediaPresignRequest.safeParse({...input,content_sha256:bad}).success)
  assert.ok(orderStageMediaPresignRequest.safeParse(input).success)
  for (const invalid of [{byte_size:0},{byte_size:input.byte_size+1},{byte_size:0.5},{version_no:0},
    {stage_bucket:'production'},{actor_id:'spoof'},{content_type:'image/svg+xml'},{media_type:'video'},
    {filename:'../a.jpg'},{filename:' '},{content_type:'video/mp4'}])
    assert.ok(!orderStageMediaPresignRequest.safeParse({...input,...invalid}).success)
  const video = {...input,media_type:'video',content_type:'video/quicktime',byte_size:100*1024*1024}
  assert.ok(orderStageMediaPresignRequest.safeParse(video).success)
  assert.ok(!orderStageMediaPresignRequest.safeParse({...video,byte_size:video.byte_size+1}).success)
  const key = 'c365/order-media/sketch/a1/'+content_sha256+'.webp'
  assert.equal(orderStageMediaKey(orderStageMediaPresignRequest.parse(input)),key)
  const commit = (r2_key:string)=>({...target,r2_key,media_url:'https://img.3654u.top/'+r2_key,is_visible:true})
  assert.ok(orderStageMediaCommitRequest.safeParse(commit(key)).success)
  for (const wrong of [key+'?x',key+'#x',key+'\n',key.replace('sketch','wax'),key.replace('sketch','stages/sketch'),
    key.replace('order-media','other'),key.replace('/a1/','/../'),key.replace('webp','mp4'),
    key.replace('/a1/','/ab/'),key.replace('bbb','BBB'),key.replace('bbb','bb'),key.replace('bbb','bbbb')])
    assert.ok(!orderStageMediaCommitRequest.safeParse(commit(wrong)).success)
  for (const media_url of ['https://img.3654u.top.evil.example/'+key,'http://img.3654u.top/'+key,
    'https://img.3654u.top/'+key.replace('bbb','aaa')])
    assert.ok(!orderStageMediaCommitRequest.safeParse({...commit(key),media_url}).success)
  assert.ok(!orderStageMediaVisibilityRequest.safeParse({is_visible:true,uploaded_by:'spoof'}).success)
  assert.ok(!orderStageMediaVersionRequest.safeParse({stage_bucket:'wax',version_no:3}).success)
})

test('version batch visibility request and response schemas enforce strict bucket, version, visibility and counts',()=>{
  for (const stage_bucket of ORDER_STAGE_MEDIA_BUCKETS) {
    assert.deepEqual(
      orderStageMediaVersionVisibilityRequest.parse({stage_bucket,version_no:1,is_visible:false}),
      {stage_bucket,version_no:1,is_visible:false}
    )
    assert.deepEqual(
      orderStageMediaVersionVisibilityResponse.parse({
        stage_bucket,version_no:2,is_visible:true,updated_count:0,total_count:3,
      }),
      {stage_bucket,version_no:2,is_visible:true,updated_count:0,total_count:3}
    )
  }
  for (const invalid of [
    {stage_bucket:'production',version_no:1,is_visible:false},
    {stage_bucket:'sketch',version_no:0,is_visible:false},
    {stage_bucket:'sketch',version_no:-1,is_visible:false},
    {stage_bucket:'sketch',version_no:1.5,is_visible:false},
    {stage_bucket:'sketch',version_no:2147483648,is_visible:false},
    {stage_bucket:'sketch',version_no:1,is_visible:'true'},
    {stage_bucket:'sketch',version_no:1,is_visible:true,actor_id:'spoof'},
    {stage_bucket:'sketch',is_visible:false},
  ]) {
    assert.ok(!orderStageMediaVersionVisibilityRequest.safeParse(invalid).success)
  }
  for (const invalid of [
    {stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:-1,total_count:1},
    {stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:0,total_count:-1},
    {stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:0.5,total_count:1},
    {stage_bucket:'sketch',version_no:1,is_visible:false,updated_count:0,total_count:1,extra:true},
  ]) {
    assert.ok(!orderStageMediaVersionVisibilityResponse.safeParse(invalid).success)
  }
})
