import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import type { AccountDatabase, AccountWork } from './database'
import { accessSeconds, type medusaAccount } from '../../adapters/medusa-account'
import { liveSession, profile } from './queries'
import { revoked } from './errors'
import { expiryScheduler } from './expiry'
import { open, seal } from './cipher'
import type { AccountAuthResponse } from '../../shared/contracts'

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
export const deviceHash = (secret: string, id?: string) => id ? createHmac('sha256',secret).update('device:'+id).digest('hex') : null
type Native = ReturnType<typeof medusaAccount>
type Receipt = Omit<AccountAuthResponse,'customer'>

async function issueSession(db: Connection, native: Native, customer: string, label?: string,
  device: string | null = null, family = randomUUID() as string, expiry?: Date | string): Promise<Receipt> {
  const refresh = randomBytes(32).toString('base64url')
  const id = randomUUID()
  const { rows: [row] } = await db.query(`INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,device_label,device_id_hash,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,coalesce($7::timestamptz,clock_timestamp()+interval '30 days')) RETURNING expires_at,
      coalesce((SELECT session_version FROM d4u_customer_credential_state WHERE customer_id=$2),1) AS version`,
    [id,customer,family,tokenHash(refresh),label ?? null,device,expiry ?? null])
  const access = await native.jwt(customer,{ d4u_session_id: id, d4u_family_id: family, d4u_session_version: row.version })
  return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: accessSeconds,
    refresh_expires_at: new Date(row.expires_at).toISOString() }
}

export async function newSession(db: Connection,native: Native,customer: string,label?: string,device: string | null = null, customerNo?:string|null): Promise<AccountAuthResponse> {
  const receipt = await issueSession(db,native,customer,label,device)
  return { ...receipt, customer: await profile(db,native,customer,{customerNo}) }
}

async function tokenOwner(db: AccountWork, hash: string) {
  const { rows } = await db.query('SELECT customer_id FROM d4u_customer_refresh_session WHERE token_hash=$1 AND deleted_at IS NULL',[hash])
  if (rows[0]) await db.lock('customer:' + rows[0].customer_id)
  return rows[0]?.customer_id as string | undefined
}
const clearReceipt = 'rotation_receipt_ciphertext=NULL,rotation_grace_until=NULL'
export async function revokeFamily(db: Connection, family: string, reason: string) {
  const { rows } = await db.query(`UPDATE d4u_customer_refresh_session SET revoked_at=coalesce(revoked_at,now()),revoke_reason=$2,${clearReceipt}
    WHERE family_id=$1 AND deleted_at IS NULL AND (revoked_at IS NULL OR ($2='reuse_detected' AND revoke_reason IS DISTINCT FROM $2))
    RETURNING rotated_at IS NULL AND expires_at>now() AS active`,[family,reason])
  return rows.filter(r => r.active).length
}

export async function rotate(db: AccountDatabase, native: Native, secret: string, token: string, deviceId?: string) {
  const hash = tokenHash(token)
  const device = deviceHash(secret,deviceId)
  let cleanupAt: number | undefined
  const result = await db.run(async work => {
    if (!await tokenOwner(work,hash)) return null
    return work.transaction(async tx => {
      const { rows: [row] } = await tx.query(`SELECT *,expires_at::text AS exact_expiry,expires_at<=clock_timestamp() AS expired,
        rotation_grace_until>=clock_timestamp() AS in_grace FROM d4u_customer_refresh_session
        WHERE token_hash=$1 AND deleted_at IS NULL FOR UPDATE`,[hash])
      if (!row) return null
      if (row.revoked_at || row.expired) {
        if (row.rotated_at) await revokeFamily(tx,row.family_id,'reuse_detected')
        await tx.query(`UPDATE d4u_customer_refresh_session SET ${clearReceipt} WHERE family_id=$1 AND rotation_receipt_ciphertext IS NOT NULL`,[row.family_id])
        return null
      }
      if (row.rotated_at) {
        if (device && device === row.device_id_hash && row.in_grace && row.rotation_receipt_ciphertext) {
          if (await activeFamily(tx,row.customer_id,row.family_id)) {
            const receipt = open<Receipt>(secret,'rotation:'+row.id,row.rotation_receipt_ciphertext)
            return { ...receipt, customer: await profile(tx,native,row.customer_id,{transaction:true}) }
          }
        }
        await revokeFamily(tx,row.family_id,'reuse_detected')
        return null
      }
      if ((row.device_id_hash && row.device_id_hash !== device) || !await activeFamily(tx,row.customer_id,row.family_id)) {
        await revokeFamily(tx,row.family_id,'reuse_detected')
        return null
      }
      const receipt = await issueSession(tx,native,row.customer_id,row.device_label,row.device_id_hash ?? device,row.family_id,row.exact_expiry)
      // An unbound parent cannot be made replayable by whoever first presents it.
      const { rows: [deadline] } = await tx.query(`UPDATE d4u_customer_refresh_session SET rotated_at=statement_timestamp(),last_used_at=statement_timestamp(),
        rotation_grace_until=CASE WHEN device_id_hash IS NOT NULL THEN statement_timestamp()+interval '15 seconds' END,
        rotation_receipt_ciphertext=$2 WHERE id=$1 RETURNING
        extract(epoch FROM least(rotation_grace_until,expires_at)-clock_timestamp())*1000 AS delay`,
        [row.id,row.device_id_hash ? seal(secret,'rotation:'+row.id,receipt) : null])
      if (row.device_id_hash) cleanupAt = Date.now()+Number(deadline.delay)
      return { ...receipt, customer: await profile(tx,native,row.customer_id,{transaction:true}) }
    })
  })
  if (!result) throw revoked()
  if (cleanupAt !== undefined) scheduleReceiptCleanup(db,cleanupAt-Date.now())
  return result
}

export const scheduleReceiptCleanup = expiryScheduler(db => db.run(async work => {
  await work.query(`UPDATE d4u_customer_refresh_session SET ${clearReceipt} WHERE id IN (
    SELECT id FROM d4u_customer_refresh_session WHERE rotation_grace_until IS NOT NULL AND
    least(rotation_grace_until,expires_at)<=clock_timestamp() ORDER BY rotation_grace_until LIMIT 200 FOR UPDATE SKIP LOCKED)`)
  const { rows } = await work.query(`SELECT extract(epoch FROM min(least(rotation_grace_until,expires_at))-clock_timestamp())*1000 AS delay
    FROM d4u_customer_refresh_session WHERE rotation_grace_until IS NOT NULL`)
  return rows[0].delay == null ? null : Number(rows[0].delay)
}))

export async function activeFamily(db: Connection, id: string, family: string) {
  return Boolean((await db.query(`SELECT 1 FROM d4u_customer_refresh_session s WHERE customer_id=$1 AND family_id=$2 AND ${liveSession}
    AND NOT EXISTS (SELECT 1 FROM d4u_customer_refresh_session WHERE family_id=$2 AND revoked_at IS NOT NULL) LIMIT 1`,[id,family])).rows.length)
}

// Called in a transaction while holding the customer lock. A preserved family
// retains its generation. Every other family is explicitly revoked in this commit.
export async function revokeCustomer(db: Connection, id: string, reason: string, keepFamily?: string) {
  if (keepFamily && !await activeFamily(db,id,keepFamily)) throw revoked()
  await db.query(`INSERT INTO d4u_customer_credential_state(customer_id,tokens_revoked_before,session_version)
    VALUES($1,clock_timestamp(),CASE WHEN $2::text IS NULL THEN 2 ELSE 1 END)
    ON CONFLICT(customer_id) DO UPDATE SET tokens_revoked_before=clock_timestamp(),updated_at=now(),
      session_version=d4u_customer_credential_state.session_version+CASE WHEN $2 IS NULL THEN 1 ELSE 0 END`,[id,keepFamily ?? null])
  const { rows } = await db.query(`UPDATE d4u_customer_refresh_session SET revoked_at=now(),revoke_reason=$2,${clearReceipt}
    WHERE customer_id=$1 AND revoked_at IS NULL AND deleted_at IS NULL AND family_id IS DISTINCT FROM $3
    RETURNING rotated_at IS NULL AND expires_at>now() AS active`,[id,reason,keepFamily ?? null])
  return rows.filter(r => r.active).length
}

export async function logout(work: AccountWork, token?: string, allId?: string) {
  if (allId) {
    await work.lock('customer:'+allId)
    return work.transaction(tx => revokeCustomer(tx,allId,'logout_all'))
  }
  if (!token) return 0
  const hash = tokenHash(token)
  if (!await tokenOwner(work,hash)) return 0
  const { rows } = await work.query('SELECT family_id FROM d4u_customer_refresh_session WHERE token_hash=$1',[hash])
  return rows.length ? revokeFamily(work,rows[0].family_id,'logout') : 0
}

export interface AccountClaims {
  actor_id?: string
  actor_type?: string
  auth_identity_id?: string
  auth_provider?: string
  d4u_account_access?: boolean
  iat?: number
  app_metadata?: Record<string,unknown>
}

export async function checkAccess(db: Connection, native: Native, claims: AccountClaims, refresh: boolean) {
  if (claims.actor_type !== 'customer') return
  const identity = claims.auth_identity_id
  const id = claims.actor_id || (identity ? await native.identityCustomer(identity) : undefined)
  const meta = claims.app_metadata
  const accountAccess = meta?.d4u_account_access === true || claims.d4u_account_access === true
  const state = id ? (await db.query(`SELECT session_version, extract(epoch FROM tokens_revoked_before) AS cutoff
    FROM d4u_customer_credential_state WHERE customer_id=$1`,[id])).rows[0] : undefined
  if (refresh || !accountAccess) {
    if (!identity || !await native.hasActiveProvider(identity,claims.auth_provider)) throw revoked()
  }
  if (!id) return
  if (accountAccess) {
    if (typeof meta?.d4u_family_id !== 'string' || typeof meta.d4u_session_version !== 'number' ||
      meta.d4u_session_version < (state?.session_version ?? 1) || !await activeFamily(db,id,meta.d4u_family_id)) throw revoked()
  } else if (state?.cutoff != null && (!Number.isSafeInteger(claims.iat) || claims.iat! <= Math.floor(Number(state.cutoff)))) {
    throw revoked()
  }
}
