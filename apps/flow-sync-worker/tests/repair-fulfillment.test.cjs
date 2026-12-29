const test=require('node:test')
const assert=require('node:assert/strict')
const {repairFulfillment}=require('../dist/repair-fulfillment')
const {repairReasons}=require('../dist/flow-product-type')

test('repair checks the whole source before sending and never resolves ambiguous normalized keys',async t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  process.env.BATCH_SIZE='1'
  const rows=[
    {product_no:'a',product_type:' G0 '},{product_no:'B',product_type:'g3'},
    {product_no:' C ',product_type:'GX'},{product_no:'c',product_type:null},
    {product_no:'x'.repeat(129),product_type:'G1'},{product_no:'D',product_type:''},
  ]
  const sent=[]
  const api=async(path,body)=>{
    sent.push({path,body})
    return {counts:Object.fromEntries(repairReasons.map(reason=>[reason,reason==='skipped_pending'?1:0])),
      samples:[{reason:'skipped_pending',index:0}]}
  }
  await assert.rejects(repairFulfillment([...rows,{product_no:'Z',product_type:'G4'}],null,true,api),/Unknown Flow/)
  assert.deepEqual(sent,[])
  const expected_watermark='2026-12-25T01:00:00Z'
  const report=await repairFulfillment(rows,expected_watermark,false,api)
  assert.deepEqual(sent,[{order_no:'A',product_type:'G0'},{order_no:'B',product_type:'G3'}].map(product=>({
    path:'apply-batch',body:{action:'repair-fulfillment-mode',expected_watermark,apply:false,products:[product]},
  })))
  assert.equal(report.counts.skipped_pending,2)
  assert.equal(report.counts.skipped_source_duplicate,1)
  assert.equal(report.counts.skipped_source_key,1)
  assert.deepEqual(report.samples.map(s=>s.position),[3,5,1,2])
})

test('repair refuses incomplete page counts',async()=>{
  const counts=Object.fromEntries(repairReasons.map(reason=>[reason,0]))
  await assert.rejects(repairFulfillment([{product_no:'A',product_type:'G1'}],null,false,
    async()=>({counts,samples:[]})),/Incomplete repair report/)
})
