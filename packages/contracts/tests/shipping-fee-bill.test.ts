import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertCancelShippingFeeBillInput, assertCreateShippingFeeBillInput, assertIssuePaymentCardInput,
  assertPaymentCardItem, assertRefundShippingFeeBillInput, assertShippingBillOverrideAudit, assertShippingFeeBillDTO,
  assertShippingFeeBillSourceOrderType, assertShippingFeeBillStatus, paymentTargetId } from '../src'

const input = { customer_email:' Legacy@Example.test ', source_order_type:'legacy_order', source_order_no:' WC-001 ',
  amount_cents:4500, requested_shipping_method:' Insured ' }
test('shipping contracts accept verified local IDs or a legacy number, safe integer cents and bounded text',()=>{
  const clean=assertCreateShippingFeeBillInput(input)
  assert.equal(clean.customer_email,'legacy@example.test')
  assert.equal(clean.source_order_id,null)
  assert.equal(clean.source_order_no,'WC-001')
  assert.equal(clean.requested_shipping_method,'Insured')
  assert.equal(clean.currency_code,'usd')
  for (const source_order_type of ['native_order','custom_order']) {
    assert.throws(()=>assertCreateShippingFeeBillInput({...input,source_order_type}))
    assert.equal(assertCreateShippingFeeBillInput({...input,source_order_type,source_order_id:'id'}).source_order_id,'id')
  }
  for (const fields of [{source_order_type:'other'},{source_order_no:' '},{source_order_no:'X'.repeat(65)},
    {customer_email:'invalid'},{currency_code:'eur'},{note:'x'.repeat(1001)},{shipping_address_json:[]},
    {original_shipping_method:'X'.repeat(121)},{requested_shipping_method:'X'.repeat(121)},
    ...[0,-1,0.1,'20',Number.MAX_SAFE_INTEGER+1].map(amount_cents=>({amount_cents}))])
    assert.throws(()=>assertCreateShippingFeeBillInput({...input,...fields}))
  assert.equal(assertCreateShippingFeeBillInput({...input,amount_cents:Number.MAX_SAFE_INTEGER}).amount_cents,Number.MAX_SAFE_INTEGER)
  assert.throws(()=>assertShippingFeeBillStatus('open'))
  assert.throws(()=>assertShippingFeeBillSourceOrderType(undefined))
  assert.throws(()=>assertCancelShippingFeeBillInput({reason:' '}))
  assert.throws(()=>assertRefundShippingFeeBillInput({amount_cents:100,reason:'Adjustment'}))
  assert.throws(()=>assertShippingBillOverrideAudit({action:'ship',staff_id:'staff',reason:'x'.repeat(501)}))
  const at=new Date().toISOString()
  const bill={...clean,id:'shp_1',bill_no:'SHP-1',status:'paid',paid_total_cents:4500,refunded_total_cents:40,
    provider:'paypal_ppcp',provider_payment_id:'p',paid_payment_card_id:'c',paid_at:at,cancelled_at:null,cancel_reason:null,
    cancelled_by_staff_id:null,created_at:at,updated_at:at,deleted_at:null,created_by_staff_id:'u',version:3,
    override_ship_audit_json:[{action:'ship',staff_id:'u',reason:'OK',at,action_id:'ship-1'}]}
  assert.deepEqual(assertShippingFeeBillDTO(bill),bill)
  assert.throws(()=>assertShippingFeeBillDTO({...bill,refunded_total_cents:4501}))
})

test('card items distinguish bill IDs without assigning a synthetic custom order',()=>{
  const old={custom_order_id:'co_1',custom_order_no:'CO_1',amount_cents:1200,label:'Ring',item_kind:'new_draft_deposit',
    target_type:'custom_draft',allow_customer_deselect:true,allow_amount_edit:false,suggested_amount_cents:1200}
  const bill={shipping_fee_bill_id:'shp_1'}
  assert.equal(assertPaymentCardItem(old).item_type,'custom_order')
  const items=assertIssuePaymentCardInput({items:[old,bill]}).items
  assert.deepEqual(items.map(i=>i.item_type),['custom_order','shipping_fee_bill'])
  const display={...old,custom_order_id:undefined,custom_order_no:undefined,...bill,bill_no:'SHP-1',
    source_order_type:'legacy_order',source_order_no:'WC-001',source_order_id:null,item_kind:'shipping_fee_bill',
    target_type:'shipping_fee_bill',original_shipping_method:null,requested_shipping_method:'Express'}
  assert.equal(paymentTargetId(assertPaymentCardItem(display)),'shp_1')
  for (const invalid of [[],[bill,bill],[{...bill,...old}],[{...bill,item_type:'custom_order'}],[{...bill,allow_amount_edit:true}]])
    assert.throws(()=>assertIssuePaymentCardInput({items:invalid}))
})
