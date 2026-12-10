import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { Pool } from 'pg'

export async function storefrontPostgres(t: TestContext) {
  const url = new URL(process.env.STOREFRONT_TEST_PG_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(!['','5432','8432','9000','3001'].includes(url.port))
  const admin = new Pool({connectionString:url.href})
  const schema = 'storefront_'+randomUUID().replace(/-/g,'')
  await admin.query('CREATE SCHEMA '+schema)
  url.searchParams.set('options','-c search_path='+schema)
  const pool = new Pool({connectionString:url.href})
  t.after(async()=>{
    await pool.end()
    try { await admin.query('DROP SCHEMA '+schema+' CASCADE') } finally { await admin.end() }
  })
  assert.match((await pool.query('SHOW server_version')).rows[0].server_version,/^17\.11\b/)
  return {url:url.href,pool}
}
