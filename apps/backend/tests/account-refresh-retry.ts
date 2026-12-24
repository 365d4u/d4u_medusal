import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { accountService } from '../src/modules/customer-account/account'
import { accountFixture } from './account-fixture'

// A fresh process reopens the first process's committed ledger after a lost reply.
async function retry() {
  const { directory,input,expected,users } = JSON.parse(readFileSync(0,'utf8'))
  const pg = new PGlite(directory)
  try {
    const { deps,users:customers } = await accountFixture(pg,'local-only',false)
    // Native profiles live in the fixture, outside the persisted session ledger.
    customers.splice(0,customers.length,...users)
    // Advance the age without a wall-clock sleep, retaining the persisted window length.
    await pg.query(`UPDATE d4u_customer_refresh_session SET rotated_at=now()-interval '9 seconds',
      rotation_grace_until=now()-interval '9 seconds'+(rotation_grace_until-rotated_at) WHERE rotated_at IS NOT NULL`)
    assert.deepEqual(await accountService(deps).refresh(input),expected)
  } finally { await pg.close() }
}

retry().catch(error => { console.error(error); process.exitCode = 1 })
