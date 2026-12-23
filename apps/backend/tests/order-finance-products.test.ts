import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ensureGenericCustomProduct, genericHandle, protectGenericProduct } from '../src/lib/generic-custom-product'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { validateInvoice } from '../src/lib/invoices'
import { adminLine, checkoutLines } from '../src/modules/customer-account/order-products'
import { manualRefundInput, refundableLinks } from '../src/modules/customer-account/manual-refunds'

test('invoice target is optional and must be a single opaque id',()=>{
  const items=[{title:'Ring',quantity:1,unit_price:'100.00'}]
  for (const target_order_id of [undefined,null,'','  '])
    assert.equal(validateInvoice({items,target_order_id}).target_order_id,undefined)
  assert.equal(validateInvoice({items,target_order_id:' ORD_123 '}).target_order_id,'ORD_123')
  for (const target_order_id of [{},[],0,'/invalid','a,b']) assert.throws(()=>validateInvoice({items,target_order_id}))
})

test('manual refund needs finance plus order access and normalized integer evidence',()=>{
  const path='/admin/unified-orders/ORD_1/manual-refunds'
  const grant={enabled:true,super_admin:false,pages:['orders'],create_invoices:true,manage_payment_limit:true}
  assert.equal(allowsStaffRequest(grant,'POST',path),false)
  const finance={...grant,custom_order_role:'finance' as const}
  assert.ok(allowsStaffRequest(finance,'POST',path))
  assert.equal(allowsStaffRequest({...finance,pages:['invoices']},'POST',path),false)
  assert.equal(allowsStaffRequest(finance,'GET',path),false)
  const body={reason:' verification ',amount_cents:250,idempotency_key:'refund-1',refund_channel:'other'}
  assert.equal(manualRefundInput.parse(body).reason,'verification')
  for (const change of [{amount_cents:0},{amount_cents:-1},{amount_cents:0.2},{amount_cents:Number.MAX_SAFE_INTEGER+1},
    {amount_cents:'9223372036854775808'},{reason:' '},{actor_id:'spoof'},{idempotency_key:''},{refund_channel:'api'},
    {refunded_at:'invalid'}]) assert.throws(()=>manualRefundInput.parse({...body,...change}))
})

test('allocated refunds consume only the specified share before unassigned returns',()=>{
  const tx={external_tx_id:'tx',gateway_family:'paypal'}
  const rows=[{...tx,id:'a',delta_cents:'500'},{...tx,id:'b',delta_cents:'600'},
    {...tx,delta_cents:'-250',manual_refund:{source_payment_link_id:'a'}},{...tx,delta_cents:'-300'}]
  assert.deepEqual(refundableLinks(rows).map(s=>s.left),[0n,550n])
  assert.throws(()=>refundableLinks([...rows,{...tx,delta_cents:'-251',manual_refund:{source_payment_link_id:'a'}}]))
})

test('one draft anchor, idempotent creation and repair, never publishable via native batch',async()=>{
  const rows:any[]=[]
  const service={
    listProducts:async()=>rows,
    createProducts:async input=>{
      assert.equal(input.status,'draft')
      rows.push({...input,id:'p',variants:input.variants.map(v=>({...v,id:'v'}))})
    },
    updateProducts:async(id,patch)=>{assert.equal(id,'p');Object.assign(rows[0],patch)},
  }
  for (let i=0;i<2;i++) assert.deepEqual(await ensureGenericCustomProduct(service as any),{product_id:'p',variant_id:'v'})
  assert.equal(rows.length,1)
  assert.equal(rows[0].handle,genericHandle)
  assert.equal(rows[0].variants[0].sku,'CUSTOM-JEWELRY-GENERIC')
  rows[0].status='published'
  rows[0].metadata={}
  await ensureGenericCustomProduct(service as any)
  assert.equal(rows[0].status,'draft')
  assert.equal(rows[0].metadata.internal_only,true)
  assert.equal(rows[0].metadata.d4u_generic_custom_product,true)
  await assert.rejects(protectGenericProduct({originalUrl:'/admin/products/batch',body:{update:[{id:'p',status:'published'}]},
    scope:{resolve:()=>service}} as any,{} as any,()=>assert.fail()),/Reserved internal product/)
})

test('standard orders cannot invent a product, and a bespoke fallback is read from a draft',async()=>{
  const db:any={query:async sql=>{
    assert.match(sql,/status='draft'/)
    return {rows:[{product_id:'p',variant_id:'v',is_generic_custom_product:true}]}
  }}
  const input={fulfillment_mode:'standard' as const,customer_no:'CUS1',title:'Ring',product_total_cents:500,shipping_fee_cents:0}
  await assert.rejects(adminLine(db,input),{status:400,code:'PRODUCT_REQUIRED'})
  assert.equal((await adminLine(db,{...input,fulfillment_mode:'bespoke'})).is_generic_custom_product,true)
  assert.throws(()=>checkoutLines([{title:'No ID'}]),{code:'PRODUCT_REQUIRED'})
  assert.throws(()=>checkoutLines([{product_id:'p',sku:'CUSTOM-JEWELRY-GENERIC'}]))
})
