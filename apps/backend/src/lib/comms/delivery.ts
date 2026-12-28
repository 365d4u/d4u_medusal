import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { CommsLogQuery, CommsTestSend, SmsSuppressionQuery } from '../../shared/contracts/comms'
import { sendOutboxMail, smtpFailure } from '../mail-outbox'
import { websiteTransaction } from '../../worker/enqueue'
import { readTemplate } from './store'
import { enqueueSms } from './sms/service'
import { CommsError, defaultTemplate } from './registry'
import { preview } from './preview'
import { maskRecipient } from './log'

// Retrying arbitrary production envelopes would bypass live payment/contact checks.
// Only known rejections whose inputs can be rebuilt without saving secrets are replayable.
const retryable = `status='failed' AND template_key<>'account_auth_code' AND meta_json->>'static'='true'
 AND (meta_json->>'template_version')::int=coalesce(
   (SELECT version FROM d4u_comms_template t WHERE t.channel=d4u_comms_delivery_log.channel AND t.template_key=d4u_comms_delivery_log.template_key),0)
 AND NOT (meta_json ? 'retry_id') AND (channel='sms' AND error_code IN ('provider_unavailable','provider_not_configured')
 OR channel='email' AND is_test AND error_code='smtp_rejected')`
export async function logs(db: Pool, query: unknown) {
  const f = CommsLogQuery.parse(query)
  const where = `WHERE ($1::text IS NULL OR channel=$1) AND ($2::text IS NULL OR template_key=$2)
  AND ($3::text IS NULL OR status=$3) AND ($4::text IS NULL OR order_no=$4) AND ($5::boolean IS NULL OR is_test=$5)
  AND ($6::timestamptz IS NULL OR created_at>=$6) AND ($7::timestamptz IS NULL OR created_at<$7)
  AND ($8::text IS NULL OR id::text=$8 OR order_no=$8 OR recipient=$8 OR provider_message_id=$8 OR recipient_masked ILIKE '%'||$8||'%')`
  const args = [f.channel, f.template_key, f.status, f.order_no, f.is_test, f.from, f.to, f.q]
  const { rows } = await db.query(
    `SELECT id,channel,template_key,recipient_masked,order_no,provider,provider_message_id,status,
  error_code,error_message,segment_count,is_test,created_at,updated_at,coalesce((${retryable}),false) AS can_retry
  FROM d4u_comms_delivery_log ${where} ORDER BY created_at DESC,id DESC LIMIT $9 OFFSET $10`,
    [...args, f.limit, f.offset],
  )
  const {
    rows: [{ count }],
  } = await db.query('SELECT count(*)::int AS count FROM d4u_comms_delivery_log ' + where, args)
  return { logs: rows, count, limit: f.limit, offset: f.offset }
}
export async function suppressions(db: Pool, query: unknown) {
  const { limit, offset, q } = SmsSuppressionQuery.parse(query)
  const where = "FROM d4u_comms_sms_suppression WHERE $1::text IS NULL OR phone_e164 LIKE '%'||$1||'%'"
  const { rows } = await db.query(
    'SELECT * ' + where + ' ORDER BY created_at DESC,phone_e164 LIMIT $2 OFFSET $3',
    [q, limit, offset],
  )
  const {
    rows: [{ count }],
  } = await db.query('SELECT count(*)::int AS count ' + where, [q])
  return { suppressions: rows, count, limit, offset }
}
export async function testSend(db: Pool, input: unknown, id = randomUUID()) {
  const m = CommsTestSend.parse(input)
  const template = await readTemplate(db, m.channel, m.template_key)
  const message = preview(template, m.variables)
  if (m.channel === 'sms') {
    const variables = { ...m.variables }
    if (m.template_key === 'sms_order_shipped') variables.TRACKING_URL ??= 'https://www.365d4u.com/track'
    if (m.template_key === 'sms_customer_support_reply') variables.MESSAGE ??= 'We have received your request.'
    return enqueueSms(db, {
      recipient: m.recipient,
      template_key: m.template_key,
      dry_run: m.dry_run,
      variables,
      idempotency_key: 'test:' + id,
      is_test: true,
    })
  }
  const status = !template.enabled ? 'skipped' : m.dry_run ? 'dry_run' : 'queued'
  const result = { id, status, error_code: template.enabled ? null : 'template_disabled' }
  await db.query(
    `INSERT INTO d4u_comms_delivery_log(id,channel,template_key,recipient,recipient_masked,provider,status,error_code,is_test,meta_json)
  VALUES($1,'email',$2,$3,$4,'smtp',$5,$6,true,$7)`,
    [
      id,
      m.template_key,
      m.recipient,
      maskRecipient(m.recipient),
      status,
      result.error_code,
      JSON.stringify({ static: !Object.keys(m.variables).length, template_version: template.version }),
    ],
  )
  if (status !== 'queued') return result
  let error: string | null = null
  try {
    await sendOutboxMail({ ...message, messageId: '<' + id + '@365d4u.com>' }, m.recipient)
  } catch (e) {
    error = smtpFailure(e)?.state === 'rejected' ? 'smtp_rejected' : 'smtp_unconfirmed'
  }
  const final = error ? 'failed' : 'sent'
  await db
    .query('UPDATE d4u_comms_delivery_log SET status=$2,error_code=$3,updated_at=now() WHERE id=$1', [
      id,
      final,
      error,
    ])
    .catch(() => {})
  return { id, status: final, error_code: error }
}
export async function retry(db: Pool, id: string) {
  const retryId = randomUUID()
  const claimed = await websiteTransaction(db, async (tx) => {
    const {
      rows: [r],
    } = await tx.query(
      `UPDATE d4u_comms_delivery_log SET meta_json=meta_json||jsonb_build_object('retry_id',$2::text),
  updated_at=now() WHERE id=$1 AND ${retryable}
  RETURNING *`,
      [id, retryId],
    )
    if (!r || defaultTemplate(r.channel, r.template_key).category === 'auth_security')
      throw new CommsError('unsafe_retry', 409)
    if (r.channel === 'sms')
      return enqueueSms(
        tx,
        {
          template_key: r.template_key,
          recipient: r.recipient,
          order_no: r.order_no ?? undefined,
          is_test: r.is_test,
          idempotency_key: 'retry:' + id,
        },
        retryId,
      )
    return { channel: 'email', template_key: r.template_key, recipient: r.recipient, dry_run: false }
  })
  if ('id' in claimed) return claimed
  return testSend(db, claimed, retryId)
}
