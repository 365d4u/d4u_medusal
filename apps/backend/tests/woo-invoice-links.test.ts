import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { legacyPaymentStatus, legacyTitle } from '../src/lib/woo-invoice-links'
import { oldOcean } from '../src/lib/woo-legacy-notices'

test('migrated invoices preserve fee names and close the checkout on payment evidence', () => {
  const bill={currency:'USD',total_amount:'12.39000000',status:'wc-pending',items:[{type:'fee',name:'Deposit'}]}
  assert.equal(legacyTitle(bill),'Deposit')
  assert.equal(legacyPaymentStatus(bill),'unpaid')
  assert.equal(legacyPaymentStatus({...bill,status:'wc-failed'}),'unpaid')
  for(const status of ['wc-paid','wc-completed','wc-processing'])assert.equal(legacyPaymentStatus({...bill,status}),'paid')
  assert.equal(legacyPaymentStatus({...bill,status:'wc-refunded'}),'refunded')
  assert.equal(legacyPaymentStatus({...bill,status:'wc-failed',payment_date:'2026-12-01'}),'paid')
  for(const changed of [{status:'wc-on-hold'},{total_amount:'0'},{transaction_id:'previous'},{currency:'EUR'}]){
    assert.equal(legacyPaymentStatus({...bill,...changed}),'on_hold')
  }
})

test('the old Ocean terminal must match and only verified sale notices count as captured',()=>{
  const env={OCEAN_ACCOUNT:'fixture',OCEAN_APPLEPAY_TERMINAL:'apple',OCEAN_APPLEPAY_SECURE_CODE:'fixture-key'}
  const data={account:'fixture',terminal:'apple',order_number:'123456',order_currency:'USD',order_amount:'19.95',
    order_notes:'',card_number:'',payment_id:'fixture-transaction',payment_authType:'0',payment_status:'1',
    payment_details:'',payment_risk:''}
  const signValue=createHash('sha256').update(Object.values(data).join('')+'fixture-key').digest('hex')
  const result=oldOcean('applepay',{...data,signValue},env)
  assert.equal(result.state,'captured')
  assert.equal(result.method,'oceanapplepay')
  assert.throws(()=>oldOcean('card',{...data,signValue},env))
  assert.throws(()=>oldOcean('applepay',{...data,order_amount:'0.01',signValue},env))
})
