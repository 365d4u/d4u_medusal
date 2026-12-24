import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GET } from '../src/api/store/legacy/route'
import snapshot from '../scripts/woo-global-policies.json'
const { sync } = require('../scripts/sync-global-policies.cjs')

test('global_policies resolves only the active content payload on each request', async () => {
  let rows: unknown[] = []
  const req = {
    query: { action: 'global_policies' },
    scope: { resolve(name: string) {
      assert.equal(name, 'legacyContent')
      return { listContentRecords(filter: unknown) {
        assert.deepEqual(filter, { key: 'global_policies' })
        return rows
      } }
    } },
  }
  const read = () => GET(req as any, { json: (value: unknown) => JSON.parse(JSON.stringify(value)) } as any)
  assert.deepEqual(await read(), {})
  rows = [{ payload: snapshot }]
  assert.deepEqual(await read(), snapshot)
  assert.equal(snapshot.faqs.items.length, 14)
  assert.deepEqual(Object.entries(snapshot).slice(1).map(([key, value]) => [key, Buffer.byteLength(String(value))]), [
    ['process_details', 2950], ['process_details_for_flash_sale', 2647],
    ['process_details_for_full_custom', 1404], ['process_details_for_semi_deposit', 2647],
    ['refund_returns', 2286], ['shipping_policy', 3883],
  ])
})

test('offline by default, fails closed and applies just one active-key upsert', async () => {
  const apply = ['--apply', '--allow-production']
  const env = { BUSINESS_ENVIRONMENT: 'production', DATABASE_URL: 'mock' }
  for (const args of [[], ['--dry-run']]) {
    assert.equal((await sync(args, env)).result, 'offline dry-run')
  }
  for (const args of [['--apply'], [...apply, '--dry-run'], ['--allow-production']]) {
    await assert.rejects(sync(args, env), /Expected/)
  }
  await assert.rejects(sync(apply, { ...env, BUSINESS_ENVIRONMENT: 'test' }), /Requires production/)
  let calls = 0
  class FakeClient {
    async connect() {}
    async end() {}
    async query(sql: string, args: string[]) {
      assert.match(sql, /INSERT INTO d4u_content_record .*\s+VALUES \(\$1, 'global_policies', \$2::jsonb\)/)
      assert.match(sql, /ON CONFLICT \(key\) WHERE deleted_at IS NULL/)
      assert.match(sql, /WHERE d4u_content_record.payload IS DISTINCT FROM EXCLUDED.payload/)
      assert.deepEqual(JSON.parse(args[1]), snapshot)
      return { rowCount: calls++ === 0 ? 1 : 0 }
    }
  }
  assert.equal((await sync(apply, env, FakeClient)).result, 'written')
  assert.equal((await sync(apply, env, FakeClient)).result, 'unchanged')
  assert.equal(calls, 2)
})
