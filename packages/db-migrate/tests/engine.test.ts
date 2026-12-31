import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Pool } from 'pg'
import { assertMigrationsCurrent, getMigrationStatus, runMigrations } from '../src/index.ts'

const version = '20261010010101'
const checksum = createHash('sha256').update('SELECT 1\n').digest('hex')

function setup(t: TestContext, failOn = '') {
  const dir = mkdtempSync(join(tmpdir(), 'd4u-unit-'))
  t.after(() => rmSync(dir, { recursive: true }))
  writeFileSync(join(dir, version + '_test.sql'), 'SELECT 1\r\n')
  const calls: string[] = []
  const rows: {version: string, checksum_sha256: string}[] = []
  const client = {
    async query(sql: string, values?: unknown[]) {
      calls.push(sql.split(/\s+/)[0])
      if (sql.includes('pg_advisory_')) assert.deepEqual(values, ['d4u:schema-migrations'])
      if (sql.startsWith('INSERT') && !rows.length) assert.deepEqual(values?.slice(0, 2), [version, checksum])
      if (failOn && sql.includes(failOn)) throw new Error(failOn)
      return { rows }
    },
    release(discard: boolean) { calls.push(discard ? 'discard' : 'release') },
  }
  const pool = { connect: async () => client, query: client.query } as unknown as Pool
  return { dir, pool, calls, rows }
}

test('default key, normalized SHA-256 and ordered transaction on one session', async t => {
  const { dir, pool, calls } = setup(t)
  await runMigrations(pool, { dir })
  assert.deepEqual(calls, ['SELECT', 'CREATE', 'SELECT', 'BEGIN', 'SELECT', 'INSERT', 'COMMIT', 'SELECT', 'release'])
})

test('rollback precedes unlock, and unlock failure discards the session', async t => {
  const badSql = setup(t, 'SELECT 1')
  await assert.rejects(runMigrations(badSql.pool, badSql), /failed/)
  assert.deepEqual(badSql.calls.slice(-3), ['ROLLBACK', 'SELECT', 'release'])
  const badUnlock = setup(t, 'pg_advisory_unlock')
  await assert.rejects(runMigrations(badUnlock.pool, badUnlock), /unlock/)
  assert.equal(badUnlock.calls.at(-1), 'discard')
})

test('startup uses only SELECT and fails on pending or changed versions', async t => {
  const { dir, pool, calls, rows } = setup(t)
  await assert.rejects(assertMigrationsCurrent(pool, { dir }), /pending/)
  rows.push({ version, checksum_sha256: 'different' })
  await assert.rejects(assertMigrationsCurrent(pool, { dir }), /checksum/)
  rows[0].checksum_sha256 = checksum
  await assertMigrationsCurrent(pool, { dir })
  assert.deepEqual(calls, ['SELECT', 'SELECT', 'SELECT'])
})

test('late nontransactional SQL needs opt-in and only records success', async t => {
  const { dir, pool, calls, rows } = setup(t)
  rows.push({ version: '20261010010102', checksum_sha256: 'other' })
  writeFileSync(join(dir, version + '_test.sql'), '-- d4u:transaction=false\nSELECT 1')
  await assert.rejects(runMigrations(pool, { dir }), /Out-of-order/)
  assert.ok(!calls.includes('INSERT'))
  await runMigrations(pool, { dir, allowOutOfOrder: true })
  assert.deepEqual(calls.slice(-4), ['--', 'INSERT', 'SELECT', 'release'])
})

test('only the inert baseline may precede the migration table, and only by opt-in', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'd4u-baseline-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const options = { dir, allowMissingBaseline: true }
  const marker = join(dir, '00000000000000_baseline_marker.sql')
  const sql = '-- marker\n'
  const missing = { async query(query: string) {
    assert.match(query, /^SELECT version, checksum_sha256 FROM public\.d4u_schema_migrations/)
    throw Object.assign(new Error('missing table'), { code: '42P01' })
  } }
  await assert.rejects(assertMigrationsCurrent(missing, options), /Missing/)
  writeFileSync(marker, sql)
  await assert.rejects(assertMigrationsCurrent(missing, { dir }), /Missing/)
  await assertMigrationsCurrent(missing, options)
  await assert.rejects(assertMigrationsCurrent({ async query() { throw Error('denied') } }, options), /denied/)
  writeFileSync(marker, 'SELECT 1')
  await assert.rejects(assertMigrationsCurrent(missing, options), /00000000000000/)
  writeFileSync(marker, sql)
  const rows: {version: string, checksum_sha256: string}[] = []
  const present = { async query() { return { rows } } }
  await assert.rejects(assertMigrationsCurrent(present, options), /pending: 00000000000000/)
  rows.push({version: '00000000000000', checksum_sha256: 'changed'})
  await assert.rejects(assertMigrationsCurrent(present, options), /checksum mismatch: 00000000000000/)
  rows[0].checksum_sha256 = createHash('sha256').update(sql).digest('hex')
  await assertMigrationsCurrent(present, options)
  writeFileSync(join(dir, version + '_business.sql'), 'SELECT 1\n')
  for (const db of [missing, present]) {
    await assert.rejects(assertMigrationsCurrent(db, options), new RegExp('pending: .*' + version))
  }
  rows.push({version, checksum_sha256: checksum})
  await assertMigrationsCurrent(present, options)
  writeFileSync(join(dir, 'invalid.sql'), 'SELECT 1')
  await assert.rejects(assertMigrationsCurrent(missing, options), /Invalid migration filename: invalid.sql/)
  await assert.rejects(getMigrationStatus(missing as unknown as Pool, options), /Invalid migration filename: invalid.sql/)
  await assert.rejects(runMigrations(missing as unknown as Pool, options), /Invalid migration filename: invalid.sql/)
  await assert.rejects(runMigrations(missing as unknown as Pool, { ...options, dryRun: true }), /Invalid migration filename: invalid.sql/)
})
