import { shortenStageNoticeUrl } from '../../lib/stage-short-link'
import { billingOwner } from './progress-owner'
import { nativePrefix } from './native-progress'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { enqueueWebsiteJob, websiteTransaction } from '../../worker/enqueue'
import { openTracking, sealTracking } from '../../lib/tracking/envelope'
import { maskRecipient } from '../../lib/comms/log'
import { readTemplate } from '../../lib/comms/store'
import { renderTemplate } from '../../lib/comms/registry'
import { stageEmail } from '../../lib/comms/stage-email'
import { mailAttemptLimit, mailCode, mailRetrySeconds, safeMailLogCode } from '../../lib/mail-retry'
import { sendOutboxMail, smtpFailure } from '../../lib/mail-outbox'
import { orderProgressNoticeTemplate } from '../../shared/contracts/comms'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { stageLink, publicSite, digest } from './stage-links'
import { noticeCustomerNo, noticeContext } from './progress-notice-read'
import { selectedMedia } from './progress-notice-media'

export const stageTask = 'stage_notice_email_dispatch'
const aad = (id: string) => 'stage-notice/mail/v1/' + id
export const sealedUrl = (id: string, url: string, shorten = true) =>
  sealTracking(aad(id), { url, shorten: String(shorten) })
export function queueMail(tx: Connection, outboxId: string, runAt?: Date) {
  return enqueueWebsiteJob(
    tx,
    stageTask,
    { outboxId },
    { jobKey: stageTask + ':' + outboxId, runAt, maxAttempts: 8 },
  )
}

// Serialize different chat completions before checking the complete set under READ COMMITTED.
export async function completeStage(tx: Connection, delivery: string) {
  if (!(await tx.query("SELECT to_regclass('public.d4u_stage_notice_batch_item') ok")).rows[0]?.ok) return
  const {
    rows: [b],
  } = await tx.query(
    `SELECT b.* FROM d4u_stage_notice_batch b JOIN d4u_stage_notice_batch_item i
    ON i.batch_id=b.id WHERE i.live_chat_delivery_id=$1 FOR UPDATE OF b`,
    [delivery],
  )
  if (!b) return
  const { rows } = await tx.query(
    `SELECT d.status FROM d4u_stage_notice_batch_item i LEFT JOIN d4u_live_chat_outbound_delivery d
    ON d.id=i.live_chat_delivery_id WHERE i.batch_id=$1 AND d.status IS DISTINCT FROM 'sent'`,
    [b.id],
  )
  if (rows.some((d) => d.status === 'cancelled')) {
    await tx.query(
      `UPDATE d4u_stage_notice_email_outbox SET status='cancelled',last_error='CHAT_CANCELLED',updated_at=now()
      WHERE batch_id=$1 AND status='waiting_live_chat'`,
      [b.id],
    )
  }
  if (rows.length) return
  const {
    rows: [mail],
  } = await tx.query(
    "SELECT id FROM d4u_stage_notice_email_outbox WHERE batch_id=$1 AND status='waiting_live_chat' FOR UPDATE",
    [b.id],
  )
  if (!mail && (b.send_email || b.mode === 'single')) return
  const link = await stageLink(tx, b.id, 'ensure')
  if (link && mail) {
    await tx.query(
      `UPDATE d4u_stage_notice_email_outbox SET status='queued',sealed_link_url=$2,updated_at=now()
      WHERE id=$1`,
      [mail.id, sealedUrl(mail.id, link.notice_url)],
    )
    await queueMail(tx, mail.id)
  }
}

export async function retryMail(tx: Connection, id: string) {
  const {
    rows: [r],
  } = await tx.query('SELECT status FROM d4u_stage_notice_email_outbox WHERE id=$1 FOR UPDATE', [id])
  if (r?.status === 'uncertain') throw new AccountError(409, 'SMTP_UNCONFIRMED_CHECK_PROVIDER_BEFORE_RESENDING')
  if (r?.status !== 'failed') throw new AccountError(409, 'EMAIL_NOT_FAILED')
  await tx.query(
    `UPDATE d4u_stage_notice_email_outbox SET status='queued',max_attempts=attempt_count+$2,
    last_error=NULL,next_retry_at=now(),updated_at=now() WHERE id=$1`,
    [id, mailAttemptLimit],
  )
  await queueMail(tx, id)
  return { id, status: 'queued' }
}

export async function dispatchStageMail(pool: Pool, payload: unknown, send = sendOutboxMail) {
  const { outboxId: id } = z.strictObject({ outboxId: z.uuid() }).parse(payload)
  const lock = randomUUID()
  const m = await websiteTransaction(pool, async (tx) => {
    // An expired retry credential must never be reused or retained indefinitely.
    await tx.query(
      `UPDATE d4u_stage_notice_email_outbox SET sealed_link_url=NULL,status='cancelled',
      last_error='LINK_EXPIRED',updated_at=now() WHERE id=$1 AND status='failed' AND updated_at<now()-interval '7 days'`,
      [id],
    )
    const {
      rows: [r],
    } = await tx.query(
      `SELECT * FROM d4u_stage_notice_email_outbox WHERE id=$1
      AND ((status='queued' AND next_retry_at<=now()) OR (status='sending' AND lease_until<=now()))
      FOR UPDATE SKIP LOCKED`,
      [id],
    )
    if (!r) return
    if (r.status === 'sending') {
      await tx.query(
        `UPDATE d4u_stage_notice_email_outbox SET status='uncertain',last_error='LEASE_EXPIRED',
        lock_token=NULL,lease_until=NULL,sealed_link_url=NULL,updated_at=now() WHERE id=$1`,
        [id],
      )
      await tx.query(
        "UPDATE d4u_comms_delivery_log SET status='failed',error_code='smtp_unconfirmed',updated_at=now() WHERE id=$1",
        [r.delivery_log_id],
      )
      return
    }
    const log = randomUUID()
    const { batch_id, email_edited, operator_user_id, link_mode } = r
    await tx.query(
      `INSERT INTO d4u_comms_delivery_log(id,channel,template_key,recipient,recipient_masked,order_no,provider,status,meta_json)
      VALUES ($1,'email',$2,$3,$4,$5,'smtp','queued',$6)`,
      [
        log,
        r.template_key,
        r.recipient_email,
        maskRecipient(r.recipient_email),
        r.payload_snapshot_json[0].order_no,
        { batch_id, email_edited, operator_user_id, link_mode },
      ],
    )
    await tx.query(
      `UPDATE d4u_stage_notice_email_outbox SET status='sending',attempt_count=attempt_count+1,
      lock_token=$2,lease_until=now()+interval '5 minutes',delivery_log_id=$3,updated_at=now() WHERE id=$1`,
      [id, lock, log],
    )
    await enqueueWebsiteJob(tx, stageTask, { outboxId: id }, { runAt: new Date(Date.now() + 310000) })
    return { ...r, log } as typeof r
  })
  if (!m) return
  let status = 'sent',
    error: string | null = null,
    provider: string | null = null,
    version: number | null = null
  // Existing automatic batches used a two-attempt budget. Manual retries
  // retain the cumulative counter but start their own bounded attempt window.
  const limit = m.max_attempts === 2 ? mailAttemptLimit : m.max_attempts
  const attempt = m.attempt_count + 1 - Math.max(0, limit - mailAttemptLimit)
  let next: Date | null = null
  let submitting = false
  try {
    const t = await readTemplate(pool, 'email', orderProgressNoticeTemplate)
    version = t.version
    if (!t.enabled) throw new AccountError(409, 'TEMPLATE_DISABLED')
    const { url, shorten } = openTracking(aad(id), m.sealed_link_url)
    const items = m.payload_snapshot_json
    const linkId = await websiteTransaction(pool, async (tx) => {
      let ref: string
      if (m.link_mode === 'track') {
        const { rows } = await tx.query(
          `SELECT l.id FROM d4u_order_progress_link l JOIN d4u_stage_notice_batch b ON b.track_link_id=l.id
          WHERE b.id=$1 AND l.token_hash=$2 AND l.expires_at>now() AND l.revoked_at IS NULL
          UNION ALL SELECT c.id FROM d4u_content_record c JOIN d4u_stage_notice_batch b ON b.track_link_id=c.id
          WHERE b.id=$1 AND c.key=$3||$2 AND c.deleted_at IS NULL AND (c.payload->>'expires_at')::timestamptz>now()
          AND c.payload->>'revoked_at' IS NULL`,
          [m.batch_id, digest(url.split('/').pop()!), nativePrefix],
        )
        if (!rows.length) throw new AccountError(409, 'LINK_UNAVAILABLE')
        ref = rows[0].id
      } else {
        const table = items.length === 1 ? 'd4u_chat_notice_link' : 'd4u_chat_notice_batch_link'
        const { rows } = await tx.query(
          `SELECT id FROM ${table} WHERE token_hash=$1 AND expires_at>now() AND revoked_at IS NULL`,
          [digest(url.split('/').pop()!)],
        )
        if (!rows.length) throw new AccountError(409, 'LINK_UNAVAILABLE')
        ref = rows[0].id
      }
      for (const i of items) {
        const ctx = await noticeContext(tx, i.order_id)
        const owner = ctx.root ? await billingOwner(tx, ctx.root) : null
        const currentEmail = owner?.customer_email || ctx.accounts[0]?.email
        if (
          (!m.email_edited && m.recipient_email !== currentEmail) ||
          (ctx.root && m.link_mode === 'track' && !owner) ||
          noticeCustomerNo(ctx) !== m.customer_no ||
          (i.medusa_customer_id && !ctx.accounts.some((a) => a.medusa_customer_id === i.medusa_customer_id))
        )
          throw new AccountError(409, 'OWNER_CHANGED')
        const files = await selectedMedia(tx, i.order_id, i)
        if (
          files.length !== i.media_snapshot_json.length ||
          files.some((f) => !i.media_snapshot_json.some((a: { url: string }) => a.url === f.url))
        )
          throw new AccountError(409, 'NOTICE_MEDIA_CHANGED')
      }
      return ref
    })
    const entity = m.link_mode === 'track' ? 'order_progress_link'
      : items.length === 1 ? 'chat_notice_link' : 'chat_notice_batch_link'
    const buttonUrl = shorten === 'false' ? url : await shortenStageNoticeUrl(url, entity, linkId, m.operator_user_id)
    if (entity === 'order_progress_link' && buttonUrl !== url) {
      // Keep both progress stores discoverable by the existing short-code revocation path.
      const saved = await pool.query(
        `WITH formal AS (
          UPDATE d4u_order_progress_link SET short_code=$2,short_url=$3,updated_at=now()
          WHERE id=$1 AND revoked_at IS NULL AND expires_at>now() RETURNING id
        ), native AS (
          UPDATE d4u_content_record SET payload=payload||jsonb_build_object('short_code',$2::text,'short_url',$3::text)
          WHERE id=$1 AND key=$4 AND deleted_at IS NULL AND payload->>'revoked_at' IS NULL
            AND (payload->>'expires_at')::timestamptz>now() RETURNING id
        ) SELECT id FROM formal UNION ALL SELECT id FROM native`,
        [linkId, buttonUrl.slice(-8), buttonUrl, nativePrefix + digest(url.split('/').pop()!)],
      )
      if (!saved.rowCount) throw new AccountError(409, 'LINK_UNAVAILABLE')
    }
    const original = stageEmail(items, buttonUrl, m.link_mode)
    const content = renderTemplate(
      t,
      { ORDER_ID: items.map((i: { order_no: string }) => i.order_no).join(', '), SITE_URL: publicSite() },
      original,
    )
    submitting = true
    const receipt = await send({ ...content, messageId: '<stage-' + id + '@365d4u.com>' }, m.recipient_email)
    provider = receipt.message_id
  } catch (e) {
    const failure = smtpFailure(e)
    if (e instanceof AccountError) {
      status = 'cancelled'
      error = e.code
    } else if (submitting && failure?.state !== 'rejected') {
      status = 'uncertain'
      error = 'SMTP_UNCONFIRMED'
    } else {
      const code = mailCode(failure?.smtp_error ?? {})
      error = code
      const delay = mailRetrySeconds(code, attempt)
      if (delay !== null && m.attempt_count + 1 < limit) next = new Date(Date.now() + delay * 1000)
      status = next ? 'queued' : 'failed'
    }
  }
  await websiteTransaction(pool, async (tx) => {
    const result = await tx.query(
      `UPDATE d4u_stage_notice_email_outbox SET status=$3,last_error=$4,provider_message_id=$5,
      template_version=$6,next_retry_at=$7,max_attempts=$8,lease_until=NULL,lock_token=NULL,updated_at=now(),
      sealed_link_url=CASE WHEN $3 IN ('failed','queued') THEN sealed_link_url END,
      sent_at=CASE WHEN $3='sent' THEN now() END WHERE id=$1 AND lock_token=$2 AND status='sending'`,
      [id, lock, status, error, provider, version, next, limit],
    )
    if (!result.rowCount) return
    await tx.query(
      `UPDATE d4u_comms_delivery_log SET status=$2,error_code=$3,provider_message_id=$4,updated_at=now() WHERE id=$1`,
      [m.log, status === 'sent' ? 'sent' : status === 'cancelled' ? 'suppressed' : 'failed', safeMailLogCode(error), provider],
    )
    if (status === 'failed')
      await enqueueWebsiteJob(tx, stageTask, { outboxId: id }, { runAt: new Date(Date.now() + 604860000) })
    if (next) await queueMail(tx, id, next)
    if (status === 'sent' && m.link_mode === 'track')
      await tx.query(
        `UPDATE d4u_order_progress_queue q SET status='notified',
      notified_at=now(),updated_at=now(),latest_link_id=b.track_link_id FROM d4u_stage_notice_batch_item i
      JOIN d4u_stage_notice_batch b ON b.id=i.batch_id WHERE i.batch_id=$1 AND q.order_id=i.order_id AND q.status='pending'
      AND q.notify_bucket=i.stage_bucket AND q.version_no=i.version_no AND q.stage_version_id IS NOT DISTINCT FROM i.stage_version_id
      AND q.latest_media_at IS NOT DISTINCT FROM i.latest_media_at`,
        [m.batch_id],
      )
  })
}
