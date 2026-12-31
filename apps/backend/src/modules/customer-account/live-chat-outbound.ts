import {loadBatchAnchor} from './stage-links'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { z } from 'zod'
import { outboundDisplayName, chatNoticeToken, medusaOutboundRequest, medusaOutboundResponse, type MedusaOutboundRequest,
  type ChatNoticeResponse } from '../../shared/contracts/live-chat-outbound'
import { liveChatKey } from '../../shared/contracts/live-chat'
import { enqueueWebsiteJob, websiteTransaction } from '../../worker/enqueue'
import type { Connection } from '../customization/store'
import { resolveOrderRoot } from './customer-root'
import { nativeProgressJoin } from './native-order-owner'
import { snapshotMediaVisible } from './progress-notice-media'
import { localChatDecision } from './chat-owner'
import { accountDatabase } from './database'
import { AccountError } from './errors'

export const outboundTask = 'live_chat_outbound_dispatch'
export const progressNoticeOrigin = 'order_progress_notice'
export function queueOutboundDispatch(tx:Connection,deliveryId:string) {
  return enqueueWebsiteJob(tx,outboundTask,{deliveryId},{jobKey:outboundTask+':'+deliveryId,maxAttempts:8})
}
const hash = (value:string)=>createHash('sha256').update(value).digest('hex')
const delivery = 'public.d4u_live_chat_outbound_delivery'
const links = 'public.d4u_chat_notice_link'

export async function getLiveChatDelivery(db:Connection,id:string) {
  const {rows:[row]} = await db.query(`SELECT id,status,attempt_count,last_error,chat_message_id,
    chat_external_message_id,chat_conversation_id,sent_at,updated_at FROM ${delivery} WHERE id=$1`,[id])
  return row ?? null
}

// The raw token is returned exactly once. Reissuing a link requires a new token.
export async function createChatNoticeLink(tx:Connection,deliveryId:string,ttlSeconds=86400) {
  z.int().min(1).max(7*86400).parse(ttlSeconds)
  const token = randomBytes(32).toString('base64url')
  const {rows:[row]} = await tx.query(`INSERT INTO ${links}
    (id,token_hash,delivery_id,medusa_customer_id,chat_message_id,automation_origin,expires_at)
    SELECT $1,$2,id,medusa_customer_id,chat_message_id,automation_origin,now()+$4*interval '1 second'
    FROM ${delivery} WHERE id=$3 AND status NOT IN ('failed','cancelled') FOR UPDATE
    RETURNING id,expires_at`,[randomUUID(),hash(token),deliveryId,ttlSeconds])
  if (!row) throw new AccountError(409,'NOTICE_UNAVAILABLE')
  return {id:row.id as string,expires_at:row.expires_at as Date,path:'/account/messages/notice/'+token}
}

export async function revokeChatNoticeLink(tx:Connection,id:string) {
  await tx.query(`UPDATE ${links} SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL`,[id])
}

type Input = MedusaOutboundRequest & {order_id?:string|null;notice_ttl_seconds?:number}
// Caller owns BEGIN/COMMIT. No network calls, separate clients or plaintext
// notice tokens are allowed in the business transaction or the Graphile job.
export async function enqueueLiveChatOutboundNotice(tx:Connection,input:Input) {
  if (tx instanceof Pool) throw Error('Expected a caller-owned transaction')
  const {order_id,notice_ttl_seconds,...message} = input
  const order = liveChatKey.nullish().parse(order_id) ?? null
  const data = medusaOutboundRequest.parse(message)
  const id = randomUUID()
  const {rows} = await tx.query(`INSERT INTO ${delivery}
    (id,idempotency_key,medusa_customer_id,automation_origin,order_id,payload_snapshot_json)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`,
  [id,data.idempotency_key,data.medusa_customer_id,data.automation_origin,order,data])
  if (!rows.length) {
    const {rows:[same]} = await tx.query(`SELECT id FROM ${delivery} WHERE idempotency_key=$1
      AND order_id IS NOT DISTINCT FROM $2 AND payload_snapshot_json=$3::jsonb`,[data.idempotency_key,order,data])
    if (!same) throw new AccountError(409,'IDEMPOTENCY_CONFLICT')
    return {deliveryId:String(same.id),deduplicated:true,notice:null}
  }
  const notice = notice_ttl_seconds===undefined ? null : await createChatNoticeLink(tx,id,notice_ttl_seconds)
  await queueOutboundDispatch(tx,id)
  return {deliveryId:id,deduplicated:false,notice}
}

async function lookup(db:Connection,token:unknown) {
  if (!chatNoticeToken.safeParse(token).success) return
  const {rows:[link]} = await db.query(`SELECT l.medusa_customer_id,l.automation_origin,
      coalesce(l.chat_message_id,d.chat_message_id) AS message_id,c.email FROM ${links} l
    JOIN ${delivery} d ON d.id=l.delivery_id AND d.medusa_customer_id=l.medusa_customer_id
    JOIN public.customer c ON c.id=l.medusa_customer_id AND c.deleted_at IS NULL AND c.has_account
    WHERE l.token_hash=$1 AND l.expires_at>clock_timestamp() AND l.revoked_at IS NULL
      AND d.status NOT IN ('cancelled','failed')`,[hash(String(token))])
  if(link) return link
  const batch=await loadBatchAnchor(db,hash(String(token)))
  if(!batch || batch.revoked_at || batch.expired) return
  const {verifyRemoteAnchor}:typeof import('./notice-guest')=require('./notice-guest')
  await verifyRemoteAnchor(JSON.stringify(batch.anchor))
  return batch
}

export async function resolveChatNotice(db:Connection,token:unknown,actor?:string):Promise<ChatNoticeResponse> {
  const link = await lookup(db,token)
  if (!link) return {state:'invalid'}
  if (actor===link.medusa_customer_id) return {state:'matched',message_id:link.message_id,automation_origin:link.automation_origin}
  const email = z.email().max(320).safeParse(link.email)
  if (!email.success) return {state:'invalid'}
  const [name,domain] = email.data.split('@')
  const masked_email = (name.length>1?name[0]:'')+'***@'+domain
  return {state:actor?'wrong_account':'unauthenticated',masked_email}
}

// Only for the login POST handlers. Resolve the mailbox afresh for both steps.
export async function noticeLoginEmail(db:Connection,token:unknown) {
  const link = await lookup(db,token)
  if (!link || !z.email().safeParse(link.email).success) throw new AccountError(400,'INVALID_NOTICE')
  return String(link.email)
}

export async function ownsOrder(tx:Connection,id:string,customer:string) {
  const {rows:[order]} = await tx.query(`SELECT o.customer_no,native.id AS native_id
    FROM public.d4u_order o ${nativeProgressJoin}
    WHERE o.id=$1 AND o.deleted_at IS NULL AND NOT o.is_test
      AND lower(btrim(o.status)) NOT IN ('cancelled','canceled','hold','review','draft')
      AND o.detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'`,[id])
  if (!order) return false
  if (!order.customer_no) return order.native_id===customer
  const root = await resolveOrderRoot(tx,{medusa_customer_id:customer})
  return !!root?.active_medusa_customer_ids.includes(customer) && root.all_customer_nos.includes(order.customer_no)
}

export function chatEndpoint(path:'outbound-messages'|'notice-anchor',base=process.env.LIVE_CHAT_API_BASE_URL) {
  const url = URL.parse(base ?? '')
  if (!url || url.username || url.password || url.search || url.hash ||
    (url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))))
    throw Error('Invalid chat endpoint')
  url.pathname = url.pathname.replace(/\/+$/,'')+'/internal/medusa/'+path
  return url
}

// No login session exists for a delivery. Require durable mailbox proof in
// addition to the same local owner decision used for Live Chat sessions.
async function outboundHints(pool:Pool,id:string,explicit:MedusaOutboundRequest['customer_hints']) {
  return accountDatabase(pool).run(work=>work.transaction(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const {rows:[customer]} = await tx.query(`SELECT c.first_name,c.last_name,i.email_normalized,i.verified_at
      FROM public.customer c LEFT JOIN public.d4u_customer_identity i
        ON i.medusa_customer_id=c.id AND i.status='active' AND i.email_normalized=lower(btrim(c.email))
      WHERE c.id=$1 AND c.deleted_at IS NULL AND c.has_account`,[id])
    const email = customer?.email_normalized
    const owner = email ? await localChatDecision(tx,{id,email}) : null
    const profile = owner?.cus ? (await tx.query(
      'SELECT display_name FROM public.d4u_customer_profile WHERE customer_no=$1',[owner.cus])).rows[0] : null
    const display_name = outboundDisplayName(explicit?.display_name) ?? outboundDisplayName(profile?.display_name)
      ?? outboundDisplayName([customer?.first_name,customer?.last_name].map(s=>s?.trim()).filter(Boolean).join(' '))
    let verified_email = explicit?.verified_email
    if (!verified_email && owner?.cus && customer.verified_at && z.email().max(254).safeParse(email).success && !email.includes('/')) {
      const {rows:conflicts} = await tx.query(`SELECT 1 FROM public.d4u_customer_auth_identity
        WHERE customer_id=$1 AND deleted_at IS NULL AND (email_verified IS NOT TRUE OR email_normalized IS DISTINCT FROM $2)
        UNION ALL SELECT 1 FROM public.provider_identity p JOIN public.auth_identity a ON a.id=p.auth_identity_id
        LEFT JOIN public.d4u_customer_credential_state s ON s.customer_id=$1
        WHERE a.app_metadata->>'customer_id'=$1 AND a.deleted_at IS NULL AND p.deleted_at IS NULL
          AND p.provider='customer-emailpass' AND (lower(btrim(p.entity_id)) IS DISTINCT FROM $2
            OR s.password_verified_source IS DISTINCT FROM 'account_verified') LIMIT 1`,[id,email])
      if (!conflicts.length) verified_email = email
    }
    const crm_id = explicit?.crm_id ?? owner?.local ?? undefined
    const cus_code = explicit?.cus_code ?? liveChatKey.max(64).safeParse(owner?.cus).data
    return crm_id || cus_code || verified_email || display_name ? {crm_id,cus_code,verified_email,display_name} : undefined
  }))
}

export async function dispatchLiveChatOutbound(pool:Pool,payload:unknown,finalAttempt=false) {
  const {deliveryId:id} = z.strictObject({deliveryId:z.uuid()}).parse(payload)
  const {completeStage}:typeof import('./stage-mail')=require('./stage-mail')
  const row = await websiteTransaction(pool,async tx=>{
    const {rows:[d]} = await tx.query(`SELECT * FROM ${delivery} WHERE id=$1 FOR UPDATE`,[id])
    if (!d || !['queued','sending'].includes(d.status)) return
    const {rowCount} = await tx.query('SELECT 1 FROM public.customer WHERE id=$1 AND deleted_at IS NULL AND has_account',[d.medusa_customer_id])
    if (!rowCount || (d.order_id && !await ownsOrder(tx,d.order_id,d.medusa_customer_id))) {
      await tx.query(`UPDATE ${delivery} SET status='cancelled',last_error='OWNER_UNAVAILABLE',updated_at=now() WHERE id=$1`,[id])
      await completeStage(tx,id)
      return
    }
    if (d.automation_origin===progressNoticeOrigin && d.operator_user_id &&
        !await snapshotMediaVisible(tx,d.order_id,d.payload_snapshot_json)) {
      await tx.query(`UPDATE ${delivery} SET status='cancelled',last_error='MEDIA_UNAVAILABLE',updated_at=now() WHERE id=$1`,[id])
      await completeStage(tx,id)
      return
    }
    await tx.query(`UPDATE ${delivery} SET status='sending',attempt_count=attempt_count+1,updated_at=now() WHERE id=$1`,[id])
    return d
  })
  if (!row) return
  // The single keyed job can resume a crashed 'sending' attempt. Never keep
  // a transaction open across HTTP. The remote key covers lost responses.
  let retry = true
  let reason = 'CHAT_UNAVAILABLE'
  try {
    const data = medusaOutboundRequest.parse(row.payload_snapshot_json)
    if (data.medusa_customer_id!==row.medusa_customer_id || data.idempotency_key!==row.idempotency_key ||
        data.automation_origin!==row.automation_origin) throw Error()
    const secret = process.env.MEDUSA_INTERNAL_WEBHOOK_SECRET
    if (!secret || secret.trim().length<32) throw Error()
    data.customer_hints = await outboundHints(pool,data.medusa_customer_id,data.customer_hints)
    const body = JSON.stringify(data)
    const at = String(Math.floor(Date.now()/1000))
    const response = await fetch(chatEndpoint('outbound-messages'),{method:'POST',redirect:'error',body,signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','X-Chat-Timestamp':at,
        'X-Chat-Signature':'sha256='+createHmac('sha256',secret).update(at+'.'+body).digest('hex')}})
    if (!response.ok) {
      reason = 'CHAT_HTTP_'+response.status
      retry = response.status>=500 || [408,425,429].includes(response.status)
      await response.body?.cancel()
      throw Error()
    }
    const result = medusaOutboundResponse.parse(await response.json())
    await websiteTransaction(pool,async tx=>{
      const {rowCount} = await tx.query(`UPDATE ${delivery} SET status='sent',chat_message_id=$2,
        chat_external_message_id=$3,chat_conversation_id=$4,last_error=NULL,sent_at=now(),updated_at=now()
        WHERE id=$1 AND status IN ('sending','queued')`,
      [id,result.message_id,result.external_message_id,result.conversation_id])
      if (rowCount) await tx.query(`UPDATE ${links} SET chat_message_id=$2 WHERE delivery_id=$1`,[id,result.message_id])
      if (rowCount && row.order_id && row.automation_origin===progressNoticeOrigin) {
        await tx.query(`UPDATE public.d4u_order_progress_queue
          SET status='notified',notified_at=now(),updated_at=now()
          WHERE order_id=$1 AND latest_chat_delivery_id=$2 AND status='pending'`,[row.order_id,id])
        await completeStage(tx,id)
      }
    })
  } catch {
    await pool.query(`UPDATE ${delivery} SET status=$2,last_error=$3,updated_at=now()
      WHERE id=$1 AND status='sending' AND attempt_count=$4`,
    [id,retry && !finalAttempt?'queued':'failed',reason,row.attempt_count+1])
    if (retry) throw Error(reason)
  }
}
