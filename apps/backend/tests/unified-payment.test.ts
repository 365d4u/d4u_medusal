import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unifiedIntentStatusSchema } from '../src/shared/contracts'
import { enabled, retryable, type Quote } from '../src/modules/unified-payment/types'
import { eligible, UnifiedPspGateway } from '../src/modules/unified-payment/gateway'
import { localPosting } from '../src/modules/unified-payment/posting'
import { paypalReference, unifiedReference } from '../src/modules/unified-payment/webhooks'

test('entry flags fail closed and installments require two US addresses and USD',()=>{
  for (const kind of ['invoice','legacy_invoice','cart','payment_card','custom_order','self_serve_deposit'] as const)
    assert.equal(enabled(kind,{}),false)
  for (const channel of ['klarna','afterpay'] as const) for (const shipping of ['us','ca'])
    for (const billing of ['us','gb']) for (const currency of ['usd','eur']) {
      const q={currency,contact:{billing_address:{country_code:billing},shipping_address:{country_code:shipping}}} as unknown as Quote
      assert.equal(eligible(q,channel),shipping==='us' && billing==='us' && currency==='usd')
    }
})
test('retry policy, webhook ownership and offline posting guards',async()=>{
  for (const status of unifiedIntentStatusSchema.options) assert.equal(retryable({status,capture_lease_until:new Date(Date.now()+60000)}),
    ['created','awaiting_customer','cancelled','expired','failed'].includes(status))
  assert.equal(retryable({status:'capturing',capture_lease_until:new Date(1)}),true)
  for (const id of ['200015','d4u_ci_x','payses_1','d4uXpiy']) assert.equal(unifiedReference(id),false)
  assert.equal(await paypalReference({resource:{custom_id:'d4u_pi_1'}}),'d4u_pi_1')
  await assert.rejects(localPosting({session_id:'payses_x',unified_posting:'upi_x'},'pp_paypal_paypal','authorize'),/INVALID_POSTING/)
  assert.throws(()=>new UnifiedPspGateway().refundPayment(),/AUTOMATIC_PSP_REFUND_DISABLED/)
})
