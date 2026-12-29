import type { ChatReplyTo, LiveChatClaims } from '../contracts'
import type { Database } from './messages'

// Use the same current identity for a message and for its quoted original.
export const webOnly = (alias:'m'|'r')=>`${alias}.channel='live_chat' AND NOT ${alias}.is_history`
export const inScope = (alias:'m'|'r',queued=false)=>`CASE WHEN b.allow_crm_history${queued?' AND m.allow_crm_history':''} THEN
  ${alias}.is_local OR ${alias}.crm_id=coalesce(b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id)
  ELSE ${webOnly(alias)} END`

type Reference = {
  id?:string
  reply_to_message_id?:string|null
  reply_to_external_message_id?:string|null
  reply_to_crm_message_id?:string|null
}
type Owner = Pick<LiveChatClaims,'flow_crm_id'|'allow_crm_history'> & {medusa_customer_id:string}
export type ReplyTarget = Pick<ChatReplyTo,'id'|'channel'|'kind'|'text'> & {
  external_message_id:string|null
  crm_message_id:string|null
  sender_role:ChatReplyTo['senderRole']
  sender_display_name:string
  is_deleted:boolean
  attachment_count:number
}

// One indexed lookup batch per page, including originals outside the page. All
// supplied IDs must agree. Never fetch quoted files, context or deleted content.
export async function replies(db:Database,owner:Owner,refs:Reference[]) {
  const keys = refs.map((m,i)=>({i,self:m.id,local_id:m.reply_to_message_id,
    ext:m.reply_to_external_message_id,crm:m.reply_to_crm_message_id})).filter(k=>k.local_id || k.ext || k.crm)
  const result = new Map<number,ReplyTarget>()
  if (!keys.length) return result
  const {rows} = await db.query<ReplyTarget & {i:number}>(`SELECT k.i,r.id,r.external_message_id,r.crm_message_id,r.channel,
      r.sender_role,r.sender_display_name,r.kind,r.is_deleted,
      CASE WHEN NOT r.is_deleted THEN left(r.text,240) END AS text,
      CASE WHEN r.is_deleted THEN 0 ELSE jsonb_array_length(r.attachments_json) END AS attachment_count
    FROM jsonb_to_recordset($4::jsonb) AS k(i int,self text,local_id text,ext text,crm text)
    JOIN chat_messages r ON (r.id=k.local_id OR r.external_message_id=k.ext OR r.crm_message_id=k.crm)
    JOIN chat_customer_bindings b ON b.medusa_customer_id=r.medusa_customer_id
    WHERE r.medusa_customer_id=$1 AND b.flow_crm_id IS NOT DISTINCT FROM $2 AND b.allow_crm_history=$3
      AND ${inScope('r')} AND r.id IS DISTINCT FROM k.self
      AND (k.local_id IS NULL OR r.id=k.local_id)
      AND (k.ext IS NULL OR r.external_message_id=k.ext)
      AND (k.crm IS NULL OR r.crm_message_id=k.crm)`,
  [owner.medusa_customer_id,owner.flow_crm_id,owner.allow_crm_history,JSON.stringify(keys)])
  for (const row of rows) result.set(row.i,row)
  return result
}
