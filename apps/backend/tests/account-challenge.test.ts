import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { googleVerifier } from '../src/adapters/google-id-token'
import { accountService } from '../src/modules/customer-account/account'
import { accountFixture } from './account-fixture'
import { fixture } from './customization-fixture'

test('locally signed GIS tokens require a live, matching and single-use challenge across instances',async t=>{
  const {pg}=await fixture()
  t.after(()=>pg.close())
  const {deps,messages}=await accountFixture(pg,'local-only')
  const keys=generateKeyPairSync('rsa',{modulusLength:2048})
  const key={...keys.publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'}
  const verify=googleVerifier(async()=>Response.json({keys:[key]}))
  const token=(nonce:unknown,overrides:Record<string,unknown>={})=>{
    const encode=(data:object)=>Buffer.from(JSON.stringify(data)).toString('base64url')
    const input=encode({kid:key.kid,alg:key.alg})+'.'+encode({
      iss:'https://accounts.google.com',aud:'web-test',email:'local@gmail.com',email_verified:true,
      sub:'web-user',exp:Math.floor(Date.now()/1000)+600,nonce,...overrides,
    })
    return input+'.'+sign('RSA-SHA256',Buffer.from(input),keys.privateKey).toString('base64url')
  }
  const service=()=>accountService({...deps,google:jwt=>verify(jwt,'web-test,app-test')})
  const a=service(), b=service()
  const invalid={status:401,code:'INVALID_GOOGLE_CHALLENGE'}
  const c=await a.googleChallenge()
  assert.match(c.nonce,/^[A-Za-z0-9_-]{43}$/)
  assert.match(c.challenge_token,/^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(c.nonce,c.challenge_token)
  const input={id_token:token(c.nonce),challenge_token:c.challenge_token}
  const stored=JSON.stringify((await pg.query('SELECT * FROM d4u_customer_google_challenge')).rows)
  for (const raw of [c.nonce,c.challenge_token]) assert.ok(!stored.includes(raw))
  await assert.rejects(a.google({id_token:token(undefined)}),invalid)
  await assert.rejects(a.google({...input,id_token:token(undefined)}),invalid)
  await assert.rejects(a.google({...input,id_token:token('another')}),invalid)
  await assert.rejects(a.google({...input,id_token:token(123)}),{code:'INVALID_GOOGLE_TOKEN'})
  await assert.rejects(a.google({...input,id_token:token(c.nonce,{aud:'wrong'})}),{code:'INVALID_GOOGLE_TOKEN'})
  assert.equal((await b.google(input)).customer.email,'local@gmail.com')
  await assert.rejects(a.google(input),invalid)
  const race=await b.googleChallenge()
  const same={id_token:token(race.nonce),challenge_token:race.challenge_token}
  const results=await Promise.allSettled([a.google(same),b.google(same)])
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1)
  assert.equal(results.find(result=>result.status==='rejected')?.reason.code,invalid.code)
  const expired=await b.googleChallenge()
  await pg.query("UPDATE d4u_customer_google_challenge SET expires_at=now()-interval '1 second'")
  await assert.rejects(a.google({id_token:token(expired.nonce),challenge_token:expired.challenge_token}),invalid)
  await a.purgeExpiredAccountRecords({now:new Date(),batchSize:10})
  assert.equal((await pg.query('SELECT * FROM d4u_customer_google_challenge')).rows.length,0)

  const third=await a.googleChallenge()
  const email='outside@example.test'
  const continuation={id_token:token(third.nonce,{email,sub:'outside'}),challenge_token:third.challenge_token}
  await assert.rejects(b.google(continuation),{status:409,code:'GOOGLE_EMAIL_VERIFICATION_REQUIRED'})
  await a.requestOtp({email},'fixture')
  const code=messages.at(-1)!.code
  await assert.rejects(a.google({...continuation,id_token:token(third.nonce,{email,sub:'swapped'}),code}),invalid)
  const result=await a.google({...continuation,code})
  assert.deepEqual(result.customer.linked_providers,['google'])
  await assert.rejects(b.google({...continuation,code}),invalid)
  await assert.rejects(b.verifyOtp({email,code}),{code:'INVALID_OR_EXPIRED_CODE'})

  const previous={...process.env}
  try {
    process.env.GOOGLE_NATIVE_NONCELESS_CLIENT_IDS='app-test'
    delete process.env.GOOGLE_REQUIRE_CHALLENGE
    const app={id_token:token(undefined,{aud:'app-test'})}
    assert.equal((await a.google(app)).customer.email,'local@gmail.com')
    await assert.rejects(a.google({id_token:token(undefined,{aud:'web-test',azp:'app-test'})}),invalid)
    await assert.rejects(a.google({id_token:token(c.nonce,{aud:'app-test'})}),invalid)
    await assert.rejects(a.google({...app,challenge_token:c.challenge_token}),invalid)
    process.env.GOOGLE_REQUIRE_CHALLENGE='true'
    await assert.rejects(a.google(app),invalid)
  } finally {
    for (const k of ['GOOGLE_REQUIRE_CHALLENGE','GOOGLE_NATIVE_NONCELESS_CLIENT_IDS']) {
      if (previous[k]===undefined) delete process.env[k]
      else process.env[k]=previous[k]
    }
  }
})
