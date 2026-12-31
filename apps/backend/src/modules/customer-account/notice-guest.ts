import {loadBatchAnchor} from './stage-links'
import { createHash, createHmac } from 'node:crypto'
import { generateJwtToken } from '@medusajs/framework/utils'
import { z } from 'zod'
import { chatNoticeToken, noticeGuestAnchor, noticeGuestAudience, noticeGuestClaims,
  type ChatNoticeGuestInfo, type NoticeGuestSession } from '../../shared/contracts/live-chat-outbound'
import type { Connection } from '../customization/store'
import type { AccountDatabase } from './database'
import { AccountError } from './errors'
import { chatEndpoint, ownsOrder, progressNoticeOrigin } from './live-chat-outbound'

const hash = (s:string)=>createHash('sha256').update(s).digest('hex')
const unavailable = ()=>new AccountError(409,'NOTICE_UNAVAILABLE')

type Link = {
  id:string;medusa_customer_id:string;expires_at:Date;revoked_at:Date|null;guest_expires_at:Date
  expired:boolean;email:string;order_id:string;anchor_message_id:string|null;external_message_id:string|null
  idempotency_key:string;consistent:boolean
}

async function lookup(db:Connection,token:string,lock=false) {
  if (!chatNoticeToken.safeParse(token).success) return
  const {rows:[r]} = await db.query<Link>(`SELECT l.id,l.medusa_customer_id,l.expires_at,l.revoked_at,
    least(l.created_at+interval '72 hours',l.expires_at) AS guest_expires_at,
    l.expires_at<=clock_timestamp() AS expired,c.email,d.order_id,
    d.chat_message_id AS anchor_message_id,d.chat_external_message_id AS external_message_id,
    d.idempotency_key,d.status='sent' AND d.automation_origin=$2 AND d.order_id IS NOT NULL
      AND l.chat_message_id=d.chat_message_id AND d.sent_at IS NOT NULL
      AND d.payload_snapshot_json->>'medusa_customer_id'=l.medusa_customer_id
      AND d.payload_snapshot_json->>'automation_origin'=l.automation_origin
      AND d.payload_snapshot_json->>'idempotency_key'=d.idempotency_key AS consistent
    FROM public.d4u_chat_notice_link l
    JOIN public.d4u_live_chat_outbound_delivery d ON d.id=l.delivery_id AND d.medusa_customer_id=l.medusa_customer_id
      AND d.automation_origin=l.automation_origin AND d.status NOT IN ('cancelled','failed')
    JOIN public.customer c ON c.id=l.medusa_customer_id AND c.has_account AND c.deleted_at IS NULL
    WHERE l.token_hash=$1 ${lock?'FOR SHARE OF l,d,c':''}`,[hash(token),progressNoticeOrigin])
  if (!r) return loadBatchAnchor(db,hash(token),lock)
  if (!z.uuid().safeParse(r.id).success || !z.email().max(320).safeParse(r.email).success) return
  const anchor = noticeGuestAnchor.safeParse({medusa_customer_id:r.medusa_customer_id,
    anchor_message_id:r.anchor_message_id,external_message_id:r.external_message_id})
  return {...r,anchor:r.consistent && anchor.success && r.external_message_id==='wlc_sys_'+hash(r.idempotency_key)
    ? anchor.data : null}
}

export async function guestInfo(db:Connection,token:string,actor?:string):Promise<ChatNoticeGuestInfo> {
  const r = await lookup(db,token)
  if (!r || r.revoked_at || r.expired) return {
    status:!r?'not_found':r.revoked_at?'revoked':'expired',guest_access_mode:'unavailable',
  }
  if(r.anchor?.anchor_scope==='batch') await verifyRemoteAnchor(JSON.stringify(r.anchor))
  const [name,domain] = r.email.split('@')
  const account_match = actor ? actor===r.medusa_customer_id : null
  const valid = r.anchor && await ownsOrder(db,r.order_id,r.medusa_customer_id)
  if (Date.now()>=r.expires_at.getTime()) return {status:'expired',guest_access_mode:'unavailable'}
  return {status:'valid',account_match,masked_email:(name.length>1?name[0]:'')+'***@'+domain,
    anchor_message_id:valid && account_match!==false ? r.anchor_message_id : null,
    expires_at:r.expires_at.toISOString(),guest_expires_at:r.guest_expires_at.toISOString(),
    guest_access_mode:!valid || account_match===false ? 'unavailable' :
      Date.now()>=r.guest_expires_at.getTime() ? 'otp_required_guest_expired' : 'guest_ready'}
}

async function eligible(db:Connection,token:string,actor?:string,lock=false) {
  const r = await lookup(db,token,lock)
  if (!r) throw new AccountError(404,'INVALID_NOTICE')
  if (r.revoked_at) throw new AccountError(410,'NOTICE_REVOKED')
  if (r.expired) throw new AccountError(410,'NOTICE_EXPIRED')
  if (actor && actor!==r.medusa_customer_id) throw new AccountError(403,'WRONG_ACCOUNT')
  if (!r.anchor || !await ownsOrder(db,r.order_id,r.medusa_customer_id)) throw unavailable()
  if (Date.now()>=r.expires_at.getTime()) throw new AccountError(410,'NOTICE_EXPIRED')
  if (Date.now()>=r.guest_expires_at.getTime()) throw new AccountError(403,'GUEST_WINDOW_EXPIRED')
  return {...r,anchor:r.anchor}
}

export async function guestSession(db:AccountDatabase,token:string,actor?:string):Promise<NoticeGuestSession> {
  const before = await db.run(work=>eligible(work,token,actor))
  const secret = process.env.LIVE_CHAT_JWT_SECRET
  const base=process.env.LIVE_CHAT_API_BASE_URL
  if(!secret || secret.length<32 || !base) throw new AccountError(503,'CHAT_UNAVAILABLE')
  const body=JSON.stringify(before.anchor)
  await verifyRemoteAnchor(body)

  // Serialize signing with revocation and revalidate after the network round trip.
  return db.run(work=>work.transaction(async tx=>{
    const r = await eligible(tx,token,actor,true)
    if (r.id!==before.id || r.order_id!==before.order_id || JSON.stringify(r.anchor)!==body) throw unavailable()
    const iat = Math.floor(Date.now()/1000)
    const guest_expires_at = Math.floor(r.guest_expires_at.getTime()/1000)
    if (guest_expires_at<=iat) throw new AccountError(403,'GUEST_WINDOW_EXPIRED')
    const {exp,...claims} = noticeGuestClaims.parse({...r.anchor,notice_link_id:r.id,
      purpose:'notice_guest_chat',aud:noticeGuestAudience,iat,guest_expires_at,exp:Math.min(iat+600,guest_expires_at)})
    return {token:generateJwtToken(claims,{secret,expiresIn:exp-iat,jwtOptions:{algorithm:'HS256'}}),
      expires_at:new Date(exp*1000).toISOString(),guest_expires_at:r.guest_expires_at.toISOString(),
      chat_api_base_url:base.replace(/\/$/,''),anchor_message_id:r.anchor.anchor_message_id}
  }))
}

export async function verifyRemoteAnchor(body:string) {
  const internal = process.env.MEDUSA_INTERNAL_WEBHOOK_SECRET
  const base = process.env.LIVE_CHAT_API_BASE_URL
  const offline = ()=>new AccountError(503,'CHAT_UNAVAILABLE')
  if (!internal || internal.trim().length<32 || !base) throw offline()
  // Verify the actual chat row with the signed dispatch identity, without holding a DB connection.
  const at = String(Math.floor(Date.now()/1000))
  let response:Response
  try {
    // Store API serves the public base to clients, while internal routes are intentionally
    // absent from the public reverse proxy. Only allow a shared loopback base for local use.
    const publicURL = chatEndpoint('notice-anchor',base)
    const internalBase = process.env.LIVE_CHAT_INTERNAL_API_BASE_URL
    if (!internalBase && !['localhost','127.0.0.1','[::1]'].includes(publicURL.hostname)) throw offline()
    response = await fetch(chatEndpoint('notice-anchor',internalBase || base),{method:'POST',redirect:'error',body,
      signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json','X-Chat-Timestamp':at,
        'X-Chat-Signature':'sha256='+createHmac('sha256',internal).update(at+'.'+body).digest('hex')}})
  } catch { throw offline() }
  await response.body?.cancel()
  if (response.status===404) throw unavailable()
  if (response.status!==204) throw offline()
}
