import { randomUUID } from 'node:crypto'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { Connection, Row } from '../customization/store'
import { CUSTOM_ORDER_ROLES } from '../../lib/staff-access'
import { database } from '../payment-shared/security'
import type { Identity } from './client'
import type { IamConfig } from './config'

export const pool = () => database(process.env.DATABASE_URL!)

export async function transaction<T>(work: (db: Connection) => Promise<T>) {
  const db = await pool().connect()
  try {
    await db.query('BEGIN')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

function invalid(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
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

async function assign(db: Connection, scope: MedusaContainer, binding: Row, body: Row, actor: string) {
  if (body.user_id != null && typeof body.user_id !== 'string') invalid('Invalid user ID')
  let id = body.user_id || binding.user_id
  if ((binding.user_id === actor && id !== actor) ||
      (id === actor && (body.enabled !== true || body.super_admin !== true)))
    invalid('Use another super administrator to remove your own administrator access')
  let previous: Row | null = null
  if (id) {
    const { rows } = await db.query(`SELECT r.payload FROM "user" u LEFT JOIN d4u_content_record r
      ON r.key='staff:'||u.id AND r.deleted_at IS NULL WHERE u.id=$1 AND u.deleted_at IS NULL FOR UPDATE OF u`, [id])
    if (!rows.length) invalid('Administrator account not found')
    previous = rows[0].payload
  }
  const role = body.custom_order_role ?? previous?.custom_order_role ?? 'staff'
  if (!CUSTOM_ORDER_ROLES.includes(role)) invalid('Invalid custom order role')
  if (!id) {
    // Use the public User module under the binding lock. No password provider or email lookup.
    const user = await scope.resolve(Modules.USER).createUsers({
      email: 'iam-' + randomUUID() + '@staff.invalid', first_name: binding.display_name || 'IAM staff',
    })
    id = user.id
  }
  if (binding.user_id && binding.user_id !== id) {
    await db.query(`UPDATE d4u_staff_iam_session SET ${eraseTokens},revoked_reason='rebound'
      WHERE issuer=$1 AND subject=$2 AND revoked_at IS NULL`, [binding.issuer,binding.subject])
  }
  await db.query('UPDATE d4u_staff_iam_binding SET user_id=$2,updated_at=now() WHERE id=$1',[binding.id,id])
  const at = new Date().toISOString()
  const grant = { enabled: body.enabled === true, super_admin: body.super_admin === true, pages: [...new Set(body.pages)],
    custom_order_role: role, create_invoices: body.create_invoices === true, manage_payment_limit: body.manage_payment_limit === true,
    updated_by: actor, updated_at: at }
  const audit = { user_id: id, actor, previous, grant, iam_binding_id: binding.id, previous_user_id: binding.user_id, at }
  for (const [key,payload] of [['staff:'+id,grant],['staff-audit:'+randomUUID(),audit]]) {
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL
      DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`, ['access_'+randomUUID(),key,JSON.stringify(payload)])
  }
  return { user_id: id, grant }
}

export async function assignIam(scope: MedusaContainer, body: Row, actor: string) {
  const byId = typeof body.iam_binding_id === 'string' && !!body.iam_binding_id
  if (body.identity || (byId ? body.iam_issuer != null || body.iam_subject != null :
    body.iam_issuer !== process.env.IAM_ISSUER || typeof body.iam_subject !== 'string')) invalid('Choose one IAM identity')
  return transaction(async db => {
    const { rows: [binding] } = await db.query(`SELECT * FROM d4u_staff_iam_binding
      WHERE issuer=$1 AND ${byId ? 'id' : 'subject'}=$2 FOR UPDATE`,
      [process.env.IAM_ISSUER, byId ? body.iam_binding_id : body.iam_subject])
    if (!binding) invalid('Choose a verified IAM identity')
    return assign(db,scope,binding,body,actor)
  })
}

export async function remember(db: Connection, scope: MedusaContainer, config: IamConfig, data: Identity) {
  const { user, subject, upstreamIdentity: upstream } = data
  const { rows: [binding] } = await db.query(`INSERT INTO d4u_staff_iam_binding
    (id,issuer,subject,display_name,email,avatar_url,upstream_provider,upstream_subject)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(issuer,subject) DO UPDATE SET
    display_name=excluded.display_name,email=excluded.email,avatar_url=excluded.avatar_url,
    upstream_provider=excluded.upstream_provider,upstream_subject=excluded.upstream_subject,
    updated_at=now(),last_login_at=now() RETURNING *`, [randomUUID(),config.issuer,subject,
    user.name,user.email,user.image,upstream?.provider ?? null,upstream?.subject ?? null])
  if (!binding.user_id && config.bootstrap.includes(subject)) {
    return (await assign(db,scope,binding,{ enabled: true, super_admin: true, pages: [] },'iam-bootstrap')).user_id
  }
  return binding.user_id
}
