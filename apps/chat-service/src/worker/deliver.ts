import type { TaskList } from 'graphile-worker'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Config } from '../config'
import { crmInbound, crmMessageMutation, crmReactionUpdated, crmReceipt, sanitizeChatTracking, type CrmInbound } from '../contracts'
import { signature } from '../crm-bridge/signature'
import { inScope } from '../db/replies'
import type { Media } from '../media'
import type { Streams } from '../stream'
import { readReceiptTask } from './read-receipt'
import { mirrorOrderNotice } from './mirror'
import { transcodeTask } from './transcode'

async function post(config:Config,input:CrmInbound) {
  const url = config.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL
  if (!url || config.CRM_LIVE_CHAT_DRY_RUN) return
  const body = JSON.stringify(input)
  if (Buffer.byteLength(body)>1048576) throw Error('Payload too large')
  const at = String(Math.floor(Date.now()/1000))
  const response = await fetch(url,{method:'POST',redirect:'error',body,signal:AbortSignal.timeout(10000),headers:{
    'Content-Type':'application/json','X-Chat-Timestamp':at,'Idempotency-Key':input.external_event_id,
    'X-Chat-Signature':signature(config.CRM_LIVE_CHAT_WEBHOOK_SECRET,at,body),
  }})
  if (![200,202].includes(response.status)) { await response.body?.cancel(); throw Error('CRM rejected request') }
  if (response.status===202) crmReceipt.parse(await response.json())
  else await response.body?.cancel()
}

export function tasks(pool:Pool,config:Config,media:Media,streams:Streams):TaskList {
  const list:TaskList = {async deliver_message_to_crm(payload,{job}) {
    const {external} = z.object({external:z.string()}).parse(payload)
    try {
      // Claim and snapshot in one statement. Concurrent edits either fold into
      // this payload or enqueue a later version, never change a create retry.
      const {rows:[m]} = await pool.query(`WITH claimed AS (
        UPDATE chat_messages SET
          crm_delivery_text=CASE WHEN crm_delivery_claimed_at IS NULL THEN text ELSE crm_delivery_text END,
          crm_mutation_synced_version=CASE WHEN crm_delivery_claimed_at IS NULL
            THEN customer_mutation_version ELSE crm_mutation_synced_version END,
          crm_delivery_claimed_at=coalesce(crm_delivery_claimed_at,clock_timestamp())
        WHERE external_message_id=$1 AND is_local AND NOT is_deleted AND delivery_status='queued'
          AND NOT (attachments_json @> '[{"type":"video","mediaState":"pending"}]') RETURNING *
      ) SELECT m.id,m.medusa_customer_id,m.crm_id,m.sender_display_name,
        m.kind,m.crm_delivery_text AS text,m.context_json,m.occurred_at,m.attachments_json,m.allow_crm_history AS queued_history,
        b.allow_crm_history,b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id,b.cus_code,b.verified_email,b.login_email,b.external_conversation_id,
        r.external_message_id AS reply_external,r.crm_message_id AS reply_crm,r.channel AS reply_channel
        FROM claimed m JOIN chat_customer_bindings b USING(medusa_customer_id)
        LEFT JOIN chat_messages r ON r.id=m.reply_to_message_id AND r.medusa_customer_id=m.medusa_customer_id
          AND NOT r.is_deleted AND ${inScope('r',true)}`,[external])
      if (!m) return
      const owner = m.medusa_customer_id
      const allowed = m.queued_history && m.allow_crm_history
      const crm = allowed ? m.merged_flow_crm_id ?? m.flow_crm_id ?? m.live_chat_crm_id : null
      if (m.crm_id && m.crm_id!==crm) throw Error('Binding changed')
      // CRM's strict schema differs from the public chat context. Never spread
      // stored JSON here, and recheck the flag on every attempt, including retries.
      const stored = m.context_json
      const context = {
        ...(stored?.productId ? {product_id:stored.productId} : {}),
        ...(config.CRM_LIVE_CHAT_SEND_CLIENT_SOURCE && stored?.client_platform ? {client_platform:stored.client_platform} : {}),
        ...(config.CRM_LIVE_CHAT_SEND_CLIENT_SOURCE && stored?.client_origin ? {client_origin:stored.client_origin} : {}),
        ...(config.CRM_LIVE_CHAT_SEND_ATTRIBUTION ? sanitizeChatTracking(stored?.attribution,stored?.page_url) : {}),
      }
      const attachments = await Promise.all(m.attachments_json.map((f:{uploadId:string})=>media.forCrm(owner,f.uploadId)))
      const input = crmInbound.parse({
        schema_version:1,event_type:'customer.message.created',external_event_id:external,
        account_id:config.CRM_LIVE_CHAT_ACCOUNT_ID,external_conversation_id:m.external_conversation_id,
        medusa_customer_id:owner,external_message_id:external,crm_id:crm,cus_code:allowed ? m.cus_code : null,
        customer_profile:{
          display_name:m.sender_display_name,verified_email:allowed ? m.verified_email : null,
          ...(config.CRM_LIVE_CHAT_SEND_CLIENT_SOURCE ? {login_email:m.login_email} : {}),
        },
        kind:attachments[0]?.type ?? 'text',text:m.text,reply_to_external_message_id:m.reply_external,
        // The current strict CRM inbox rejects even a null reply_to_crm_message_id.
        ...(config.CRM_LIVE_CHAT_SEND_REPLY_TO_CRM_ID && m.reply_crm && (m.reply_channel!=='live_chat' || !m.reply_external)
          ? {reply_to_crm_message_id:m.reply_crm} : {}),
        context:Object.keys(context).length ? context : null,occurred_at:m.occurred_at.toISOString(),
        attachments,
      })
      await post(config,input)
      // The RabbitMQ echo can arrive before the HTTP response. Never regress delivered to sent.
      const {rows:[sent]} = await pool.query(`UPDATE chat_messages SET delivery_status='sent',crm_delivery_text=NULL,updated_at=now()
        WHERE external_message_id=$1 AND is_local AND delivery_status='queued' RETURNING is_deleted`,[external])
      if (sent && !sent.is_deleted) await streams.publish(owner,m,{type:'message.status',id:m.id,deliveryStatus:'sent'})
    } catch {
      if (job.attempts>=job.max_attempts) {
        const {rows:[m]} = await pool.query(`UPDATE chat_messages m SET delivery_status='failed',updated_at=now()
          FROM chat_customer_bindings b WHERE m.medusa_customer_id=b.medusa_customer_id
          AND external_message_id=$1 AND is_local AND NOT is_deleted AND delivery_status='queued'
          RETURNING m.id,m.medusa_customer_id,b.flow_crm_id,b.allow_crm_history`,[external])
        if (m) await streams.publish(m.medusa_customer_id,m,{type:'message.status',id:m.id,deliveryStatus:'failed'})
      }
      // Graphile persists the error and schedules backoff. Never persist CRM data or signed URLs.
      throw Error('CRM delivery failed')
    }
  }}
  if (config.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED) list.mirror_order_notice = mirrorOrderNotice(pool,config)
  list.transcode_chat_video = transcodeTask(pool,config,media,streams)
  list.delete_revoked_chat_media = async payload=>{
    const {id} = z.object({id:z.string()}).parse(payload)
    try { await media.deleteRevoked(id) }
    catch { throw Error('Revoked media cleanup failed') }
  }
  if (config.LIVE_CHAT_EDIT_RECALL_ENABLED) list.deliver_message_mutation_to_crm = async payload=>{
    if (!config.LIVE_CHAT_EDIT_RECALL_ENABLED || config.CRM_LIVE_CHAT_DRY_RUN || !config.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL) return
    try {
      const {version,event} = z.object({version:z.int().positive(),event:crmMessageMutation}).parse(payload)
      const {rows:[target]} = await pool.query(`SELECT m.id,m.is_deleted,m.delivery_status,m.crm_mutation_synced_version,
          m.customer_mutation_version,b.allow_crm_history,
          coalesce(b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id) AS crm_id
        FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id)
        WHERE m.medusa_customer_id=$1 AND b.external_conversation_id=$2 AND m.external_message_id=$3
          AND m.channel='live_chat' AND m.is_local AND m.direction='inbound' AND m.sender_role='customer'
          AND NOT m.is_history AND ($4::text IS NULL OR m.crm_message_id=$4)`,
      [event.medusa_customer_id,event.external_conversation_id,event.external_message_id,event.crm_message_id])
      if (!target || version<=target.crm_mutation_synced_version) return
      const recall = event.event_type==='customer.message.recalled'
      if ((recall && !target.is_deleted) || version>target.customer_mutation_version) return
      const accepted = ['sent','delivered'].includes(target.delivery_status)
      // Graphile serializes the queue but a backed-off predecessor can be
      // overtaken. After an ambiguous create and recall, never retry content:
      // only the terminal event may go out by external_message_id.
      if (!accepted && target.is_deleted && !recall) return
      if (accepted ? version!==target.crm_mutation_synced_version+1 : !recall) {
        // A deferred create/edit must not consume a later version's HTTP
        // retry budget. Re-enqueue behind the first missing version.
        const key = accepted ? 'lc_mut_'+target.id+'_'+(target.crm_mutation_synced_version+1) : event.external_message_id
        const delayed = await pool.query(`SELECT graphile_worker.add_job('deliver_message_mutation_to_crm',
          $1::json,queue_name:=$2,job_key:=$3,max_attempts:=$4,
          run_at:=greatest(now(),j.run_at)+interval '1 second')
          FROM graphile_worker.jobs j WHERE j.key=$5 AND j.attempts<j.max_attempts`,
        [{version,event},event.medusa_customer_id,event.external_event_id,config.LIVE_CHAT_MAX_ATTEMPTS,key])
        if (delayed.rowCount) return
        throw Error('Awaiting predecessor')
      }
      if (event.account_id!==config.CRM_LIVE_CHAT_ACCOUNT_ID ||
          (event.crm_id && target.allow_crm_history && event.crm_id!==target.crm_id)) throw Error('Binding changed')
      await post(config,target.allow_crm_history ? event : {...event,crm_id:null,cus_code:null})
      await pool.query(`UPDATE chat_messages SET crm_mutation_synced_version=greatest(crm_mutation_synced_version,$2)
        WHERE id=$1`,[target.id,version])
    } catch {
      throw Error('CRM message mutation delivery failed')
    }
  }
  // Keep jobs pending if delivery is switched off during a rollout.
  if (config.CRM_LIVE_CHAT_SEND_REACTIONS) list.deliver_reaction_to_crm = async payload=>{
    if (config.CRM_LIVE_CHAT_DRY_RUN || !config.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL) return
    try {
      const event = crmReactionUpdated.parse(payload)
      if (event.account_id!==config.CRM_LIVE_CHAT_ACCOUNT_ID) throw Error('Account changed')
      const {rows:[target]} = await pool.query(`SELECT m.delivery_status,b.allow_crm_history,
        coalesce(b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id) AS crm_id
        FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id)
        WHERE m.medusa_customer_id=$1 AND b.external_conversation_id=$2 AND m.channel='live_chat'
          AND NOT m.is_deleted AND ${inScope('m')}
          AND (m.external_message_id=$3 OR m.crm_message_id=$4)
          AND ($3::text IS NULL OR m.external_message_id=$3) AND ($4::text IS NULL OR m.crm_message_id=$4)`,
      [event.medusa_customer_id,event.external_conversation_id,event.target_external_message_id,event.target_crm_message_id])
      if (!target) return
      if (target.delivery_status==='queued' || target.delivery_status==='failed') throw Error('Message not accepted')
      if (event.crm_id && target.allow_crm_history && event.crm_id!==target.crm_id) throw Error('Binding changed')
      // Preserve the original event (including nullable target IDs) across HTTP retries.
      await post(config,target.allow_crm_history ? event : {...event,crm_id:null,cus_code:null})
    } catch {
      throw Error('CRM reaction delivery failed')
    }
  }
  list.deliver_read_receipt_to_crm = readReceiptTask(pool,config)
  return list
}
