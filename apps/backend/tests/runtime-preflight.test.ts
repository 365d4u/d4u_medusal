import { Pool } from 'pg'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { invoiceAuditHealthy, runtimeIssues, runtimePreflight } from '../src/lib/runtime-preflight'
import { allowsStaffRequest, requireStaffAccess, staffAccessEnabled } from '../src/lib/staff-access'
import { POST } from '../src/api/admin/store-management/[section]/route'
import { GET } from '../src/api/ready/route'

function healthyWithoutMigrations(healthy: boolean) {
  return async (sql: string) => {
    if (sql.includes('d4u_schema_migrations')) throw Object.assign(Error('missing'), { code: '42P01' })
    return { rows: [{ healthy }] }
  }
}

const origin='https://www.365d4u.com'
const env={NODE_ENV:'production',BUSINESS_ENVIRONMENT:'production',STAFF_ACCESS_ENABLED:'true',
  DATABASE_URL:'postgres://db.invalid',REDIS_URL:'redis://redis.invalid',JWT_SECRET:'j'.repeat(32),
  COOKIE_SECRET:'c'.repeat(32),CUSTOMER_AUTH_OTP_SECRET:'o'.repeat(32),CUSTOMER_AUTH_TRUSTED_PROXIES:'127.0.0.1,::1',
  STOREFRONT_URL:origin,PUBLIC_BACKEND_URL:origin,CUSTOM_STOREFRONT_URL:origin,
  ADMIN_CORS:origin,AUTH_CORS:origin,STORE_CORS:origin,R2_BUCKET:'bucket',R2_ENDPOINT:'https://'+'b'.repeat(32)+'.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID:'fixture',R2_SECRET_ACCESS_KEY:'private-r2-key',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'private-password',
  PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_FROM:'test@example.invalid'}

test('production preflight validates the exact proxy list, origins and independent secrets without leaking values',async t=>{
  assert.deepEqual(runtimeIssues(env),[])
  assert.deepEqual(runtimeIssues({NODE_ENV:'development'}),[])
  for(const key of Object.keys(env).filter(k=>k!=='NODE_ENV')) assert.ok(runtimeIssues({...env,[key]:''}).includes(key),key)
  const broken={...env,CUSTOM_STOREFRONT_URL:'http://user:private@site.test/store',CUSTOMER_AUTH_OTP_SECRET:env.JWT_SECRET,
    CUSTOMER_AUTH_TRUSTED_PROXIES:'0.0.0.0/0',STAFF_ACCESS_ENABLED:'false'}
  await assert.rejects(runtimePreflight(broken),{message:'CUSTOMER_AUTH_OTP_SECRET, CUSTOMER_AUTH_TRUSTED_PROXIES, CUSTOM_STOREFRONT_URL, STAFF_ACCESS_ENABLED'})
  await assert.rejects(runtimePreflight(env,{query:async()=>{throw Error('private-password')}}),{message:'DATABASE_URL'})
  const pg=new PGlite()
  t.after(()=>pg.close())
  assert.equal(await invoiceAuditHealthy(pg),false)
  await assert.rejects(runtimePreflight(env,pg),{message:'invoice-audit'})
  await runtimePreflight(env, { query: healthyWithoutMigrations(true) } as any)
  await assert.rejects(runtimePreflight(env, { query: async (sql: string) => ({
    rows: sql.includes('d4u_schema_migrations') ? [] : [{ healthy: true }],
  }) } as any), /pending: 00000000000000/)
})

test('production preflight supports passwordless TLS relay and validates PAID_SMTP/ACCOUNT_SMTP consistency', () => {
  const relayEnv = { ...env, PAID_SMTP_HOST: 'smtp-relay.gmail.com', PAID_SMTP_PORT: '587', PAID_SMTP_SECURE: 'false', PAID_SMTP_USER: '', PAID_SMTP_PASSWORD: '' }
  assert.deepEqual(runtimeIssues(relayEnv), [])
  const omittedCreds = { ...relayEnv }
  delete (omittedCreds as Record<string, string | undefined>).PAID_SMTP_USER
  delete (omittedCreds as Record<string, string | undefined>).PAID_SMTP_PASSWORD
  assert.deepEqual(runtimeIssues(omittedCreds), [])

  // Half-configured PAID_SMTP credentials and missing host/from block startup.
  assert.deepEqual(runtimeIssues({ ...relayEnv, PAID_SMTP_USER: 'orders@365d4u.com' }), ['PAID_SMTP_PASSWORD'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, PAID_SMTP_PASSWORD: 'secret' }), ['PAID_SMTP_USER'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, PAID_SMTP_HOST: '  ' }), ['PAID_SMTP_HOST'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, PAID_SMTP_FROM: '  ' }), ['PAID_SMTP_FROM'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, PAID_SMTP_PORT: '70000' }), ['PAID_SMTP_PORT'])

  // Scenario 2: passwordless relay with separate ACCOUNT_SMTP_FROM passes.
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), [])
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_PORT: '587', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), [])

  // Scenario 3: authenticated PAID_SMTP_* + ACCOUNT_SMTP_FROM without ACCOUNT_SMTP credentials blocks startup.
  assert.deepEqual(runtimeIssues({ ...env, ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), ['ACCOUNT_SMTP_PASSWORD', 'ACCOUNT_SMTP_USER'])

  // Independent ACCOUNT_SMTP_HOST passwordless relay passes even when PAID_SMTP_* uses auth.
  assert.deepEqual(runtimeIssues({
    ...env, ACCOUNT_SMTP_HOST: 'smtp-relay.gmail.com', ACCOUNT_SMTP_PORT: '587',
    ACCOUNT_SMTP_SECURE: 'false', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  }), [])

  // Scenario 4 & invalid ACCOUNT_SMTP_* fields block startup.
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), ['ACCOUNT_SMTP_PASSWORD'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_PASSWORD: 'secret', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), ['ACCOUNT_SMTP_USER'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_HOST: 'smtp-relay.gmail.com' }), ['ACCOUNT_SMTP_FROM'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_PORT: '0', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), ['ACCOUNT_SMTP_PORT'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_PORT: '65536', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), ['ACCOUNT_SMTP_PORT'])
  assert.deepEqual(runtimeIssues({ ...relayEnv, ACCOUNT_SMTP_PORT: 'abc', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com' }), ['ACCOUNT_SMTP_PORT'])

  // Scenario 5: independent authenticated ACCOUNT_SMTP_* passes.
  assert.deepEqual(runtimeIssues({
    ...env, ACCOUNT_SMTP_USER: 'noreply@365d4u.com', ACCOUNT_SMTP_PASSWORD: 'otp-password', ACCOUNT_SMTP_FROM: 'noreply@365d4u.com',
  }), [])
})

test('readiness returns only status on failed audit or missing config',async t=>{
  const prev=process.env
  process.env={...env}
  t.after(()=>{process.env=prev})
  const res:any={setHeader(k,v){this[k]=v},status(code){this.code=code;return this},json(v){this.body=v}}
  process.env.CUSTOMER_AUTH_OTP_SECRET=''
  await GET({} as any,res)
  assert.equal(res.code,503)
  assert.deepEqual(res.body,{ready:false})
  assert.equal(res['Cache-Control'],'private, no-store')
  process.env.CUSTOMER_AUTH_OTP_SECRET=env.CUSTOMER_AUTH_OTP_SECRET
  let healthy=false
  t.mock.method(Pool.prototype,'query',async (sql: string) => healthyWithoutMigrations(healthy)(sql))
  await GET({} as any,res)
  assert.equal(res.code,503)
  healthy=true
  await GET({} as any,res)
  assert.equal(res.code,200)
  assert.deepEqual(res.body,{ready:true})
})

test('both production flags force the permission matrix and payment writes reject non-finance staff independently',async t=>{
  const prev=process.env
  process.env={...env,STAFF_ACCESS_ENABLED:'false'}
  t.after(()=>{process.env=prev})
  assert.equal(staffAccessEnabled({BUSINESS_ENVIRONMENT:'production',NODE_ENV:'development'}),true)
  assert.equal(staffAccessEnabled({NODE_ENV:'production',BUSINESS_ENVIRONMENT:'test'}),true)
  assert.equal(staffAccessEnabled({NODE_ENV:'test'}),false)
  await assert.rejects(requireStaffAccess({}, {}, assert.fail))
  const grant={enabled:true,super_admin:false,pages:['store-settings'],create_invoices:false,manage_payment_limit:true}
  const res:any={status(n){this.code=n;return this},json(v){return v}}
  for (const section of ['payment-connections','payment-policy','payments']) {
    const path='/admin/store-management/'+section
    assert.equal(allowsStaffRequest(grant,'POST',path),false)
    assert.equal(allowsStaffRequest({...grant,custom_order_role:'finance'},'POST',path),true)
    assert.equal(allowsStaffRequest({...grant,custom_order_role:'admin'},'POST',path),true)
    for (const staff_grant of [grant,{...grant,enabled:false,super_admin:true}]) {
      await POST({params:{section},auth_context:{actor_id:'low',actor_type:'user'},staff_grant,
        body:{super_admin:true}} as any,res)
      assert.equal(res.code,403)
    }
  }
})
