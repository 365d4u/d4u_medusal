import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { googleVerifier } from '../src/adapters/google-id-token'

test('Google RS256 verifies signature, issuer, audience, expiry, verified email and subject with local cached JWKS',async () => {
  const keys = generateKeyPairSync('rsa',{modulusLength:2048})
  const other = generateKeyPairSync('rsa',{modulusLength:2048})
  let now = 1_800_000_000_000, calls = 0
  let kid = 'one', cacheControl = 'public, max-age=3600'
  const verify = googleVerifier(async url => {
    calls++
    assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs')
    return Response.json({keys:[{...keys.publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'}]},
      {headers:{'cache-control':cacheControl}})
  }, () => now)
  const claims = {iss:'https://accounts.google.com',aud:'web',sub:'subject',email:'A@B.test',email_verified:true,exp:now/1000+7200}
  function token(change = {}, header = {}, signer = keys.privateKey) {
    const encode = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const data = encode({alg:'RS256',kid,...header})+'.'+encode({...claims,...change})
    return data+'.'+sign('RSA-SHA256',Buffer.from(data),signer).toString('base64url')
  }
  const invalid = {code:'INVALID_GOOGLE_TOKEN'}
  await assert.rejects(verify(token(),''),{code:'GOOGLE_AUTH_UNAVAILABLE'})
  assert.equal(calls,0)
  assert.deepEqual(await verify(token(),'ios,web'),{email:'a@b.test',subject:'subject',hosted_domain:null,email_authoritative:false})
  assert.equal((await verify(token({name:'  Signed Name  '}),'web')).name,'Signed Name')
  assert.equal((await verify(token({name:' ',given_name:'Ada',family_name:'Lee'}),'web')).name,'Ada Lee')
  for (const [email,hd,expected] of [['a@gmail.com',null,true],['a@googlemail.com',null,true],['a@corp.test','CORP.TEST',true],
    ['a@outlook.com',null,false],['a@corp.test','other.test',false]] as const) {
    const claims = await verify(token({email,hd}),'web')
    assert.equal(claims.hosted_domain,hd?.toLowerCase() ?? null)
    assert.equal(claims.email_authoritative,expected)
  }
  await Promise.all([verify(token(),'web'),verify(token({iss:'accounts.google.com'}),'web')])
  for(const c of [{aud:'other'},{azp:'other'},{exp:now/1000},{exp:'9999999999'},{iss:'google.test'},
    {email_verified:'true'},{email_verified:false},{sub:' '},{email:'a@b.test,z@a.test'},{aud:['web','ios']}])
    await assert.rejects(verify(token(c),'web'),invalid)
  for(const h of [{alg:'none'},{alg:'HS256'},{kid:''},{kid:'unknown'}]) await assert.rejects(verify(token({},h),'web'),invalid)
  await assert.rejects(verify(token({},{},other.privateKey),'web'),invalid)
  assert.equal(calls,1)
  now+=3601_000
  kid='two'
  cacheControl='no-store'
  await verify(token(),'web')
  assert.equal(calls,2)
  await verify(token(),'web')
  assert.equal(calls,3)
  const jwk = {...keys.publicKey.export({format:'jwk'}),kid}
  for (const bad of [JSON.stringify({keys:Array(25).fill(jwk)}),JSON.stringify({keys:[{...jwk,n:'A'.repeat(1367)}]}),
      JSON.stringify({keys:[{...jwk,e:'A'.repeat(12)}]}),' '.repeat(65537)]) {
    let attempts=0
    const bounded=googleVerifier(async()=>{attempts++; return new Response(bad) },()=>now)
    for(let i=0;i<2;i++) await assert.rejects(bounded(token(),'web'),{code:'GOOGLE_AUTH_UNAVAILABLE'})
    assert.equal(attempts,1)
    now+=15001
    await assert.rejects(bounded(token(),'web'),{code:'GOOGLE_AUTH_UNAVAILABLE'})
    assert.equal(attempts,2)
  }
  await assert.rejects(googleVerifier(async()=>new Response(null,{status:502}))(token(),'web'),{code:'GOOGLE_AUTH_UNAVAILABLE'})
})
