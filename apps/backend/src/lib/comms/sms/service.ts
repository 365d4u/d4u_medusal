import { createHash, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  analyzeSmsText,
  DEFAULT_SMS_HOSTS,
  CommsKey,
  CommsVariables,
  SmsPhone,
  SmsProvider,
} from '../../../shared/contracts/comms'
import { enqueueWebsiteJob, websiteTransaction } from '../../../worker/enqueue'
import { adapter, TelnyxSmsAdapter, type SmsRuntime, type WebhookEvent } from './adapters'
import { resolveSmsRoute, type SmsRoute } from './routing'
import { idempotencyKey } from './outbound'
import { readTemplate, smsRuntime, suppress } from '../store'
import { CommsError, defaultTemplate, renderTemplate } from '../registry'
import { TrackingKeyError } from '../../tracking/envelope'
import { maskRecipient } from '../log'

export const SMS_TASK = 'comms.send_sms'
const payload = z.strictObject({
  id: z.uuid(),
  variables: CommsVariables,
  dry_run: z.boolean(),
  provider_override: SmsProvider.optional(),
})
const request = z.strictObject({
  template_key: CommsKey,
  recipient: SmsPhone,
  order_no: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional(),
  variables: CommsVariables.default({}),
  idempotency_key: z.string().min(1).max(200),
  dry_run: z.boolean().default(false),
  provider_override: SmsProvider.optional(),
  is_test: z.boolean().default(false),
})

// Only the job carries substitution values. The durable log never includes the message body.
export async function enqueueSms(db: Pool | PoolClient, input: z.input<typeof request>, id = randomUUID()) {
  const m = request.parse(input)
  defaultTemplate('sms', m.template_key)
  return websiteTransaction(db, async (tx) => {
    const {
      rows: [row],
    } = await tx.query(
      `INSERT INTO d4u_comms_delivery_log AS l
   (id,channel,template_key,recipient,recipient_masked,order_no,provider,status,is_test,idempotency_key)
   VALUES($1,'sms',$2,$3,$4,$5,'pending','queued',$6,$7)
   ON CONFLICT(idempotency_key) DO UPDATE SET idempotency_key=l.idempotency_key RETURNING id,status,error_code`,
      [
        id,
        m.template_key,
        m.recipient,
        maskRecipient(m.recipient),
        m.order_no,
        m.is_test,
        'sms:' + createHash('sha256').update(m.idempotency_key).digest('hex'),
      ],
    )
    if (row.id === id)
      await enqueueWebsiteJob(
        tx,
        SMS_TASK,
        { id, variables: m.variables, dry_run: m.dry_run, provider_override: m.provider_override },
        {
          jobKey: SMS_TASK + ':' + id,
          maxAttempts: 5,
          jobKeyMode: 'unsafe_dedupe',
        },
      )
    return row
  })
}
function forceDryRun(to: string) {
  if (process.env.BUSINESS_ENVIRONMENT === 'production') return false
  const allow = process.env.COMMS_TEST_SMS_ALLOWLIST?.split(',').map((v) => v.trim()) ?? []
  return process.env.BUSINESS_ENVIRONMENT !== 'test' || !allow.includes(to)
}
export async function sendSmsJob(db: Pool, input: unknown, lastAttempt = false) {
  const job = payload.parse(input)
  const prepared = await websiteTransaction(db, async (tx) => {
    const {
      rows: [row],
    } = await tx.query("SELECT * FROM d4u_comms_delivery_log WHERE id=$1 AND channel='sms' FOR UPDATE", [job.id])
    if (!row || row.status !== 'queued') return
    const to: string = row.recipient
    let config: SmsRuntime
    try {
      config = await smsRuntime(tx)
    } catch (error) {
      if (!(error instanceof TrackingKeyError)) throw error
      await tx.query(
        "UPDATE d4u_comms_delivery_log SET status='failed',error_code='configuration_unavailable',updated_at=now() WHERE id=$1",
        [job.id],
      )
      return
    }
    const mode =
      config.provider_mode === 'disabled'
        ? 'disabled'
        : job.dry_run || forceDryRun(to)
          ? 'dry_run'
          : config.provider_mode === 'telnyx' || config.provider_mode === 'zernio'
            ? (job.provider_override ?? config.provider_mode)
            : config.provider_mode
    async function end(status: string, reason: string, count?: number) {
      await tx.query(
        `UPDATE d4u_comms_delivery_log SET status=$2,error_code=$3,provider=$4,segment_count=$5,updated_at=now() WHERE id=$1`,
        [job.id, status, reason, mode, count],
      )
    }
    // A worker died between submission and persistence. A second send is unsafe.
    if (row.meta_json.submitting) {
      if (Date.now() - row.updated_at.getTime() < 30000) throw new Error('Submission already in progress')
      return end('failed', 'submission_unknown')
    }
    if (mode === 'disabled') return end('skipped', 'channel_disabled')
    // An in-flight retry must never switch between CRM and a direct transport.
    if (row.provider !== 'pending' && row.provider !== mode && mode !== 'dry_run')
      return end('skipped', 'provider_changed')
    const template = await readTemplate(tx, 'sms', row.template_key)
    if (!template.enabled) return end('skipped', 'template_disabled')
    if (row.meta_json.template_version !== undefined && row.meta_json.template_version !== template.version)
      return end('skipped', 'template_changed')
    if (config.us_ca_only && !/^\+1\d{10}$/.test(to)) return end('skipped', 'non_us_ca_number')
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['comms:rate:' + to])
    if ((await tx.query('SELECT 1 FROM d4u_comms_sms_suppression WHERE phone_e164=$1', [to])).rows.length)
      return end('suppressed', 'sms_suppressed')
    let text: string
    try {
      text = renderTemplate(template, job.variables).text
    } catch (error) {
      if (error instanceof CommsError) return end('failed', error.code)
      throw error
    }
    const allowed_link_hosts =
      row.template_key === 'sms_order_shipped'
        ? config.allowed_link_hosts.filter((h) => DEFAULT_SMS_HOSTS.includes(h))
        : config.allowed_link_hosts
    const analysis = analyzeSmsText(text, { allowed_link_hosts })
    const count = analysis.segment_count
    const invalid = analysis.errors[0] ?? analysis.warnings[0]
    if (invalid) return end('failed', invalid, count)
    const recent = await tx.query(
      `SELECT 1 FROM d4u_comms_delivery_log WHERE channel='sms' AND recipient=$1 AND id<>$2
   AND updated_at>now()-interval '60 seconds' AND (status IN ('sent','delivered','dry_run') OR meta_json->>'submitting'='true') LIMIT 1`,
      [to, job.id],
    )
    if (recent.rows.length) return end('skipped', 'rate_limited', count)
    // Pin the active CRM attempt before I/O. A retry after failover must reuse :fb1.
    const routes =
      mode === 'crm_gateway' ? resolveSmsRoute(row.template_key, config, job.provider_override) : []
    const previous = row.meta_json
    const resumed = mode === 'crm_gateway' && previous.via === 'crm_gateway'
    const route: SmsRoute | undefined = resumed
      ? { provider: previous.provider, channelAccountId: previous.channelAccountId ?? undefined }
      : routes[0]
    const fallback = resumed && !!previous.fallbackReason
    const message = {
      id: job.id,
      to,
      text,
      templateKey: row.template_key as string,
      orderNo: row.order_no ?? undefined,
      route,
      fallback,
    }
    const meta = {
      submitting: true,
      template_version: template.version,
      static: !Object.keys(job.variables).length,
      provider_override: job.provider_override,
      ...(route && {
        via: mode,
        ...route,
        idempotencyKey: idempotencyKey(message),
        primaryProvider: previous.primaryProvider ?? route.provider,
        fallbackReason: previous.fallbackReason,
      }),
    }
    await tx.query(
      `UPDATE d4u_comms_delivery_log SET provider=$2,segment_count=$3,updated_at=now(),meta_json=$4 WHERE id=$1`,
      [job.id, mode, count, meta],
    )
    const next = !fallback && routes[1]?.provider !== route?.provider ? routes[1] : undefined
    return { mode, config, message, next }
  })
  if (!prepared) return
  const { mode, config, message, next } = prepared
  const { to } = message
  const sender = adapter(mode, config)
  let result = await sender.send(message)
  if (next && 'error' in result && result.retryable) {
    const second = { ...message, route: next, fallback: true }
    const meta = {
      ...next,
      channelAccountId: next.channelAccountId ?? null,
      fallbackReason: result.error,
      idempotencyKey: idempotencyKey(second),
    }
    // A concurrent CRM callback may already have finalized the first submission.
    const claimed = await db.query(
      `UPDATE d4u_comms_delivery_log SET meta_json=meta_json||$2::jsonb,updated_at=now()
       WHERE id=$1 AND status='queued' AND NOT EXISTS
       (SELECT 1 FROM d4u_comms_sms_suppression WHERE phone_e164=$3) RETURNING id`,
      [job.id, meta, to],
    )
    result = claimed.rowCount ? await sender.send(second) : { error: 'sms_suppressed', retryable: false }
  }
  const failure = 'error' in result ? result : null
  const retry = failure?.retryable && !lastAttempt
  const status = failure
    ? retry
      ? 'queued'
      : failure.error === 'carrier_opt_out' || failure.error === 'sms_suppressed'
        ? 'suppressed'
        : 'failed'
    : mode === 'dry_run'
      ? 'dry_run'
      : 'sent'
  const persisted = await websiteTransaction(db, async (tx) => {
    const saved = await tx.query(
      `UPDATE d4u_comms_delivery_log SET status=$2,provider_message_id=$3,error_code=$4,
   meta_json=(meta_json-'submitting')||$5::jsonb,updated_at=now() WHERE id=$1 AND status='queued'`,
      [
        job.id,
        status,
        'messageId' in result ? result.messageId : null,
        failure?.error ?? null,
        'sendCommandId' in result ? { sendCommandId: result.sendCommandId } : {},
      ],
    )
    if (failure?.error === 'carrier_opt_out') await suppress(tx, to, 'carrier_opt_out', mode)
    return saved.rowCount
  })
  if (persisted && retry) throw new Error('SMS provider temporarily unavailable')
}

export async function telnyxWebhook(db: Pool, raw: Buffer, timestamp: string, signature: string) {
  const config = await smsRuntime(db)
  const provider = new TelnyxSmsAdapter(config)
  if (!config.webhook_enabled || !provider.verifyWebhook(raw, timestamp, signature))
    throw new CommsError('invalid_signature', 401)
  let event: WebhookEvent
  try {
    event = provider.parseWebhook(raw)
  } catch {
    throw new CommsError('invalid_webhook')
  }
  if (event.kind === 'stop') await suppress(db, event.phone, 'stop', 'telnyx')
  if (event.kind === 'delivery') {
    await db.query(
      `UPDATE d4u_comms_delivery_log SET status=$2,error_code=CASE WHEN $2='failed' THEN 'delivery_failed' END,updated_at=now()
   WHERE channel='sms' AND provider='telnyx' AND provider_message_id=$1 AND status IN ('queued','sent') AND status<>$2`,
      [event.id, event.status],
    )
  }
  return { event: event.kind }
}
