import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marketingHubHeaders, marketingHubResponses, marketingHubRequests as input, pinChangesSchema, safePinSummary } from '../src/marketing-hub'

test('13 signed headers, conditional AI task ID and optional trace',()=>{
  const base = {version:'1',issuer:'adme-marketing-hub',audience:'medusa-marketing-hub',kid:'key.1',
    actor_open_id:'ou_actor',upstream_app_id:'app',actor_mode:'human',nonce:'x'.repeat(16),session_id:'sid',
    timestamp:'1700000000',signature:'a'.repeat(64)}
  assert.equal(Object.keys(marketingHubHeaders.shape).length,13)
  for (const key of Object.keys(base)) assert(!marketingHubHeaders.safeParse({...base,[key]:undefined}).success)
  assert(marketingHubHeaders.safeParse(base).success)
  assert(marketingHubHeaders.safeParse({...base,ai_task_id:''}).success)
  assert(marketingHubHeaders.safeParse({...base,actor_mode:'ai_assisted',ai_task_id:'job:1',request_id:'trace-1'}).success)
  for (const patch of [{version:'2'},{kid:'a/b'},{kid:'a'.repeat(65)},{nonce:'x'.repeat(15)},{nonce:'x'.repeat(129)},
    {timestamp:'123.00'},{actor_mode:'ai_assisted'},{ai_task_id:'a'},{signature:'A'.repeat(64)},{session_id:'a b'},
    {request_id:''},{request_id:'a'.repeat(129)}]) assert(!marketingHubHeaders.safeParse({...base,...patch}).success)
})

test('strict two-lock mutations, filters, public labels and redacted change shape',()=>{
  const locks = {expected_revision:0,expected_live_version:null}
  assert.deepEqual(input.revokeQuery.parse({expected_revision:'0',expected_live_version:'null'}),locks)
  assert(!input.revokeQuery.safeParse({expected_revision:'',expected_live_version:''}).success)
  assert(!input.publish.safeParse({expected_revision:0}).success)
  assert(!input.rollback.safeParse({...locks,version:1}).success)
  assert(input.rollback.safeParse({...locks,target_version:1}).success)
  assert(!input.prepend.safeParse({...locks,items:[],idempotency_key:'i'}).success)
  assert.deepEqual(input.products.parse({}),{scope:'all',limit:24,offset:0})
  assert.deepEqual(input.history.parse({}),{limit:20,offset:0,include_items:false})
  assert.deepEqual(input.logs.parse({}),{limit:20,offset:0})
  assert(!input.logs.safeParse({from:'2026-01-01'}).success)
  assert(!input.logs.safeParse({limit:'101'}).success)
  for (const summary of ['https://img.3654u.top/a','Bearer abc','api-key abc','AI prompt','签名','a'.repeat(201)])
    assert(!safePinSummary.safeParse(summary).success)
  const row = {pin_id:'a',kind:'daily_story',daily_record_id:'live',media_index:0,to_position:1}
  const changes = {added:[row],moved:[],updated:[],removed:[]}
  assert(pinChangesSchema.safeParse(changes).success)
  for (const patch of [{media_url:'https://img.3654u.top/a'},{signature:'x'},{title:'https://private.test'}])
    assert(!pinChangesSchema.safeParse({...changes,added:[{...row,...patch}]}).success)
})

test('capabilities are a separate strict projection of identity and eight action flags',()=>{
  const actor = {open_id:'ou_local',name:null,actor_mode:'human',is_super_admin:false}
  const for_you = {can_read:true,can_edit_draft:false,can_publish:false,can_revoke_draft:false,
    can_view_history:true,can_rollback:false,can_reset:false,can_view_logs:true}
  const schema = marketingHubResponses.capabilities
  assert(schema.safeParse({actor,for_you}).success)
  assert(!schema.safeParse({actor,for_you,permissions:[]}).success)
  assert(!schema.safeParse({actor:{...actor,actor_id:'iam:ou_local'},for_you}).success)
  assert(!schema.safeParse({actor,for_you:{...for_you,can_manage:true}}).success)
  for (const key of Object.keys(for_you))
    assert(!schema.safeParse({actor,for_you:{...for_you,[key]:undefined}}).success)
})
