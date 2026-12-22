import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { AccountOtpPurpose } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { seal } from './cipher'
import { AccountError } from './errors'

export const setPasswordMailTimeout = 6_000

export function loginOtpDeliveryTimeoutMs(value = process.env.CUSTOMER_AUTH_LOGIN_OTP_DELIVERY_TIMEOUT_MS) {
  const ms = Number(value)
  if (!value || !/^-?\d+$/.test(value.trim()) || !Number.isSafeInteger(ms)) return 15_000
  // Leave at least 2s for OTP issuance and response delivery inside the 20s BFF limit.
  return Math.max(3_000, Math.min(ms, 18_000))
}

export type OtpSender = (email: string, purpose: AccountOtpPurpose, code: string, signal: AbortSignal, deadline: number) => Promise<void>
export const otpReceipt = (purpose: AccountOtpPurpose) => ({ ok: true, purpose, cooldown_seconds: 60, expires_in_seconds: 600 })
const mac = (secret: string, value: string) => createHmac('sha256', secret).update(value).digest()

// Caller holds the normalized email lock, including when there is no prior row.
export async function issueOtp(db: Connection, secret: string, email: string, purpose: AccountOtpPurpose, ip: string) {
  const { rows } = await db.query(`SELECT id,code_hash,ceil(extract(epoch FROM created_at + interval '60 seconds' - clock_timestamp())) AS remaining
    FROM d4u_customer_auth_otp WHERE email_normalized=$1 AND purpose=$2 AND deleted_at IS NULL
    ORDER BY created_at DESC LIMIT 1`, [email,purpose])
  if (Number(rows[0]?.remaining) > 0) throw new AccountError(429, 'RATE_LIMITED', Number(rows[0].remaining))
  await db.query(`UPDATE d4u_customer_auth_otp SET consumed_at=now()
    WHERE email_normalized=$1 AND purpose=$2 AND consumed_at IS NULL AND deleted_at IS NULL`, [email,purpose])
  const id = randomUUID()
  const previous = rows[0]
  let code: string
  do {
    code = randomInt(0,1_000_000).toString().padStart(6,'0')
  } while (previous && previous.code_hash === mac(secret,previous.id + ':' + code).toString('hex'))
  await db.query(`INSERT INTO d4u_customer_auth_otp
    (id,email_normalized,purpose,code_hash,request_ip_hash,expires_at) VALUES ($1,$2,$3,$4,$5,now()+interval '10 minutes')`,
    [id,email,purpose,mac(secret,id + ':' + code).toString('hex'),mac(secret,'ip:' + ip).toString('hex')])
  await db.query(`UPDATE d4u_customer_auth_mail_outbox SET status='expired', payload_ciphertext=NULL, updated_at=now()
    WHERE email_normalized=$1 AND purpose=$2 AND payload_ciphertext IS NOT NULL`,[email,purpose])
  const { rows: [outbox] } = await db.query(`INSERT INTO d4u_customer_auth_mail_outbox
    (id,purpose,email_normalized,payload_ciphertext,expires_at,status,attempts,next_retry_at)
    SELECT id,purpose,email_normalized,$2,expires_at,CASE WHEN purpose='password_reset' THEN 'pending' ELSE 'sending' END,
      CASE WHEN purpose='password_reset' THEN 0 ELSE 1 END, CASE WHEN purpose='password_reset' THEN now() ELSE now()+interval '1 minute' END
    FROM d4u_customer_auth_otp WHERE id=$1 RETURNING extract(epoch FROM expires_at-clock_timestamp())*1000 AS delay`,[id,seal(secret,'mail:'+id,{code,expires_in_seconds:600})])
  return { id, email, purpose, code, expiryDelay: Number(outbox.delay) }
}

// Return a verdict so an invalid attempt is committed before HTTP returns 401.
export async function consumeOtp<T>(db: Connection, secret: string, email: string, purpose: AccountOtpPurpose, code: string, beforeConsume: (tx: Connection) => Promise<T>) {
  const { rows: [row] } = await db.query(`SELECT id,code_hash FROM d4u_customer_auth_otp
    WHERE email_normalized=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at>clock_timestamp()
    AND attempt_count<max_attempts AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [email,purpose])
  const actual = mac(secret,(row?.id ?? '') + ':' + code)
  const expected = row ? Buffer.from(row.code_hash, 'hex') : Buffer.alloc(32)
  const matches = expected.length === actual.length && timingSafeEqual(expected,actual)
  if (!row) return false as const
  if (matches) {
    const value = await beforeConsume(db)
    await db.query('UPDATE d4u_customer_auth_otp SET consumed_at=now() WHERE id=$1', [row.id])
    return { value }
  }
  await db.query(`UPDATE d4u_customer_auth_otp SET attempt_count=attempt_count+1,
    consumed_at=CASE WHEN attempt_count+1>=max_attempts THEN now() END WHERE id=$1`, [row.id])
  return false as const
}
