import assert from 'node:assert/strict'
import test from 'node:test'
import { classify } from '../src/lib/pds-media/classifier'
import { allocateVersions, pastRevisionWindow, stageDigests } from '../src/lib/pds-media/versioning'
import { decide, type StageState } from '../src/modules/customer-account/pds-order-media-plan'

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
  media_kind:'image',committed_url:stage_media_id?media(stage_media_id,1).media_url:null,committed_stamp:String(start/1000),
  status:'processed',r2_sha256:id,source_updated_at:date(seconds),stage_media_id,version_hint,
})

test('worker capacity follows the stage limit within each version',()=>{
  for (const stage of ['finished','sketch','cad','wax','casting'] as const) {
    const limit=stage==='finished'?15:9
    const items=Array.from({length:limit+1},(_,i)=>({
      order_no:no,stage,media_type:i<9?'image' as const:'video' as const,
      content_sha256:i.toString(16).padStart(64,'0'),byte_size:100,source_file_id:String(i),source_revision_id:'r1',
    }))
    const versions=new Map(items.map(row=>[row.content_sha256,1]))
    const plan=(count:number)=>decide({...state(),stage},items.slice(0,count),'pds_worker',versions)
    if (stage==='finished') assert.equal(plan(11).plan?.items.length,11)
    assert.equal(plan(limit).plan?.items.length,limit,stage)
    assert.equal(plan(limit+1).status,'needs_review_capacity',stage)
    versions.set(items[limit].content_sha256,2)
    assert.equal(plan(limit+1).status,'ready',stage)
  }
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

test('hidden admin rows freeze the entire mixed version and preserve the new batch',()=>{
  const s=state(media('a',1,'website_admin',false),media('b',1))
  assert.ok(stageDigests(s).has('a'.repeat(64)))
  s.media[1].captured_at=date(3601)
  const plan=allocateVersions(s,[],[file('x',3602,'b'),file('y',3603),file('z',7204)])
  assert.deepEqual([...plan!.versions.values()],[2,2,2])
  assert.equal(plan!.replacements.size,0)
})

test('late linked overwrites group, exact boundary stays in place, higher rank advances',()=>{
  const s=state(media('a',1),media('b',1),media('c',1))
  const plan=allocateVersions(s,[],[file('y',3602,'b'),file('x',3601,'a'),file('z',3600,'c'),file('d',3603,null,'改2')])
  assert.deepEqual([...plan!.versions],[['x',2],['y',2],['d',3]])
  assert.deepEqual([...plan!.replacements],['c'])
  assert.equal(allocateVersions(s,[],[file('x',-1,'a')]).versions.get('x'),2)
  assert.equal(allocateVersions(s,[],[file('x',1,null,'ambiguous')]).versions.get('x'),1)
})

test('deleted receipts never refill an empty or partial version',()=>{
  assert.equal(pastRevisionWindow(+date(3600),start),false)
  assert.equal(pastRevisionWindow(+date(3600.001),start),true)
  assert.equal(pastRevisionWindow(+date(3601),NaN),false)
  const s=state()
  s.versions.push({id:'v1',order_id:no,stage_bucket:'sketch',version_no:1,updated_at:String(start/1000)})
  const pair=[file('x',3601,'gone1'),file('y',3602,'gone2')]
  for (const row of [null,media('a',1)]) {
    if (row) s.media.push({...row,captured_at:date(3599)})
    const plan=allocateVersions(s,[],pair)
    assert.deepEqual([...plan!.versions.values()],[2,2])
    assert.equal(plan!.replacements.size,0)
  }
  s.media.push({...media('b',2),captured_at:date(3601)})
  assert.equal(allocateVersions(s,[],[pair[1]])!.versions.get('y'),3)
})

test('factory estimates override stage and draft hints while CAD weights and product names remain eligible', () => {
  for (const path of [
    'CD26NOV0719实验室石重成本预估.jpg', 'CD25JUL601牙套-预估成本.jpg', 'CD26MAR0770-P-实验室钻石成本.jpg',
    'CD25APR103-P-实验室钻石预估 改.jpg', 'CD26APR0770-实验室石重预估图.JPG',
    'CD26AUG0517预估重量图.png', 'CD26AUG1042预估重量.jpg', '成本/初稿_01.jpg',
    '改稿\\预估重量图\\首稿.jpg', '成品/实验室明细预估.mp4', '成品/预估重量.mov',
    '改稿/核算_01.jpg', '核价/排石确认.jpg', '3D确认工费.jpg', '料费/出蜡.png', '银模进价.jpg', '成品底价.mov',
    'CD26AUG0517成本/首稿.jpg', 'CAD/预估重量成本.jpg',
  ]) {
    const result = classify('CD26AUG0517', path)
    assert.deepEqual([result.decision, result.reason, result.stage], ['blocked', 'internal_factory_file', null], path)
  }
  for (const [id, name, stage] of [
    ['CD25APR304', '-R-大型排石确认，预估银重70g 7# 改.jpg', 'cad'],
    ['CD25JUN8250', '-P-大型排石确认，预估石重85g.jpg', 'cad'],
    ['CD26FEB0056', ' 11.5mm 20实验室古巴链 WR.jpg', 'sketch'],
    ['CD26MAR0135', ' PROFIT吊坠.jpg', 'sketch'],
    ['CD26AUG0517', '吊坠.jpg', 'sketch'], ['CD26AUG0517', '排石确认预估金重.jpg', 'cad'],
    ['CD26AUG0517', '排石确认预估重量.jpg', 'cad'], ['CD26AUG0517', '3D预估重量图.jpg', 'cad'],
    ['CD26AUG0517', 'cad预估重量.jpg', 'cad'], ['CD26AUG0517', '预估款式.jpg', 'sketch'],
  ] as const) {
    const result = classify(id, id + name)
    assert.deepEqual([result.decision, result.stage], ['include', stage], name)
  }
  assert.equal(classify('TE1', '实验室/TE1预估银重.jpg').stage, 'sketch')
  assert.equal(classify('TE1', '预估重量/排石确认.jpg').stage, 'cad')
})

test('identical sketch bytes share a storage key but have distinct order receipts',()=>{
  const content_sha256='a'.repeat(64)
  const plan=(order_no:string)=>{
    const current={...state(),order:{...state().order,id:order_no,order_no}}
    const item={order_no,stage:'sketch' as const,media_type:'image' as const,
      content_sha256,byte_size:100,source_file_id:order_no,source_revision_id:'r1'}
    const result=decide(current,[item,{...item,source_file_id:'copy'}],'pds_worker',new Map([[content_sha256,1]]))
    assert.equal(result.duplicate_count,1)
    assert.equal(result.plan?.items.length,1)
    return result.plan!.items[0]
  }
  const a=plan(no), b=plan('CD25SEP0157')
  assert.equal(a.r2_key,b.r2_key)
  assert.notEqual(a.source_report_id,b.source_report_id)
})

test('rank outranks inverted source times and deterministic splitting ignores input order',()=>{
  const batch=[file('final',1,null,'终稿'),file('second',2000,null,'改1'),file('first',4000)]
  assert.deepEqual([...allocateVersions(state(),[],batch).versions],[['first',1],['second',2],['final',3]])
  const siblings=Array.from({length:20},(_,i)=>file(String(i).padStart(2,'0'),1))
  const s={...state(media('a',1)),stage:'finished' as const}
  const plan=allocateVersions(s,[],siblings)
  assert.deepEqual([...plan.versions.values()],[...Array(15).fill(2),...Array(5).fill(3)])
  assert.deepEqual(allocateVersions(s,[],siblings.reverse()).versions,plan.versions)
})
