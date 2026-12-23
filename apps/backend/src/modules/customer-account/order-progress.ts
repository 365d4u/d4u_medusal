import { randomBytes } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import { orderProgressFocusStages, progressMilestoneLabels, studioOrderNumber, type AdminOrderProgressCreateResponse,
  type AdminOrderProgressRevokeResponse, type OrderProgressConfirmRequest, type OrderProgressConfirmResponse } from '../../shared/contracts'
import { CustomizationError, newId, type Connection, type CustomizationRuntime } from '../customization/store'
import { assertNoPending } from '../customization/card-recovery'
import { sha256 } from '../payment-shared/security'
import { issueFlowCard } from '../../workflows/customization/flow-card'
import { progressOrders, progressOwner, type ProgressOrder } from './progress-owner'
import { currentOrders, display, readItems, readLink } from './progress-read'
export { resolveProgressLink, listProgressLinks, searchProgressCustomers } from './progress-read'

const identifier = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f-\x9f]+$/)
const terms = {
  focus_stage:z.enum(orderProgressFocusStages).nullish(),
  milestone_label:z.enum(progressMilestoneLabels).nullish(),
  next_amount_cents:z.number().int().min(0).max(100000000),
}
const options = {
  ttl_days:z.number().int().min(1).max(365).default(90),
  created_by:identifier.default('system:order_progress'),
  create_short_link:z.boolean().optional(),
  currency_code:z.literal('usd').default('usd'),
}
const item = z.object({...terms,staging_id:identifier.optional(),order_no:identifier.toUpperCase().optional()})
  .strict().refine(i=>!!i.staging_id!==!!i.order_no)
export const progressInput = z.object({...options,items:z.array(item).min(1).max(20)}).strict()
// Keep the original machine-only request usable for a single informational piece.
export const internalProgressInput = z.union([progressInput,z.object({...options,product_no:identifier.toUpperCase(),
  focus_stage:terms.focus_stage}).strict()])
export const confirmInput = z.object({token:z.string().regex(/^pt_[A-Za-z0-9_-]{43}$/),
  mode:z.enum(['single','all']),item_ids:z.array(identifier).max(20).optional()})
  .refine(i=>i.mode==='all' || i.item_ids?.length===1)
function fail(status:number,code:string,message:string):never { throw new CustomizationError(status,code,message) }

function checkedOrigin(value: string, internal = false) {
  const url = new URL(value)
  const local = internal && url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.href !== url.origin + '/') throw new Error('Invalid origin')
  return url.origin
}

async function shorten(api: string, secret: string, input: {ttl_days:number;created_by:string}, id: string, target_url: string) {
  const response = await fetch(checkedOrigin(api, true) + '/api/links', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
    headers:{ 'Content-Type':'application/json', 'X-Shortlink-Api-Token':secret },
    body:JSON.stringify({ target_url, ttl_days:input.ttl_days, entity_type:'order_progress_link',
      entity_ref:id, created_by:input.created_by, idempotency_key:id }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Shortlink failed')
  }
  const result = await response.json() as { short_url?: unknown }
  if (typeof result?.short_url !== 'string') throw new Error('Missing short URL')
  const url = new URL(result.short_url)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !/^\/p\/[A-Za-z0-9]{8}$/.test(url.pathname)) throw new Error('Invalid short URL')
  return url.href
}

export async function issueProgressLink(db:Connection,raw:unknown,
  ensure?:CustomizationRuntime['acl']['resolveOrEnsureCustomer']):Promise<AdminOrderProgressCreateResponse> {
  const parsed = internalProgressInput.safeParse(raw)
  if (!parsed.success) fail(400,'INVALID_REQUEST','Select 1–20 orders with valid stages and amounts')
  const input = parsed.data
  const entries = 'items' in input ? input.items : [{order_no:input.product_no,staging_id:undefined,
    focus_stage:input.focus_stage,milestone_label:null,next_amount_cents:0}]
  const legacy = 'product_no' in input
  const {rows} = await db.query<ProgressOrder>(progressOrders+
    ' AND (s.id=ANY($1::text[]) OR '+(legacy?'upper(btrim(s.flow_product_no))':'s.order_no')+'=ANY($2::text[]))',
    [entries.flatMap(i=>i.staging_id?[i.staging_id]:[]),entries.flatMap(i=>i.order_no?[i.order_no]:[])])
  const orders = entries.map(i=>{
    const found = rows.filter(r=>i.staging_id?r.staging_id===i.staging_id:(legacy?r.flow_product_no:r.order_no)===i.order_no)
    if (!found.length) fail(404,'PRODUCT_NOT_FOUND','Flow order unavailable')
    if (found.length!==1) fail(409,'AMBIGUOUS_PRODUCT','Select by staging ID')
    if (!studioOrderNumber.test(found[0].flow_product_no)) fail(400,'INVALID_PRODUCT_NO','Check the Flow product number')
    return found[0]
  })
  if (new Set(orders.map(o=>o.staging_id)).size!==orders.length) fail(400,'DUPLICATE_PRODUCT','Select each product once')
  const owner = await progressOwner(db,orders)
  if (entries.some(i=>i.next_amount_cents>0)) {
    if (!owner.customer_id && owner.customer_email && ensure) {
      const customer = await ensure({customer_email:owner.customer_email})
      if (customer.email.trim().toLowerCase()===owner.customer_email) owner.customer_id=customer.id
    }
    if (!owner.customer_id || !owner.customer_email)
      fail(400,'BILLING_EMAIL_REQUIRED','Link a verified customer with a valid billing email before requesting payment')
  }
  const id = 'OPL_'+randomBytes(16).toString('hex')
  const token = 'pt_'+randomBytes(32).toString('base64url')
  const origin = checkedOrigin(process.env.STOREFRONT_PUBLIC_ORIGIN || 'https://www.365d4u.com')
  const track_url = origin+'/track/'+token
  const api = process.env.SHORTLINK_API_URL?.trim()
  const secret = process.env.SHORTLINK_API_TOKEN?.trim()
  let short_url:string|undefined
  if (input.create_short_link!==false && api && secret) {
    try { short_url=await shorten(api,secret,input,id,track_url) } catch { /* Optional service, long URL still works. */ }
  }
  if (!short_url && input.create_short_link) fail(502,'SHORTLINK_CREATE_FAILED','Short link unavailable')
  const items = orders.map((o,n)=>({id:newId('opi'),staging_id:o.staging_id,flow_product_no:o.flow_product_no,
    focus_stage:entries[n].focus_stage,milestone_label:entries[n].milestone_label,next_amount_cents:entries[n].next_amount_cents,sort_order:n}))
  // A single statement activates the credential and all of its allocations atomically.
  const {rows:[link]} = await db.query<{expires_at:Date}>(`WITH link AS (
    INSERT INTO public.d4u_order_progress_link
      (id,token_hash,customer_id,customer_email,flow_cus_id,crm_id,currency_code,short_code,short_url,expires_at,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+$10::int*interval '24 hours',$11) RETURNING id,expires_at
    ), items AS (
      INSERT INTO public.d4u_order_progress_link_item
        (id,link_id,staging_id,flow_product_no,focus_stage,milestone_label,next_amount_cents,sort_order)
      SELECT x.id,l.id,x.staging_id,x.flow_product_no,x.focus_stage,x.milestone_label,x.next_amount_cents,x.sort_order
      FROM link l CROSS JOIN jsonb_to_recordset($12::jsonb) x(id text,staging_id text,flow_product_no text,
        focus_stage text,milestone_label text,next_amount_cents int,sort_order int)
    ) SELECT expires_at FROM link`,[id,sha256(token),owner.customer_id,owner.customer_email,owner.flow_cus_id,owner.crm_id,
    input.currency_code,short_url?.slice(-8) ?? null,short_url ?? null,input.ttl_days,input.created_by,JSON.stringify(items)])
  return {id,track_url,expires_at:link.expires_at.toISOString(),...(short_url && {short_url})}
}

export async function revokeProgressLink(db:Connection,id:string):Promise<AdminOrderProgressRevokeResponse> {
  const {rows:[link]} = await db.query(`UPDATE public.d4u_order_progress_link SET revoked_at=coalesce(revoked_at,now()),updated_at=now()
    WHERE id=$1 RETURNING id,revoked_at,short_code`,[id])
  if (!link) fail(404,'NOT_FOUND','Link not found')
  let short_link_revoked=false
  if (link.short_code) {
    try {
      const response = await fetch(checkedOrigin(process.env.SHORTLINK_API_URL!.trim(),true)+'/api/links/revoke-by-entity',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{'Content-Type':'application/json','X-Shortlink-Api-Token':process.env.SHORTLINK_API_TOKEN!.trim()},
        body:JSON.stringify({entity_type:'order_progress_link',entity_ref:id}),
      })
      await response.body?.cancel()
      short_link_revoked=response.ok
    } catch { /* Long link already revoked. Retrying this operation is safe. */ }
    if (!short_link_revoked) fail(502,'SHORTLINK_REVOKE_FAILED','Progress revoked. Retry to revoke the short URL.')
  }
  return {id,revoked_at:link.revoked_at.toISOString(),short_link_revoked}
}

export async function confirmProgressLinkItems(rt:CustomizationRuntime,raw:OrderProgressConfirmRequest):Promise<OrderProgressConfirmResponse> {
  const parsed = confirmInput.safeParse(raw)
  if (!parsed.success) fail(400,'INVALID_REQUEST','Invalid confirmation')
  const {token,mode,item_ids} = parsed.data
  // Policy reads use the raw pool too. Do not wait for a second connection
  // with a link lock held when many customers confirm at the same time.
  const policy = await rt.oceanPolicy?.()
  return rt.transaction(async tx=>{
    const link = await readLink(tx,token,true)
    if (!link) fail(404,'NOT_FOUND','Link not found')
    if (link.expired) fail(410,'EXPIRED','Link expired')
    // All writers lock card -> allocation. The parent serializes confirmations
    // while gateway checkout and settlement take the card lock independently.
    const {rows:cards} = await tx.query(`SELECT id,status,paid_at,provider_payment_id FROM d4u_custom_payment_card
      WHERE id IN (SELECT payment_card_id FROM public.d4u_order_progress_link_item WHERE link_id=$1)
      ORDER BY id FOR UPDATE`,[link.id])
    const rows = await readItems(tx,[link.id],true)
    if (link.expires_at.getTime()<=Date.now()) fail(410,'EXPIRED','Link expired')
    if (item_ids?.some(id=>!rows.some(i=>i.id===id))) fail(400,'INVALID_ITEM','Unknown item')
    const orders = await currentOrders(tx,link,rows,true)
    const selected = rows.filter(i=>mode==='all' || i.id===item_ids![0])
    const unpaid = selected.filter(i=>!i.settled)
    const charges = unpaid.filter(i=>i.next_amount_cents>0)
    const ids = unpaid.map(i=>i.id)
    if (!unpaid.length) return {status:'paid',item_ids:selected.map(i=>i.id),total_amount_cents:0,payment_url:null}
    await tx.query(`UPDATE public.d4u_order_progress_link_item SET confirmed_at=now(),updated_at=now()
      WHERE id=ANY($1::text[]) AND confirmed_at IS NULL`,[ids])
    if (!charges.length) return {status:'confirmed_no_payment',item_ids:ids,total_amount_cents:0,payment_url:null}
    const key = charges.map(i=>i.id).sort().join(',')
    const first = charges[0]
    const batch = (await tx.query(`SELECT payment_card_id FROM public.d4u_order_progress_confirm_batch
      WHERE link_id=$1 AND item_ids_key=$2`,[link.id,key])).rows[0]
    if (first.payable && charges.every(i=>i.payment_card_id===first.payment_card_id && i.payable)) {
      const bound = rows.filter(i=>i.payment_card_id===first.payment_card_id)
      if (mode==='single' || (batch?.payment_card_id===first.payment_card_id && bound.length===charges.length))
        return {status:'confirmed_unpaid',item_ids:mode==='all'?ids:bound.map(i=>i.id),
          total_amount_cents:bound.reduce((sum,i)=>sum+i.next_amount_cents,0),payment_url:'/pay/'+first.payment_card_token}
    }
    for (const id of new Set(charges.flatMap(i=>i.payment_card_id?[i.payment_card_id]:[]))) {
      const old = cards.find(c=>c.id===id)
      if (!old || old.paid_at || old.provider_payment_id || !['open','expired','cancelled'].includes(old.status))
        fail(409,'PAYMENT_PENDING','Check the previous payment first')
      await assertNoPending(tx,id,rows.filter(i=>i.payment_card_id===id).map(i=>i.id))
      await tx.query(`UPDATE d4u_custom_payment_card SET status='cancelled',version=version+1,updated_at=now()
        WHERE id=$1 AND status='open'`,[id])
    }
    if (!link.customer_id || !link.customer_email) fail(400,'BILLING_EMAIL_REQUIRED','Missing billing customer')
    const card = await issueFlowCard(tx,rt,{...link,customer_id:link.customer_id,customer_email:link.customer_email},charges.map(i=>{
      const {product_title,thumbnail_url}=display(orders.get(i.staging_id)!)
      const milestone = i.milestone_label ?? i.focus_stage?.toUpperCase() ?? 'Milestone'
      return {item_type:'flow_order_milestone',progress_link_item_id:i.id,staging_id:i.staging_id,
        flow_product_no:i.flow_product_no,focus_stage:i.focus_stage,milestone_label:i.milestone_label,
        amount_cents:i.next_amount_cents,label:product_title+' · '+milestone,thumbnail_url}
    }),policy)
    if (link.expires_at.getTime()<=Date.now()) fail(410,'EXPIRED','Link expired')
    await tx.query(`INSERT INTO public.d4u_order_progress_confirm_batch
      (id,link_id,item_ids_key,payment_card_id,payment_card_token,total_amount_cents) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT(link_id,item_ids_key) DO UPDATE SET payment_card_id=excluded.payment_card_id,
        payment_card_token=excluded.payment_card_token,total_amount_cents=excluded.total_amount_cents,created_at=now()`,
    [newId('opb'),link.id,key,card.id,card.access_token,card.total_amount_cents])
    await tx.query(`UPDATE public.d4u_order_progress_link_item SET payment_card_id=$1,payment_card_token=$2,updated_at=now()
      WHERE id=ANY($3::text[])`,[card.id,card.access_token,charges.map(i=>i.id)])
    return {status:'confirmed_unpaid',item_ids:ids,total_amount_cents:card.total_amount_cents,payment_url:'/pay/'+card.access_token}
  })
}
