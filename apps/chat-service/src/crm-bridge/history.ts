import type { Pool } from 'pg'
import type { CrmVisibleMessage, LiveChatClaims } from '../contracts'
import type { historyClient } from './history-client'
import type { Config } from '../config'
import { transaction } from '../db/migrate'
import { insertVisible } from './events'

export function belongsToCustomer(d:CrmVisibleMessage,crm:string,customer:string,c:Config) {
  return d.canonical_crm_id===crm && (!d.medusa_customer_id || d.medusa_customer_id===customer) &&
    (d.channel!=='live_chat' || (d.account_id == null
      ? d.workspace_id===c.CRM_WORKSPACE_ID : d.account_id===c.CRM_LIVE_CHAT_ACCOUNT_ID))
}

// Only the CRM's customer-visible projection is eligible. No CRM database credentials.
export async function backfill(pool:Pool,c:Config,a:LiveChatClaims,readPage:ReturnType<typeof historyClient>) {
  const flow = a.flow_crm_id
  if (!a.allow_crm_history || !flow || !readPage) return
  await transaction(pool,async tx=>{
    const {rows:[b]} = await tx.query(`SELECT * FROM chat_customer_bindings WHERE medusa_customer_id=$1 AND flow_crm_id=$2 AND allow_crm_history
      AND (history_backfilled_at IS NULL OR history_backfill_crm_id IS DISTINCT FROM coalesce(merged_flow_crm_id,flow_crm_id)) FOR UPDATE`,[a.sub,flow])
    if (!b) return
    const crm = b.merged_flow_crm_id ?? flow
    let cursor:string|undefined
    const seen = new Set<string>()
    const signal = AbortSignal.timeout(8000)
    for (;;) {
      const page = await readPage(crm,cursor,signal)
      for (const d of page.messages) {
        if (!belongsToCustomer(d,crm,a.sub,c)) continue
        // System notices originate exclusively in the local timeline. A history
        // projection must never resurrect a deleted notice or create an alias.
        if (d.external_message_id?.startsWith('wlc_sys_')) continue
        await insertVisible(tx,b,d,true)
      }
      if (!page.next_cursor) break
      if (seen.has(page.next_cursor)) throw Error('Repeated history cursor')
      seen.add(page.next_cursor)
      cursor = page.next_cursor
    }
    await tx.query(`UPDATE chat_customer_bindings SET history_backfilled_at=now(),history_backfill_crm_id=$2,
      updated_at=now() WHERE medusa_customer_id=$1`,[a.sub,crm])
  }).catch(()=>console.warn('Chat history import deferred'))
}
