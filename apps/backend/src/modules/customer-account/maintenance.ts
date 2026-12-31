import { createHmac } from 'node:crypto'
import type { Pool } from 'pg'
import { accountMailer } from '../../adapters/account-email'
import type { Connection } from '../customization/store'
import { accountDatabase, type AccountDatabase } from './database'
import { expiryScheduler } from './expiry'
import type { OtpSender } from './otp'
import {
  boundedBatch,
  drainAuthMailOutbox,
  expireAuthMail,
  scheduleMailCleanup,
  scheduleOutboxDrain,
} from './outbox'

const clearReceipt = 'rotation_receipt_ciphertext=NULL,rotation_grace_until=NULL'

const scheduleWorkerReceiptCleanup = expiryScheduler((db) =>
  db.run(async (work) => {
    await work.query(`UPDATE d4u_customer_refresh_session SET ${clearReceipt} WHERE id IN (
      SELECT id FROM d4u_customer_refresh_session WHERE rotation_grace_until IS NOT NULL AND
      least(rotation_grace_until,expires_at)<=clock_timestamp() ORDER BY rotation_grace_until LIMIT 200 FOR UPDATE SKIP LOCKED)`)
    const { rows } = await work.query(`SELECT extract(epoch FROM min(least(rotation_grace_until,expires_at))-clock_timestamp())*1000 AS delay
      FROM d4u_customer_refresh_session WHERE rotation_grace_until IS NOT NULL`)
    return rows[0].delay == null ? null : Number(rows[0].delay)
  }),
)

export async function purgeExpiredAccountRecords(tx: Connection, { now, batchSize }: { now: Date; batchSize: number }) {
  const params = [now, boundedBatch(batchSize)]
  await expireAuthMail(tx, now, batchSize)
  await tx.query(
    `DELETE FROM d4u_customer_google_challenge WHERE token_hash IN (
    SELECT token_hash FROM d4u_customer_google_challenge WHERE expires_at<=$1
    ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
    params,
  )
  const otps = await tx.query(
    `DELETE FROM d4u_customer_auth_otp WHERE id IN (
    SELECT id FROM d4u_customer_auth_otp WHERE expires_at<=$1 ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id`,
    params,
  )
  const mail = await tx.query(
    `DELETE FROM d4u_customer_auth_mail_outbox WHERE id IN (
    SELECT id FROM d4u_customer_auth_mail_outbox WHERE status IN ('sent','expired','failed','skipped') AND expires_at<=$1
    ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id`,
    params,
  )
  const receipts = await tx.query(
    `UPDATE d4u_customer_refresh_session SET rotation_receipt_ciphertext=NULL,rotation_grace_until=NULL
    WHERE id IN (SELECT id FROM d4u_customer_refresh_session WHERE rotation_grace_until<=$1 ORDER BY rotation_grace_until,id
    LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id`,
    params,
  )
  const sessions = await tx.query(
    `DELETE FROM d4u_customer_refresh_session WHERE id IN (
    SELECT s.id FROM d4u_customer_refresh_session s WHERE (s.expires_at<=$1 OR s.revoked_at<=$1::timestamptz-interval '30 days')
    AND NOT EXISTS (SELECT 1 FROM d4u_customer_refresh_session peer WHERE peer.family_id=s.family_id AND peer.expires_at>$1
       AND (peer.revoked_at IS NULL OR peer.revoked_at>$1::timestamptz-interval '30 days'))
    ORDER BY s.expires_at,s.id LIMIT $2 FOR UPDATE OF s SKIP LOCKED) RETURNING id`,
    params,
  )
  return {
    otps: otps.rows.length,
    mail: mail.rows.length,
    receipts: receipts.rows.length,
    sessions: sessions.rows.length,
  }
}

export interface CustomerAuthMaintenanceOptions {
  now?: Date
  batchSize?: number
  db?: AccountDatabase
  secret?: string
  mailer?: () => OtpSender
  exists?: (email: string) => Promise<boolean>
  resumeTimers?: boolean
}

function resolveOtpSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.CUSTOMER_AUTH_OTP_SECRET?.trim()) return env.CUSTOMER_AUTH_OTP_SECRET
  if (env.JWT_SECRET?.trim()) {
    return createHmac('sha256', env.JWT_SECRET).update('d4u-customer-otp-v1').digest('hex')
  }
  return undefined
}

export async function runCustomerAuthMaintenance(
  pool?: Pool,
  options: CustomerAuthMaintenanceOptions = {},
) {
  const db = options.db ?? (pool ? accountDatabase(pool) : undefined)
  if (!db) throw new Error('Customer auth maintenance requires a database connection')
  const now = options.now ?? new Date()
  const batchSize = options.batchSize ?? 200
  const purged = await db.run((work) => work.transaction((tx) => purgeExpiredAccountRecords(tx, { now, batchSize })))
  if (options.resumeTimers !== false) {
    scheduleWorkerReceiptCleanup(db, 0)
    scheduleMailCleanup(db, 0)
  }
  const secret = options.secret ?? resolveOtpSecret()
  let drained = 0
  if (secret) {
    const mailer = options.mailer ?? accountMailer
    const exists =
      options.exists ??
      (async (email: string) => {
        const normalized = email.trim().toLowerCase()
        return db.run(async (work) => {
          const { rows } = await work.query(
            'SELECT 1 FROM customer WHERE deleted_at IS NULL AND lower(btrim(email)) = $1 LIMIT 1',
            [normalized],
          )
          return rows.length > 0
        })
      })
    drained = await scheduleOutboxDrain(db, (limit) => drainAuthMailOutbox(db, secret, mailer, exists, limit))
  }
  return { purged, drained }
}
