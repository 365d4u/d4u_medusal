import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { Connection, Row } from '../customization/store'
import { feishuIdentity, type FeishuUser } from '../../lib/feishu-access'
import { currentFeishuPermissions } from '../../lib/staff-access'
import { sha256 } from '../payment-shared/security'
import { iamClient, type Identity } from './client'
import type { IamConfig } from './config'
import { LEGACY_SSO_ORIGIN } from './legacy-sso'
import { eraseTokens, lockSession, pool, remember, safeAvatarUrl, transaction } from './store'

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

export async function login(scope: MedusaContainer, config: IamConfig, data: Identity,
  tokens: { access_token: string, refresh_token?: string, expires_in: number }) {
  const { issuer, key } = config
  return transaction(async (db,afterCommit) => {
    await lockSession(db, issuer, data.sessionId)
    if ((await db.query(`SELECT 1 FROM d4u_staff_iam_revoked_session
      WHERE issuer=$1 AND iam_session_id=$2`, [issuer,data.sessionId])).rows.length) return null
    const userId = await remember(db,scope,config,data,afterCommit)
    if (!userId) return 'pending'
    const id = randomUUID(), sid = randomToken()
    await db.query(`INSERT INTO d4u_staff_iam_session(id,session_token_hash,issuer,subject,iam_session_id,
      client_id,user_id,access_token_enc,refresh_token_enc,scopes_json,expires_at,access_token_lifetime_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id,sha256(sid),issuer,data.subject,data.sessionId,
      data.clientId,userId,seal(key,'access:'+id,tokens.access_token),
      tokens.refresh_token ? seal(key,'refresh:'+id,tokens.refresh_token) : null,
      JSON.stringify(data.scopes),data.expiresAt,Math.floor(tokens.expires_in*1000)])
    return sid
  })
}

export async function loginLegacySso(config: IamConfig, staff: FeishuUser, expiresAt: number) {
  const { admin_id: userId } = await currentFeishuPermissions(staff)
  if (!userId || expiresAt <= Date.now()) return null
  const id = randomUUID(), sid = randomToken()
  await pool().query(`INSERT INTO d4u_staff_iam_session
    (id,session_token_hash,issuer,subject,iam_session_id,client_id,user_id,access_token_enc,scopes_json,expires_at)
    VALUES ($1,$2,$3,$4,$1,$5,$6,$7,'[]',$8)`, [id,sha256(sid),LEGACY_SSO_ORIGIN,feishuIdentity(staff),
    config.appOrigin,userId,seal(config.key,'access:'+id,JSON.stringify(staff)),new Date(expiresAt)])
  return sid
}

const notRevoked = `s.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM d4u_staff_iam_revoked_session r
    WHERE r.issuer=s.issuer AND r.iam_session_id=s.iam_session_id)`
const active = `SELECT s.* FROM d4u_staff_iam_session s WHERE session_token_hash=$1 AND ${notRevoked}`

function refreshLeadMs(lifetimeMs: number | null) {
  if (lifetimeMs == null) return 30_000
  return Math.min(300_000, Math.max(Math.min(30_000, Math.floor(lifetimeMs / 2)), Math.floor(lifetimeMs / 5)))
}

function openSessionToken(key: Buffer, s: Row, kind: 'access' | 'refresh') {
  try { return open(key,kind+':'+s.id,s[kind+'_token_enc']) }
  catch { return null }
}

async function invalidate(db: Connection, id: string, reason: 'invalid' | 'refresh' = 'invalid') {
  await db.query(`UPDATE d4u_staff_iam_session SET ${eraseTokens},revoked_reason=$2
    WHERE id=$1 AND revoked_at IS NULL`, [id,reason])
  return null
}

// A database row lock also coalesces rotations across different Medusa workers.
// Re-read after waiting, so only one caller redeems a given refresh token.
async function refresh(config: IamConfig, hash: string, previous: Row) {
  return transaction(async db => {
    const { rows: [s] } = await db.query(active + ' FOR UPDATE', [hash])
    if (!s || s.access_token_enc !== previous.access_token_enc) return s
    const token = openSessionToken(config.key,s,'refresh')
    if (token === null) return invalidate(db,s.id)
    const result = await iamClient(config).refresh(token)
    if (!result) return invalidate(db,s.id,'refresh')
    const lifetimeMs = Math.floor(result.expires_in*1000)
    return (await db.query(`UPDATE d4u_staff_iam_session SET access_token_enc=$2,refresh_token_enc=$3,
      expires_at=$4,access_token_lifetime_ms=$5,updated_at=now() WHERE id=$1 RETURNING *`, [s.id,
      seal(config.key,'access:'+s.id,result.access_token),
      seal(config.key,'refresh:'+s.id,result.refresh_token ?? token),
      new Date(Date.now()+lifetimeMs),lifetimeMs])).rows[0]
  })
}

async function validateOnline(config: IamConfig, hash: string, apps: boolean) {
  const db = pool()
  let { rows: [s] } = await db.query(active,[hash])
  if (!s) return null
  if (s.issuer === LEGACY_SSO_ORIGIN) {
    if (!config.legacySsoSecret || s.client_id !== config.appOrigin || +new Date(s.expires_at) <= Date.now())
      return invalidate(db,s.id)
    const credential = openSessionToken(config.key,s,'access')
    if (!credential) return invalidate(db,s.id)
    const staff: FeishuUser = JSON.parse(credential)
    const { admin_id: userId } = await currentFeishuPermissions(staff)
    if (!userId || userId !== s.user_id || !(await db.query(active,[hash])).rows.length)
      return invalidate(db,s.id)
    return {
      refreshed: false, localSessionExpiresAt: new Date(s.expires_at).toISOString(),
      context: { actor_id: userId, actor_type: 'user', auth_identity_id: 'sso:'+s.subject,
        auth_provider: 'staff-sso', app_metadata: { user_id: userId }, user_metadata: {} },
      profile: { subject: s.subject, display_name: staff.name || 'Feishu staff', email: null, avatar_url: null },
      applications: undefined,
    }
  }
  if (s.issuer !== config.issuer || s.client_id !== config.clientId) return invalidate(db,s.id)
  const client = iamClient(config)
  let data: Identity | null = null
  if (!s.refresh_token_enc || +new Date(s.expires_at) > Date.now()+refreshLeadMs(s.access_token_lifetime_ms)) {
    const token = openSessionToken(config.key,s,'access')
    if (token === null) return invalidate(db,s.id)
    data = await client.validate(token,apps)
  }
  // Both the proactive path and an unexpectedly inactive access token get
  // exactly one locked rotation. Dependency failures throw, never fall back.
  const refreshed = !data && !!s.refresh_token_enc
  if (refreshed) {
    s = await refresh(config,hash,s)
    if (!s) return null
    const token = openSessionToken(config.key,s,'access')
    if (token === null) return invalidate(db,s.id)
    data = await client.validate(token,apps)
  }
  if (!data || data.subject !== s.subject || data.sessionId !== s.iam_session_id) return invalidate(db,s.id)
  // Recheck revocation and binding after IAM. A concurrent rotation owns its new expiry.
  const { rows: [binding] } = await db.query(`UPDATE d4u_staff_iam_session s SET last_validated_at=now(),
    updated_at=now(),expires_at=CASE WHEN s.access_token_enc=$4 THEN $2 ELSE s.expires_at END,
    scopes_json=$3 FROM d4u_staff_iam_binding b
    JOIN "user" u ON u.id=b.user_id AND u.deleted_at IS NULL
    WHERE s.id=$1 AND ${notRevoked} AND b.issuer=s.issuer AND b.subject=s.subject AND b.user_id=s.user_id
    RETURNING b.id,b.user_id`,[s.id,data.expiresAt,JSON.stringify(data.scopes),s.access_token_enc])
  if (!binding) return invalidate(db,s.id)
  return {
    refreshed, localSessionExpiresAt: data.localSessionExpiresAt,
    context: { actor_id: binding.user_id, actor_type: 'user', auth_identity_id: 'iam:'+binding.id,
      auth_provider: 'staff-iam', app_metadata: { user_id: binding.user_id },
      user_metadata: { iam: { issuer: s.issuer, subject: s.subject, session_id: s.iam_session_id } } },
    profile: { subject: data.subject, display_name: data.user.name, email: data.user.email,
      avatar_url: safeAvatarUrl(data.user.image) },
    applications: apps ? data.applications ?? [] : undefined,
  }
}

const inFlight = new Map<string,ReturnType<typeof validateOnline>>()

export async function validateSession(config: IamConfig, sid: string, apps: boolean, originAllowed: boolean) {
  const hash = sha256(sid)
  // A rejected origin never starts or joins validation, even during rotation.
  if (!originAllowed) return (await pool().query(active,[hash])).rows.length ? 'forbidden' as const : null
  const key = JSON.stringify([config.issuer,config.clientId,config.resource,hash,apps])
  let flight = inFlight.get(key)
  if (!flight) {
    flight = validateOnline(config,hash,apps).finally(() => { inFlight.delete(key) })
    inFlight.set(key,flight)
  }
  // Each request owns its mutable Medusa context and application projection.
  return structuredClone(await flight)
}
