import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { noticeAttachments } from '../src/modules/customer-account/progress-notice-media'
import { Migration20261230150000 } from '../src/modules/customer-account/migrations/Migration20261230150000'

test('only order staff may access the specific notice methods',()=>{
  const path='/admin/unified-orders/ORD_1/progress-notices'
  const grant={enabled:true,super_admin:false,pages:['orders'],create_invoices:false,manage_payment_limit:false}
  for (const g of [grant,{...grant,pages:['custom-orders']},{...grant,super_admin:true,pages:[]}]) {
    assert.ok(allowsStaffRequest(g,'GET',path))
    assert.ok(allowsStaffRequest(g,'POST',path))
    assert.ok(!allowsStaffRequest(g,'PATCH',path))
    for (const suffix of ['/id/retry','/id/notice-link']) {
      assert.ok(allowsStaffRequest(g,'POST',path+suffix))
      assert.ok(!allowsStaffRequest(g,'GET',path+suffix))
    }
    assert.ok(!allowsStaffRequest(g,'POST',path+'/id/cancel'))
  }
  for (const g of [null,{...grant,enabled:false},{...grant,pages:['products']}])
    for (const verb of ['GET','POST']) assert.ok(!allowsStaffRequest(g,verb,path))
})

test('metadata is resolved only for eligible files without sufficient data',async()=>{
  const file={id:'file',stage_bucket:'cad',version_no:1,media_type:'image',
    url:'https://img.3654u.top/c365/order-media/a.jpg',size_bytes:'45',mime_type:'image/jpeg'} as const
  let calls=0
  const resolve=async()=>{ calls++; return {size_bytes:46,mime_type:'image/jpeg'} }
  assert.equal((await noticeAttachments([file],resolve))[0].size_bytes,45)
  for (const url of ['https://localhost/a.jpg',file.url+'?private',file.url.replace('a.jpg','../a.jpg')])
    await assert.rejects(noticeAttachments([{...file,url,size_bytes:null}],resolve),{code:'INVALID_NOTICE_MEDIA'})
  assert.equal(calls,0)
  await assert.rejects(noticeAttachments([{...file,mime_type:null}],resolve),{code:'MEDIA_METADATA_MISMATCH'})
  assert.equal((await noticeAttachments([{...file,size_bytes:null}],resolve))[0].size_bytes,46)
  assert.equal(calls,2)
})

test('stage notice migration is additive and scoped to the two custom tables',async()=>{
  const up=new Migration20261230150000(null!,null!)
  await up.up()
  assert.equal(up.getQueries().length,4)
  for (const sql of up.getQueries()) assert.match(String(sql),
    /^(ALTER TABLE public.d4u_(live_chat_outbound_delivery|order_progress_queue) ADD COLUMN IF NOT EXISTS |CREATE INDEX IF NOT EXISTS idx_d4u_lcod_order_created)/)
  const down=new Migration20261230150000(null!,null!)
  await down.down()
  assert.deepEqual(down.getQueries(),[])
})
