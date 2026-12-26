import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { ChatError, type Config } from '../config'
import type { ChatRead, LiveChatClaims } from '../contracts'
import { eligibleForCrm, authorizedCrmId } from './eligibility'
import { bumpUnreadVersion, lockBinding, scope, timeline, unreadSnapshot } from './messages'
import { transaction } from './migrate'
import { inScope } from './replies'

export function readReceiptEndpoint(config:Config) {
  if (config.CRM_LIVE_CHAT_SEND_READ_RECEIPTS && !config.CRM_LIVE_CHAT_DRY_RUN)
    return config.CRM_LIVE_CHAT_READ_RECEIPT_WEBHOOK_URL
}

// Both enqueue and delivery require a current, visible, non-history support message.
const eligibleTarget = `m.channel='live_chat' AND m.direction='outbound' AND m.sender_role='support'
  AND NOT m.is_history AND NOT m.is_local AND NOT m.is_deleted AND ${inScope('m')}
  AND coalesce(nullif(m.crm_message_id,''),nullif(m.external_message_id,'')) IS NOT NULL
  AND ${eligibleForCrm}`

async function enqueue(tx:PoolClient,owner:string,conversation:string,attempts:number,delay=0) {
  // A separate serial queue prevents a slow receipt endpoint from delaying chat messages.
  const key = 'lc_rr:'+conversation
  await tx.query(`SELECT graphile_worker.add_job('deliver_read_receipt_to_crm',
    json_build_object('owner',$1::text,'conversation',$2::text),queue_name:=$3,job_key:=$3,
    job_key_mode:='replace',max_attempts:=$4,run_at:=now()+make_interval(secs=>$5))`,
  [owner,conversation,key,attempts,delay])
}

async function advance(tx:PoolClient,owner:string,input:ChatRead,attempts:number) {
  // sequence_id is the local ordering key. Bind its original creation time as well;
  // neither CRM reference is guaranteed to be numeric or ordered.
  const {rows:[updated]} = await tx.query(`INSERT INTO chat_read_receipts AS r
    (medusa_customer_id,external_conversation_id,pending_read_sequence_id,pending_message_created_at,
     pending_read_crm_message_id,pending_read_external_message_id,pending_read_at,pending_event_id,
     pending_allow_crm_history,client_platform)
    SELECT $1,b.external_conversation_id,m.sequence_id,m.created_at,nullif(m.crm_message_id,''),
      nullif(m.external_message_id,''),greatest(clock_timestamp(),m.created_at),$3,b.allow_crm_history,$4
    FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id)
    JOIN chat_read_cursors c USING(medusa_customer_id)
    WHERE m.medusa_customer_id=$1 AND m.id=$2 AND ${eligibleTarget}
      AND m.sequence_id<=greatest(c.last_read_sequence_id,c.web_read_sequence_id)
    ON CONFLICT(medusa_customer_id,external_conversation_id) DO UPDATE SET
      pending_read_sequence_id=excluded.pending_read_sequence_id,
      pending_message_created_at=excluded.pending_message_created_at,
      pending_read_crm_message_id=excluded.pending_read_crm_message_id,
      pending_read_external_message_id=excluded.pending_read_external_message_id,
      pending_read_at=greatest(excluded.pending_read_at,r.pending_read_at+interval '1 millisecond'),
      pending_event_id=excluded.pending_event_id,pending_allow_crm_history=excluded.pending_allow_crm_history,
      client_platform=excluded.client_platform,rejected_at=NULL,updated_at=now()
    WHERE excluded.pending_read_sequence_id>r.pending_read_sequence_id
    RETURNING external_conversation_id`,[owner,input.seen_live_chat_message_id,'lc_rr_'+randomUUID(),input.client_platform ?? 'web'])
  if (updated) await enqueue(tx,owner,updated.external_conversation_id,attempts)
}

export function markRead(pool:Pool,auth:LiveChatClaims,input:ChatRead,config:Config) {
  return transaction(pool,async tx=>{
    // Same binding lock order as CRM ingestion. A newly seen hint can advance
    // independently even if a legacy client already moved the global cursor.
    await lockBinding(tx,auth)
    const seq = input.last_read_sequence_id
    const column = auth.allow_crm_history ? 'last_read_sequence_id' : 'web_read_sequence_id'
    const {rows:[current]} = await tx.query(`SELECT
      coalesce((SELECT ${column} FROM chat_read_cursors WHERE medusa_customer_id=$1),0) AS previous
      WHERE $4::bigint=0 OR EXISTS(SELECT 1 ${timeline} AND m.sequence_id=$4)`,[...scope(auth),seq])
    if (!current) throw new ChatError(400,'INVALID_CURSOR')
    const moved = BigInt(seq)>BigInt(current.previous)
    if (moved) {
      await tx.query(`INSERT INTO chat_read_cursors(medusa_customer_id,${column}) VALUES($1,$2)
        ON CONFLICT(medusa_customer_id) DO UPDATE SET updated_at=now(),
        ${column}=greatest(chat_read_cursors.${column},excluded.${column})`,[auth.sub,seq])
      await bumpUnreadVersion(tx,auth.sub)
    }
    const lastReadSequenceId:string = moved ? seq : current.previous
    if (input.seen_live_chat_message_id && readReceiptEndpoint(config))
      await advance(tx,auth.sub,input,config.LIVE_CHAT_MAX_ATTEMPTS)
    return {lastReadSequenceId,...await unreadSnapshot(tx,auth)}
  })
}

export async function pendingReceipt(pool:Pool,owner:string,conversation:string) {
  const {rows:[row]} = await pool.query(`SELECT r.*,
    CASE WHEN r.pending_allow_crm_history THEN ${authorizedCrmId} END AS crm_id
    FROM chat_read_receipts r JOIN chat_customer_bindings b USING(medusa_customer_id,external_conversation_id)
    JOIN chat_messages m ON m.medusa_customer_id=r.medusa_customer_id AND m.sequence_id=r.pending_read_sequence_id
      AND m.created_at=r.pending_message_created_at
    WHERE r.medusa_customer_id=$1 AND r.external_conversation_id=$2 AND r.rejected_at IS NULL
      AND r.pending_read_sequence_id>r.synced_read_sequence_id AND ${eligibleTarget}
      AND (r.pending_read_crm_message_id IS NULL OR r.pending_read_crm_message_id=m.crm_message_id)
      AND (r.pending_read_external_message_id IS NULL OR r.pending_read_external_message_id=m.external_message_id)`,
  [owner,conversation])
  return row
}

// At exhaustion re-arm only the same pending event. Never delay a newer job
// which replaced the in-flight key while the HTTP request was running.
export function rearmReceipt(pool:Pool,owner:string,conversation:string,event:string,attempts:number) {
  return transaction(pool,async tx=>{
    const result = await tx.query(`SELECT 1 FROM chat_read_receipts
      WHERE medusa_customer_id=$1 AND external_conversation_id=$2 AND pending_event_id=$3
        AND pending_read_sequence_id>synced_read_sequence_id AND rejected_at IS NULL FOR UPDATE`,[owner,conversation,event])
    if (result.rowCount) await enqueue(tx,owner,conversation,attempts,900)
  })
}
