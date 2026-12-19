import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountIp, sharedAccountLimiter } from '../src/lib/account-rate-limit'
import { POST as verify } from '../src/api/store/account/auth/otp/verify/route'
import { POST as reset } from '../src/api/store/account/auth/password/reset/route'
import { POST as challenge } from '../src/api/store/account/auth/google/challenge/route'

test('only trusted proxies can append a hop and cannot forward an arbitrary leftmost identity',()=>{
  const req:any={socket:{remoteAddress:'::ffff:192.0.2.8'},headers:{'x-forwarded-for':'198.51.100.2, 203.0.113.4, ::1'}}
  assert.equal(accountIp(req,''),'192.0.2.8')
  assert.equal(accountIp(req,'192.0.2.8'),'::1')
  assert.equal(accountIp(req,'192.0.2.8,::1'),'203.0.113.4')
  req.headers['x-forwarded-for']='198.51.100.2, invalid, ::1'
  assert.equal(accountIp(req,'192.0.2.8,::1'),'192.0.2.8')
})

test('two limiter instances share opaque Redis keys and use a bounded local counter on failure',async()=>{
  const counters = new Map<string,number>()
  let offline = false
  const remote = async (script:string,n:number,...args:string[]) => {
    assert.match(script,/INCR/)
    assert.match(script,/PEXPIRE/)
    assert.match(script,/PTTL/)
    const keys=args.slice(0,n)
    for (const key of keys) assert.match(key,/^d4u:\{account\}:[0-9a-f]{64}$/)
    if (offline) throw new Error('offline')
    if (keys.some((key,i)=>(counters.get(key) ?? 0)>=Number(args[n+i]))) return 1001
    for (const key of keys) counters.set(key,(counters.get(key) ?? 0)+1)
    return 0
  }
  const a=sharedAccountLimiter(remote), b=sharedAccountLimiter(remote)
  const email='email:owner@private.test'
  await a([['password:192.0.2.10',30],[email,1]])
  await assert.rejects(b([['password:192.0.2.11',30],[email,1]]),{status:429,code:'RATE_LIMITED',retryAfter:2})
  assert.equal(counters.size,2)
  offline=true
  await a([[email,1]])
  await assert.rejects(a([[email,1]]),{status:429,code:'RATE_LIMITED'})
  offline=false
  await assert.rejects(a([[email,1]]),{retryAfter:2})
})

test('verify, reset and GIS challenge each have an independent 30/IP bucket and a structured retry time',async()=>{
  // Invalid bodies exercise the HTTP gates before any network or storage operation.
  const res:any={headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(v){this.body=v}}
  for (const route of [verify,reset,challenge]) {
    for (let i=0;i<31;i++) {
      const req:any={body:{unknown:true},scope:{resolve:()=>({native:{}})},
        socket:{remoteAddress:'192.0.2.1'},headers:{'x-forwarded-for':'203.0.113.'+i}}
      await route(req,res)
      assert.equal(res.code,i===30 ? 429 : 400)
    }
    const seconds=Number(res.headers['Retry-After'])
    assert.ok(seconds>0 && seconds<=60)
    assert.deepEqual(res.body,{code:'RATE_LIMITED',retry_after_seconds:seconds})
  }
})
