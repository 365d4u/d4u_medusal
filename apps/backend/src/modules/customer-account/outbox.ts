import { setImmediate as nextTurn } from 'node:timers/promises'
import type { AccountDatabase } from './database'
import type { Connection } from '../customization/store'
import type { AccountOtpPurpose } from '../../shared/contracts'
import { expiryScheduler } from './expiry'
import { open } from './cipher'
import { mailAttemptLimit, mailRetrySeconds } from '../../lib/mail-retry'
import { logMail } from '../../lib/comms/email'
import { AccountMailFailure } from './errors'
import type { OtpSender } from './otp'

interface Delivery { id: string; email: string; purpose: AccountOtpPurpose; code: string }
const unavailable = () => new AccountMailFailure(null)

async function deliver(mailer: () => OtpSender, message: Delivery, deadline: number) {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw unavailable()
  let send: OtpSender
  try { send = mailer() }
  catch {
    logMail('account_auth_code',message.email,'failed',undefined,undefined,'smtp_not_configured')
    console.warn({
      kind: message.purpose === 'login' ? 'login_otp' : message.purpose,
      error_code: 'ECONFIG', smtp_response_code: null, attempt: 1,
      elapsed_ms: 0, reused_pool: false, timeout_budget_ms: remaining,
    })
    throw unavailable()
  }
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      new Promise<never>((_,reject) => { timer = setTimeout(() => { controller.abort(); reject(unavailable()) },remaining) }),
      send(message.email,message.purpose,message.code,controller.signal,deadline),
    ])
    if (Date.now() >= deadline) throw unavailable()
  } finally { clearTimeout(timer) }
}

async function finish(tx: Connection, id: string, attempt: number, outcome: 'sent' | 'skipped' | 'failed',
  failure?: AccountMailFailure) {
  // An OTP is valid for ten minutes. Never schedule a retry beyond its
  // lifetime or keep the encrypted code after the last possible attempt.
  const delay = failure ? (failure.retryCode && mailRetrySeconds(failure.retryCode, attempt)) : 5 * 2 ** (attempt - 1)
  const retry = `purpose='password_reset' AND attempts<coalesce($5::int,max_attempts)
    AND expires_at>now()+$4::int*interval '1 second'`
  const { rows } = await tx.query(`UPDATE d4u_customer_auth_mail_outbox SET
    status=CASE WHEN expires_at<=now() THEN 'expired' WHEN $3 <> 'failed' THEN $3
      WHEN ${retry} THEN 'pending' ELSE 'failed' END,
    payload_ciphertext=CASE WHEN $3='failed' AND ${retry} THEN payload_ciphertext END,
    last_error_code=CASE WHEN $3='failed' THEN 'DELIVERY_UNAVAILABLE' END, sent_at=CASE WHEN $3='sent' AND expires_at>now() THEN now() END,
    max_attempts=coalesce($5::int,max_attempts), next_retry_at=now()+coalesce($4::int,0)*interval '1 second', updated_at=now()
    WHERE id=$1 AND status='sending' AND attempts=$2 RETURNING status`,[id,attempt,outcome,delay,failure?.retryCode ? mailAttemptLimit : null])
  if (rows[0]?.status === 'failed') {
    // Preserve the reset cooldown even on terminal SMTP failure, matching a
    // skipped recipient. Synchronous sends still release failed challenges.
    await tx.query(`UPDATE d4u_customer_auth_otp SET consumed_at=now(),
      deleted_at=CASE WHEN purpose<>'password_reset' THEN now() END WHERE id=$1`,[id])
  }
}

export async function sendImmediate(db: AccountDatabase, mailer: () => OtpSender, message: Delivery, deadline: number) {
  let success = false
  try { await deliver(mailer,message,deadline); success = true }
  catch { /* Store a fixed delivery outcome. */ }
  await db.run(work => work.transaction(tx => finish(tx,message.id,1,success ? 'sent' : 'failed')))
  if (!success) throw unavailable()
}

export function boundedBatch(size: number) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 1000) throw new RangeError('Invalid account batch size')
  return size
}

export async function expireAuthMail(tx: Connection, now: Date | null, limit: number) {
  const { rows } = await tx.query(`WITH due AS (
    SELECT id FROM d4u_customer_auth_mail_outbox WHERE status IN ('pending','sending') AND
    (expires_at<=coalesce($1::timestamptz,now()) OR (status='sending' AND next_retry_at<=coalesce($1::timestamptz,now()) AND (purpose<>'password_reset' OR attempts>=max_attempts)))
    ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED)
    UPDATE d4u_customer_auth_mail_outbox m SET status=CASE WHEN expires_at<=coalesce($1::timestamptz,now()) THEN 'expired' ELSE 'failed' END,
      last_error_code=CASE WHEN expires_at>coalesce($1::timestamptz,now()) THEN 'DELIVERY_UNAVAILABLE' END,payload_ciphertext=NULL,updated_at=coalesce($1::timestamptz,now())
    FROM due WHERE due.id=m.id RETURNING m.id`,[now,limit])
  if (rows.length) await tx.query(`UPDATE d4u_customer_auth_otp SET consumed_at=coalesce($1::timestamptz,now()),deleted_at=coalesce($1::timestamptz,now())
    WHERE id=ANY($2::text[])`,[now,rows.map(r => r.id)])
  return rows.length
}

export const scheduleMailCleanup = expiryScheduler(db => db.run(work => work.transaction(async tx => {
  await expireAuthMail(tx,null,200)
  const { rows } = await tx.query(`SELECT extract(epoch FROM min(expires_at)-clock_timestamp())*1000 AS delay
    FROM d4u_customer_auth_mail_outbox WHERE status IN ('pending','sending') AND payload_ciphertext IS NOT NULL`)
  return rows[0].delay == null ? null : Number(rows[0].delay)
})))

export const outboxBatchSize = 20
const wakeups = new WeakMap<AccountDatabase,{ requested: boolean; done: Promise<number> }>()

export function scheduleOutboxDrain(db: AccountDatabase, drain: (limit: number) => Promise<number>, singleBatch?: number): Promise<number> {
  const pending = wakeups.get(db)
  if (pending) {
    // An explicit bounded batch keeps its own limit and result count.
    if (singleBatch !== undefined) return pending.done.then(() => scheduleOutboxDrain(db,drain,singleBatch))
    pending.requested = true
    return pending.done
  }
  const wakeup = { requested: false, done: run() }
  wakeups.set(db,wakeup)
  return wakeup.done

  async function run() {
    try {
      await nextTurn()
      if (singleBatch === undefined) wakeup.requested = false
      const first = await drain(singleBatch ?? outboxBatchSize)
      let full = singleBatch === undefined && first === outboxBatchSize
      while (full || wakeup.requested) {
        await nextTurn()
        wakeup.requested = false
        full = await drain(outboxBatchSize) === outboxBatchSize
      }
      return first
    } finally {
      wakeups.delete(db)
    }
  }
}

export async function drainAuthMailOutbox(db: AccountDatabase, secret: string, mailer: () => OtpSender,
  exists: (email: string) => Promise<boolean>, batchSize = outboxBatchSize) {
  const limit = boundedBatch(batchSize)
  await db.run(work => work.transaction(tx => expireAuthMail(tx,null,limit)))
  let processed = 0
  while (processed < limit) {
    const row = await db.run(async work => (await work.query(`WITH candidate AS (
      SELECT id FROM d4u_customer_auth_mail_outbox WHERE deleted_at IS NULL AND purpose='password_reset'
      AND status IN ('pending','sending') AND next_retry_at<=now() AND expires_at>now() AND attempts<max_attempts
      ORDER BY next_retry_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE d4u_customer_auth_mail_outbox m SET status='sending',attempts=attempts+1,updated_at=now(),next_retry_at=now()+interval '1 minute'
      FROM candidate c WHERE m.id=c.id RETURNING m.*`)).rows[0])
    if (!row) break
    let outcome: 'sent' | 'skipped' | 'failed' = 'failed'
    let failure: AccountMailFailure | undefined
    try {
      if (await exists(row.email_normalized)) {
        const { code } = open<{code:string}>(secret,'mail:'+row.id,row.payload_ciphertext)
        await deliver(mailer,{ id: row.id, purpose: 'password_reset', email: row.email_normalized, code },Date.now()+20_000)
        outcome = 'sent'
      } else outcome = 'skipped'
    } catch (error) {
      if (error instanceof AccountMailFailure) failure = error
    }
    await db.run(work => work.transaction(tx => finish(tx,row.id,row.attempts,outcome,failure)))
    processed++
  }
  return processed
}
