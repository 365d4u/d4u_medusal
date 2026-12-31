import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Client, type Pool, type PoolClient } from 'pg'

export interface D4uMigrationDescriptor {
  name: string
  timestamp: string
  module: string
  filePath: string
}

export interface D4uMigrationResult {
  applied: string[]
  skipped: string[]
  total: number
}

type Queryable = {
  query<T extends Record<string, any> = Record<string, any>>(sql: string, params?: any[]): Promise<{ rows: T[] }>
}

type MigrationInstance = {
  up(): Promise<void> | void
  getQueries(): unknown[]
}

type MigrationConstructor = new (...args: any[]) => MigrationInstance

const MIGRATION_FILE_RE = /^Migration(\d{14})\.(js|ts)$/
const ADVISORY_LOCK_ID = 36500142

export function discoverD4uMigrations(srcRoot = join(__dirname, '..')): D4uMigrationDescriptor[] {
  const preferExt = __filename.endsWith('.js') ? 'js' : 'ts'
  const byName = new Map<string, D4uMigrationDescriptor>()

  const scanDir = (dir: string, moduleName: string) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir)) {
      const match = MIGRATION_FILE_RE.exec(entry)
      if (!match) continue
      const [, timestamp, ext] = match
      const name = `Migration${timestamp}`
      const existing = byName.get(name)
      if (existing) {
        // Prefer compiled .js when running compiled code, or root migrations/ over re-export stubs.
        const currentBetter =
          (ext === preferExt && !existing.filePath.endsWith(`.${preferExt}`)) ||
          (moduleName === 'root' && existing.module !== 'root' && ext === preferExt)
        if (!currentBetter) continue
      }
      byName.set(name, {
        name,
        timestamp,
        module: moduleName,
        filePath: join(dir, entry),
      })
    }
  }

  scanDir(join(srcRoot, 'migrations'), 'root')

  const modulesDir = join(srcRoot, 'modules')
  if (existsSync(modulesDir)) {
    for (const mod of readdirSync(modulesDir).sort()) {
      scanDir(join(modulesDir, mod, 'migrations'), mod)
    }
  }

  return [...byName.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
}

async function extractMigrationQueries(descriptor: D4uMigrationDescriptor): Promise<string[]> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(descriptor.filePath) as Record<string, unknown>
  const MigrationClass = (mod[descriptor.name] ??
    Object.values(mod).find((value) => typeof value === 'function')) as MigrationConstructor | undefined
  if (typeof MigrationClass !== 'function') {
    throw new Error(`Migration class ${descriptor.name} not found in ${descriptor.filePath}`)
  }
  const instance = new MigrationClass(null, null)
  await instance.up()
  return instance.getQueries().map((q) => String(q)).filter((sql) => sql.trim().length > 0)
}

function normalizeMigrationName(name: string): string {
  return name.replace(/\.(js|ts)$/, '')
}

async function executeMigrationsOnClient(
  client: Queryable,
  descriptors: D4uMigrationDescriptor[],
  useAdvisoryLock: boolean,
): Promise<D4uMigrationResult> {
  let locked = false
  if (useAdvisoryLock) {
    try {
      await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_ID])
      locked = true
    } catch {
      // Non-PostgreSQL or single-connection embedded test databases (e.g. PGlite) do not need advisory locks.
    }
  }

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.mikro_orm_migrations (
        id serial PRIMARY KEY,
        name varchar(255),
        executed_at timestamptz DEFAULT current_timestamp
      )
    `)

    const { rows } = await client.query<{ name: string }>('SELECT name FROM public.mikro_orm_migrations')
    const executed = new Set(rows.map((r) => normalizeMigrationName(r.name)))

    const applied: string[] = []
    const skipped: string[] = []

    for (const descriptor of descriptors) {
      if (executed.has(descriptor.name)) {
        skipped.push(descriptor.name)
        continue
      }
      const queries = await extractMigrationQueries(descriptor)
      await client.query('BEGIN')
      try {
        for (const sql of queries) {
          await client.query(sql)
        }
        await client.query(
          'INSERT INTO public.mikro_orm_migrations (name, executed_at) VALUES ($1, current_timestamp)',
          [descriptor.name],
        )
        await client.query('COMMIT')
        applied.push(descriptor.name)
        executed.add(descriptor.name)
      } catch (error) {
        try { await client.query('ROLLBACK') } catch {}
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Failed executing ${descriptor.name} (${descriptor.module}): ${message}`)
      }
    }

    return { applied, skipped, total: descriptors.length }
  } finally {
    if (locked) {
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_ID]).catch(() => {})
    }
  }
}

export async function runD4uMigrations(
  target: string | Pool | PoolClient | Queryable,
  options: { srcRoot?: string; advisoryLock?: boolean } = {},
): Promise<D4uMigrationResult> {
  const descriptors = discoverD4uMigrations(options.srcRoot)
  const useLock = options.advisoryLock !== false

  if (typeof target === 'string') {
    const client = new Client({ connectionString: target })
    await client.connect()
    try {
      return await executeMigrationsOnClient(client, descriptors, useLock)
    } finally {
      await client.end()
    }
  }

  if (typeof (target as Pool).connect === 'function') {
    const client = await (target as Pool).connect()
    try {
      return await executeMigrationsOnClient(client, descriptors, useLock)
    } finally {
      client.release()
    }
  }

  return executeMigrationsOnClient(target as Queryable, descriptors, useLock)
}
