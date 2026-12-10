import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import type { medusaAccount } from '../../adapters/medusa-account'
import { accessSeconds } from '../../adapters/medusa-account'
import { profile } from './queries'
import { revoked } from './errors'
import type { AccountAuthResponse } from '../../shared/contracts'

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
export async function newSession(db: Connection, native: ReturnType<typeof medusaAccount>, customer: string,
  device?: string, family = randomUUID() as string, expiry?: Date): Promise<AccountAuthResponse> {
  const access = await native.jwt(customer)
  const refresh = randomBytes(32).toString('base64url')
  await db.query(`INSERT INTO d4u_customer_refresh_session(id,customer_id,family_id,token_hash,device_label,expires_at)
    VALUES($1,$2,$3,$4,$5,coalesce($6::timestamptz,clock_timestamp()+interval '30 days'))`,
    [randomUUID(),customer,family,tokenHash(refresh),device ?? null,expiry ?? null])
  return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: accessSeconds,
    customer: await profile(db,native,customer) }
}

async function tokenOwner(db: AccountWork, hash: string) {
  const { rows } = await db.query('SELECT customer_id FROM d4u_customer_refresh_session WHERE token_hash=$1 AND deleted_at IS NULL',[hash])
  if (rows[0]) await db.lock('customer:' + rows[0].customer_id)
  return rows[0]?.customer_id as string | undefined
}
export async function rotate(work: AccountWork, native: ReturnType<typeof medusaAccount>, token: string) {
  const hash = tokenHash(token)
  if (!await tokenOwner(work,hash)) throw revoked()
  const result = await work.transaction(async db => {
    const { rows: [row] } = await db.query(`SELECT *,expires_at<=clock_timestamp() AS expired FROM d4u_customer_refresh_session
      WHERE token_hash=$1 AND deleted_at IS NULL FOR UPDATE`, [hash])
    if (!row || row.revoked_at || row.expired) return null
    if (row.rotated_at) {
      await db.query(`UPDATE d4u_customer_refresh_session SET revoked_at=now(),revoke_reason='reuse_detected'
        WHERE family_id=$1 AND revoked_at IS NULL`,[row.family_id])
      return null
    }
    await db.query('UPDATE d4u_customer_refresh_session SET rotated_at=now(),last_used_at=now() WHERE id=$1',[row.id])
    return newSession(db,native,row.customer_id,row.device_label,row.family_id,row.expires_at)
  })
  if (!result) throw revoked()
  return result
}

export async function revokeCustomer(db: Connection, id: string, reason: string, keep?: string) {
  // Only an active token owned by this customer can preserve its session.
  const { rows } = await db.query(`UPDATE d4u_customer_refresh_session SET revoked_at=now(),revoke_reason=$2
    WHERE customer_id=$1 AND revoked_at IS NULL AND deleted_at IS NULL AND family_id IS DISTINCT FROM
    (SELECT family_id FROM d4u_customer_refresh_session WHERE customer_id=$1 AND token_hash=$3 AND
      rotated_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp() AND deleted_at IS NULL)
    RETURNING rotated_at IS NULL AND expires_at>clock_timestamp() AS active`, [id,reason,keep ? tokenHash(keep) : null])
  return rows.filter(r => r.active).length
}
export async function logout(work: AccountWork, token?: string, allId?: string) {
  if (allId) {
    await work.lock('customer:' + allId)
    return revokeCustomer(work,allId,'logout_all')
  }
  if (!token) return 0
  const hash = tokenHash(token)
  if (!await tokenOwner(work,hash)) return 0
  const { rows } = await work.query(`UPDATE d4u_customer_refresh_session SET revoked_at=now(),revoke_reason='logout'
    WHERE family_id=(SELECT family_id FROM d4u_customer_refresh_session WHERE token_hash=$1)
    AND revoked_at IS NULL AND deleted_at IS NULL RETURNING rotated_at IS NULL AND expires_at>clock_timestamp() AS active`,[hash])
  return rows.filter(r => r.active).length
}
