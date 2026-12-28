import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { CrmSmsStatusWebhookSchema, type CrmSmsStatusWebhook } from '../../../shared/contracts/comms'
import { websiteTransaction } from '../../../worker/enqueue'
import { TrackingKeyError } from '../../tracking/envelope'
import { CommsError } from '../registry'
import { smsRuntime, suppress } from '../store'

export function verifyCrmSignature(raw: Buffer, timestamp: string, signature: string, secret?: string) {
  if (
    !secret ||
    !raw.length ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
    !/^sha256=[a-fA-F0-9]{64}$/.test(signature)
  )
    return false
  const expected = createHmac('sha256', secret)
    .update(timestamp + '.')
    .update(raw)
    .digest()
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))
}

// A deleted suppression cannot remember a newer START. Keep one private cursor per
// phone in the existing key/value table, including for phones with no delivery log.
async function consent(tx: PoolClient, event: CrmSmsStatusWebhook) {
  const phone = event.eventType === 'sms.status' ? event.toPhone : event.phone
  const key = 'crm_sms_consent:' + createHash('sha256').update(phone).digest('hex')
  const claimed = await tx.query(
    `INSERT INTO d4u_comms_channel_config AS c(config_key,config_json)
     VALUES ($1,jsonb_build_object('at',$2::text,'ids',jsonb_build_array($3::text)))
     ON CONFLICT(config_key) DO UPDATE SET
       config_json=jsonb_build_object('at',$2::text,'ids',(c.config_json->'ids')||jsonb_build_array($3::text)),
       updated_at=now(), version=c.version+1
     WHERE (c.config_json->>'at')::timestamptz <= $2::timestamptz
       AND NOT ((c.config_json->'ids') ? $3::text) RETURNING config_key`,
    [key, event.occurredAt, event.eventId],
  )
  if (!claimed.rowCount) return
  if (event.eventType === 'sms.opt_in') {
    await tx.query(
      `DELETE FROM d4u_comms_sms_suppression WHERE phone_e164=$1 AND reason IN ('stop','carrier_opt_out')`,
      [phone],
    )
  } else if (event.eventType === 'sms.opt_out') {
    await suppress(tx, phone, 'stop', 'crm_webhook', event.keyword)
  } else {
    await suppress(tx, phone, 'carrier_opt_out', 'crm_webhook')
  }
}

type Status = Extract<CrmSmsStatusWebhook, { eventType: 'sms.status' }>
async function updateStatus(tx: PoolClient, event: Status) {
  const match = /^medusa_comms:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?::fb1)?$/i.exec(
    event.idempotencyKey,
  )
  const {
    rows: [row],
  } = await tx.query(
    `SELECT id,status,meta_json FROM d4u_comms_delivery_log
     WHERE channel='sms' AND provider='crm_gateway' AND recipient=$1
       AND (id=$2::uuid OR provider_message_id IN ($3,$4))
     ORDER BY (id=$2::uuid) DESC LIMIT 1 FOR UPDATE`,
    [event.toPhone, match?.[1], event.messageId, event.sendCommandId],
  )
  if (!row) return
  const meta = row.meta_json
  // A delayed result for the original command must not finalize the fallback.
  if (
    (match && meta.idempotencyKey && meta.idempotencyKey !== event.idempotencyKey) ||
    (meta.provider && meta.provider !== event.provider) ||
    (meta.sendCommandId && meta.sendCommandId !== event.sendCommandId) ||
    meta.eventIds?.includes(event.eventId)
  )
    return
  if (
    row.status === 'delivered' ||
    !['queued', 'sent', 'failed'].includes(row.status) ||
    (row.status === 'failed' && event.status === 'sent') ||
    (meta.occurredAt &&
      Date.parse(meta.occurredAt) > Date.parse(event.occurredAt) &&
      event.status !== 'delivered')
  )
    return
  const failed = event.status === 'failed'
  await tx.query(
    `UPDATE d4u_comms_delivery_log SET status=$2,error_code=$3,error_message=$4,
     provider_message_id=$5,meta_json=(meta_json-'submitting')||$6::jsonb,updated_at=now()
     WHERE id=$1`,
    [
      row.id,
      event.status,
      failed ? (event.failureCode ?? 'delivery_failed') : null,
      failed ? event.failureMessage : null,
      event.messageId,
      {
        via: 'crm_gateway',
        provider: event.provider,
        channelAccountId: event.channelAccountId ?? meta.channelAccountId,
        sendCommandId: event.sendCommandId,
        eventId: event.eventId,
        occurredAt: event.occurredAt,
        eventIds: [...(meta.eventIds ?? []), event.eventId],
      },
    ],
  )
}

export async function crmStatusWebhook(db: Pool, raw: Buffer, timestamp: string, signature: string) {
  let secret: string | undefined
  try {
    secret = (await smsRuntime(db)).crm_webhook_secret
  } catch (error) {
    if (!(error instanceof TrackingKeyError)) throw error
  }
  if (!verifyCrmSignature(raw, timestamp, signature, secret)) throw new CommsError('invalid_signature', 401)
  let event: CrmSmsStatusWebhook
  try {
    event = CrmSmsStatusWebhookSchema.parse(JSON.parse(raw.toString('utf8')))
  } catch {
    throw new CommsError('invalid_webhook')
  }
  await websiteTransaction(db, async (tx) => {
    if (event.eventType === 'sms.status') await updateStatus(tx, event)
    if (
      event.eventType !== 'sms.status' ||
      event.optedOut ||
      event.failureCode === 'OUTBOUND_RECIPIENT_OPTED_OUT'
    )
      await consent(tx, event)
  })
  return { ok: true }
}
