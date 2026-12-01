const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readinessUrl,checkPaidQueue}=require('./paid-queue-readiness.cjs')
test('legacy and relay checks use only their matching read endpoint',async()=>{
  assert.equal(readinessUrl('https://fixture.invalid/api/exchanges/%2F//publish','order_paid').pathname,'/api/queues/%2F/order_paid')
  assert.throws(()=>readinessUrl('http://fixture.invalid/v1/order-paid','order_paid'))
  const env={PAID_RABBIT_PUBLISH_URL:'https://fixture.invalid/v1/order-paid',PAID_RABBIT_USER:'offline',PAID_RABBIT_PASSWORD:'fixture'}
  await checkPaidQueue(env,'order_paid',async(url,options)=>{
    assert.equal(url.pathname,'/v1/order-paid/readiness')
    assert.equal(options.method,'GET')
    return {ok:true,json:async()=>({ready:true,name:'order_paid'})}
  })
  await assert.rejects(checkPaidQueue(env,'order_paid',async()=>({ok:true,json:async()=>({ready:false,name:'order_paid'})})))
})
