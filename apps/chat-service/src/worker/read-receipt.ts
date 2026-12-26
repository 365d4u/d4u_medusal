import type { Task } from 'graphile-worker'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { Config } from '../config'
import { crmReadReceiptEventSchema, crmReference, liveChatKey } from '../contracts'
import { signature } from '../crm-bridge/signature'
import { pendingReceipt, readReceiptEndpoint, rearmReceipt } from '../db/read-receipts'

const payloadSchema = z.strictObject({owner:liveChatKey,conversation:crmReference})

export function readReceiptTask(pool:Pool,config:Config):Task {
  return async (payload,{job})=>{
    const url = readReceiptEndpoint(config)
    if (!url) return
    const {owner,conversation} = payloadSchema.parse(payload)
    const receipt = await pendingReceipt(pool,owner,conversation)
    if (!receipt) return
    const readAt = receipt.pending_read_at.toISOString()
    // Both the event ID and payload timestamps belong to the watermark, not
    // the HTTP attempt. Only the signature timestamp changes on retry.
    const event = crmReadReceiptEventSchema.parse({
      schema_version:1,event_type:'customer.messages.read',external_event_id:receipt.pending_event_id,
      account_id:config.CRM_LIVE_CHAT_ACCOUNT_ID,medusa_customer_id:owner,crm_id:receipt.crm_id,
      read_up_to_crm_message_id:receipt.pending_read_crm_message_id,
      read_up_to_external_message_id:receipt.pending_read_external_message_id,
      read_at:readAt,occurred_at:readAt,client_platform:receipt.client_platform,
    })
    const body = JSON.stringify(event)
    const at = String(Math.floor(Date.now()/1000))
    const response = await fetch(url,{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(5000),headers:{
      'Content-Type':'application/json','Idempotency-Key':event.external_event_id,'X-Chat-Timestamp':at,
      'X-Chat-Signature':signature(config.CRM_LIVE_CHAT_WEBHOOK_SECRET,at,body),
    }}).catch(()=>undefined)
    await response?.body?.cancel().catch(()=>{})
    const status = response?.status
    if (status===200) {
      // A newer read can arrive during fetch. Only acknowledge the sent snapshot.
      await pool.query(`UPDATE chat_read_receipts SET synced_read_sequence_id=$3,synced_read_at=$4,updated_at=now()
        WHERE medusa_customer_id=$1 AND external_conversation_id=$2 AND synced_read_sequence_id<$3`,
      [owner,conversation,receipt.pending_read_sequence_id,readAt])
      return
    }
    if (status && status>=400 && status<500 && status!==429) {
      await pool.query(`UPDATE chat_read_receipts SET rejected_at=now(),updated_at=now()
        WHERE medusa_customer_id=$1 AND external_conversation_id=$2 AND pending_event_id=$3`,
      [owner,conversation,event.external_event_id])
      console.warn(JSON.stringify({event:'chat.read_receipt.rejected',status}))
      return
    }
    if (job.attempts>=job.max_attempts) {
      await rearmReceipt(pool,owner,conversation,event.external_event_id,config.LIVE_CHAT_MAX_ATTEMPTS)
      return
    }
    throw Error('CRM read receipt temporarily unavailable')
  }
}
