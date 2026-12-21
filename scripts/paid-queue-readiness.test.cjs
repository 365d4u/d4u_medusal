const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readinessUrl,checkPaidQueue}=require('./paid-queue-readiness.cjs')
test('Independent environment checks use only their matching read endpoint',async()=>{
  assert.throws(()=>readinessUrl('https://fixture.invalid/api/exchanges/%2F//publish','order_paid'))
  assert.throws(()=>readinessUrl('https://medusa.365d4u.com/v1/order-paid','order_paid_test'))
  assert.equal(readinessUrl('https://medusa.365d4u.com/v1/order-paid-test','order_paid_test').pathname,'/v1/order-paid-test/readiness')
  assert.throws(()=>readinessUrl('http://fixture.invalid/v1/order-paid','order_paid'))
  assert.throws(()=>readinessUrl('https://www.365d4u.com/v1/order-paid','order_paid_test'))
  assert.throws(()=>readinessUrl('https://medusa.365d4u.com/v1/order-paid-test','order_paid'))
  const env={PAID_RABBIT_PUBLISH_URL:'https://www.365d4u.com/v1/order-paid',PAID_RABBIT_USER:'offline',PAID_RABBIT_PASSWORD:'fixture'}
  await checkPaidQueue(env,'order_paid',async(url,options)=>{
    assert.equal(url.pathname,'/v1/order-paid/readiness')
    assert.equal(options.method,'GET')
    return {ok:true,json:async()=>({ready:true,name:'order_paid'})}
  })
  await assert.rejects(checkPaidQueue(env,'order_paid',async()=>({ok:true,json:async()=>({ready:false,name:'order_paid'})})))
})
