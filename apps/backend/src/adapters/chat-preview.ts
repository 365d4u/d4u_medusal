import { createHmac } from 'node:crypto'
import { AccountError } from '../modules/customer-account/errors'
import { previewHistoryPage, previewHistoryQuery, previewMediaQuery, staffPreviewRequest,
  type StaffPreviewRequest } from '../shared/contracts/chat-preview'

export function previewRequest(resource:'history'|'media',fields:Record<string,unknown>):StaffPreviewRequest['request'] {
  try {
    return resource==='media' ? {resource,query:previewMediaQuery.parse(fields)}
      : {resource:'messages',query:previewHistoryQuery.parse(fields)}
  } catch { throw new AccountError(400,'INVALID_INPUT') }
}

const unavailable = ()=>new AccountError(503,'CHAT_UNAVAILABLE')

export function previewService() {
  const base = process.env.LIVE_CHAT_API_BASE_URL
  if (!base) return null
  const secret = process.env.LIVE_CHAT_JWT_SECRET
  const url = URL.parse(base)
  if (!secret || Buffer.byteLength(secret)<32 || !url || url.username || url.password || url.search || url.hash ||
      (url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname))))
    throw unavailable()

  return (view:string,customer:string,owner:{crm_id:string|null}|null,request:StaffPreviewRequest['request'])=>{
    const iat = Math.floor(Date.now()/1000)
    const claims = staffPreviewRequest.parse({purpose:'staff_preview',iat,exp:iat+30,view,
      medusa_customer_id:customer,flow_crm_id:owner?.crm_id ?? null,allow_crm_history:!!owner,request})
    const data = Buffer.from(JSON.stringify(claims)).toString('base64url')
    const signature = createHmac('sha256',secret).update('staff-preview-v1.'+data).digest('base64url')
    const endpoint = base.replace(/\/+$/,'')+'/internal/preview/'+request.resource
    const get = (init:RequestInit)=>{
      const headers = new Headers(init.headers)
      headers.set('x-chat-preview',data+'.'+signature)
      return fetch(endpoint,{...init,method:'GET',headers,credentials:'omit',redirect:'error',cache:'no-store'})
    }
    return {
      endpoint,get,
      async history() {
        const response = await get({signal:AbortSignal.timeout(9500)}).catch(()=>{throw unavailable()})
        if (response.status!==200) {
          await response.body?.cancel()
          if (response.status===400) throw new AccountError(400,'INVALID_INPUT')
          throw unavailable()
        }
        const page = previewHistoryPage.safeParse(await response.json().catch(()=>null))
        if (!page.success || request.resource!=='messages' || page.data.channel!==(request.query.channel ?? 'all'))
          throw unavailable()
        return page.data
      },
    }
  }
}
