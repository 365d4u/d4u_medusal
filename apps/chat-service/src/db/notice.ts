import type { NoticeGuestClaims } from '../contracts'
import { ChatError } from '../config'
import type { Database } from './messages'

type Anchor = Pick<NoticeGuestClaims,'anchor_messages'|'medusa_customer_id'|'anchor_message_id'|'external_message_id'>
export type GuestScope = Anchor & Pick<NoticeGuestClaims,'notice_link_id'|'exp'>
const anchor = `a.medusa_customer_id=$1 AND a.id=$2 AND a.external_message_id=($3::jsonb->0->>'external_message_id')
  AND NOT EXISTS (SELECT FROM jsonb_to_recordset($3::jsonb) AS x(message_id text,external_message_id text)
    WHERE NOT EXISTS (SELECT FROM chat_messages v WHERE v.id=x.message_id AND v.external_message_id=x.external_message_id
      AND v.medusa_customer_id=$1 AND v.message_source='medusa_outbound' AND v.automation_origin='order_progress_notice'
      AND v.channel='live_chat' AND v.direction='outbound' AND v.sender_role='support'
      AND NOT v.is_history AND NOT v.is_deleted AND v.recalled_at IS NULL))
  AND a.message_source='medusa_outbound' AND a.automation_origin='order_progress_notice'
  AND a.channel='live_chat' AND a.direction='outbound' AND a.sender_role='support'
  AND NOT a.is_history AND NOT a.is_deleted AND a.recalled_at IS NULL`
const anchorArgs = (a:Anchor)=>[a.medusa_customer_id,a.anchor_message_id,JSON.stringify(a.anchor_messages ??
  [{message_id:a.anchor_message_id,external_message_id:a.external_message_id}])]

export async function checkAnchor(db:Database,a:Anchor) {
  const {rowCount} = await db.query(`SELECT 1 FROM chat_messages a WHERE ${anchor}`,anchorArgs(a))
  if (!rowCount) throw new ChatError(404,'NOTICE_UNAVAILABLE')
}

export function checkTime(a:GuestScope) {
  if (Date.now()>=a.exp*1000) throw new ChatError(401,'AUTH_REQUIRED')
}

// Reuse this exact predicate for pagination, SSE replay, live events, media and seeks.
// Require BOTH an event after the first send and a later local sequence. Clock skew
// or delayed imports must never make an already present support message visible.
const guestScope = `FROM chat_messages m
  JOIN chat_messages a ON a.medusa_customer_id=m.medusa_customer_id
  JOIN chat_customer_bindings b ON b.medusa_customer_id=m.medusa_customer_id
  LEFT JOIN (SELECT sent_at,sequence_id FROM chat_notice_guest_resources
    WHERE notice_link_id=$4 AND medusa_customer_id=$1 AND kind='message'
    ORDER BY sequence_id LIMIT 1) first_send ON true
  WHERE ${anchor} AND clock_timestamp()<to_timestamp($5)
    AND m.medusa_customer_id=$1 AND m.channel='live_chat' AND NOT m.is_history
    AND (EXISTS (SELECT FROM jsonb_to_recordset($3::jsonb) x(message_id text,external_message_id text)
      WHERE x.message_id=m.id AND x.external_message_id=m.external_message_id) OR (
      m.direction='inbound' AND m.sender_role='customer' AND m.is_local
      AND EXISTS (SELECT 1 FROM chat_notice_guest_resources g
        WHERE g.kind='message' AND g.resource_id=m.id AND g.notice_link_id=$4 AND g.medusa_customer_id=$1)
    ) OR (
      m.direction='outbound' AND m.sender_role='support' AND NOT m.is_local AND (jsonb_array_length($3::jsonb)=1 OR m.message_source IS DISTINCT FROM 'medusa_outbound')
      AND m.occurred_at>first_send.sent_at AND m.sequence_id>first_send.sequence_id
      AND m.occurred_at>a.occurred_at
      AND (NOT b.allow_crm_history OR m.crm_id=coalesce(b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id))
    ))`
export const guestVisible = guestScope+' AND NOT m.is_deleted AND m.recalled_at IS NULL'
export const guestArgs = (a:GuestScope)=>[...anchorArgs(a),a.notice_link_id,a.exp]

// A scoped deletion triggers an anonymous resync, never a tombstone with a hidden ID.
export async function needsGuestResync(db:Database,a:GuestScope,id:string) {
  if (id===a.anchor_message_id || a.anchor_messages?.some(m=>m.message_id===id)) return true
  const {rowCount} = await db.query(`SELECT 1 ${guestScope}
    AND m.id=$6 AND m.is_deleted AND m.recalled_at IS NOT NULL`,[...guestArgs(a),id])
  return !!rowCount
}

export async function guestRows(db:Database,a:GuestScope,query:{
  before_seq?:string;after_seq?:string;limit:number;id?:string
}) {
  const {rows} = await db.query(`SELECT m.* ${guestVisible}
    AND ($6::bigint IS NULL OR m.sequence_id<$6) AND ($7::bigint IS NULL OR m.sequence_id>$7)
    AND ($8::text IS NULL OR m.id=$8)
    ORDER BY m.sequence_id ${query.after_seq?'ASC':'DESC'} LIMIT $9`,
  [...guestArgs(a),query.before_seq,query.after_seq,query.id,query.limit])
  checkTime(a)
  return rows
}

export async function checkUploads(db:Database,a:GuestScope,ids:string[]) {
  if (!ids.length) return
  const {rowCount} = await db.query(`SELECT 1 FROM chat_notice_guest_resources
    WHERE kind='upload' AND resource_id=ANY($1::text[]) AND notice_link_id=$2 AND medusa_customer_id=$3`,
  [ids,a.notice_link_id,a.medusa_customer_id])
  if (rowCount!==ids.length) throw new ChatError(404,'MEDIA_UNAVAILABLE')
}
