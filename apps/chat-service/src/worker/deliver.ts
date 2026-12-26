import type { TaskList } from 'graphile-worker'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Config } from '../config'
import { crmInbound, crmReactionUpdated, crmReceipt, type CrmInbound } from '../contracts'
import { signature } from '../crm-bridge/signature'
import { inScope } from '../db/replies'
import type { Media } from '../media'
import type { Streams } from '../stream'
import { readReceiptTask } from './read-receipt'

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
      const {rows:[m]} = await pool.query(`SELECT m.id,m.medusa_customer_id,m.crm_id,m.sender_display_name,
        m.kind,m.text,m.context_json,m.occurred_at,m.attachments_json,m.allow_crm_history AS queued_history,
        b.allow_crm_history,b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id,b.cus_code,b.verified_email,b.login_email,b.external_conversation_id,
        r.external_message_id AS reply_external,r.crm_message_id AS reply_crm,r.channel AS reply_channel
        FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id)
        LEFT JOIN chat_messages r ON r.id=m.reply_to_message_id AND r.medusa_customer_id=m.medusa_customer_id
          AND NOT r.is_deleted AND ${inScope('r',true)}
        WHERE m.external_message_id=$1 AND m.is_local AND NOT m.is_deleted AND m.delivery_status='queued'`,[external])
      if (!m) return
      const owner = m.medusa_customer_id
      const allowed = m.queued_history && m.allow_crm_history
      const crm = allowed ? m.merged_flow_crm_id ?? m.flow_crm_id ?? m.live_chat_crm_id : null
      if (m.crm_id && m.crm_id!==crm) throw Error('Binding changed')
      // Keep the stored context intact while older CRM inboxes reject source keys.
      const context = {...m.context_json}
      if (!config.CRM_LIVE_CHAT_SEND_CLIENT_SOURCE) {
        delete context.client_platform
        delete context.client_origin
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
      const result = await pool.query(`UPDATE chat_messages SET delivery_status='sent',updated_at=now()
        WHERE external_message_id=$1 AND is_local AND NOT is_deleted AND delivery_status='queued'`,[external])
      if (result.rowCount) await streams.publish(owner,m,{type:'message.status',id:m.id,deliveryStatus:'sent'})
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
