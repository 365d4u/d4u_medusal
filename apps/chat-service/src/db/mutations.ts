import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { ChatError, type Config } from '../config'
import { crmMessageMutation, type LiveChatClaims } from '../contracts'
import type { Streams } from '../stream'
import { lockBinding, publicMessage, publicMessages, scope, visible } from './messages'
import { transaction } from './migrate'
import { replies } from './replies'

// Binding and message are already locked. Match enqueue's lock order and keep
// shared objects alive until the last visible reference has been withdrawn.
async function revokeUploads(tx:PoolClient,m:QueryResultRow) {
  if (!m.is_local || !m.attachments_json.length) return
  const ids = m.attachments_json.map((a:{uploadId:string})=>a.uploadId)
  await tx.query(`SELECT id FROM chat_media_uploads WHERE medusa_customer_id=$1 AND id=ANY($2::text[])
    ORDER BY id FOR UPDATE`,[m.medusa_customer_id,ids])
  const {rows} = await tx.query(`UPDATE chat_media_uploads u SET revoked_at=clock_timestamp()
    WHERE u.medusa_customer_id=$1 AND u.id=ANY($2::text[]) AND u.revoked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM chat_messages other
        WHERE other.medusa_customer_id=$1 AND other.id<>$3 AND NOT other.is_deleted
          AND other.attachments_json @> jsonb_build_array(jsonb_build_object('uploadId',u.id)))
    RETURNING u.id,u.transcode_status`,[m.medusa_customer_id,ids,m.id])
  for (const {id,transcode_status} of rows) {
    // A job is visible only after commit. R2 failures must not roll back revocation.
    await tx.query(`SELECT graphile_worker.add_job('delete_revoked_chat_media',
      json_build_object('id',$1::text),job_key:='revoke:'||$1)`,[id])
    if (['pending','processing','fallback_original'].includes(transcode_status)) {
      // Stop polling. A locked job still checks revoked_at after HTTP. Sweep
      // again in case the final R2 PUT outlives a lost processor response.
      await tx.query("SELECT graphile_worker.remove_job('video:'||$1)",[id])
      await tx.query(`SELECT graphile_worker.add_job('delete_revoked_chat_media',
        json_build_object('id',$1::text),job_key:='late-revoke:'||$1,
        run_at:=greatest(clock_timestamp(),transcode_deadline_at)+interval '5 minutes')
        FROM chat_media_uploads WHERE id=$1`,[id])
    }
  }
}

export async function redactMessage(tx:PoolClient,m:QueryResultRow,remote?:{deleted_at?:string|null;revision?:string}) {
  await revokeUploads(tx,m)
  const {rows:[row]} = await tx.query(`UPDATE chat_messages SET is_deleted=true,
    recalled_at=coalesce($2::timestamptz,greatest(clock_timestamp(),edited_at+interval '1 millisecond')),updated_at=clock_timestamp(),
    customer_mutation_version=customer_mutation_version+$3,crm_revision=greatest(crm_revision,$4),
    crm_mutation_synced_version=CASE WHEN $3=0 THEN customer_mutation_version ELSE crm_mutation_synced_version END,
    text=NULL,crm_delivery_text=NULL,attachments_json='[]',reactions_json='[]',cards_json='[]',context_json=NULL,
    reply_to_message_id=NULL,reply_to_external_message_id=NULL,reply_to_crm_message_id=NULL,
    is_edited=false,edited_at=NULL WHERE id=$1 RETURNING *`,
  [m.id,remote?.deleted_at,remote?0:1,remote?.revision ?? '0'])
  return row
}

async function queueMutation(tx:PoolClient,b:QueryResultRow,m:QueryResultRow,config:Config) {
  const current = b.merged_flow_crm_id ?? b.flow_crm_id ?? b.live_chat_crm_id
  const allowed = b.allow_crm_history && m.allow_crm_history && (!m.crm_id || m.crm_id===current)
  const at = (m.is_deleted?m.recalled_at:m.edited_at).toISOString()
  const version = m.customer_mutation_version
  const event = crmMessageMutation.parse({
    schema_version:1,external_event_id:'lc_mut_'+m.id+'_'+version,account_id:config.CRM_LIVE_CHAT_ACCOUNT_ID,
    medusa_customer_id:m.medusa_customer_id,external_conversation_id:b.external_conversation_id,
    crm_id:allowed ? current : null,
    cus_code:allowed ? b.cus_code : null,external_message_id:m.external_message_id,crm_message_id:m.crm_message_id,
    occurred_at:at,...(m.is_deleted ? {event_type:'customer.message.recalled',recalled_at:at}
      : {event_type:'customer.message.edited',edited_at:at,text:m.text}),
  })
  await tx.query(`SELECT graphile_worker.add_job('deliver_message_mutation_to_crm',
    $1::json,queue_name:=$2,job_key:=$3,max_attempts:=$4)`,
  [{version,event},m.medusa_customer_id,event.external_event_id,config.LIVE_CHAT_MAX_ATTEMPTS])
}

export function mutateMessage(pool:Pool,auth:LiveChatClaims,id:string,text:string|null,config:Config) {
  return transaction(pool,async tx=>{
    const owner = await lockBinding(tx,auth)
    const {rows:[m]} = await tx.query(`SELECT * FROM chat_messages
      WHERE medusa_customer_id=$1 AND id=$2 AND is_local AND channel='live_chat' AND direction='inbound'
        AND sender_role='customer' AND NOT is_history FOR UPDATE`,[auth.sub,id])
    if (!m) throw new ChatError(404,'MESSAGE_UNAVAILABLE')
    const recall = text===null
    if (m.is_deleted) {
      if (!recall) throw new ChatError(409,'MESSAGE_RECALLED')
      return {changed:false,message:publicMessage(m)}
    }
    // Evaluate the database clock after acquiring both locks. A blocked request
    // must not get extra time from the transaction start timestamp.
    const seconds = recall?config.LIVE_CHAT_RECALL_WINDOW_SECONDS:config.LIVE_CHAT_EDIT_WINDOW_SECONDS
    const {rows:[window]} = await tx.query(`SELECT clock_timestamp()-created_at <= make_interval(secs=>$2) AS valid
      FROM chat_messages WHERE id=$1`,[id,seconds])
    if (!window.valid) throw new ChatError(409,'WINDOW_EXPIRED')
    if (!recall && (m.kind!=='text' || m.attachments_json.length || m.cards_json.length ||
        m.context_json?.productId || m.context_json?.orderId)) throw new ChatError(400,'EDIT_NOT_SUPPORTED')
    const target = recall?undefined:(await replies(tx,owner,[m])).get(0)
    if (!recall && text===m.text) return {changed:false,message:publicMessage(m,target)}
    const updated = recall ? await redactMessage(tx,m) : (await tx.query(`UPDATE chat_messages
      SET text=$2,is_edited=true,edited_at=greatest(clock_timestamp(),edited_at+interval '1 millisecond'),
        customer_mutation_version=customer_mutation_version+1,updated_at=clock_timestamp()
      WHERE id=$1 RETURNING *`,[id,text])).rows[0]
    if (m.crm_delivery_claimed_at || m.crm_message_id || ['sent','delivered'].includes(m.delivery_status)) {
      await queueMutation(tx,owner,updated,config)
    } else if (recall) {
      await tx.query('SELECT graphile_worker.remove_job($1)',[m.external_message_id])
    }
    return {changed:true,message:publicMessage(updated,target)}
  })
}

// A quote can be on a different loaded page from its original. Refresh the
// public summaries, including replies linked only by a provider reference.
export async function publishQuotes(pool:Pool,streams:Streams,auth:Pick<LiveChatClaims,'sub'|'flow_crm_id'|'allow_crm_history'>,id:string) {
  const {rows} = await pool.query(`SELECT m.* ${visible} AND EXISTS (
    SELECT 1 FROM chat_messages original WHERE original.id=$4 AND original.medusa_customer_id=$1
      AND (m.reply_to_message_id=original.id OR m.reply_to_external_message_id=original.external_message_id
        OR m.reply_to_crm_message_id=original.crm_message_id)) LIMIT 51`,[...scope(auth),id])
  if (rows.length>50) return streams.publish(auth.sub,auth,{type:'resync.required'})
  for (const message of await publicMessages(pool,auth,rows)) {
    if (message.replyTo?.id===id) await streams.publish(auth.sub,auth,{type:'message.upserted',message})
  }
}
