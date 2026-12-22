import type { Pool } from 'pg'
import type { Connection, Row } from '../customization/store'

export interface AccountWork extends Connection {
  prepared?<T extends Row>(name: string, text: string, values: unknown[]): Promise<{ rows: T[] }>
  lock(key: string): Promise<void>
  transaction<T>(run: (db: Connection) => Promise<T>): Promise<T>
}
export interface AccountDatabase {
  run<T>(run: (work: AccountWork) => Promise<T>): Promise<T>
}

// A session lock spans native module commits and our ledger transactions. In
// particular, a password reset commits revocation before changing credentials,
// while concurrent logins and rotations wait for the entire change to finish.
const databases = new WeakMap<Pool,AccountDatabase>()
export function accountDatabase(pool: Pool): AccountDatabase {
  const existing = databases.get(pool)
  if (existing) return existing
  const db: AccountDatabase = {
    async run(run) {
      const client = await pool.connect()
      const keys = new Set<string>()
      let discard = false
      const work: AccountWork = {
        query: client.query.bind(client),
        prepared: (name, text, values) => client.query({ name, text, values }),
        async lock(value) {
          const key = 'd4u-account:' + value
          if (keys.has(key)) return
          await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [key])
          keys.add(key)
        },
        async transaction(fn) {
          await client.query('BEGIN')
          try {
            const result = await fn(work)
            const commit = await client.query('COMMIT')
            if (commit.command !== 'COMMIT') throw new Error('Account transaction rolled back')
            return result
          } catch (error) {
            try { await client.query('ROLLBACK') } catch { discard = true }
            throw error
          }
        },
      }
      try { return await run(work) }
      finally {
        try {
          for (const key of keys) await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key])
        } catch { discard = true }
        client.release(discard)
      }
    },
  }
  databases.set(pool,db)
  return db
}
