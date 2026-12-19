import { test } from 'node:test'
import assert from 'node:assert/strict'
import WordPressAuth from '../src/modules/wordpress-auth/service'

test('archived WordPress provider rejects all logins without retrieving a historical hash',async () => {
  const provider = new WordPressAuth()
  let calls = 0
  const result = await provider.authenticate({body:{email:'legacy@example.test',password:'Legacy123'}},
    {retrieve:async () => { calls++; throw new Error('must not read hashes') }} as any)
  assert.equal(calls,0)
  assert.deepEqual(result,{success:false,error:'Invalid email or password'})
})
