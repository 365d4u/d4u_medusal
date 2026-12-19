import { randomUUID } from 'node:crypto'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { Connection, Row } from '../customization/store'
import { CUSTOM_ORDER_ROLES } from '../../lib/staff-access'
import { database } from '../payment-shared/security'
import type { Identity } from './client'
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

function syncAvatar(afterCommit: AfterCommit, scope: MedusaContainer, id: string, image: unknown) {
  const avatar_url = safeAvatarUrl(image)
  if (!avatar_url) return
  afterCommit(async () => {
    try { await scope.resolve(Modules.USER).updateUsers({ id, avatar_url }) }
    catch { /* Optional profile sync. The next login retries with the latest IAM image. */ }
  })
}

function invalid(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

function conflict(message: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, message, 'STAFF_ACCESS_CONFLICT')
}

export function validateStaffAccessPreconditions(body: Row) {
  if ('create_new_user' in body && typeof body.create_new_user !== 'boolean') invalid('Invalid create_new_user')
  if (body.create_new_user === true && body.user_id != null) invalid('Cannot create a new account with a user ID')
  for (const key of ['expected_binding_user_id','expected_grant_updated_at']) {
    if (key in body && body[key] !== null && typeof body[key] !== 'string') invalid('Invalid ' + key)
  }
}

export async function prepareStaffGrant(db: Connection, id: string | null, body: Row, actor: string) {
  let previous: Row | null = null
  if (id) {
    if (id === actor && (body.enabled !== true || body.super_admin !== true))
      invalid('Use another super administrator to remove your own administrator access')
    const user = await db.query('SELECT u.id FROM "user" u WHERE u.id=$1 AND u.deleted_at IS NULL FOR UPDATE OF u', [id])
    if (!user.rows.length) invalid('Administrator account not found')
    // A join in the locking statement could see a pre-wait snapshot of the grant.
    // Read it in a fresh statement after the previous writer has committed.
    const { rows } = await db.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL', ['staff:'+id])
    previous = rows[0]?.payload ?? null
    if ('expected_grant_updated_at' in body && (previous?.updated_at ?? null) !== body.expected_grant_updated_at)
      conflict('Staff permissions changed. Reload the account before saving.')
  }
  const role = body.custom_order_role ?? previous?.custom_order_role ?? 'staff'
  if (!CUSTOM_ORDER_ROLES.includes(role)) invalid('Invalid custom order role')
  // The grant timestamp is also its version, even for two writes in one millisecond.
  const at = new Date(Math.max(Date.now(), (Date.parse(previous?.updated_at) || 0) + 1)).toISOString()
  const grant = { enabled: body.enabled === true, super_admin: body.super_admin === true, pages: [...new Set(body.pages)],
    custom_order_role: role, create_invoices: body.create_invoices === true, manage_payment_limit: body.manage_payment_limit === true,
    updated_by: actor, updated_at: at }
  return { previous, grant }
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

async function assign(db: Connection, scope: MedusaContainer, binding: Row, body: Row, actor: string,
  afterCommit: AfterCommit) {
  if (body.user_id != null && typeof body.user_id !== 'string') invalid('Invalid user ID')
  if ((body.create_new_user === true && binding.user_id != null) ||
      ('expected_binding_user_id' in body && (binding.user_id ?? null) !== body.expected_binding_user_id))
    conflict('IAM binding changed. Reload the identity before saving.')
  let id = body.user_id || binding.user_id
  if (binding.user_id === actor && id !== actor)
    invalid('Use another super administrator to remove your own administrator access')
  const { previous, grant } = await prepareStaffGrant(db,id,body,actor)
  if (id) {
    syncAvatar(afterCommit,scope,id,binding.avatar_url)
  } else {
    // Use the public User module under the binding lock. No password provider or email lookup.
    const user = await scope.resolve(Modules.USER).createUsers({
      email: 'iam-' + randomUUID() + '@staff.invalid', first_name: binding.display_name || 'IAM staff',
      avatar_url: safeAvatarUrl(binding.avatar_url) ?? undefined,
    })
    id = user.id
  }
  if (binding.user_id && binding.user_id !== id) {
    await db.query(`UPDATE d4u_staff_iam_session SET ${eraseTokens},revoked_reason='rebound'
      WHERE issuer=$1 AND subject=$2 AND revoked_at IS NULL`, [binding.issuer,binding.subject])
  }
  await db.query('UPDATE d4u_staff_iam_binding SET user_id=$2,updated_at=now() WHERE id=$1',[binding.id,id])
  const audit = { user_id: id, actor, previous, grant, iam_binding_id: binding.id, previous_user_id: binding.user_id, at:grant.updated_at }
  for (const [key,payload] of [['staff:'+id,grant],['staff-audit:'+randomUUID(),audit]]) {
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL
      DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`, ['access_'+randomUUID(),key,JSON.stringify(payload)])
  }
  return { user_id: id, grant }
}

export async function assignIam(scope: MedusaContainer, body: Row, actor: string) {
  validateStaffAccessPreconditions(body)
  const byId = typeof body.iam_binding_id === 'string' && !!body.iam_binding_id
  if (body.identity || (byId ? body.iam_issuer != null || body.iam_subject != null :
    body.iam_issuer !== process.env.IAM_ISSUER || typeof body.iam_subject !== 'string')) invalid('Choose one IAM identity')
  return transaction(async (db,afterCommit) => {
    const { rows: [binding] } = await db.query(`SELECT * FROM d4u_staff_iam_binding
      WHERE issuer=$1 AND ${byId ? 'id' : 'subject'}=$2 FOR UPDATE`,
      [process.env.IAM_ISSUER, byId ? body.iam_binding_id : body.iam_subject])
    if (!binding) invalid('Choose a verified IAM identity')
    return assign(db,scope,binding,body,actor,afterCommit)
  })
}

export async function remember(db: Connection, scope: MedusaContainer, config: IamConfig, data: Identity,
  afterCommit: AfterCommit) {
  const { user, subject, upstreamIdentity: upstream } = data
  const { rows: [binding] } = await db.query(`INSERT INTO d4u_staff_iam_binding
    (id,issuer,subject,display_name,email,avatar_url,upstream_provider,upstream_subject)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(issuer,subject) DO UPDATE SET
    display_name=excluded.display_name,email=excluded.email,avatar_url=excluded.avatar_url,
    upstream_provider=excluded.upstream_provider,upstream_subject=excluded.upstream_subject,
    updated_at=now(),last_login_at=now() RETURNING *`, [randomUUID(),config.issuer,subject,
    user.name,user.email,safeAvatarUrl(user.image),upstream?.provider ?? null,upstream?.subject ?? null])
  let id = binding.user_id
  if (!id && config.bootstrap.includes(subject))
    id = (await assign(db,scope,binding,{ enabled: true, super_admin: true, pages: [] },'iam-bootstrap',afterCommit)).user_id
  if (id) syncAvatar(afterCommit,scope,id,user.image)
  return id
}
