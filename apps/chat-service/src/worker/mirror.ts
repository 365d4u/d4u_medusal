import type { Task } from 'graphile-worker'
import type { Pool, QueryResultRow } from 'pg'
import { z } from 'zod'
import type { Config } from '../config'
import { crmOperatorMessageMirrored } from '../contracts'
import { signature } from '../crm-bridge/signature'
import { conversationId } from '../db/messages'

export function mirrorOrderNotice(pool:Pool,config:Config):Task {
  return async payload=>{
    const {messageId} = z.strictObject({messageId:z.uuid()}).parse(payload)
    const {rows:[m]} = await pool.query(`SELECT m.*,b.external_conversation_id,b.display_name,b.verified_email,
        b.merged_flow_crm_id,b.live_chat_crm_id,b.flow_crm_id,b.cus_code
      FROM chat_messages m JOIN chat_customer_bindings b USING(medusa_customer_id)
      WHERE m.id=$1 AND m.message_source='medusa_outbound' AND m.is_local AND NOT m.is_deleted
        AND m.direction='outbound' AND m.crm_mirror_status IN ('pending','failed')`,[messageId])
    if (!m) return
    let reason = 'CRM mirror unavailable'
    try {
      const hints = m.context_json?.customer_hints
      const key = 'mirror:'+m.external_message_id
      const body = JSON.stringify(crmOperatorMessageMirrored.parse({
        schema_version:1,event_type:'operator.message.mirrored',external_event_id:key,
        account_id:config.CRM_LIVE_CHAT_ACCOUNT_ID,external_message_id:m.external_message_id,
        external_conversation_id:m.external_conversation_id ?? conversationId(m.medusa_customer_id),
        medusa_customer_id:m.medusa_customer_id,occurred_at:m.occurred_at.toISOString(),
        crm_id:m.merged_flow_crm_id ?? m.live_chat_crm_id ?? m.flow_crm_id ?? hints?.crm_id ?? null,
        cus_code:m.cus_code ?? hints?.cus_code ?? null,
        customer_profile:{display_name:m.display_name || 'Customer',verified_email:m.verified_email ?? hints?.verified_email ?? null},
        message:{automation_origin:m.automation_origin,text:m.text ?? undefined,cards:m.cards_json,
          metadata:m.context_json?.metadata,attachments:m.attachments_json.map((f:QueryResultRow)=>({
            type:f.type,url:f.originalUrl,mime_type:f.mimeType,file_name:f.fileName,
            size_bytes:f.sizeBytes,width:f.width,height:f.height,
          }))},
      }))
      const at = String(Math.floor(Date.now()/1000))
      const url = config.CRM_LIVE_CHAT_WEBHOOK_URL ?? config.CRM_LIVE_CHAT_INBOUND_WEBHOOK_URL
      if (!url || !config.CRM_LIVE_CHAT_MIRROR_OUTBOUND_ENABLED || config.CRM_LIVE_CHAT_DRY_RUN) throw Error()
      const response = await fetch(url,{method:'POST',redirect:'error',body,signal:AbortSignal.timeout(10000),headers:{
        'Content-Type':'application/json','X-Chat-Timestamp':at,'Idempotency-Key':key,
        'X-Chat-Signature':signature(config.CRM_LIVE_CHAT_WEBHOOK_SECRET,at,body),
      }})
      await response.body?.cancel()
      if (!response.ok) { reason='CRM HTTP '+response.status; throw Error() }
      await pool.query(`UPDATE chat_messages SET crm_mirror_status='mirrored',crm_mirrored_at=now(),
        crm_mirror_error=NULL WHERE id=$1`,[messageId])
    } catch {
      await pool.query(`UPDATE chat_messages SET crm_mirror_status='failed',crm_mirror_error=$2
        WHERE id=$1 AND crm_mirror_status<>'mirrored'`,[messageId,reason])
      throw Error(reason)
    }
  }
}
