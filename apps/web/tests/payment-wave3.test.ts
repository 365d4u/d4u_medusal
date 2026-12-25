import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { Redis } from 'ioredis'
import { runRedisCommand } from '../src/lib/checkout-draft-bff.ts'
import { proxyPaymentCard } from '../src/lib/invoice-bff.ts'
import { paymentFetch } from '../src/lib/payment-fetch.ts'
import { fetchPaymentCard, checkCardPayment } from '../src/lib/store-api.ts'
import { fetchCheckoutPaymentMethods } from '../src/lib/cart-api.ts'
import { fetchInvoiceByToken } from '../src/lib/invoice-api.ts'
import { buildUnifiedInvoicePostReturnResponse } from '../src/lib/invoice-return-redirect.ts'

const origin='https://shop.example.test'
const env={MEDUSA_BACKEND_URL:'http://127.0.0.1:9000',MEDUSA_PUBLISHABLE_KEY:'pk_fixture',
  APP_ORIGIN:origin,NODE_ENV:'production'}
test('card BFF only forwards allowed endpoints and trusted IP, keeps client cookies and auth out',async()=>{
  const calls:string[]=[]
  const fetchImpl:typeof fetch=async(url,init)=>{
    const headers=new Headers(init?.headers)
    assert.equal(headers.get('x-publishable-api-key'),'pk_fixture')
    assert.equal(headers.get('authorization'),null)
    assert.equal(headers.get('cookie'),null)
    assert.equal(headers.get('x-real-ip'),'203.0.113.5')
    assert.equal(headers.get('x-forwarded-for'),'203.0.113.5')
    assert.equal(init?.credentials,'omit')
    assert.equal(init?.redirect,'error')
    assert.ok(init?.signal)
    calls.push(String(url))
    return Response.json({ok:true},{status:429,headers:{'Retry-After':'7','Set-Cookie':'bad=1'}})
  }
  const run=(path:string,method='POST',from=origin)=>proxyPaymentCard(new Request(origin+'/pay/api/store/'+path,{
    headers:{origin:from,'content-type':'application/json','x-real-ip':'203.0.113.5','x-forwarded-for':'8.8.8.8',
      authorization:'Bearer user',cookie:'customer=bad','x-publishable-api-key':'untrusted'},
    method,body:method==='POST'?'{}':undefined,
  }),path.split('/'),{env,fetchImpl})
  const card='payment-cards/pay_12345678'
  for(const [path,method] of [[card,'GET'],['payment-policy','GET'],[card+'/payment-intents','POST'],
    ...['status','capture','dispatch'].map(k=>[card+'/payment-intents/pi_123/'+k,'POST']),['payment-cards/returns/confirm','POST']]) {
    const result=await run(path,method)
    assert.equal(result.status,429)
    assert.equal(result.headers.get('set-cookie'),null)
    assert.equal(result.headers.get('retry-after'),'7')
    assert.equal(result.headers.get('referrer-policy'),'no-referrer')
    assert.equal(calls.at(-1),env.MEDUSA_BACKEND_URL+'/store/'+path)
  }
  assert.equal((await run('payment-cards/returns/confirm','POST','https://evil.invalid')).status,403)
  for (const path of ['admin/orders',card+'/payment-intents/../capture',card+'/payment-intents/pi_123/refund']) {
    assert.equal((await run(path)).status,404)
  }
  assert.equal(calls.length,7)
})

test('public checkout, invoice and card requests share 25s deadline and preserve explicit cancellation',async t=>{
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  const deadlines:number[]=[]
  t.mock.method(AbortSignal,'timeout',(ms:number)=>{deadlines.push(ms);return timeout(ms)})
  const urls:string[]=[]
  const fetchImpl:typeof fetch=async(url,init)=>{
    urls.push(String(url))
    assert.ok(init?.signal)
    return Response.json({})
  }
  const key='irt_4abp.1999999999.'+'a'.repeat(24)
  await fetchInvoiceByToken(key,fetchImpl)
  await fetchCheckoutPaymentMethods(fetchImpl)
  await fetchPaymentCard('pay_12345678',fetchImpl)
  await checkCardPayment('pay_12345678','pi_test',{},fetchImpl)
  assert.deepEqual(deadlines,[25000,25000,25000,25000])
  assert.ok(urls.every(x=>x.startsWith('/')))
  assert.equal(urls[2],'/pay/api/store/payment-cards/pay_12345678')
  assert.equal(buildUnifiedInvoicePostReturnResponse('/pay/'+key)?.headers.get('location'),'/pay/'+key+'?payment_return=1')
  const controller=new AbortController()
  controller.abort()
  await assert.rejects(paymentFetch(async(_url,init)=>{
    init!.signal!.throwIfAborted()
    return Response.json({})
  },'/fixture',{signal:controller.signal}),{name:'AbortError'})
})

test('draft redis client is multiplexed and invalid connections degrade without blocking local state',async t=>{
  const clients=new Set<Redis>()
  t.mock.method(Redis.prototype,'connect',async()=>{})
  t.mock.method(Redis.prototype,'call',async function(this:Redis){clients.add(this);return ['42']})
  const get=()=>runRedisCommand('redis://localhost:6379/1',[['MGET','example']])
  assert.deepEqual(await Promise.all([get(),get()]),[['42'],['42']])
  assert.equal(clients.size,1)
  assert.equal(await runRedisCommand('redis://user:%ZZbad@localhost',[['MGET','example']]),null)
})

for (const name of readdirSync('public/vendor').filter(f=>f.startsWith('oceanpayment-'))) {
  test(name+' sends only public origin, isolates sandbox, resets host and checks callbacks',()=>{
    const script=readFileSync('public/vendor/'+name,'utf8')
    assert.ok(name.endsWith(createHash('sha256').update(script).digest('hex').slice(0,12)+'.js'))
    assert.equal(readFileSync('../storefront/public/assets/vendor/'+name,'utf8'),script)
    const calls:any[]=[]
    const frame={onload:()=>{},contentWindow:{postMessage:(body:any,target:string)=>calls.push({body,target})}}
    let handler:(event:any)=>void=()=>{}
    let callbacks=0
    const win:any={parent:{location:{origin,href:origin+'/pay/pay_private?access_token=private'}},
      addEventListener:(_name:string,fn:typeof handler)=>{handler=fn}}
    const context={window:win,document:{getElementById:()=>frame},oceanpaymentApplePayCallBack:()=>{callbacks++},
      DOMParser:class { parseFromString(){return {getElementsByTagName:()=>[]}} }}
    runInNewContext(script,context)
    const sdk=win.onePageApplePay ?? win.Oceanpayment
    for(const sandbox of [true,false]) {
      sdk.init(sandbox,win.onePageApplePay?{language:'en_US'}:'','en_US')
      frame.onload()
      const {body,target}=calls.at(-1)
      assert.equal(body.backUrl,origin)
      assert.ok(!JSON.stringify(body).includes('private'))
      assert.equal(target,sandbox?'https://test-secure.oceanpayment.com':'https://secure.oceanpayment.com')
      if (win.onePageApplePay) {
        handler({origin:target,source:frame.contentWindow,data:{method:'ApplePayCreate',code:1}})
        assert.equal(callbacks,0)
      }
    }
    if (win.onePageApplePay) {
      handler({origin:calls[1].target,source:frame.contentWindow,data:{method:'ApplePayCreate',code:2}})
      assert.equal(callbacks,1)
    }
    assert.ok(!('ipAddressApplePay' in context || 'ipAddressOnePage' in context))
  })
}
