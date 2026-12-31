import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Pool } from 'pg'
import { assertMigrationsCurrent, getMigrationStatus, runMigrations } from '../src/index.ts'

const v1 = '20260101000001'
const v2 = '20260101000002'
const v3 = '20260101000003'
const table = 'public.d4u_schema_migrations'

async function fixture(t: TestContext) {
  const host = process.env.PGHOST || '127.0.0.1'
  assert.ok(host.startsWith('/') || ['127.0.0.1', 'localhost', '::1'].includes(host), 'Local PG only')
  const admin = new Pool({ host, database: 'postgres' })
  const database = 'migration_test_' + randomUUID().replaceAll('-', '')
  const dir = mkdtempSync(join(tmpdir(), 'd4u-'))
  const pool = new Pool({ host, database })
  t.after(async () => {
    rmSync(dir, { recursive: true })
    await pool.end()
    try { await admin.query(`DROP DATABASE IF EXISTS "${database}"`) }
    finally { await admin.end() }
  })
  assert.match((await admin.query('SHOW server_version')).rows[0].server_version, /^17\./)
  await admin.query(`CREATE DATABASE "${database}"`)
  const write = (version: string, sql: string) => writeFileSync(join(dir, version + '_test.sql'), sql)
  return { pool, options: { dir }, write }
}

test('strict filenames across all entry points, lexical order, one row per version and idempotent replay', async t => {
  const { pool, options, write } = await fixture(t)
  write(v2, 'INSERT INTO events VALUES (1)')
  write(v1, 'CREATE TABLE events (n int)')
  writeFileSync(join(options.dir, 'README.md'), 'non-sql files are ignored')
  const invalidFiles = [
    join(options.dir, '123_test.sql'),
    join(options.dir, v3 + '_Upper.sql'),
    join(options.dir, '20260101000004_bad.SQL'),
  ]
  for (const invalid of invalidFiles) {
    writeFileSync(invalid, 'INVALID')
    await assert.rejects(getMigrationStatus(pool, options), /Invalid migration filename:/)
    await assert.rejects(runMigrations(pool, { ...options, dryRun: true }), /Invalid migration filename:/)
    await assert.rejects(runMigrations(pool, options), /Invalid migration filename:/)
    await assert.rejects(assertMigrationsCurrent(pool, options), /Invalid migration filename:/)
    rmSync(invalid)
  }
  assert.deepEqual(await runMigrations(pool, options), [v1, v2])
  assert.deepEqual(await runMigrations(pool, options), [])
  assert.deepEqual((await pool.query('SELECT * FROM events')).rows, [{ n: 1 }])
  assert.equal((await pool.query(`SELECT * FROM ${table} WHERE execution_ms >= 0`)).rowCount, 2)
  writeFileSync(join(options.dir, v1 + '_other.sql'), '-- duplicate')
  await assert.rejects(getMigrationStatus(pool, options), /Duplicate/)
  await assert.rejects(runMigrations(pool, { ...options, dryRun: true }), /Duplicate/)
  await assert.rejects(runMigrations(pool, options), /Duplicate/)
  await assert.rejects(assertMigrationsCurrent(pool, options), /Duplicate/)
})

test('both runners wait on the same advisory key and recheck after acquiring it', async t => {
  const { pool, options, write } = await fixture(t)
  write(v1, 'CREATE TABLE once_only (id int)')
  const blocker = await pool.connect()
  const lockKey = 'test:' + randomUUID()
  await blocker.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey])
  const runs = Promise.all([1, 2].map(() => runMigrations(pool, { ...options, lockKey })))
  let waiting = 0
  try {
    for (let i = 0; i < 100; i++) {
      const waits = await pool.query(`SELECT * FROM pg_locks WHERE locktype = 'advisory'
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) AND NOT granted`)
      waiting = waits.rows.length
      if (waiting === 2) break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  } finally {
    await blocker.query('SELECT pg_advisory_unlock_all()')
    blocker.release()
  }
  assert.deepEqual((await runs).flat(), [v1])
  assert.equal(waiting, 2)
  assert.equal((await pool.query("SELECT * FROM pg_locks WHERE locktype='advisory' AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname=current_database())")).rowCount, 0)
})

test('CRLF is normalized, tampering blocks every entry point before new SQL', async t => {
  const { pool, options, write } = await fixture(t)
  write(v1, '-- baseline\r\n')
  await runMigrations(pool, options)
  write(v1, '-- baseline\n')
  await assertMigrationsCurrent(pool, options)
  write(v1, '-- edited')
  write(v2, 'SELECT 1')
  for (const check of [assertMigrationsCurrent, getMigrationStatus, runMigrations]) {
    await assert.rejects(check(pool, options), new RegExp('checksum.*' + v1 + '.*' + v2))
  }
  assert.equal((await pool.query(`SELECT * FROM ${table}`)).rowCount, 1)
})

test('a failed version insert rolls back its DDL but preserves previous commits and unlocks', async t => {
  const { pool, options, write } = await fixture(t)
  write(v1, `ALTER TABLE ${table} ADD CHECK (version <> '${v2}')`)
  write(v2, 'CREATE TABLE rolled_back (n int)')
  await assert.rejects(runMigrations(pool, options), new RegExp(v2))
  assert.deepEqual((await getMigrationStatus(pool, options)).applied, [v1])
  assert.equal((await pool.query("SELECT to_regclass('rolled_back')")).rows[0].to_regclass, null)
  assert.equal((await pool.query("SELECT * FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()")).rowCount, 0)
})

test('late versions require explicit opt-in before any pending file runs', async t => {
  const { pool, options, write } = await fixture(t)
  write(v2, 'SELECT 2')
  await runMigrations(pool, options)
  write(v1, 'SELECT 1')
  write(v3, 'SELECT 3')
  await assert.rejects(runMigrations(pool, options), new RegExp('Out-of-order.*' + v1))
  assert.deepEqual((await getMigrationStatus(pool, options)).pending, [v1, v3])
  assert.deepEqual(await runMigrations(pool, { ...options, allowOutOfOrder: true }), [v1, v3])
})

test('only a first-line directive allows CREATE INDEX CONCURRENTLY', async t => {
  const { pool, options, write } = await fixture(t)
  write(v1, 'CREATE TABLE events (n int)')
  const sql = '-- d4u:transaction=false\nCREATE INDEX CONCURRENTLY idx ON events (n)'
  write(v2, '\n' + sql)
  await assert.rejects(runMigrations(pool, options), /CONCURRENTLY/)
  write(v2, sql)
  assert.deepEqual(await runMigrations(pool, options), [v2])
  await assertMigrationsCurrent(pool, options)
})

test('status, dry run and startup preflight work under read-only permissions', async t => {
  const { pool, options, write } = await fixture(t)
  write(v1, '-- marker')
  await pool.query('SET default_transaction_read_only = on')
  await assert.rejects(assertMigrationsCurrent(pool, options), new RegExp('Missing.*' + v1))
  assert.deepEqual(await runMigrations(pool, { ...options, dryRun: true }), [v1])
  assert.equal((await getMigrationStatus(pool, options)).tableExists, false)
  await pool.query('SET default_transaction_read_only = off')
  await runMigrations(pool, options)
  await pool.query('SET default_transaction_read_only = on')
  await assertMigrationsCurrent(pool, options)
  write(v2, '-- next')
  await assert.rejects(assertMigrationsCurrent(pool, options), new RegExp('pending.*' + v2))
})

test('allowMissingBaseline exempts only an inert baseline marker before real SQL migrations exist', async t => {
  const { pool, options, write } = await fixture(t)
  const baseline = join(options.dir, '00000000000000_baseline_marker.sql')
  writeFileSync(baseline, '-- baseline marker only\n')
  await assert.rejects(assertMigrationsCurrent(pool, options), /Missing public\.d4u_schema_migrations/)
  await assertMigrationsCurrent(pool, { ...options, allowMissingBaseline: true })
  write(v1, 'CREATE TABLE real_change (id int)')
  await assert.rejects(assertMigrationsCurrent(pool, { ...options, allowMissingBaseline: true }), new RegExp('Missing.*' + v1))
  assert.deepEqual(await runMigrations(pool, options), ['00000000000000', v1])
  await assertMigrationsCurrent(pool, { ...options, allowMissingBaseline: true })
})
