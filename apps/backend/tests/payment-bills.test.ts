import { POST as orderAction } from '../src/api/admin/order-center/orders/[id]/actions/route'
import test from 'node:test'
import assert from 'node:assert/strict'
import { billAccess, billRefs, parseBillQuery } from '../src/lib/payment-bills-query'
import { auditValue } from '../src/lib/payment-bills-detail'
import { billItem, billSnapshot, paymentUrl } from '../src/lib/payment-bills-view'
import { allowsStaffRequest, type StaffGrant } from '../src/lib/staff-access'

const grant: StaffGrant = {enabled:true,super_admin:false,pages:['invoices'],create_invoices:false,manage_payment_limit:false}

test('Shanghai date presets include the current day, and invalid filters fail closed',()=>{
  const now = new Date('2026-12-31T16:00:00Z')
  const query = parseBillQuery({date_preset:'last_7d',q:' INV-200027 ',limit:'200'},now)
  assert.equal(query.start,'2026-12-26')
  assert.equal(query.end,'2027-01-01')
  assert.equal(query.limit,100)
  assert.equal(query.q,'200027')
  assert.equal(parseBillQuery({q:'#189760'}).q,'189760')
  assert.equal(parseBillQuery({}).sort,'paid_desc')
  assert.equal(parseBillQuery({}).limit,50)
  assert.equal(parseBillQuery({}).offset,0)
  for (const invalid of [{date_preset:'custom'},{paid_from:'2026-02-29'},{paid_from:'2026-01-01',paid_to:'2025-12-31'},
    {risk:'ok'},{status:'settled'},{sort:'amount ASC'},{offset:-1},{limit:['3']},{q:{phone:'1'}}]) {
    assert.throws(()=>parseBillQuery(invalid))
  }
})

test('scope and item validation apply even if global staff middleware is disabled',async()=>{
  const auth_context = {actor_type:'user',actor_id:'user'}
  await assert.rejects(billAccess({staff_grant:grant}),{type:'unauthorized'})
  await assert.rejects(billAccess({auth_context,staff_grant:{...grant,enabled:false}}),{type:'forbidden'})
  const access = await billAccess({auth_context,staff_grant:grant})
  assert.deepEqual(access.sources,['medusa_invoice','self_serve_deposit'])
  const native = {source:'medusa_invoice',ref:'200027'}, woo = {source:'woo_legacy',ref:'189760~61~62'}
  assert.equal(billRefs(Array(20).fill(native),access).length,20)
  assert.throws(()=>billRefs([native,woo],access),{type:'forbidden'})
  for (const invalid of [[],Array(21).fill(native),[null],[{...native,ref:'../private'}],[{...woo,ref:'1~'}]]) {
    assert.throws(()=>billRefs(invalid,access),{type:'invalid_data'})
  }
  assert.equal(allowsStaffRequest(grant,'GET','/admin/payment-bills?q=1'),true)
  assert.equal(allowsStaffRequest(grant,'POST','/admin/payment-bills/pdf'),true)
  assert.equal(allowsStaffRequest(grant,'GET','/admin/payment-bills/woo_legacy/1'),false)
  assert.equal(allowsStaffRequest(grant,'POST','/admin/payment-bills/medusa_invoice/1'),false)
  assert.equal(allowsStaffRequest({...grant,pages:['orders']},'GET','/admin/payment-bills/medusa_invoice/1'),false)
})

test('only deposit readers can resolve the custom reference and no read grant implies a write',async()=>{
  const auth_context = {actor_type:'user',actor_id:'user'}
  const ref = {source:'self_serve_deposit',ref:'co_abc'}
  for (const page of ['invoices','orders','custom-orders']) {
    const staff_grant = {...grant,pages:[page]}
    const access=await billAccess({auth_context,staff_grant})
    assert.equal(allowsStaffRequest(staff_grant,'GET','/admin/payment-bills/self_serve_deposit/co_abc'),page!=='orders')
    if (page==='orders') assert.throws(()=>billRefs([ref],access),{type:'forbidden'})
    else assert.deepEqual(billRefs([ref],access),[ref])
    if (page==='custom-orders') continue
    for (const path of ['custom-orders/drafts','payment-cards','payment-cards/card/cancel','payment-cards/card/payments',
      'custom-orders/co_abc/quote-revisions','custom-orders/co_abc/advance-stage','custom-orders/co_abc/refunds',
      'custom-orders/payment-intents/id/refund','custom-orders/refunds/id/close'])
      assert.equal(allowsStaffRequest(staff_grant,'POST','/admin/'+path),false,path)
    // Orders staff can reach the shared fulfillment endpoint. Check the
    // actual refund permission at the action boundary as well.
    assert.equal(allowsStaffRequest(staff_grant,'POST','/admin/order-center/orders/id/actions'),page==='orders')
    const res:any={setHeader(){},status(n:number){this.code=n;return this},json(body){this.body=body}}
    await orderAction({staff_grant,auth_context,body:{action:'refund'},query:{},params:{id:'id'}} as any,res)
    assert.deepEqual([res.code,res.body.code],[403,'ORDER_ACCESS_DENIED'])
    assert.equal(allowsStaffRequest(staff_grant,'PATCH','/admin/custom-orders/co_abc'),false)
  }
})

test('only explicitly allowlisted values reach the read model and audit timeline',()=>{
  const secret = 'PRIVATE'
  const row = {source:'woo_legacy',number:'1',ref:'1',status:'unpaid',risk:'clear',issues:[],gross:10.99,
    payload:{order_key:secret,token:secret,addresses:[{address_type:'billing',first_name:'Sam',key:secret}],
      items:[{type:'fee',name:'<b>Fee</b>',metadata:{_fee_amount:'10.99',token:secret}}]}}
  const bill = billItem(row,{...grant,super_admin:true})
  assert.equal(bill.gross_cents,1099)
  assert.equal(bill.capabilities.can_edit_contact,false)
  assert.equal(paymentUrl(row),null)
  const snapshot = billSnapshot(row)
  assert.deepEqual(snapshot.items,[{title:'Fee',quantity:1,unit_price_cents:1099,total_cents:1099}])
  const unpriced = billSnapshot({...row,payload:{items:[{type:'fee',name:'No price'}]}})
  assert.equal(unpriced.items[0].total_cents,null)
  const audit = auditValue({id:'1',token:secret,items:[{title:'x',quantity:1,unit_price:2,private:secret}],
    card_number:secret,payment_details:'4111111111111111',data:{secret},note:{secret}})
  assert.equal(audit?.payment_details,'[redacted]')
  assert.doesNotMatch(JSON.stringify([bill,snapshot,audit]),/PRIVATE/)
})
