import type { Pool } from 'pg'
import { crmHistoryPage, type LiveChatClaims } from '../contracts'
import type { Config } from '../config'
import { transaction } from '../db/migrate'
import { insertVisible } from './events'

// Only the CRM's customer-visible projection is eligible. No CRM database credentials.
export async function backfill(pool:Pool,c:Config,a:LiveChatClaims) {
  const flow = a.flow_crm_id
  const base = c.CRM_OPEN_API_BASE_URL
  const token = c.CRM_OPEN_API_BEARER_TOKEN
  if (!a.allow_crm_history || !flow || !base || !token) return
  await transaction(pool,async tx=>{
    const {rows:[b]} = await tx.query(`SELECT * FROM chat_customer_bindings WHERE medusa_customer_id=$1 AND flow_crm_id=$2 AND allow_crm_history
      AND (history_backfilled_at IS NULL OR history_backfill_crm_id IS DISTINCT FROM coalesce(merged_flow_crm_id,flow_crm_id)) FOR UPDATE`,[a.sub,flow])
    if (!b) return
    const crm = b.merged_flow_crm_id ?? flow
    const url = new URL('/open-api/v1/customers/'+crm+'/visible-messages',base)
    url.searchParams.set('limit','50')
    const seen = new Set<string>()
    const signal = AbortSignal.timeout(8000)
    for (;;) {
      const response = await fetch(url,{redirect:'error',signal,headers:{Authorization:'Bearer '+token}})
      if (!response.ok) { await response.body?.cancel(); throw Error('CRM history unavailable') }
      const page = crmHistoryPage.parse(await response.json())
      for (const d of page.messages) {
        if (d.canonical_crm_id!==crm || (d.medusa_customer_id && d.medusa_customer_id!==a.sub) ||
          (d.channel==='web_live_chat' && d.account_id!==c.CRM_LIVE_CHAT_ACCOUNT_ID)) continue
        await insertVisible(tx,b,d,true)
      }
      if (!page.next_cursor) break
      if (seen.has(page.next_cursor)) throw Error('Repeated history cursor')
      seen.add(page.next_cursor)
      url.searchParams.set('cursor',page.next_cursor)
    }
    await tx.query(`UPDATE chat_customer_bindings SET history_backfilled_at=now(),history_backfill_crm_id=$2,
      updated_at=now() WHERE medusa_customer_id=$1`,[a.sub,crm])
  }).catch(()=>console.warn('Chat history import deferred'))
}
