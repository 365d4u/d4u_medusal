const assert=require('node:assert/strict')
const test=require('node:test')
const {plain,customer,progress,order}=require('../dist/projection')
const {snapshot,streams}=require('../dist/source')

test('normalize controls, HTML, excessive whitespace and UTF-16 boundaries without rewriting identity keys',()=>{
  assert.equal(plain(' \t A <b>B</b>\0  C\x7f\n ',500),'A B C')
  const projected=order({product_no:'O1',title:'a'.repeat(499)+'💎',product_stage:'3D阶段'})
  assert.equal(projected.title,'a'.repeat(499))
  assert.equal(order({product_no:'O1',title:'\n\t'}).title,'Custom jewelry')
  const input={customer_no:'C1',emails:[],conflict_emails:[],phone:'\u0007'+'1'.repeat(300),contact_channel:'a'.repeat(300)}
  const c=customer(input,new Map())
  assert.equal(c.phone.length,128)
  assert.equal(c.contact_channel.length,128)
  assert.equal(customer({...input,emails:['x'.repeat(255)]},new Map()),null)
  assert.equal(customer({...input,customer_no:'a'.repeat(129)},new Map()),null)
})

test('customer resolution ignores ambiguous contacts, missing owners and self merges',async()=>{
  let i=0
  const result=await snapshot({async query(){
    return {rows:[[{cutoff:new Date()}],[
      {old_no:'A',new_no:'B',changed:true,unambiguous:true},{old_no:'C',new_no:'D',changed:true,unambiguous:false},
      {old_no:null,new_no:'A',changed:true,unambiguous:true},{old_no:'C',new_no:'C',changed:true,unambiguous:true}],
      [],['A','B','C'].map(customer_no=>({customer_no,emails:[],conflict_emails:[]})),[],[],[],[]][i++]}
  }},{},10)
  assert.deepEqual(result.customers.map(c=>c.merged_into_customer_no),['B',null,null])
  assert.equal(result.skipped.merges,3)
  assert.equal(result.stream_cursors.length,streams.length)
})

test('Plan A uses work-fields receipts and preserves null prices while adding shipping only once',()=>{
  for (const product of [null,'-100']) {
    const row=order({product_no:'O1',product,shipping:'230',paid:'3200'})
    assert.equal(row.product_total_cents,null)
    assert.equal(row.grand_total_cents,null)
    assert.equal(row.total_paid_cents,3200)
  }
  assert.equal(order({product_no:'O1',product:'500',shipping:'20'}).grand_total_cents,520)
  assert.equal(order({product_no:'O1',product:'0',shipping:'-20',paid:'-5'}).grand_total_cents,0)
  assert.equal(order({product_no:'O1',paid:'-5'}).total_paid_cents,0)
})

test('terminal phases, substatuses, label overrides and delivery evidence cannot become active',()=>{
  for (const [product_stage,current_stage_status,status] of [
    ['客户取消',null,'cancelled'],['已完成阶段',null,'completed'],['已完成',null,'completed'],
    ['生产阶段','客户取消','cancelled'],['首稿阶段','首稿客户取消','cancelled'],['3D阶段','3D客户取消','cancelled'],
    ['物流阶段','签收完成','delivered'],['库存阶段',null,'ready'],['物流阶段',null,'shipping'],
  ]) assert.equal(progress({product_stage,current_stage_status}).status,status)
  assert.equal(progress({product_stage:'物流阶段',logistics_current_status:'Delivered'}).current_stage,'delivered')
  assert.equal(progress({product_stage:'生产阶段',english_label:'Cancelled'}).status,'cancelled')
  assert.equal(progress({product_stage:'已完成阶段',after_sale:true}).status,'completed')
  assert.equal(progress({product_stage:'生产阶段',after_sale:true}).status,'hold')
})

test('conflict ownership is complete without customer deltas and refuses ambiguous keys',async()=>{
  const cutoff=new Date()
  const snapshotFor=(customer_nos)=>{
    const queries=[[{cutoff}],[],[
      {email:'shared@example.test',customer_nos},
      {email:'one@example.test',customer_nos:['cus3']},
    ],[],[],[],[],[]]
    return snapshot({async query(){return {rows:queries.shift()}}},{},10,['gone@example.test','one@example.test'])
  }
  const result=await snapshotFor(['cus1','CUS2'])
  assert.deepEqual(result.customers,[])
  assert.deepEqual(result.conflict_snapshot,{
    snapshot_at:cutoff.toISOString(),conflict_emails:['shared@example.test'],
    owners:[{email:'gone@example.test',customer_nos:[]},{email:'one@example.test',customer_nos:['CUS3']},
      {email:'shared@example.test',customer_nos:['CUS1','CUS2']}],
  })
  await assert.rejects(snapshotFor(['CUS1','cus1']),/Ambiguous directory key/)
  await assert.rejects(snapshotFor(['CUS1',null]),/Ambiguous directory key/)
})

test('all product types project, with the current type taking precedence over compat',()=>{
  for (const custom_type of ['定制品','高定品',' 半定品 '])
    assert.equal(order({product_no:'O',custom_type,compat_type:'库存品'}).fulfillment_mode,'bespoke')
  for (const custom_type of [null,'  ','库存品','模版标品','模板标品','unknown'])
    assert.equal(order({product_no:'O',custom_type}).fulfillment_mode,'standard')
  assert.equal(order({product_no:'O',custom_type:' ',compat_type:'高定品'}).fulfillment_mode,'bespoke')
  assert.equal(order({product_no:'O',custom_type:'库存品',compat_type:'定制品'}).fulfillment_mode,'standard')
  for (const product_no of [null,'','  ']) assert.equal(order({product_no}),null)
})

test('G codes take precedence, blank uses legacy fallback, unknown rejects the snapshot',()=>{
  for (const code of ['G0','G1','G2','G3','GX']) {
    const standard=['G0','G1'].includes(code)
    const result=order({product_no:'O',custom_type:standard?'定制品':'库存品',product_type:' '+code.toLowerCase()+' '})
    assert.equal(result.product_type,code)
    assert.equal(result.fulfillment_mode,standard?'standard':'bespoke')
  }
  for (const product_type of [null,'',' ']) {
    const result=order({product_no:'O',product_type,compat_type:'定制品'})
    assert.equal(result.product_type,null)
    assert.equal(result.fulfillment_mode,'bespoke')
  }
  assert.throws(()=>order({product_no:'O',product_type:'G30',custom_type:'高定品'}),/Unknown Flow/)
})

test('Flow primary wins without rewriting the URL or falling back from a broken primary',()=>{
  const url='http://CDN.example.test:80/A%2fb.jpg?X=1&sig=%Ab'
  const cover=items=>order({product_no:'O',preview_image_raw:JSON.stringify(items)}).preview_url
  assert.equal(cover([{url:'https://old.test'},{url:' '+url+' ',is_primary:true}]),url)
  assert.equal(cover([{media_url:url}]),url)
  assert.equal(cover([{link:url}]),url)
  for (const bad of ['',null,'javascript:x','ftp://example.test','https:///x','https://bad host','https://']) {
    assert.equal(cover([{url},{url:bad,is_primary:true}]),null)
  }
  assert.equal(order({product_no:'O',preview_image_raw:'['}).preview_url,null)
})
