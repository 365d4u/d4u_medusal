import assert from 'node:assert/strict'
import test from 'node:test'
import { recent } from '../src/lib/pds-media/client'

test('recent caps new work per drive and replays tied pages without consuming quota',async t=>{
  const saved = {...process.env}
  t.after(()=>{process.env=saved})
  process.env.PDS_API_KEY='test'
  delete process.env.PDS_AUTO_SYNC_MAX_FILES_PER_SCAN
  const since = new Date('2026-12-26T00:00:00.555Z')
  const items = Array.from({length:501},(_,i)=>({
    file_id:String(i),parent_file_id:'order',name:'初稿_01.jpg',content_hash:'a'.repeat(40),
    created_at:since.toISOString(),updated_at:since.toISOString()
  }))
  let size=100
  t.mock.method(globalThis,'fetch',async (url:URL,init:RequestInit)=>{
    if (url.pathname.endsWith('/get')) return Response.json({name:'TE13',parent_file_id:'root'})
    const {marker,order_by,query}=JSON.parse(String(init.body))
    assert.equal(order_by,'updated_at ASC')
    assert.match(query,/updated_at >= "2026-12-26T00:00:00"/)
    const start=Number(marker), end=start+size
    return Response.json({items:items.slice(start,end),next_marker:end<items.length?String(end):''})
  })
  const seen=new Set<string>()
  const scan=()=>recent('1070',since,async ({file})=>{
    if (seen.has(file.file_id)) return false
    seen.add(file.file_id)
    return true
  })
  const first=await scan()
  assert.equal(first.files.length,500)
  assert.equal(first.truncated,true)
  process.env.PDS_AUTO_SYNC_MAX_FILES_PER_SCAN='1'
  const last=await scan()
  assert.equal(last.files[0].file.file_id,'500')
  assert.equal(last.truncated,false)
  assert.deepEqual(await scan(),{files:[],truncated:false})

  delete process.env.PDS_AUTO_SYNC_MAX_FILES_PER_SCAN
  seen.clear()
  size=1
  for (let pass=1;pass<=5;pass++) {
    const page=await scan()
    assert.equal(page.truncated,true)
    assert.equal(seen.size,pass*100)
  }
  assert.equal((await scan()).truncated,false)
  assert.equal(seen.size,501)
})
