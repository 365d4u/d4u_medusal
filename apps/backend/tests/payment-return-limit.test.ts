import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paymentIp, publicIp } from '../src/lib/client-ip'
import { paymentReturnLimiter } from '../src/lib/payment-return-limit'
import { oceanHostedBillingFields } from '../src/modules/oceanpayment/session'

function request(remoteAddress: string, headers: Record<string,string> = {}) {
  return { socket: { remoteAddress }, headers } as never
}

test('payment IP ignores spoofed hops and accepts a trusted proxy chain or overwritten real IP', () => {
  const headers = { 'x-forwarded-for': '198.51.100.10, 203.0.113.11, ::1', 'x-real-ip': '203.0.113.12' }
  assert.equal(paymentIp(request('192.0.2.1',headers),''),'192.0.2.1')
  assert.equal(paymentIp(request('::ffff:127.0.0.1',headers),''),'203.0.113.11')
  assert.equal(paymentIp(request('10.0.0.1',headers),'10.0.0.1'),'203.0.113.11')
  assert.equal(paymentIp(request('::1',{'x-real-ip': '203.0.113.12'}),''),'203.0.113.12')
  const previous = process.env.TRUST_CF_CONNECTING_IP
  try {
    process.env.TRUST_CF_CONNECTING_IP = 'true'
    const cf = { 'cf-connecting-ip':'2001:db8::f', ...headers }
    assert.equal(paymentIp(request('::1',cf),''),'2001:db8::f')
    assert.equal(paymentIp(request('192.0.2.1',cf),''),'192.0.2.1')
  } finally {
    if (previous === undefined) delete process.env.TRUST_CF_CONNECTING_IP
    else process.env.TRUST_CF_CONNECTING_IP = previous
  }
  for (const ip of ['127.1.2.3','::1','0:0:0:0:0:0:0:1','::ffff:7f00:1','fc00::1','10.0.0.9','invalid'])
    assert.equal(publicIp(ip),'')
})

test('hosted checkout preserves apostrophes and 100-character emails without passing a loopback IP', () => {
  const address = { first_name: "D'Arcy", last_name: "O'Neil", address_1: 'Central', city: 'Hong Kong', country_code: 'HK', phone: '+85291234567' }
  const email = "o'neil@" + 'a'.repeat(50) + '.' + 'b'.repeat(37) + '.test'
  assert.equal(email.length,100)
  const billing = oceanHostedBillingFields(address,email,'127.0.0.1')!
  assert.equal(billing.billing_ip,'')
  assert.equal(billing.billing_email,email)
  assert.equal(billing.billing_lastName,address.last_name)
  for (const key of ['first_name', 'last_name', 'address_1', 'phone']) {
    for (const value of ["'''", '—+♥']) {
      assert.equal(oceanHostedBillingFields({ ...address, [key]: value },email,'203.0.113.5'),null)
    }
  }
  assert.equal(oceanHostedBillingFields(address,email+'s','203.0.113.5'),null)
})

test('return limits follow credentials across IPs and evict the oldest at capacity', () => {
  let now = 0
  const limit = paymentReturnLimiter(2, () => now)
  function check(token: string, ip = '203.0.113.1', params = {}) {
    let status = 0
    const res = { setHeader() {}, status(n:number) { status=n; return this }, json() {} }
    limit({socket:{remoteAddress:ip}, body:{return_ref:token}, params} as never, res as never, () => { status=200 })
    return status
  }
  const a = 'a'.repeat(43)
  for (let i=0;i<30;i++) assert.equal(check(a),200)
  assert.equal(check(a,'203.0.113.2'),429)
  assert.equal(check('irrelevant','203.0.113.3',{ token:a }),429)
  assert.equal(check('b'.repeat(43)),200)
  assert.equal(check('c'.repeat(43)),200)
  assert.equal(check(a),200)
  for (let i=0;i<60;i++) assert.equal(check('','203.0.113.2'),200)
  assert.equal(check('','203.0.113.2'),429)
  assert.equal(check('','203.0.113.3'),200)
  now += 60_000
  assert.equal(check('','203.0.113.2'),200)
})
