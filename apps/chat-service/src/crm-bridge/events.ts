import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import type { CrmSyncEvent, CrmVisibleMessage, CrmOutbound, OmniChatMessage } from '../contracts'
import { ChatError } from '../config'
import { transaction } from '../db/migrate'
import { bumpUnreadVersion, publicMessage, unreadSnapshot } from '../db/messages'
import { replies } from '../db/replies'
import { publishQuotes, redactMessage } from '../db/mutations'
import { crmFiles } from '../media'
import type { Streams } from '../stream'

const mismatch = ()=>new ChatError(422,'CHAT_BINDING_CONFLICT')
type MessageEvent = Extract<CrmSyncEvent,{type:'customer.visible_message.upserted'|'customer.visible_message.deleted'}>
type Change = {message:OmniChatMessage} | {deleted:string;recalledAt:string}
type Binding = {medusa_customer_id:string;merged_flow_crm_id:string|null;flow_crm_id:string|null;live_chat_crm_id:string|null;
  external_conversation_id:string;display_name:string;allow_crm_history:boolean}

async function resolve(tx:PoolClient,d:MessageEvent['data']) {
  const {rows:[match]} = await tx.query(`SELECT * FROM chat_messages WHERE external_message_id=$1 OR crm_message_id=$2 LIMIT 1`,
    [d.external_message_id,d.crm_message_id])
  if (d.external_message_id?.startsWith('wlc_sys_') && match?.message_source!=='medusa_outbound') throw mismatch()
  const id = d.medusa_customer_id ?? match?.medusa_customer_id
  const crm = d.canonical_crm_id ?? match?.crm_id
  if (!crm || (id && match && id!==match.medusa_customer_id)) throw mismatch()
  const conversation = d.channel==='live_chat' ? d.external_conversation_id : null
  const {rows} = await tx.query<Binding>(id ?
    'SELECT * FROM chat_customer_bindings WHERE medusa_customer_id=$1 FOR UPDATE' :
    conversation ? 'SELECT * FROM chat_customer_bindings WHERE external_conversation_id=$1 FOR UPDATE' :
    `SELECT * FROM chat_customer_bindings WHERE allow_crm_history
      AND coalesce(merged_flow_crm_id,flow_crm_id,live_chat_crm_id)=$1 LIMIT 2 FOR UPDATE`,[id ?? conversation ?? crm])
  if (rows.length>1) throw mismatch()
  const b = rows[0]
  if (!b) return
  if (conversation && conversation!==b.external_conversation_id) throw mismatch()
  if (match?.message_source==='medusa_outbound') {
    // A mirror receipt is never evidence for an identity link, even after login.
    if (!d.external_message_id || d.external_message_id!==match.external_message_id ||
        ('direction' in d && (d.direction!=='outbound' || d.channel!=='live_chat' ||
          (!conversation && !d.medusa_customer_id)))) throw mismatch()
    return b
  }
  // Web-only replies must name this account, its conversation or a known local message.
  // Never derive ownership from a previous CRM binding or attach a new one here.
  if (!b.allow_crm_history) {
    if ('direction' in d && (d.channel!=='live_chat' || match?.is_history)) return
    return b
  }
  const current = b.merged_flow_crm_id ?? b.flow_crm_id ?? b.live_chat_crm_id
  if (current && current!==crm) throw mismatch()
  if (!current) {
    if (!match?.is_local || !d.external_message_id || d.external_message_id!==match.external_message_id) throw mismatch()
    await tx.query(`UPDATE chat_customer_bindings SET live_chat_crm_id=$2,updated_at=now()
      WHERE medusa_customer_id=$1 AND flow_crm_id IS NULL`,[b.medusa_customer_id,crm])
  }
  return b
}

export async function insertVisible(tx:PoolClient,b:Binding,d:CrmVisibleMessage,history=false) {
  const customer = d.direction==='inbound'
  const target = (await replies(tx,b,[d])).get(0)
  const {rows:[m]} = await tx.query(`INSERT INTO chat_messages
    (id,medusa_customer_id,crm_id,channel,direction,sender_role,sender_display_name,kind,text,attachments_json,
      external_message_id,crm_message_id,crm_conversation_id,delivery_status,occurred_at,is_history,
      crm_revision,is_edited,edited_at,cards_json,reply_to_message_id,reply_to_external_message_id,reply_to_crm_message_id,
      reactions_json)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
    ON CONFLICT DO NOTHING RETURNING *`,[
    randomUUID(),b.medusa_customer_id,d.canonical_crm_id,d.channel,d.direction,customer?'customer':'support',
    customer?b.display_name || 'Customer':'365D4U Support',d.kind==='text'?'text':'media',d.text,JSON.stringify(crmFiles(d)),
    d.external_message_id,d.crm_message_id,d.crm_conversation_id,
    ['delivered','read'].includes(d.status ?? '')?'delivered':'sent',d.occurred_at,history,
    d.revision,d.is_edited,d.edited_at,JSON.stringify(d.cards),target?.id,d.reply_to_external_message_id,d.reply_to_crm_message_id,
    JSON.stringify(d.reactions ?? []),
  ])
  return {m,target}
}

function missingReply(old:QueryResultRow,d:CrmVisibleMessage | CrmOutbound) {
  return !old.is_deleted && !old.is_local && !old.reply_to_message_id && !old.reply_to_external_message_id &&
    !old.reply_to_crm_message_id && !!(d.reply_to_external_message_id || d.reply_to_crm_message_id)
}

// A delayed command must not overwrite a newer edit or create a second message.
async function fillReply(tx:PoolClient,b:Binding,id:string,d:CrmVisibleMessage | CrmOutbound) {
  const target = (await replies(tx,b,[{...d,id}])).get(0)
  const {rows:[updated]} = await tx.query(`UPDATE chat_messages SET reply_to_message_id=$2,
    reply_to_external_message_id=$3,reply_to_crm_message_id=$4,updated_at=now()
    WHERE id=$1 AND medusa_customer_id=$5 AND NOT is_deleted AND NOT is_local
      AND reply_to_message_id IS NULL AND reply_to_external_message_id IS NULL AND reply_to_crm_message_id IS NULL
    RETURNING *`,[id,target?.id,d.reply_to_external_message_id,d.reply_to_crm_message_id,b.medusa_customer_id])
  return updated ? {message:publicMessage(updated,target)} : undefined
}

async function apply(tx:PoolClient,b:Binding,event:MessageEvent,fromWebhook=false):Promise<Change|undefined> {
  const d = event.data
  const {rows} = await tx.query(`SELECT * FROM chat_messages WHERE crm_message_id=$1 OR external_message_id=$2 FOR UPDATE`,
    [d.crm_message_id,d.external_message_id])
  const old = rows[0]
  if (rows.length>1 || (old && (old.medusa_customer_id!==b.medusa_customer_id ||
    (old.crm_message_id && old.crm_message_id!==d.crm_message_id) ||
    (d.external_message_id && old.external_message_id && d.external_message_id!==old.external_message_id)))) throw mismatch()
  if (old?.message_source==='medusa_outbound') {
    if (fromWebhook || d.external_message_id!==old.external_message_id) throw mismatch()
    if (event.type==='customer.visible_message.upserted') {
      if (event.data.direction!=='outbound' || event.data.channel!=='live_chat' ||
          (event.data.external_conversation_id && event.data.external_conversation_id!==b.external_conversation_id)) throw mismatch()
      if (!old.crm_message_id) await tx.query('UPDATE chat_messages SET crm_message_id=$2 WHERE id=$1',[old.id,d.crm_message_id])
      return
    }
  }
  const stale = old && d.revision!==undefined && BigInt(d.revision)<BigInt(old.crm_revision)
  if (old?.is_deleted || (stale && !fromWebhook)) return
  if (event.type==='customer.visible_message.deleted') {
    if (old) {
      if (d.channel && d.channel!==old.channel) throw mismatch()
      const row = await redactMessage(tx,old,event.data)
      return b.allow_crm_history || (old.channel==='live_chat' && !old.is_history)
        ? {deleted:old.id,recalledAt:row.recalled_at.toISOString()} : undefined
    }
    await tx.query(`INSERT INTO chat_messages(id,medusa_customer_id,crm_id,crm_message_id,external_message_id,
      channel,direction,sender_role,sender_display_name,kind,delivery_status,is_deleted,occurred_at,crm_revision)
      VALUES($1,$2,$3,$4,$5,$6,'outbound','support','365D4U Support','text','sent',true,now(),$7)`,
      [randomUUID(),b.medusa_customer_id,d.canonical_crm_id,d.crm_message_id,d.external_message_id,d.channel ?? 'live_chat',d.revision ?? '0'])
    return
  }
  const data = event.data
  if (!old) {
    const {m,target} = await insertVisible(tx,b,data)
    if (!m) throw mismatch()
    return {message:publicMessage(m,target)}
  }
  if (old.direction!==data.direction || old.channel!==data.channel) throw mismatch()
  // A callback can follow an MQ echo without reply fields. Only fill missing
  // references on remote messages. Never let a stale revision replace content.
  const addReply = missingReply(old,data)
  if (stale) return addReply ? fillReply(tx,b,old.id,data) : undefined
  const status = old.is_local || old.delivery_status==='delivered' ||
    ['delivered','read'].includes(data.status ?? '')?'delivered':'sent'
  const files = crmFiles(data)
  const content = (f:QueryResultRow)=>[f.type,f.originalUrl,f.mediaState]
  const sameFiles = JSON.stringify(files.map(content))===JSON.stringify(old.attachments_json.map(content))
  if (!addReply && old.crm_message_id && old.delivery_status===status && old.crm_revision===data.revision && (old.is_local ||
    (old.text===(data.text ?? null) && sameFiles && old.is_edited===data.is_edited &&
      old.edited_at?.getTime()===(data.edited_at ? Date.parse(data.edited_at) : undefined)))) return
  const ref = addReply ? {...data,id:old.id} : old
  const target = (await replies(tx,b,[ref])).get(0)
  // A CRM echo must never replace a customer's private upload references.
  const {rows:[m]} = await tx.query(`UPDATE chat_messages SET crm_id=$2,crm_message_id=$3,crm_conversation_id=$4,
    delivery_status=$5,text=CASE WHEN is_local THEN text ELSE $6 END,
    kind=CASE WHEN is_local THEN kind ELSE $7 END,
    attachments_json=CASE WHEN is_local OR $8 THEN attachments_json ELSE $9 END,
    crm_revision=$10,is_edited=CASE WHEN is_local AND customer_mutation_version>0 THEN is_edited ELSE $11 END,
    edited_at=CASE WHEN is_local AND customer_mutation_version>0 THEN edited_at ELSE $12 END,
    crm_delivery_text=NULL,cards_json=$13,updated_at=now(),
    reply_to_message_id=coalesce(reply_to_message_id,$14),
    reply_to_external_message_id=coalesce($15,reply_to_external_message_id),
    reply_to_crm_message_id=coalesce($16,reply_to_crm_message_id),
    reactions_json=CASE WHEN $10>crm_revision THEN coalesce($17::jsonb,reactions_json) ELSE reactions_json END
    WHERE id=$1 RETURNING *`,[old.id,data.canonical_crm_id,data.crm_message_id,data.crm_conversation_id,status,
    data.text,data.kind==='text'?'text':'media',sameFiles,JSON.stringify(files),data.revision,data.is_edited,
    data.edited_at,JSON.stringify(data.cards),target?.id,ref.reply_to_external_message_id,ref.reply_to_crm_message_id,
    JSON.stringify(data.reactions)])
  return {message:publicMessage(m,target)}
}

export async function notify(pool:Pool,streams:Streams,b:Binding,change:Change|undefined) {
  if (!change) return
  const id = b.medusa_customer_id
  if ('message' in change && change.message.channel==='live_chat' &&
      change.message.direction==='inbound' && change.message.deliveryStatus==='delivered')
    void streams.presence.confirmed(id)
  await streams.publish(id,b,'message' in change?{type:'message.upserted',message:change.message}:
    {type:'message.deleted',id:change.deleted,isDeleted:true,recalledAt:change.recalledAt})
  if ('message' in change && change.message.isEdited)
    await publishQuotes(pool,streams,{sub:id,...b},change.message.id)
  if ('message' in change && change.message.deliveryStatus==='delivered')
    await streams.publish(id,b,{type:'message.status',id:change.message.id,deliveryStatus:'delivered'})
  await streams.publish(id,b,{type:'unread.updated',...await unreadSnapshot(pool,{sub:id,...b})})
}

export async function ingest(pool:Pool,streams:Streams,event:CrmSyncEvent) {
  if (event.type==='customer.identity_reassigned') {
    const d = event.data
    // Only the CRM-owned link can change. Existing logs and uploads never move between Medusa users.
    const {rows} = await pool.query(`UPDATE chat_customer_bindings SET live_chat_crm_id=$2,
      history_backfilled_at=NULL,updated_at=now(),unread_version=unread_version+1 WHERE medusa_customer_id=$1 AND flow_crm_id IS NULL AND allow_crm_history
      AND ($3::text IS NULL OR live_chat_crm_id IS NULL OR live_chat_crm_id=$3 OR live_chat_crm_id=$2) RETURNING *`,
      [d.medusa_customer_id,d.crm_id,d.from_crm_id])
    for (const b of rows) await streams.publish(b.medusa_customer_id,b,{type:'resync.required'})
    return true
  }
  if (event.type==='customer.merged') {
    const {from_crm_id:from,to_crm_id:to} = event.data
    if (from===to) return true
    const owners = await transaction(pool,async tx=>{
      const {rows} = await tx.query(`UPDATE chat_customer_bindings SET
        merged_flow_crm_id=CASE WHEN coalesce(merged_flow_crm_id,flow_crm_id)=$1 THEN $2 ELSE merged_flow_crm_id END,
        live_chat_crm_id=CASE WHEN live_chat_crm_id=$1 THEN $2 ELSE live_chat_crm_id END,
        updated_at=now(),unread_version=unread_version+1 WHERE coalesce(merged_flow_crm_id,flow_crm_id)=$1 OR live_chat_crm_id=$1 RETURNING *`,[from,to])
      for (const b of rows) await tx.query(`UPDATE chat_messages SET crm_id=$3,updated_at=now()
        WHERE medusa_customer_id=$1 AND crm_id=$2`,[b.medusa_customer_id,from,to])
      return rows
    })
    for (const b of owners) await streams.publish(b.medusa_customer_id,b,{type:'resync.required'})
    return true
  }
  const result = await transaction(pool,async tx=>{
    const b = await resolve(tx,event.data)
    if (!b) return
    const change = await apply(tx,b,event)
    if (change) await bumpUnreadVersion(tx,b.medusa_customer_id)
    return {b,change}
  })
  if (!result) return false
  await notify(pool,streams,result.b,result.change)
  return true
}

export async function outbound(pool:Pool,streams:Streams,input:CrmOutbound,hash:string) {
  const key = input.idempotency_key
  const result = await transaction(pool,async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key])
    const {rows:[prior]} = await tx.query('SELECT * FROM chat_messages WHERE outbound_idempotency_key=$1',[key])
    if (prior) {
      if (prior.message_source!=='standard' || prior.payload_hash!==hash) throw new ChatError(409,'IDEMPOTENCY_CONFLICT')
      // Pre-migration callbacks retained the signed payload hash but lost the references.
      if (missingReply(prior,input)) {
        const {rows:[owner]} = await tx.query<Binding>(`SELECT * FROM chat_customer_bindings
          WHERE medusa_customer_id=$1 AND external_conversation_id=$2 FOR UPDATE`,
        [prior.medusa_customer_id,input.external_conversation_id])
        if (owner) await fillReply(tx,owner,prior.id,input)
      }
      return {m:prior,deduplicated:true}
    }
    const data:CrmVisibleMessage = {...input,event_type:undefined,sender:undefined,direction:'outbound',status:'sent',revision:'0',is_edited:false}
    const b = await resolve(tx,data)
    if (!b) throw new ChatError(404,'BINDING_UNAVAILABLE')
    const change = await apply(tx,b,{type:'customer.visible_message.upserted',data},true)
    if (change) await bumpUnreadVersion(tx,b.medusa_customer_id)
    const {rows:[m]} = await tx.query(`UPDATE chat_messages SET outbound_idempotency_key=$2,payload_hash=$3,
      external_message_id=coalesce(external_message_id,$4) WHERE crm_message_id=$1 AND medusa_customer_id=$5
      AND NOT is_deleted AND outbound_idempotency_key IS NULL RETURNING *`,
      [input.crm_message_id,key,hash,'wlc_out_'+randomUUID(),b.medusa_customer_id])
    if (!m) throw mismatch()
    return {m,deduplicated:false,b,change}
  })
  if (result.b) await notify(pool,streams,result.b,result.change)
  return {ok:true,external_message_id:result.m.external_message_id,deduplicated:result.deduplicated,
    occurred_at:result.m.occurred_at.toISOString()}
}
