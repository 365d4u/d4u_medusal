import { audit, lockDirectory, lockSession, pool, safeAvatarUrl, transaction } from './store'
import { effective, hasAdminAccess, readDirectory } from './access'
import type { Identity } from './client'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { sha256 } from '../payment-shared/security'
import type { IamConfig } from './config'

export const randomToken = () => randomBytes(32).toString('base64url')

export function seal(key: Buffer, aad: string, value: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  const ciphertext = Buffer.concat([cipher.update(value,'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')
}

export function open(key: Buffer, aad: string, value: string) {
  const bytes = Buffer.from(value, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12))
  cipher.setAAD(Buffer.from(aad))
  cipher.setAuthTag(bytes.subarray(12,28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
}

const human = "lower(trim(u.email)) NOT IN ('support@365d4u.com','reply@365d4u.com')"

export async function login(
  config: IamConfig,
  data: Identity,
  tokens: { access_token: string; refresh_token?: string; expires_in: number },
  cli?: boolean
): Promise<string | null>
export async function login(
  scope: unknown,
  config: IamConfig,
  data: Identity,
  tokens: { access_token: string; refresh_token?: string; expires_in: number },
  cli?: boolean
): Promise<string | null>
export async function login(
  first: unknown,
  second: unknown,
  third: unknown,
  fourth?: unknown,
  fifth?: unknown
): Promise<string | null> {
  const hasScope = typeof fourth === 'object' && fourth !== null
  const config = (hasScope ? second : first) as IamConfig
  const data = (hasScope ? third : second) as Identity
  const tokens = (hasScope ? fourth : third) as { access_token: string; refresh_token?: string; expires_in: number }
  const cli = Boolean(hasScope ? fifth : fourth)
  const { issuer, key, appId } = config
  const openId = data.upstreamIdentity?.subject
  const expiresAt = Math.min(Date.now()+config.cookieMaxAgeMs,
    data.localSessionExpiresAt ? Date.parse(data.localSessionExpiresAt) : Infinity,
    tokens.refresh_token ? Infinity : Date.parse(data.expiresAt))
  return transaction(async (db) => {
    const deny = async () => {
      await audit(db,config,null,'login.denied',openId ?? null)
      return null
    }
    if (!openId || data.upstreamIdentity?.provider !== 'feishu' || data.clientId !== config.clientId ||
        expiresAt <= Date.now() || Date.parse(data.expiresAt) <= Date.now()) return deny()
    await lockDirectory(db,config)
    await lockSession(db,issuer,data.sessionId)
    if ((await db.query(`SELECT 1 FROM d4u_staff_iam_revoked_session
      WHERE issuer=$1 AND iam_session_id=$2`,[issuer,data.sessionId])).rows.length) return deny()
    // Subject uniqueness spans app scopes. Serialize even the first insert (no row yet).
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [JSON.stringify(['staff-subject',issuer,data.subject])])
    const { rows } = await db.query(`SELECT * FROM d4u_staff_iam_binding WHERE issuer=$1 AND
      (subject=$2 OR (upstream_provider='feishu' AND upstream_app_id=$3 AND upstream_subject=$4))
      ORDER BY (subject=$2) DESC NULLS LAST FOR UPDATE`,[issuer,data.subject,appId,openId])
    const binding = rows[0]
    // A legacy row can acquire its scope only after both verified IDs agree.
    if (rows.length > 1 || (binding && (binding.upstream_provider !== 'feishu' ||
      binding.upstream_subject !== openId || (binding.subject != null && binding.subject !== data.subject) ||
      (binding.upstream_app_id != null && binding.upstream_app_id !== appId)))) return deny()
    const directory = await readDirectory(db,config,openId)
    const person = directory.people.get(openId)
    // CLI whoami is available to active staff before their first operational grant.
    if (!person || (!hasAdminAccess(effective(directory,person)) && !(cli && person.status === 'active'))) return deny()
    const first_name = data.user.name || person.name
    const avatar_url = safeAvatarUrl(data.user.image) ?? safeAvatarUrl(person.avatarUrl)
    let userId: string = binding?.user_id
    if (userId) {
      const {rows:[existing]} = await db.query(`SELECT ${human} AS personal FROM public."user" u
        WHERE id=$1 AND deleted_at IS NULL`,[userId])
      if (!existing) return deny()
      // A verified legacy link to a shared system account must never rename that account.
      // Replace only the binding, leaving every historical actor reference intact.
      if (!existing.personal) userId = ''
    }
    if (!userId) {
      // Deterministic ID and marker ensure safe recovery and idempotent concurrent login
      // without matching an email or creating duplicate staff user records.
      const staffKey = sha256(JSON.stringify([issuer,'feishu',appId,openId]))
      const id = 'user_iam_'+staffKey
      const { rows:[prior] } = await db.query(`SELECT u.metadata->>'staff_iam' AS marker,
        u.deleted_at IS NULL AND ${human} AS active FROM public."user" u WHERE id=$1`,[id])
      if (prior && (!prior.active || prior.marker !== staffKey)) return deny()
      if (!prior) {
        const { rows: inserted } = await db.query<{ id: string }>(
          `INSERT INTO public."user" (id, email, first_name, last_name, avatar_url, metadata, created_at, updated_at)
           VALUES ($1, $2, $3, NULL, $4, $5::jsonb, now(), now())
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [id, 'iam-'+randomUUID()+'@staff.invalid', first_name, avatar_url, JSON.stringify({ staff_iam: staffKey })]
        )
        if (!inserted.length) {
          const { rows:[raced] } = await db.query(`SELECT u.metadata->>'staff_iam' AS marker,
            u.deleted_at IS NULL AND ${human} AS active FROM public."user" u WHERE id=$1`,[id])
          if (!raced || !raced.active || raced.marker !== staffKey) return deny()
        }
      }
      userId = id
    }
    if (binding) {
      await db.query(`UPDATE d4u_staff_iam_binding SET user_id=$2,subject=coalesce(subject,$3),
        upstream_app_id=$4,display_name=$5,avatar_url=$6,email=NULL,last_login_at=now(),updated_at=now()
        WHERE id=$1`,[binding.id,userId,data.subject,appId,first_name,avatar_url])
    } else {
      await db.query(`INSERT INTO d4u_staff_iam_binding
        (id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name,avatar_url)
        VALUES($1,$2,$3,$4,'feishu',$5,$6,$7,$8)`,[randomUUID(),issuer,data.subject,userId,appId,openId,first_name,avatar_url])
    }
    await db.query(
      `UPDATE public."user"
       SET first_name = $2, avatar_url = $3, updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL`,
      [userId, first_name, avatar_url]
    )
    const id = randomUUID(), sid = randomToken()
    // Retain a sealed local proof for key rotation, never reusable IAM credentials.
    await db.query(`INSERT INTO d4u_staff_iam_session(id,session_token_hash,issuer,subject,iam_session_id,
      client_id,user_id,access_token_enc,scopes_json,expires_at,applications)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id,sha256(sid),issuer,data.subject,data.sessionId,
      data.clientId,userId,seal(key,'session:'+id,userId),JSON.stringify(data.scopes),new Date(expiresAt),
      JSON.stringify(data.applications ?? [])])
    await audit(db,config,userId,'login.allowed',openId)
    return sid
  })
}

export async function validateSession(config: IamConfig, sid: string, apps: boolean, originAllowed: boolean) {
  return loadSession(config, { tokenHash: sha256(sid) }, apps, originAllowed)
}

// A derived preview must not survive logout, key rotation or replacement of its
// exact local session, even if the same upstream IAM session signs in again.
export async function previewSessionActive(config: IamConfig, localId: string, sessionId: string,
  userId: string, openId: string) {
  const current = await loadSession(config, { localId }, false, true)
  return !!current && current !== 'forbidden' && current.context.actor_id === userId &&
    current.context.user_metadata.iam.session_id === sessionId && current.openId === openId
}

async function loadSession(config: IamConfig, lookup: { tokenHash: string } | { localId: string },
  apps: boolean, originAllowed: boolean) {
  const { rows:[s] } = await pool().query(`SELECT s.id,s.access_token_enc,s.user_id,s.issuer,s.subject,
    s.iam_session_id,s.applications,s.expires_at,b.upstream_subject,b.id AS binding_id,b.display_name,b.avatar_url
    FROM d4u_staff_iam_session s JOIN d4u_staff_iam_binding b
      ON b.issuer=s.issuer AND b.subject=s.subject AND b.user_id=s.user_id
    JOIN "user" u ON u.id=s.user_id AND u.deleted_at IS NULL AND ${human}
    WHERE ${'tokenHash' in lookup ? 's.session_token_hash' : 's.id'}=$1 AND s.issuer=$2 AND s.client_id=$3
      AND b.upstream_provider='feishu' AND b.upstream_app_id=$4
      AND s.revoked_at IS NULL AND s.expires_at>now() AND NOT EXISTS (
        SELECT 1 FROM d4u_staff_iam_revoked_session r WHERE r.issuer=s.issuer AND r.iam_session_id=s.iam_session_id)`,
    ['tokenHash' in lookup ? lookup.tokenHash : lookup.localId,config.issuer,config.clientId,config.appId])
  if (!s) return null
  if (!originAllowed) return 'forbidden' as const
  try {
    if (open(config.key,'session:'+s.id,s.access_token_enc) !== s.user_id) return null
  } catch { return null }
  return {
    context: { actor_id:s.user_id,actor_type:'user',auth_identity_id:'iam:'+s.binding_id,
      auth_provider:'staff-iam',app_metadata:{user_id:s.user_id},
      user_metadata:{ iam:{issuer:s.issuer,subject:s.subject,session_id:s.iam_session_id} } },
    profile: { subject:s.subject,display_name:s.display_name,email:null,avatar_url:s.avatar_url },
    localSessionId: s.id as string, openId: s.upstream_subject as string, expiresAt: new Date(s.expires_at).toISOString(),
    applications: apps ? s.applications : undefined,
  }
}
