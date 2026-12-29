import { z } from 'zod'
import type { Config } from '../config'
import { crmHistoryPage, crmVisibleMessage } from '../contracts'

const credentials = z.object({
  access_token:z.string().min(1),
  expires_in:z.coerce.number().positive().optional(),
})
type Grant = {bearer:string;refreshAt:number}

// One cache per service instance. Concurrent imports share a grant request,
// but a customer's pagination timeout must not cancel another customer's token.
export function historyClient(c:Config,preview=false) {
  const base = c.CRM_OPEN_API_BASE_URL
  const id = c.CRM_OPEN_API_CLIENT_ID
  const secret = c.CRM_OPEN_API_CLIENT_SECRET
  const fixed = c.CRM_OPEN_API_BEARER_TOKEN
  if (!base || (!(id && secret) && !fixed)) return
  const tokenUrl = c.CRM_OPEN_API_TOKEN_URL ?? new URL('/api/auth/oauth2/token',base)
  let cached:Grant|undefined
  let pending:Promise<Grant>|undefined

  async function exchange(client_id:string,client_secret:string) {
    const started = Date.now()
    const response = await fetch(tokenUrl,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
      headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({
        grant_type:'client_credentials',client_id,client_secret,scope:c.CRM_OPEN_API_SCOPE,resource:c.CRM_OPEN_API_RESOURCE!,
      }),
    })
    if (!response.ok) { await response.body?.cancel(); throw Error('CRM authorization unavailable') }
    const grant = credentials.parse(await response.json())
    // An issuer omitting the lifetime grants one use only.
    cached = {bearer:grant.access_token,refreshAt:started+((grant.expires_in ?? 0)-60)*1000}
    return cached
  }

  async function token() {
    if (!id || !secret) return {bearer:fixed!,refreshAt:Infinity}
    if (cached && Date.now()<cached.refreshAt) return cached
    pending ??= exchange(id,secret).finally(()=>{ pending=undefined })
    return pending
  }

  return async (customer:string,cursor:string|undefined,signal:AbortSignal)=>{
    const url = new URL('/open-api/v1/customers/'+encodeURIComponent(customer)+'/visible-messages',base)
    url.searchParams.set('limit','50')
    if (cursor) url.searchParams.set('cursor',cursor)
    for (let attempt=0;attempt<2;attempt++) {
      signal.throwIfAborted()
      const grant = await token()
      const response = await fetch(url,{redirect:'error',signal,headers:{
        Authorization:'Bearer '+grant.bearer,'X-Workspace-Id':c.CRM_WORKSPACE_ID,
      }})
      if (response.ok) {
        const body = await response.json() as Record<string,unknown>
        // Drop non-public rows individually for preview, without relaxing normal import validation.
        if (preview) for (const key of ['messages','data']) {
          const rows = body?.[key]
          if (Array.isArray(rows) && rows.length<=50) body[key] = rows.filter(row=>
            row && !row.is_deleted && !row.deleted_at && !row.recalled_at && !row.is_recalled &&
            !row.is_internal_note && !row.customer_suppressed && !row.system_event && !row.is_test &&
            crmVisibleMessage.safeParse(row).success)
        }
        const page = crmHistoryPage.parse(body)
        if ((page.canonical_crm_id && page.canonical_crm_id!==customer) ||
          page.messages.some(m=>m.workspace_id!==undefined && m.workspace_id!==c.CRM_WORKSPACE_ID))
          throw Error('CRM history scope mismatch')
        return {messages:page.messages,next_cursor:page.next_cursor}
      }
      await response.body?.cancel()
      if (response.status!==401 || !id) break
      // A late 401 must not evict another request's newly refreshed grant.
      if (cached===grant) cached=undefined
    }
    throw Error('CRM history unavailable')
  }
}
