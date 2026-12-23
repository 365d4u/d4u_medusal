import test from 'node:test'
import assert from 'node:assert/strict'
import { AccountInputError, parseStoreUnifiedOrderQuery, storeUnifiedOrderId, storeMediaStages,
  type StoreUnifiedOrderDetail } from '../src'

test('store order pagination allows no customer scope, arbitrary filters or query arrays',()=>{
  assert.deepEqual(parseStoreUnifiedOrderQuery({q:' #17 ',limit:'50',offset:'0',fulfillment_mode:'standard'}),
    {q:'#17',limit:50,offset:0,fulfillment_mode:'standard'})
  for (const bad of [{customer_no:'CUS1'},{email:'test@example.test'},{id:'foreign'},{limit:51},
    {offset:-1},{fulfillment_mode:'custom'},{q:['one','two']},{q:'ab\ncd'},null,[]])
    assert.throws(()=>parseStoreUnifiedOrderQuery(bad),AccountInputError)
  assert.ok(storeUnifiedOrderId.test('co_123'))
  assert.ok(!storeUnifiedOrderId.test('../other'))
  assert.deepEqual(storeMediaStages,['sketch','cad','production','finished'])
})

// Consumers must narrow before rendering any bespoke progress or media.
function groups(o:StoreUnifiedOrderDetail) {
  if (o.fulfillment_mode==='bespoke') return [o.thresholds,o.stage_media,o.milestones]
  // @ts-expect-error Standard orders never carry the custom stage model.
  return [o.thresholds,o.stage_media,o.milestones]
}
