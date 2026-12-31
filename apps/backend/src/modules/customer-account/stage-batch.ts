import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  medusaOutboundRequest,
  adminOrderProgressNoticeRequest,
  stageBatchRequest,
  stageBatchPreviewRequest,
  stageBatchResponse,
  mapStageBucketToCrmStage,
  stageEmailDelivery,
  stageBatchPreviewResponse,
} from '../../shared/contracts'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import {
  listProgressNotices,
  noticeCustomerNo,
  noticeContext,
  noticeStatus,
  recipientMode,
} from './progress-notice-read'
import { billingOwner } from './progress-owner'
import { noticeAttachments, selectedMedia } from './progress-notice-media'
import { enqueueLiveChatOutboundNotice, progressNoticeOrigin } from './live-chat-outbound'
import { issueProgressLink } from './order-progress'
import { isStageShortUrl } from '../../lib/stage-short-link'
import { publicStageLink, stageLink, digest } from './stage-links'
import { queueMail, sealedUrl } from './stage-mail'

async function emails(db: Connection, key: 'order_id' | 'batch_id', id: string) {
  const { rows } = await db.query(
    `SELECT e.id,e.batch_id,e.status,e.recipient_email,e.email_edited,e.attempt_count,
    e.last_error,e.created_at,e.sent_at,e.operator_name FROM d4u_stage_notice_email_outbox e
    WHERE e.batch_id IN (SELECT batch_id FROM d4u_stage_notice_batch_item WHERE ${key}=$1) ORDER BY e.created_at DESC`,
    [id],
  )
  return rows.map((r) =>
    stageEmailDelivery.parse({
      ...r,
      created_at: r.created_at.toISOString(),
      sent_at: r.sent_at?.toISOString() ?? null,
    }),
  )
}
async function details(db: Connection, id: string) {
  const data = await listProgressNotices(db, id)
  const ctx = await noticeContext(db, id)
  const billing = ctx.root ? (await billingOwner(db, ctx.root))?.customer_email : null
  const default_email = billing || ctx.accounts[0]?.email || null
  const {
    rows: [schema],
  } = await db.query(`SELECT to_regclass('public.d4u_comms_template') templates,
    to_regclass('public.d4u_stage_notice_email_outbox') outbox`)
  const enabled =
    !!schema.outbox &&
    !!schema.templates &&
    (
      await db.query(
        "SELECT enabled FROM d4u_comms_template WHERE channel='email' AND template_key='order_progress_notice'",
      )
    ).rows[0]?.enabled !== false
  return {
    customer: noticeCustomerNo(ctx),
    data: {
      ...data,
      email_notification: {
        default_email,
        default_email_source: billing ? 'billing' : default_email ? 'account' : 'none',
        template_enabled: enabled,
        can_send_email_only: enabled && data.recipient_resolution.fallback_track_eligible,
      },
      email_deliveries: schema.outbox ? await emails(db, 'order_id', id) : [],
    },
  }
}
export async function singleDetails(db: Connection, id: string) {
  return (await details(db, id)).data
}
async function preview(db: Connection, ids: string[]) {
  const entries = await Promise.all(ids.map((id) => details(db, id)))
  const customer_no = entries[0].customer
  if (!customer_no || entries.some((e) => e.customer !== customer_no))
    throw new AccountError(409, 'CROSS_CUSTOMER_NOT_ALLOWED')
  const items = entries.map((e) => e.data)
  const accounts = items[0].recipient_resolution.accounts.filter((a) =>
    items.every((i) => i.recipient_resolution.accounts.some((b) => a.medusa_customer_id === b.medusa_customer_id)),
  )
  const fallback_track_eligible = items.every((i) => i.recipient_resolution.fallback_track_eligible)
  const info = items[0].email_notification
  return {
    customer_no,
    items,
    recipient_resolution: {
      accounts,
      mode: recipientMode(accounts),
      fallback_track_eligible,
      recommended_medusa_customer_id: accounts[0]?.medusa_customer_id ?? null,
    },
    email_notification: { ...info, can_send_email_only: info.template_enabled && fallback_track_eligible },
  }
}
export async function previewBatch(db: Connection, body: unknown) {
  return stageBatchPreviewResponse.parse(await preview(db, stageBatchPreviewRequest.parse(body).order_ids))
}
// The shared schema still describes the original bearer URL.
const publicBatchResponse = stageBatchResponse.extend({
  notice_url: stageBatchResponse.shape.notice_url.or(z.string().refine(isStageShortUrl)),
})
export async function batchStatus(db: Connection, id: string, deduplicated = false) {
  const { rows } = await db.query(
    `SELECT i.order_id,i.order_no,i.stage_bucket,i.version_no,i.live_chat_delivery_id delivery_id,d.status
    FROM d4u_stage_notice_batch_item i LEFT JOIN d4u_live_chat_outbound_delivery d ON d.id=i.live_chat_delivery_id
    WHERE i.batch_id=$1 ORDER BY i.sort_order`,
    [id],
  )
  if (!rows.length) throw new AccountError(404, 'BATCH_NOT_FOUND')
  const items = rows.map((i) => ({ ...i, status: i.status ? noticeStatus(i.status) : null }))
  const email_delivery = (await emails(db, 'batch_id', id))[0] ?? null
  const states = [...items.map((i) => i.status), email_delivery?.status].filter(Boolean)
  const status =
    ['uncertain', 'cancelled', 'failed'].find((s) => states.includes(s as (typeof states)[number])) ??
    (states.every((s) => s === 'sent') ? 'sent' : 'pending')
  const link = items.every((i) => i.status === 'sent') ? await stageLink(db, id, 'read') : null
  return publicBatchResponse.parse({
    batch_id: id,
    items,
    email_delivery,
    status,
    deduplicated,
    notice_url: null,
    notice_expires_at: null,
    summary_sms_text: null,
    ...await publicStageLink(link),
  })
}

type Actor = { operator_user_id: string; operator_name: string | null }
export async function submitStage(work: AccountWork, body: unknown, actor: Actor, single?: string) {
  const input = single
    ? (() => {
        const {
          request_id,
          send_live_chat,
          send_email,
          medusa_customer_id,
          recipient_email,
          create_notice_link,
          ...item
        } = adminOrderProgressNoticeRequest.parse(body)
        return {
          request_id,
          send_live_chat,
          send_email,
          medusa_customer_id,
          recipient_email,
          items: [{ ...item, order_id: single }],
        }
      })()
    : stageBatchRequest.parse(body)
  const { items, send_live_chat: chat = true, send_email: mail = false } = input
  const customer = chat ? input.medusa_customer_id : null
  const hash = digest(JSON.stringify([items, chat, mail, customer, input.recipient_email]))
  const request = input.request_id ?? hash
  await work.lock('stage:' + request)
  const {
    rows: [prior],
  } = await work.query('SELECT id,request_digest FROM d4u_stage_notice_batch WHERE request_id=$1', [request])
  if (prior) {
    if (prior.request_digest !== hash) throw new AccountError(409, 'IDEMPOTENCY_CONFLICT')
    return batchStatus(work, prior.id, true)
  }
  const initial = await preview(
    work,
    items.map((i) => i.order_id),
  )
  if (chat && !initial.recipient_resolution.accounts.some((a) => a.medusa_customer_id === customer))
    throw new AccountError(422, 'INVALID_NOTICE_RECIPIENT')
  if (
    (mail || !single) &&
    !(process.env.TRACKING_CONFIG_ENCRYPTION_KEY?.trim() || process.env.STAFF_IAM_SESSION_SECRET?.trim())
  )
    throw new AccountError(503, 'NOTICE_SECRET_UNAVAILABLE')
  const prepared = await Promise.all(
    items.map(async (i) => {
      const { media_at } = await noticeContext(work, i.order_id)
      const files = await selectedMedia(work, i.order_id, i)
      return {
        media_at,
        files,
        attachments: chat
          ? await noticeAttachments(files)
          : files.map((f) => ({ url: f.url, kind: f.media_type })),
      }
    }),
  )
  const batchId = await work.transaction(async (tx) => {
    const ids = items.map((i) => i.order_id)
    await tx.query('SELECT id FROM d4u_order WHERE id=ANY($1) ORDER BY id FOR UPDATE', [ids])
    const {
      customer_no,
      items: orders,
      email_notification: info,
      recipient_resolution: rec,
    } = await preview(tx, ids)
    if (
      initial.customer_no !== customer_no ||
      (mail && initial.email_notification.default_email !== info.default_email)
    )
      throw new AccountError(409, 'OWNER_CHANGED')
    if (chat && !rec.accounts.some((a) => a.medusa_customer_id === customer))
      throw new AccountError(422, 'INVALID_NOTICE_RECIPIENT')
    if (mail && !info.template_enabled) throw new AccountError(409, 'TEMPLATE_DISABLED')
    if (!chat && !info.can_send_email_only) throw new AccountError(422, 'TRACK_UNAVAILABLE')
    const address = mail
      ? z
          .email()
          .max(320)
          .parse(input.recipient_email ?? info.default_email)
      : null
    const edited = !!address && address !== info.default_email
    const batch = randomUUID()
    const track = chat
      ? null
      : await issueProgressLink(
          tx,
          {
            items: items.map((i) => ({ order_id: i.order_id, amount_cents: 0, focus_stage: i.stage_bucket })),
            created_by: actor.operator_user_id,
            ttl_days: 7,
            create_short_link: true,
          },
          undefined,
          undefined,
          true,
        )
    await tx.query(
      `INSERT INTO d4u_stage_notice_batch(id,request_id,request_digest,customer_no,medusa_customer_id,mode,
      send_live_chat,send_email,default_email,recipient_email,email_edited,operator_user_id,operator_name,track_link_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        batch,
        request,
        hash,
        customer_no,
        customer,
        single ? 'single' : 'batch',
        chat,
        mail,
        info.default_email,
        address,
        edited,
        actor.operator_user_id,
        actor.operator_name,
        track?.id,
      ],
    )
    const sections: Record<string, unknown>[] = []
    for (const [n, i] of items.entries()) {
      const { order_id, stage_bucket, version_no, text } = i
      const { files, attachments, media_at } = prepared[n]
      if (
        !isDeepStrictEqual(files, await selectedMedia(tx, order_id, i, true)) ||
        media_at !== (await noticeContext(tx, order_id)).media_at
      )
        throw new AccountError(409, 'NOTICE_MEDIA_CHANGED')
      const order_no = orders[n].order.order_no
      let delivery: string | null = null
      if (customer) {
        const message = medusaOutboundRequest.parse({
          medusa_customer_id: customer,
          automation_origin: progressNoticeOrigin,
          idempotency_key: progressNoticeOrigin + ':' + digest(batch + ':' + order_id),
          text,
          attachments,
          metadata: { order_no, stage: mapStageBucketToCrmStage(stage_bucket), version: version_no },
        })
        const result = await enqueueLiveChatOutboundNotice(tx, { order_id, ...message })
        delivery = result.deliveryId
        await tx.query(
          'UPDATE d4u_live_chat_outbound_delivery SET operator_user_id=$2,operator_name=$3 WHERE id=$1',
          [delivery, actor.operator_user_id, actor.operator_name],
        )
        await tx.query(
          `UPDATE d4u_order_progress_queue SET latest_chat_delivery_id=$2,updated_at=now()
          WHERE order_id=$1 AND status='pending' AND notify_bucket=$3 AND version_no=$4
          AND latest_media_at IS NOT DISTINCT FROM $5::timestamptz`,
          [order_id, delivery, stage_bucket, version_no, media_at],
        )
      }
      await tx.query(
        `INSERT INTO d4u_stage_notice_batch_item(id,batch_id,sort_order,order_id,order_no,stage_bucket,
        version_no,stage_version_id,latest_media_at,message_text,media_snapshot_json,live_chat_delivery_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT stage_version_id FROM d4u_order_stage_media
          WHERE order_id=$4 AND gallery_kind=$6 AND version_no=$7 AND id=$12),$8,$9,$10,$11)`,
        [
          randomUUID(),
          batch,
          n,
          order_id,
          order_no,
          stage_bucket,
          version_no,
          media_at,
          text,
          JSON.stringify(attachments),
          delivery,
          files[0].id,
        ],
      )
      sections.push({
        ...i,
        order_no,
        medusa_customer_id: customer,
        message_text: text,
        media_snapshot_json: attachments,
      })
    }
    if (mail) {
      const id = randomUUID()
      await tx.query(
        `INSERT INTO d4u_stage_notice_email_outbox(id,idempotency_key,batch_id,order_id,customer_no,
        recipient_email,default_email,email_edited,link_mode,payload_snapshot_json,sealed_link_url,status,operator_user_id,operator_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          id,
          'stage:' + batch,
          batch,
          single,
          customer_no,
          address,
          info.default_email,
          edited,
          chat ? 'live_chat_notice' : 'track',
          JSON.stringify(sections),
          track ? sealedUrl(id, track.short_url || track.track_url, track.deferredShortLink) : null,
          chat ? 'waiting_live_chat' : 'queued',
          actor.operator_user_id,
          actor.operator_name,
        ],
      )
      if (track) await queueMail(tx, id)
    }
    return batch
  })
  return batchStatus(work, batchId)
}
