import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { type LiveChatClaims, type ChatSend, type ChatReactionRequest, type CrmMessageReaction,
  crmReactionUpdated, omniChatMessage, chatAttachment } from '../contracts'
import { attachment, scheduleVideo, waiting } from './video-upload'
import { ChatError, type Config } from '../config'
import { checkAnchor, checkTime, checkUploads, type GuestScope } from './notice'
import { transaction } from './migrate'
import { inScope, webOnly, replies, type ReplyTarget } from './replies'

export type Database = Pool | PoolClient
export const conversationId = (id:string)=>'wlc_conv_'+createHash('sha256').update(id).digest('hex')
export async function bind(pool:Pool,a:LiveChatClaims) {
  // Fast path for an already-bound token. Do not take a write lock on every read.
  const active = async()=> (await pool.query(`SELECT 1 FROM chat_customer_bindings WHERE medusa_customer_id=$1
    AND flow_crm_id IS NOT DISTINCT FROM $2 AND verified_email IS NOT DISTINCT FROM $3
    AND session_iat>=$4 AND allow_crm_history=$5
    AND external_conversation_id IS NOT NULL`,[a.sub,a.flow_crm_id,a.verified_email,a.iat,a.allow_crm_history])).rowCount
  if (await active()) return
  const values = [a.sub,a.flow_crm_id,a.cus_code,a.display_name,a.verified_email,a.iat,
    conversationId(a.sub),a.allow_crm_history,a.login_email ?? null]
  // A concurrent first request can hit either unique index. Resolve both conflicts
  // and read the winning commit in a fresh statement before accepting this token.
  const inserted = await pool.query(`INSERT INTO chat_customer_bindings
    (medusa_customer_id,flow_crm_id,cus_code,display_name,verified_email,session_iat,external_conversation_id,allow_crm_history,login_email)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,values)
  if (inserted.rowCount) return
  const updated = await pool.query(`UPDATE chat_customer_bindings SET
    external_conversation_id=coalesce(external_conversation_id,$7),
    merged_flow_crm_id=CASE WHEN flow_crm_id=$2 THEN merged_flow_crm_id END,
    flow_crm_id=$2,cus_code=$3,display_name=$4,verified_email=$5,session_iat=$6,allow_crm_history=$8,
    login_email=$9,updated_at=now(),unread_version=unread_version+1
    WHERE medusa_customer_id=$1 AND (session_iat<$6 OR external_conversation_id IS NULL
      OR (session_iat=$6 AND allow_crm_history AND NOT $8))`,values)
  if (!updated.rowCount && !await active()) throw new ChatError(401,'REFRESH_SESSION')
}

// Both the signed Flow scope and the current binding must still agree.
// Locally authored messages stay with the account across CRM relinks.
const scoped = `FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id)
  WHERE m.medusa_customer_id=$1 AND b.flow_crm_id IS NOT DISTINCT FROM $2
  AND b.allow_crm_history=$3 AND ${inScope('m')}`
export const visible = scoped+' AND NOT m.is_deleted'
// A denied or stale preview grant can only see this account's direct web conversation.
export const previewVisible = (limited:boolean)=>(limited
  ? `FROM chat_messages m WHERE m.medusa_customer_id=$1 AND ${webOnly('m')} AND NOT m.is_deleted`
  : visible)+' AND m.recalled_at IS NULL'
// Tombstones with no original (delete arrived first) have no reliable channel or sender.
export const timeline = scoped+" AND (NOT m.is_deleted OR (m.channel='live_chat' AND m.recalled_at IS NOT NULL))"
type Scope = Pick<LiveChatClaims,'sub'|'flow_crm_id'|'allow_crm_history'>
export const scope = (a:Scope)=>[a.sub,a.flow_crm_id,a.allow_crm_history]

export async function publicMessages(db:Database,a:Scope,rows:QueryResultRow[]) {
  const targets = await replies(db,{...a,medusa_customer_id:a.sub},rows)
  return rows.map((m,i)=>publicMessage(m,targets.get(i)))
}

const displayName = (m:QueryResultRow)=>m.sender_role==='support'?'365D4U Support':m.sender_display_name
// Freeze the first send's tracking hints for asynchronous delivery (including
// video). Neither public responses nor idempotency depend on browser cookies.
function publicContext(context:ChatSend['context']) {
  if (!context) return null
  const visible = {...context}
  delete visible.attribution
  delete visible.page_url
  return Object.keys(visible).length ? visible : null
}

export function publicMessage(m:QueryResultRow,r?:ReplyTarget) {
  if (m.is_deleted) return omniChatMessage.parse({
    id:m.id,channel:m.channel,direction:m.direction,senderRole:m.sender_role,senderDisplayName:displayName(m),
    kind:m.kind,text:null,attachments:[],reactions:[],context:null,cards:[],replyTo:null,isDeleted:true,
    recalledAt:(m.recalled_at ?? m.updated_at).toISOString(),deliveryStatus:m.delivery_status,
    occurredAt:m.occurred_at.toISOString(),sequenceId:m.sequence_id,
  })
  const notice = m.message_source==='medusa_outbound'
  return omniChatMessage.parse({
    id:m.id,channel:m.channel,direction:m.direction,senderRole:m.sender_role,
    senderDisplayName:displayName(m),
    reactions:m.reactions_json.map((r:CrmMessageReaction)=>({emoji:r.emoji,actorRole:r.actor_role,reactedAt:r.reacted_at})),
    replyTo:r?{id:r.id,channel:r.channel,senderRole:r.sender_role,senderDisplayName:displayName(r),
      kind:r.kind,text:r.text,deleted:r.is_deleted,attachmentCount:r.attachment_count}:null,
    kind:m.kind,text:m.text,attachments:m.attachments_json.map(({uploadId,type,mimeType,sizeBytes,mediaState}:QueryResultRow)=>
      chatAttachment.parse({uploadId,type,mimeType,sizeBytes:notice && sizeBytes===0 ? undefined : sizeBytes,mediaState})),
    isEdited:m.is_edited,editedAt:m.edited_at?.toISOString() ?? null,
    cards:notice ? m.cards_json.map((c:QueryResultRow)=>({
      type:c.type,title:c.title,description:c.description ?? c.subtitle ?? undefined,
    })) : m.cards_json,
    context:notice ? null : m.is_local ? publicContext(m.context_json) : m.context_json,
    deliveryStatus:m.delivery_status,occurredAt:m.occurred_at.toISOString(),sequenceId:m.sequence_id,
  })
}

export async function unreadSnapshot(db:Database,a:Scope) {
  // A single statement keeps the count and its version on the same MVCC snapshot.
  const {rows:[r]} = await db.query<{unreadCount:number;version:string}>(`SELECT
    (SELECT unread_version FROM chat_customer_bindings WHERE medusa_customer_id=$1) AS version,
    count(*)::int AS "unreadCount" ${visible}
    AND m.direction='outbound' AND NOT m.is_history AND m.sequence_id>
    coalesce((SELECT CASE WHEN m.channel='live_chat' THEN greatest(last_read_sequence_id,web_read_sequence_id)
      ELSE last_read_sequence_id END FROM chat_read_cursors WHERE medusa_customer_id=$1),0)`,scope(a))
  return r
}

export async function bumpUnreadVersion(tx:PoolClient,owner:string) {
  await tx.query('UPDATE chat_customer_bindings SET unread_version=unread_version+1 WHERE medusa_customer_id=$1',[owner])
}

export async function lockBinding(tx:PoolClient,a:Scope) {
  const {rows:[owner]} = await tx.query(`SELECT * FROM chat_customer_bindings
    WHERE medusa_customer_id=$1 AND flow_crm_id IS NOT DISTINCT FROM $2 AND allow_crm_history=$3 FOR UPDATE`,scope(a))
  if (!owner) throw new ChatError(401,'REFRESH_SESSION')
  return owner
}

export async function updateReaction(pool:Pool,a:LiveChatClaims,id:string,input:ChatReactionRequest,config:Config) {
  return transaction(pool,async tx=>{
    // Lock in the same order as CRM ingest. Read both sides and the last click under the message lock.
    const owner = await lockBinding(tx,a)
    const {rows:[m]} = await tx.query(`SELECT m.* ${visible} AND m.id=$4 FOR UPDATE OF m`,[...scope(a),id])
    if (!m) throw new ChatError(404,'MESSAGE_UNAVAILABLE')
    if (m.channel!=='live_chat') throw new ChatError(400,'REACTION_NOT_SUPPORTED')
    const previous:CrmMessageReaction[] = m.reactions_json
    const current = previous.find(r=>r.actor_role==='customer')
    const target = (await replies(tx,owner,[m])).get(0)
    if (input.action==='remove' && !current) return {message:publicMessage(m,target),changed:false}

    const at = new Date(Math.max(Date.now(),(m.customer_reaction_at?.getTime() ?? 0)+1))
    const reactions = previous.filter(r=>r.actor_role==='support')
    if (input.action==='add') reactions.push({emoji:input.emoji,actor_role:'customer',reacted_at:at.toISOString()})
    const {rows:[updated]} = await tx.query(`UPDATE chat_messages SET reactions_json=$2,customer_reaction_at=$3,
      updated_at=now() WHERE id=$1 RETURNING *`,[id,JSON.stringify(reactions),at])
    if (config.CRM_LIVE_CHAT_SEND_REACTIONS) {
      const event = crmReactionUpdated.parse({
        schema_version:1,event_type:'customer.reaction.updated',external_event_id:'evt_react_'+randomUUID(),
        account_id:config.CRM_LIVE_CHAT_ACCOUNT_ID,external_conversation_id:owner.external_conversation_id,
        medusa_customer_id:a.sub,crm_id:a.allow_crm_history ? owner.merged_flow_crm_id ?? owner.flow_crm_id ?? owner.live_chat_crm_id : null,
        cus_code:a.allow_crm_history ? owner.cus_code : null,
        target_external_message_id:m.external_message_id,target_crm_message_id:m.crm_message_id,
        action:input.action,emoji:input.action==='remove' ? current?.emoji : input.emoji,occurred_at:at.toISOString(),
      })
      await tx.query(`SELECT graphile_worker.add_job('deliver_reaction_to_crm',
        $1::json,queue_name:=$2,max_attempts:=$3,job_key:=$4)`,
      [event,a.sub,config.LIVE_CHAT_MAX_ATTEMPTS,event.external_event_id])
    }
    return {message:publicMessage(updated,target),changed:true}
  })
}

export async function queueDelivery(tx:PoolClient,external:string,owner:string,attempts:number) {
  await tx.query(`SELECT graphile_worker.add_job('deliver_message_to_crm',
    json_build_object('external',$1::text),queue_name:=$2,max_attempts:=$3,job_key:=$1)`,[external,owner,attempts])
}

export async function enqueue(pool:Pool,a:Scope & {display_name:string},input:ChatSend,config:Config,guest?:GuestScope) {
  const key = guest ? [a.sub,guest.notice_link_id,input.client_message_id] : [a.sub,input.client_message_id]
  const external = 'web_'+createHash('sha256').update(JSON.stringify(key)).digest('hex')
  return transaction(pool,async tx=>{
    const owner = await lockBinding(tx,a)
    if (guest) {
      if (guest.medusa_customer_id!==a.sub || input.replyToMessageId || input.context) throw new ChatError(403,'INVALID_SCOPE')
      await checkAnchor(tx,guest)
      await checkUploads(tx,guest,input.upload_ids)
      checkTime(guest)
    }
    const target = (await replies(tx,owner,[{reply_to_message_id:input.replyToMessageId}])).get(0)
    if (input.replyToMessageId && (!target || target.is_deleted)) throw new ChatError(404,'REPLY_UNAVAILABLE')
    const {rows:[previous]} = await tx.query(`SELECT * FROM chat_messages
      WHERE medusa_customer_id=$1 AND external_message_id=$2 AND is_local FOR UPDATE`,[a.sub,external])
    const {rows:media} = await tx.query(`SELECT * FROM chat_media_uploads WHERE medusa_customer_id=$1
      AND status='completed' AND revoked_at IS NULL AND id=ANY($2::text[]) ORDER BY array_position($2,id) FOR UPDATE`,[a.sub,input.upload_ids])
    if (media.length!==input.upload_ids.length) throw new ChatError(404,'MEDIA_UNAVAILABLE')
    const attachments = media.map(m=>attachment(m,config.CHAT_VIDEO_TRANSCODE_ENABLED))
    if (attachments.length>1 && attachments.some(f=>f.type==='video')) throw new ChatError(400,'INVALID_ATTACHMENTS')
    let message
    if (previous) {
      if (guest && !(await tx.query(`SELECT 1 FROM chat_notice_guest_resources
        WHERE kind='message' AND resource_id=$1 AND notice_link_id=$2 AND medusa_customer_id=$3`,
      [previous.id,guest.notice_link_id,a.sub])).rowCount) throw new ChatError(409,'IDEMPOTENCY_CONFLICT')
      if (previous.is_deleted || previous.text!==(input.text ?? null)
          || !isDeepStrictEqual(publicContext(previous.context_json),publicContext(input.context))
          || previous.reply_to_message_id!==(input.replyToMessageId ?? null)
          || !isDeepStrictEqual(previous.attachments_json.map((f:{uploadId:string})=>f.uploadId),input.upload_ids))
        throw new ChatError(409,'IDEMPOTENCY_CONFLICT')
      if (previous.delivery_status!=='failed') return {message:publicMessage(previous,target),changed:false}
      message = (await tx.query(`UPDATE chat_messages SET delivery_status='queued',updated_at=now(),
        allow_crm_history=allow_crm_history AND $2,crm_id=CASE WHEN $2 THEN crm_id END
        WHERE id=$1 RETURNING *`,[previous.id,a.allow_crm_history])).rows[0]
    } else {
      const crm = a.allow_crm_history ? owner.merged_flow_crm_id ?? owner.flow_crm_id ?? owner.live_chat_crm_id : null
      message = (await tx.query(`INSERT INTO chat_messages
        (id,medusa_customer_id,crm_id,channel,direction,sender_role,sender_display_name,kind,text,
          attachments_json,context_json,external_message_id,delivery_status,occurred_at,is_local,allow_crm_history,
          reply_to_message_id,reply_to_external_message_id,reply_to_crm_message_id)
        VALUES($1,$2,$3,'live_chat','inbound','customer',$4,$5,$6,$7,$8,$9,'queued',clock_timestamp(),true,$10,$11,$12,$13)
        RETURNING *`,[randomUUID(),a.sub,crm,a.display_name,
        media.length?'media':'text',input.text,JSON.stringify(attachments),
        config.CRM_LIVE_CHAT_SEND_ATTRIBUTION ? input.context : publicContext(input.context),external,a.allow_crm_history,
        target?.id,target?.external_message_id,target?.crm_message_id])).rows[0]
    }
    if (guest && !previous) {
      // Copy PostgreSQL's exact timestamp, retaining microseconds across retries and renewals.
      await tx.query(`INSERT INTO chat_notice_guest_resources
        (notice_link_id,medusa_customer_id,kind,resource_id,sent_at,sequence_id)
        SELECT $1,medusa_customer_id,'message',id,occurred_at,sequence_id FROM chat_messages WHERE id=$2`,
      [guest.notice_link_id,message.id])
    }
    if (media.length===1 && waiting(media[0])) {
      // The upload lock deduplicates shared references, including a send
      // during an in-flight HTTP request. Never extend the first deadline.
      if (!media[0].transcode_deadline_at) {
        await tx.query(`UPDATE chat_media_uploads SET transcode_deadline_at=clock_timestamp()+make_interval(secs=>$2)
          WHERE id=$1`,[media[0].id,config.CHAT_VIDEO_TRANSCODE_DEADLINE_SECONDS])
        await scheduleVideo(tx,media[0].id,0)
      }
    } else await queueDelivery(tx,external,a.sub,config.LIVE_CHAT_MAX_ATTEMPTS)
    if (guest) checkTime(guest)
    return {message:publicMessage(message,target),changed:true}
  })
}
