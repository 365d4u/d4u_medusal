import assert from 'node:assert/strict'
import { test } from 'node:test'

test('the API server disables the Medusa dashboard and excludes the retained Admin extensions', t => {
  const previous = process.env
  t.after(() => { process.env = previous })
  process.env = {
    BUSINESS_ENVIRONMENT: 'test',
    R2_ENDPOINT: 'https://00000000000000000000000000000000.r2.cloudflarestorage.com',
    R2_BUCKET: 'synthetic-public',
    R2_ACCESS_KEY_ID: 'fixture-id',
    R2_SECRET_ACCESS_KEY: 'fixture-secret',
  }
  assert.equal(require('../medusa-config').admin.disable, true)
  assert.ok(require('../tsconfig.json').exclude.includes('src/admin'))
})
