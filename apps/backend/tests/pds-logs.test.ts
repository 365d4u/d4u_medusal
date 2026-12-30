import assert from 'node:assert/strict'
import test from 'node:test'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { displayName, logQuery } from '../src/lib/pds-media/logs'
import { activeReceipt } from '../src/lib/pds-media/commit'
import { MediaHttpError, pds, RecycleBinError } from '../src/lib/pds-media/client'
import { orderStageMediaOrigin } from '../src/shared/contracts'
import type { StageState } from '../src/modules/customer-account/pds-order-media-plan'

test('only settings readers, editors and super admins have GET permission for logs',()=>{
  const path='/admin/order-media/pds-logs/?range=today'
  const grant={enabled:true,super_admin:false,pages:['orders','custom-orders','email-log','contact-channels-edit'],
    create_invoices:false,manage_payment_limit:false}
  assert.equal(allowsStaffRequest(grant,'GET',path),false)
  for (const reader of [{...grant,super_admin:true},{...grant,pages:['store-settings']},{...grant,pages:['store-settings-edit']}]) {
    assert.ok(allowsStaffRequest(reader,'GET',path))
    assert.equal(allowsStaffRequest({...reader,enabled:false},'GET',path),false)
    for (const method of ['HEAD','POST','PUT','PATCH','DELETE'])
      assert.equal(allowsStaffRequest(reader,method,path),false)
  }
  assert.equal(logQuery.parse({q:'素材'.repeat(60)}).q,'素材'.repeat(50))
  assert.equal(logQuery.safeParse({offset:'9007199254740992'}).success,false)
})

test('shared receipts need canonical URL and exact active timestamp, linked receipts need their own ID',()=>{
  const hash='a'.repeat(64)
  const url=orderStageMediaOrigin+'/c365/order-media/cad/aa/'+hash+'.webp'
  const state:StageState={order:{id:'1',order_no:'TE1',fulfillment_mode:'bespoke'},stage:'cad',versions:[],
    media:[{id:'m',order_id:'1',order_no:'TE1',source_system:'pds_order_media',media_url:url,media_type:'image',
      source_report_id:'r',version_no:1,stage_version_id:null,is_visible:true,sort_order:0,captured_at:null,created_at:new Date(0),updated_at:'1.000001',gallery_kind:'cad'}]}
  const receipt={status:'committed',media_kind:'image',r2_sha256:hash,committed_url:url,committed_stamp:'1.000001'}
  assert.ok(activeReceipt(state,receipt))
  assert.ok(activeReceipt(state,{...receipt,stage_media_id:'m'}))
  assert.equal(activeReceipt(state,{...receipt,stage_media_id:'deleted'}),false)
  assert.equal(activeReceipt(state,{...receipt,committed_stamp:'1.000002'}),false)
  assert.equal(activeReceipt(state,{...receipt,committed_url:url+'?secret'}),false)
  state.media[0].media_url=url+'.old'
  assert.equal(activeReceipt(state,{...receipt,stage_media_id:'m'}),false)
})

test('only a matching JSON code on a download 403 is a recycle-bin error',async t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  process.env.PDS_API_KEY='fixture'
  let body='private-non-json',status=403
  t.mock.method(globalThis,'fetch',async()=>new Response(body,{status}))
  const download=()=>pds('1070','get_download_url',{})
  await assert.rejects(download(),MediaHttpError)
  body=JSON.stringify({code:'ForbiddenFileInTheRecycleBin',url:'private'})
  await assert.rejects(download(),RecycleBinError)
  await assert.rejects(pds('1070','get',{}),MediaHttpError)
  status=401
  await assert.rejects(download(),MediaHttpError)
})

test('displayName preserves normal jewelry and camera filenames while stripping paths, control chars, emails, tokens and URL params',()=>{
  const preserved = [
    '5mm-6网球手链-R_02.jpg',
    '首稿-1-14K_01.jpg',
    'IMG_20261226_202708.jpg',
    'video_20261226_203506.mp4',
    'CD26NOV0382 5mm 6网球手链.jpg',
    'custom_14k_yellow_gold_tennis_bracelet_5mm_01.jpg',
    'mmexport1703600000123.jpg',
  ]
  for (const name of preserved) {
    assert.equal(displayName(name), name)
  }

  // Strip path separators (keep single filename) and control characters
  assert.equal(displayName('../secret/folder/首稿-1-14K_01.jpg'), '首稿-1-14K_01.jpg')
  assert.equal(displayName('C:\\Users\\ops\\5mm-6网球手链-R_02.jpg'), '5mm-6网球手链-R_02.jpg')
  assert.equal(displayName('首稿\x00-1\r\n-14K_01.jpg'), '首稿-1-14K_01.jpg')

  // Redact emails, credential tokens, JWTs, and URL parameters
  assert.equal(displayName('alice@example.com-ring.jpg'), '[redacted]')
  assert.equal(displayName('alice@example.com_ring.jpg'), '[redacted]_ring.jpg')
  assert.ok(!displayName('ring_sk_live_1234567890abcdef.jpg').includes('sk_live_'))
  assert.ok(!displayName('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456.jpg').includes('eyJ'))
  assert.ok(!displayName('photo.jpg?X-Amz-Signature=abcdef123456&Expires=999').includes('Signature'))
  assert.equal(displayName('https://cdn.example.com/a/b.jpg?token=secret123456'), '[redacted]')
  assert.ok(!displayName('ring_a1b2c3d4e5f678901234567890abcdef.jpg').includes('a1b2c3d4e5f67890'))
  assert.ok(!displayName('file_token=mysecretvalue12345.jpg').includes('mysecretvalue'))
  assert.equal(displayName(''), '[redacted]')
  assert.equal(displayName('   '), '[redacted]')
  assert.equal(displayName('..'), '[redacted]')
})
