import type { Pool } from 'pg'
import type { Connection } from '../modules/customization/store'
import { sharedPool } from './pool'

export interface PgSnapshotReader {
  query: Connection['query']
  snapshot<T>(run: (db: Connection) => Promise<T>): Promise<T>
}

/**
 * Pure pg.Pool transaction helper shared by Fastify routes and pure PG services
 * without importing Medusa containers or MikroORM.
 */
export async function runPgTransaction<T>(
  work: (tx: Connection) => Promise<T>,
  pool: Pool = sharedPool(),
  beginStatement = 'BEGIN',
): Promise<T> {
  const client = await pool.connect()
  let discard = false
  try {
    await client.query(beginStatement)
    const result = await work(client)
    const commit = (await client.query('COMMIT')) as { command?: string } | undefined
    if (commit?.command && commit.command !== 'COMMIT') {
      throw new Error('Database rolled back the transaction')
    }
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.release(discard)
  }
}

/**
 * Pure pg.Pool read-only snapshot reader matching customizationRuntime().reader
 * without requiring a Medusa container (`req.scope`).
 */
export function createPgSnapshotReader(pool: Pool = sharedPool()): PgSnapshotReader {
  return {
    query: pool.query.bind(pool),
    snapshot: run =>
      runPgTransaction(run, pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'),
  }
}
