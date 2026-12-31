// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/// <reference lib="es2022.error" />
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Pool, PoolClient } from 'pg'

export interface MigrationOptions {
  dir: string
  lockKey?: string
  allowOutOfOrder?: boolean
  dryRun?: boolean
}

const createTable = `CREATE TABLE IF NOT EXISTS public.d4u_schema_migrations (
  version text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  execution_ms integer NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
)`

function scan(dir: string, strict = false) {
  const files = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.name).sort()
  const seen = new Set<string>()
  return files.flatMap(name => {
    const version = /^(\d{14})_[a-z0-9_]+\.sql$/.exec(name)?.[1]
    if (!version) {
      if (strict && /\.sql$/i.test(name)) throw new Error(`Invalid migration filename: ${name}`)
      return []
    }
    if (seen.has(version)) throw new Error(`Duplicate migration version: ${version}`)
    seen.add(version)
    const sql = readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n')
    const checksum = createHash('sha256').update(sql).digest('hex')
    const transactional = !sql.split('\n', 1)[0].includes('-- d4u:transaction=false')
    return [{ name, version, sql, checksum, transactional }]
  })
}

type Migration = ReturnType<typeof scan>[number]
type Row = { version: string, checksum_sha256: string }

interface Reader {
  query(sql: string): Promise<{ rows: Row[] }>
}

async function inspect(db: Reader, files: Migration[]) {
  let rows: Row[] = []
  let tableExists = true
  try {
    const result = await db.query(
      'SELECT version, checksum_sha256 FROM public.d4u_schema_migrations ORDER BY version'
    )
    rows = result.rows
  } catch (error) {
    if ((error as { code?: string }).code !== '42P01') throw error
    tableExists = false
  }
  const applied = new Map(rows.map(row => [row.version, row.checksum_sha256]))
  const pending: string[] = []
  const changed: string[] = []
  for (const { version, checksum } of files) {
    if (!applied.has(version)) pending.push(version)
    else if (applied.get(version) !== checksum) changed.push(version)
  }
  if (changed.length) {
    throw new Error(`Migration checksum mismatch: ${changed.join(', ')}; pending: ${pending.join(', ')}`)
  }
  const latest = rows.at(-1)?.version ?? ''
  return { tableExists, applied: [...applied.keys()], pending, outOfOrder: pending.filter(v => v < latest) }
}

export async function getMigrationStatus(pool: Pool, options: MigrationOptions) {
  return inspect(pool, scan(options.dir))
}

export async function assertMigrationsCurrent(pool: Reader, options: MigrationOptions & { allowMissingBaseline?: boolean }) {
  const files = scan(options.dir, true)
  const { tableExists, pending } = await inspect(pool, files)
  if (!tableExists && options.allowMissingBaseline && files.length === 1 &&
      files[0].name === '00000000000000_baseline_marker.sql' &&
      files[0].sql.split('\n').every(line => !line.trim() || line.trimStart().startsWith('--'))) return
  if (!tableExists || pending.length) {
    const reason = tableExists ? 'Schema outdated' : 'Missing public.d4u_schema_migrations'
    throw new Error(`${reason}; pending: ${pending.join(', ')}`)
  }
}

async function apply(client: PoolClient, file: Migration) {
  const start = performance.now()
  if (file.transactional) await client.query('BEGIN')
  try {
    await client.query(file.sql)
    await client.query(
      `INSERT INTO public.d4u_schema_migrations (version, checksum_sha256, execution_ms)
       VALUES ($1, $2, $3)`,
      [file.version, file.checksum, Math.round(performance.now() - start)]
    )
    if (file.transactional) await client.query('COMMIT')
  } catch (error) {
    if (file.transactional) await client.query('ROLLBACK')
    throw new Error(`Migration ${file.version} failed: ${(error as Error).message}`, { cause: error })
  }
}

export async function runMigrations(pool: Pool, options: MigrationOptions) {
  const files = scan(options.dir)
  const key = [options.lockKey ?? 'd4u:schema-migrations']
  const client = await pool.connect()
  let unlocked = false
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', key)
    try {
      if (!options.dryRun) await client.query(createTable)
      const { pending, outOfOrder } = await inspect(client, files)
      if (outOfOrder.length && !options.allowOutOfOrder) {
        throw new Error(`Out-of-order migrations: ${outOfOrder.join(', ')}`)
      }
      if (!options.dryRun) {
        const todo = new Set(pending)
        for (const file of files) {
          if (todo.has(file.version)) await apply(client, file)
        }
      }
      return pending
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', key)
      unlocked = true
    }
  } finally {
    // Never return a possibly locked session to the pool.
    client.release(!unlocked)
  }
}
