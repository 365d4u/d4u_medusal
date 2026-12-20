import type { Connection } from '../customization/store'
import { database } from '../payment-shared/security'
import type { IamConfig } from './config'

export const pool = () => database(process.env.DATABASE_URL!)

type AfterCommit = (task: () => Promise<void>) => void

export async function transaction<T>(work: (db: Connection, afterCommit: AfterCommit) => Promise<T>) {
  const db = await pool().connect()
  const tasks: (() => Promise<void>)[] = []
  let result: T
  try {
    await db.query('BEGIN')
    result = await work(db,task => tasks.push(task))
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
  // The public User module uses its own connection. Release FOR UPDATE locks first.
  for (const task of tasks) await task()
  return result
}

export function safeAvatarUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s\x00-\x1f\x7f]/.test(value) ||
    !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)) return null
  const url = URL.parse(value)
  return url?.protocol === 'https:' && !url.username && !url.password ? value : null
}

export const eraseTokens = `revoked_at=now(),updated_at=now(),access_token_enc=NULL,refresh_token_enc=NULL`

// Serialize sign-in against incoming tombstones, including notifications that
// arrive before any local session exists.
export async function lockSession(db: Connection, issuer: string, sid: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([issuer,sid])])
}

export async function revoke(issuer: string, sid: string, source: 'logout'|'push') {
  await transaction(async db => {
    await lockSession(db,issuer,sid)
    await db.query(`INSERT INTO d4u_staff_iam_revoked_session(issuer,iam_session_id,source)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [issuer,sid,source])
    await db.query(`UPDATE d4u_staff_iam_session SET ${eraseTokens},revoked_reason=$3
      WHERE issuer=$1 AND iam_session_id=$2 AND revoked_at IS NULL`, [issuer,sid,source])
  })
}

export const scopeValues = (config: IamConfig) => ['feishu', config.appId]
export const scoped = 'upstream_provider=$1 AND upstream_app_id=$2'

export async function lockDirectory(db: Connection, config: IamConfig) {
  await db.query(`INSERT INTO d4u_staff_directory_state(upstream_provider,upstream_app_id)
    VALUES($1,$2) ON CONFLICT DO NOTHING`, scopeValues(config))
  await db.query(`SELECT 1 FROM d4u_staff_directory_state WHERE ${scoped} FOR UPDATE`, scopeValues(config))
}

export async function bumpRevision(db: Connection, config: IamConfig) {
  await db.query(`UPDATE d4u_staff_directory_state SET revision=gen_random_uuid() WHERE ${scoped}`,scopeValues(config))
}

export async function audit(db: Connection, config: IamConfig, actor: string | null, action: string,
  target: string | null, details: object = {}) {
  await db.query(`INSERT INTO d4u_staff_access_audit
    (upstream_provider,upstream_app_id,actor_id,action,target_id,details) VALUES ($1,$2,$3,$4,$5,$6)`,
    [...scopeValues(config),actor,action,target,JSON.stringify(details)])
}

export async function invalidatePeople(db: Connection, config: IamConfig, ids: string[], reason?: string) {
  if (!ids.length) return 0
  const { rows } = await db.query(`UPDATE d4u_staff_iam_binding SET permission_version=permission_version+1,
    updated_at=now() WHERE ${scoped} AND upstream_subject=ANY($3::text[]) RETURNING user_id`,
    [...scopeValues(config),ids])
  if (!reason || !rows.length) return 0
  // Record tombstones too. A second callback for this IAM session cannot restore access.
  // Take locks in logout order (tombstone before session) to avoid racing a push.
  const users = rows.map(r => r.user_id)
  await db.query(`INSERT INTO d4u_staff_iam_revoked_session(issuer,iam_session_id,source)
    SELECT DISTINCT issuer,iam_session_id,$2 FROM d4u_staff_iam_session
    WHERE user_id=ANY($1::text[]) AND revoked_at IS NULL ORDER BY issuer,iam_session_id
    ON CONFLICT DO NOTHING`,[users,reason])
  const sessions = await db.query(`UPDATE d4u_staff_iam_session SET ${eraseTokens},revoked_reason=$2
    WHERE user_id=ANY($1::text[]) AND revoked_at IS NULL RETURNING id`,[users,reason])
  return sessions.rows.length
}
