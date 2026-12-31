import { shortenStageNoticeUrl } from '../../lib/stage-short-link'
import { isDeepStrictEqual } from 'node:util'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { noticeGuestAnchor } from '../../shared/contracts/live-chat-outbound'
import { checkedOrigin } from '../../lib/short-links'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { createChatNoticeLink, ownsOrder, progressNoticeOrigin } from './live-chat-outbound'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export const publicSite = () => checkedOrigin(process.env.STOREFRONT_PUBLIC_ORIGIN || 'https://www.365d4u.com')
function batchToken(id: string) {
  const key = process.env.TRACKING_CONFIG_ENCRYPTION_KEY?.trim() || process.env.STAFF_IAM_SESSION_SECRET?.trim()
  if (!key) throw new AccountError(503, 'NOTICE_SECRET_UNAVAILABLE')
  return createHmac('sha256', key)
    .update('stage-notice/batch/v1/' + id)
    .digest('base64url')
}
const anchorsSql = `SELECT i.order_id,i.order_no,d.id delivery_id,d.chat_message_id,d.chat_external_message_id
  FROM d4u_stage_notice_batch_item i JOIN d4u_live_chat_outbound_delivery d
    ON d.id=i.live_chat_delivery_id AND d.order_id=i.order_id
  WHERE i.batch_id=$1 AND d.medusa_customer_id=$2 AND d.automation_origin=$3 AND d.status='sent'
    AND d.chat_external_message_id='wlc_sys_'||encode(sha256(convert_to(d.idempotency_key,'UTF8')),'hex')
    AND d.sent_at IS NOT NULL AND d.payload_snapshot_json->>'medusa_customer_id'=$2
    AND d.payload_snapshot_json->>'idempotency_key'=d.idempotency_key
    AND d.payload_snapshot_json->>'automation_origin'=$3 ORDER BY i.sort_order`

export async function loadBatchAnchor(db: Connection, hash: string, lock = false) {
  if (!(await db.query("SELECT to_regclass('public.d4u_chat_notice_batch_link') ok")).rows[0]?.ok) return
  const {
    rows: [r],
  } = await db.query(
    `SELECT l.*,c.email,least(l.created_at+interval '72 hours',l.expires_at) guest_expires_at,
    l.expires_at<=clock_timestamp() expired FROM d4u_chat_notice_batch_link l JOIN customer c
    ON c.id=l.medusa_customer_id AND c.has_account AND c.deleted_at IS NULL
    JOIN d4u_stage_notice_batch b ON b.id=l.batch_id AND b.medusa_customer_id=l.medusa_customer_id
    WHERE l.token_hash=$1 AND l.automation_origin=$2 ${lock ? 'FOR SHARE OF l,c,b' : ''}`,
    [hash, progressNoticeOrigin],
  )
  if (!r) return
  const { rows } = await db.query(anchorsSql + (lock ? ' FOR SHARE OF i,d' : ''), [
    r.batch_id,
    r.medusa_customer_id,
    progressNoticeOrigin,
  ])
  if (
    !isDeepStrictEqual(rows, r.anchor_items_json) ||
    Number(
      (await db.query('SELECT count(*) n FROM d4u_stage_notice_batch_item WHERE batch_id=$1', [r.batch_id]))
        .rows[0].n,
    ) !== rows.length
  )
    return
  for (const i of rows) if (!(await ownsOrder(db, i.order_id, r.medusa_customer_id))) return
  const first = rows[0]
  const anchor = noticeGuestAnchor.safeParse({
    medusa_customer_id: r.medusa_customer_id,
    anchor_scope: 'batch',
    anchor_message_id: first?.chat_message_id,
    external_message_id: first?.chat_external_message_id,
    anchor_messages: rows.map((i) => ({
      message_id: i.chat_message_id,
      external_message_id: i.chat_external_message_id,
      order_no: i.order_no,
    })),
  })
  if (!anchor.success) return
  return {
    id: String(r.id),
    order_id: String(first.order_id),
    anchor: anchor.data,
    anchor_message_id: first.chat_message_id,
    message_id: first.chat_message_id,
    medusa_customer_id: String(r.medusa_customer_id),
    email: String(r.email),
    expires_at: r.expires_at as Date,
    revoked_at: r.revoked_at,
    expired: r.expired,
    guest_expires_at: r.guest_expires_at as Date,
    automation_origin: progressNoticeOrigin,
  }
}

export async function stageLink(db: Connection, id: string, mode: 'read' | 'issue' | 'ensure') {
  const {
    rows: [b],
  } = await db.query('SELECT * FROM d4u_stage_notice_batch WHERE id=$1' + (mode === 'read' ? '' : ' FOR UPDATE'), [
    id,
  ])
  if (!b?.send_live_chat) throw new AccountError(409, 'NOTICE_UNAVAILABLE')
  const { rows } = await db.query(anchorsSql, [id, b.medusa_customer_id, progressNoticeOrigin])
  if (
    !rows.length ||
    rows.length !==
      Number(
        (await db.query('SELECT count(*) n FROM d4u_stage_notice_batch_item WHERE batch_id=$1', [id])).rows[0].n,
      )
  )
    throw new AccountError(409, 'NOTICE_NOT_READY')
  for (const i of rows)
    if (!(await ownsOrder(db, i.order_id, b.medusa_customer_id))) throw new AccountError(409, 'OWNER_CHANGED')
  let path: string, expires: Date, linkId: string
  if (rows.length === 1) {
    if (mode === 'read') return null
    const link = await createChatNoticeLink(db, rows[0].delivery_id, 604800)
    linkId = link.id
    path = link.path
    expires = link.expires_at
  } else {
    let link =
      mode === 'issue'
        ? null
        : (
            await db.query(
              `SELECT * FROM d4u_chat_notice_batch_link WHERE batch_id=$1
      AND expires_at>now() AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
              [id],
            )
          ).rows[0]
    if (!link && mode === 'read') return null
    if (!link) {
      const uid = randomUUID()
      link = (
        await db.query(
          `INSERT INTO d4u_chat_notice_batch_link
        (id,token_hash,batch_id,medusa_customer_id,anchor_items_json,automation_origin,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,now()+interval '7 days') RETURNING *`,
          [uid, digest(batchToken(uid)), id, b.medusa_customer_id, JSON.stringify(rows), progressNoticeOrigin],
        )
      ).rows[0]
    }
    linkId = link.id
    const token = batchToken(link.id)
    if (digest(token) !== link.token_hash) throw new AccountError(409, 'NOTICE_REISSUE_REQUIRED')
    path = '/account/messages/notice/' + token
    expires = link.expires_at
  }
  const notice_url = publicSite() + path
  return {
    linkId,
    single: rows.length === 1,
    notice_url,
    notice_expires_at: expires.toISOString(),
    summaryPrefix:
      'Your order updates for ' +
      rows.map((i) => '#' + i.order_no).join(', ') +
      ' are ready. Open Live Chat: ',
  }
}

export async function publicStageLink(link: Awaited<ReturnType<typeof stageLink>>) {
  if (!link) return null
  const notice_url = await shortenStageNoticeUrl(link.notice_url,
    link.single ? 'chat_notice_link' : 'chat_notice_batch_link', link.linkId)
  return {
    notice_url,
    notice_expires_at: link.notice_expires_at,
    summary_sms_text: link.summaryPrefix + notice_url,
  }
}
