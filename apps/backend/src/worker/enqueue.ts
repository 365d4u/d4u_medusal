import { Pool, type PoolClient } from 'pg'
import { PRIORITY_STANDARD } from './priorities'

interface Queryable {
  query(sql: string, params?: any[]): Promise<{rows: Record<string,any>[]}>
}

interface JobOptions {
  jobKey?: string
  jobKeyMode?: 'replace' | 'preserve_run_at' | 'unsafe_dedupe'
  priority?: number
  queueName?: string
  maxAttempts?: number
  runAt?: Date
}

// Never acquire a second connection here. PostgreSQL publishes the notification
// only on commit, including when called inside a caller-owned transaction.
export async function enqueueWebsiteJob(queryable: Queryable, taskIdentifier: string,
  payload: Record<string,unknown>, options: JobOptions = {}) {
  const {rows:[job]} = await queryable.query(`SELECT (graphile_worker.add_job(
    identifier => $1::text, payload => $2::json, job_key => $3::text,
    job_key_mode => $4::text, priority => $5::int, queue_name => $6::text,
    max_attempts => $7::int, run_at => coalesce($8::timestamptz,now()))).id AS id`,
    [taskIdentifier,JSON.stringify(payload),options.jobKey,options.jobKeyMode ?? 'replace',
      options.priority ?? PRIORITY_STANDARD,options.queueName,options.maxAttempts,options.runAt])
  if (!job?.id) throw new Error('Website job was not queued')
  return job.id as string
}

// A PoolClient here belongs to the caller's open transaction. A plain query
// wrapper might route commands to different connections, so fail closed.
export async function websiteTransaction<T>(db: Queryable, work: (tx: PoolClient)=>Promise<T>): Promise<T> {
  if ('release' in db && typeof db.release==='function') return work(db as PoolClient)
  if (!(db instanceof Pool)) throw new Error('Expected a pg Pool or transaction client')
  const tx = await db.connect()
  let discard = false
  try {
    await tx.query('BEGIN')
    const result = await work(tx)
    await tx.query('COMMIT')
    return result
  } catch (error) {
    try { await tx.query('ROLLBACK') } catch { discard = true }
    throw error
  } finally { tx.release(discard) }
}
