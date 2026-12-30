import assert from 'node:assert/strict'
import test from 'node:test'
import { classify } from '../src/lib/pds-media/classifier'
import { allocateVersions, protectedByAdmin, stageDigests } from '../src/lib/pds-media/versioning'
import type { StageState } from '../src/modules/customer-account/pds-order-media-plan'

const no = 'CD26DEC1586'
const start = Date.parse('2026-12-26T18:29:00+08:00')
const date = (seconds:number)=>new Date(start+seconds*1000)
const media = (id:string,version_no:number,source_system='pds_order_media',is_visible=true):StageState['media'][number]=>({
  id,version_no,source_system,is_visible,order_id:no,order_no:no,stage_version_id:null,
  gallery_kind:'sketch',media_type:'image',media_url:'https://img.3654u.top/'+id.repeat(64)+'.jpg',
  source_report_id:id,sort_order:0,captured_at:date(0),created_at:date(-10),updated_at:String(start/1000),
})
const state = (...rows:StageState['media']):StageState=>({
  order:{id:no,order_no:no,fulfillment_mode:'bespoke'},stage:'sketch',versions:[],media:rows,
})
const file = (id:string,seconds:number,stage_media_id:string|null=null,version_hint:string|null=null)=>({
  status:'processed',r2_sha256:id,source_updated_at:date(seconds),stage_media_id,version_hint,
})

test('relative folders and filename labels are recognized only below the order',()=>{
  for (const hint of ['改稿','修改稿','二稿','第2稿','V2','改2']) {
    for (const path of [hint+'/01.jpg','公共改稿/'+no+'/'+hint+'/01.jpg']) {
      assert.equal(classify(no,path).version_hint,hint)
      assert.equal(classify(no,path).stage,'sketch')
    }
  }
  assert.equal(classify(no,'改稿/'+no+'/初稿_01.jpg').version_hint,null)
  assert.equal(classify(no,'改稿/'+no+'/01.jpg').decision,'needs_review')
  assert.equal(classify(no,'改稿/改2_01.jpg').version_hint,'改2')
  assert.equal(classify(no,'改稿/工艺单.jpg').decision,'blocked')
})

test('admin anchor includes hidden rows and freezes the entire mixed version',()=>{
  const s=state(media('a',1,'website_admin',false),media('b',1))
  assert.equal(protectedByAdmin(s,null),true)
  assert.equal(protectedByAdmin(s,date(3600)),true)
  assert.equal(protectedByAdmin(s,date(3600.001)),false)
  assert.ok(stageDigests(s).has('a'.repeat(64)))
  s.media[1].captured_at=date(3601)
  const plan=allocateVersions(s,[],[file('x',3602,'b'),file('y',3603),file('z',7204)])
  assert.deepEqual([...plan!.versions.values()],[2,2,3])
  assert.equal(plan!.replacements.size,0)
})

test('late linked overwrites group, exact boundary stays in place, higher rank advances',()=>{
  const s=state(media('a',1),media('b',1),media('c',1))
  const plan=allocateVersions(s,[],[file('y',3602,'b'),file('x',3601,'a'),file('z',3600,'c'),file('d',3603,null,'改2')])
  assert.deepEqual([...plan!.versions],[['x',2],['y',2],['d',3]])
  assert.deepEqual([...plan!.replacements],['c'])
  assert.equal(allocateVersions(s,[],[file('x',-1,'a')]),undefined)
  assert.equal(allocateVersions(s,[],[file('x',1,null,'ambiguous')]),undefined)
})
