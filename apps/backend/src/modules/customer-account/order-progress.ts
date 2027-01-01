import { confirmNativeNotice, nativeLinkInsert } from './native-progress'
import { requireProgressPayment } from '../../lib/flow-transition-guards'
import { checkedOrigin, shortLinkRequest } from '../../lib/short-links'
import { randomBytes } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import { defaultProgressMilestoneLabels, orderProgressFocusStages, progressMilestoneLabels, isProgressOrderNumber, type AdminOrderProgressCreateResponse,
  type AdminOrderProgressRevokeResponse, type OrderProgressConfirmRequest, type OrderProgressConfirmResponse } from '../../shared/contracts'
import { CustomizationError, newId, type Connection, type CustomizationRuntime } from '../customization/store'
import { assertNoPending } from '../customization/card-recovery'
import { sha256 } from '../payment-shared/security'
import { issueFlowCard } from '../../workflows/customization/flow-card'
import { assertSameOwner, checkCharge, matchNumbers, orderNumbers, manualProgressOrders, progressOwner, type ProgressOrder } from './progress-owner'
import { assertProgressWritable, confirmProgressQueue, revokeProgressNotice } from './progress-queue'
import { currentOrders, display, mediaGroups, readItems, readLink, repriceProgressItems } from './progress-read'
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
const item = z.union([
  z.object({...terms,order_id:identifier.optional(),order_no:identifier.toUpperCase().optional()})
    .strict().refine(i=>!!i.order_id!==!!i.order_no),
  z.object({order_id:identifier,amount_cents:terms.next_amount_cents,
    focus_stage:terms.focus_stage,milestone_label:terms.milestone_label}).strict()
    .transform(({amount_cents,...i})=>({...i,order_no:undefined,next_amount_cents:amount_cents})),
])
export const progressInput = z.object({...options,items:z.array(item).min(1).max(20)}).strict()
// Keep the original machine-only request usable for a single informational piece.
export const internalProgressInput = z.union([progressInput,z.object({...options,product_no:identifier.toUpperCase(),
  focus_stage:terms.focus_stage}).strict()])
export const confirmInput = z.object({token:z.string().regex(/^pt_[A-Za-z0-9_-]{43}$/),
  mode:z.enum(['single','all']),item_ids:z.array(identifier).max(20).optional()})
  .refine(i=>i.mode==='all' || i.item_ids?.length===1)
function fail(status:number,code:string,message:string):never { throw new CustomizationError(status,code,message) }

async function shorten(input: {ttl_days:number;created_by:string}, id: string, target_url: string) {
  const result=await shortLinkRequest<{short_url?:unknown}>('',{namespace:'p',target_url,ttl_days:input.ttl_days,
    entity_type:'order_progress_link',entity_ref:id,created_by:input.created_by,idempotency_key:id})
  if (typeof result?.short_url !== 'string') throw new Error('Missing short URL')
  const url = new URL(result.short_url)
  // The service returns a canonical public base, optionally mounted under a path.
  if (url.protocol !== 'https:' || result.short_url !== url.origin + url.pathname ||
      !/^(?:\/[A-Za-z0-9_-]+)*\/p\/[A-Za-z0-9]{8}$/.test(url.pathname)) throw new Error('Invalid short URL')
  return url.href
}

export async function issueProgressLink(db:Connection,raw:unknown,
  ensure?:CustomizationRuntime['acl']['resolveOrEnsureCustomer'],
  transaction?:<T>(run:(tx:Connection)=>Promise<T>)=>Promise<T>,deferNotification=false):Promise<AdminOrderProgressCreateResponse & { deferredShortLink?: boolean }> {
  const parsed = internalProgressInput.safeParse(raw)
  if (!parsed.success) fail(400,'INVALID_REQUEST','Select 1–20 orders with valid stages and amounts')
  const input = parsed.data
  const entries = 'items' in input ? input.items : [{order_no:input.product_no,order_id:undefined,
    focus_stage:input.focus_stage,milestone_label:null,next_amount_cents:0}]
  const collecting = entries.some(i=>i.next_amount_cents>0)
  if (collecting) requireProgressPayment()
  const {rows} = await db.query<ProgressOrder>(manualProgressOrders+
    ` AND (o.id=ANY($1::text[]) OR ${matchNumbers})`,
    [entries.flatMap(i=>i.order_id?[i.order_id]:[]),entries.flatMap(i=>i.order_no?[i.order_no]:[])])
  const orders = entries.map(i=>{
    const found = rows.filter(r=>i.order_id?r.order_id===i.order_id:orderNumbers(r).includes(i.order_no))
    if (!found.length) fail(404,'PRODUCT_NOT_FOUND','Order unavailable')
    if (found.length!==1) fail(409,'AMBIGUOUS_PRODUCT','Select by order ID')
    if (!isProgressOrderNumber(found[0].order_no,found[0].fulfillment_mode)) fail(400,'INVALID_PRODUCT_NO','Check the order number')
    return found[0]
  })
  if (new Set(orders.map(o=>o.order_id)).size!==orders.length) fail(400,'DUPLICATE_PRODUCT','Select each product once')
  const owner = await progressOwner(db,orders)
  const native=!!orders[0].native_id
  if (collecting && native) fail(400,'CUSTOMER_PROFILE_REQUIRED','Native notices cannot request payment')
  orders.forEach((o,n)=>checkCharge(o,entries[n].next_amount_cents))
  if (collecting) {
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
  // Deferred stage mail is issued inside the batch transaction. Its worker requests
  // the short URL after checking the original token and committing the checks.
  if (!deferNotification && input.create_short_link!==false && api && secret) {
    try { short_url=await shorten(input,id,track_url) } catch { /* Optional service, long URL still works. */ }
  }
  if (!deferNotification && !short_url && input.create_short_link) fail(502,'SHORTLINK_CREATE_FAILED','Short link unavailable')
  // Do not hold order locks across customer provisioning or shortener I/O.
  // Admin issuance serializes with uploads and rechecks prices after those calls.
  async function activate(tx:Connection) {
    if (transaction) {
      const fresh=await tx.query<ProgressOrder>(manualProgressOrders+' AND o.id=ANY($1::text[]) ORDER BY o.id FOR UPDATE OF o',
        [orders.map(o=>o.order_id)])
      if (fresh.rows.length!==orders.length) fail(409,'OWNER_CHANGED','Refresh the selected orders')
      assertSameOwner(owner,await progressOwner(tx,fresh.rows,true),collecting)
      for (const [n,order] of orders.entries()) {
        const current=fresh.rows.find(o=>o.order_id===order.order_id)!
        if (current.order_no!==order.order_no || current.fulfillment_mode!==order.fulfillment_mode) fail(409,'OWNER_CHANGED','Refresh the selected orders')
        checkCharge(current,entries[n].next_amount_cents)
        orders[n]=current
      }
    }
    const {latest,stages}=await mediaGroups(tx,orders)
    const items = orders.map((o,n)=>{
      const entry=entries[n]
      const focus_stage=entry.focus_stage??latest.get(o.order_id)?.kind??null
      const bucket=focus_stage??(o.current_stage==='cad'?'cad':o.current_stage==='production'?'wax':
        o.current_stage && o.current_stage!=='sketch'?'finished':'sketch')
      const media=stages.get(o.order_id+':'+bucket)
      return {id:newId('opi'),order_id:o.order_id,order_no:o.order_no,paid_at_issue:o.total_paid_cents,
        focus_stage,notify_bucket:bucket,version_no:media?.version_no??1,stage_version_id:media?.stage_version_id,
        latest_media_at:media?new Date(media.at):null,
        milestone_label:entry.milestone_label??(entry.next_amount_cents?defaultProgressMilestoneLabels[bucket]:null),
        next_amount_cents:entry.next_amount_cents,sort_order:n}
    })
    // A single statement activates the credential and all of its allocations atomically.
    const insert=native ? nativeLinkInsert : `INSERT INTO public.d4u_order_progress_link
        (id,token_hash,customer_id,customer_email,customer_no,crm_id,currency_code,short_code,short_url,expires_at,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+$10::int*interval '24 hours',$11) RETURNING id,expires_at`
    const {rows:[link]} = await tx.query<{expires_at:Date}>(`WITH link AS (${insert}), terms AS (
        SELECT * FROM jsonb_to_recordset($12::jsonb) x(id text,order_id text,order_no text,paid_at_issue bigint,
          focus_stage text,milestone_label text,next_amount_cents int,sort_order int,notify_bucket text,
          version_no int,stage_version_id text,latest_media_at timestamptz)
      ), items AS (
        INSERT INTO public.d4u_order_progress_link_item
          (id,link_id,order_id,order_no,paid_at_issue,focus_stage,milestone_label,next_amount_cents,sort_order)
        SELECT x.id,l.id,x.order_id,x.order_no,x.paid_at_issue,x.focus_stage,x.milestone_label,x.next_amount_cents,x.sort_order
        FROM link l CROSS JOIN terms x WHERE ${native?'false':'true'}
      ), notified AS (
        INSERT INTO public.d4u_order_progress_queue
          (order_id,customer_no,notify_bucket,version_no,stage_version_id,latest_media_at,status,trigger_source,latest_link_id,notified_at)
        SELECT x.order_id,$5,x.notify_bucket,x.version_no,x.stage_version_id,x.latest_media_at,'notified','manual',l.id,now()
        FROM link l CROSS JOIN terms x WHERE ${deferNotification?'false':'true'} ORDER BY x.order_id
        ON CONFLICT(order_id) DO UPDATE SET customer_no=excluded.customer_no,notify_bucket=excluded.notify_bucket,
          version_no=excluded.version_no,stage_version_id=excluded.stage_version_id,latest_media_at=excluded.latest_media_at,
          status='notified',latest_link_id=excluded.latest_link_id,notified_at=now(),confirmed_at=NULL,
          dismissed_at=NULL,dismissed_by=NULL,updated_at=now()
      ) SELECT expires_at FROM link`,[id,sha256(token),owner.customer_id,owner.customer_email,owner.customer_no,owner.crm_id,
      input.currency_code,short_url?.slice(-8) ?? null,short_url ?? null,input.ttl_days,input.created_by,JSON.stringify(items)])
    return {id,track_url,expires_at:link.expires_at.toISOString(),...(short_url && {short_url}),
      ...(deferNotification && {deferredShortLink:input.create_short_link===true})}
  }
  return transaction?transaction(activate):activate(db)
}

export async function revokeProgressLink(rt:CustomizationRuntime,id:string):Promise<AdminOrderProgressRevokeResponse> {
  const link=await rt.transaction(tx=>revokeProgressNotice(tx,'id',id))
  if (!link) fail(404,'NOT_FOUND','Link not found')
  let short_link_revoked=false
  if (link.short_code) {
    try {
      await shortLinkRequest('/revoke-by-entity',{entity_type:'order_progress_link',entity_ref:id})
      short_link_revoked=true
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
  return rt.transaction(async tx=>{
    const link = await readLink(tx,token,true)
    if (!link) fail(404,'NOT_FOUND','Link not found')
    if (link.expired) fail(410,'EXPIRED','Link expired')
    await assertProgressWritable(tx,link.id)
    // All writers lock card -> allocation. The parent serializes confirmations
    // while gateway checkout and settlement take the card lock independently.
    const {rows:cards} = await tx.query(`SELECT id,status,paid_at,provider_payment_id FROM d4u_custom_payment_card
      WHERE id IN (SELECT payment_card_id FROM public.d4u_order_progress_link_item WHERE link_id=$1)
      ORDER BY id FOR UPDATE`,[link.id])
    const rows = await readItems(tx,[link.id],!link.native_notice)
    if (link.expires_at.getTime()<=Date.now()) fail(410,'EXPIRED','Link expired')
    if (item_ids?.some(id=>!rows.some(i=>i.id===id))) fail(400,'INVALID_ITEM','Unknown item')
    const orders = await currentOrders(tx,link,rows,true)
    repriceProgressItems(rows,orders)
    const selected = rows.filter(i=>mode==='all' || i.id===item_ids![0])
    if (link.native_notice) {
      await confirmNativeNotice(tx,link.id,selected)
      return {status:'confirmed_no_payment',item_ids:selected.map(i=>i.id),total_amount_cents:0,payment_url:null}
    }
    const unpaid = selected.filter(i=>!i.settled)
    const charges = unpaid.filter(i=>i.next_amount_cents>0)
    // Links issued before cutover must not create or reuse a charge while disabled.
    if (charges.length) requireProgressPayment()
    const ids = unpaid.map(i=>i.id)
    await confirmProgressQueue(tx,{link:link.id,ids:selected.map(i=>i.id)})
    if (!unpaid.length) return {status:'paid',item_ids:selected.map(i=>i.id),total_amount_cents:0,payment_url:null}
    await tx.query(`UPDATE public.d4u_order_progress_link_item i SET confirmed_at=coalesce(i.confirmed_at,now()),
      issued_amount_cents=coalesce(i.issued_amount_cents,i.next_amount_cents),next_amount_cents=x.cents,
      card_paid_cents=x.paid,updated_at=now(),
      payment_card_id=CASE WHEN x.cents>0 THEN i.payment_card_id END,
      payment_card_token=CASE WHEN x.cents>0 THEN i.payment_card_token END
      FROM jsonb_to_recordset($1::jsonb) x(id text,cents int,paid bigint) WHERE i.id=x.id`,
      [JSON.stringify(unpaid.map(i=>({id:i.id,cents:i.next_amount_cents,paid:orders.get(i.order_id)!.total_paid_cents})))])
    const key = charges.map(i=>i.id).sort().join(',')
    const first = charges[0]
    const batch = (await tx.query(`SELECT payment_card_id FROM public.d4u_order_progress_confirm_batch
      WHERE link_id=$1 AND item_ids_key=$2`,[link.id,key])).rows[0]
    // A different card that just dropped to zero must also pass the in-flight
    // guard before it can be retired, even if the remaining card is reusable.
    if (first?.payable && unpaid.every(i=>!i.payment_card_id || i.payment_card_id===first.payment_card_id) &&
        charges.every(i=>i.payment_card_id===first.payment_card_id && i.payable)) {
      const bound = rows.filter(i=>i.payment_card_id===first.payment_card_id)
      if (mode==='single' || (batch?.payment_card_id===first.payment_card_id && bound.length===charges.length))
        return {status:'confirmed_unpaid',item_ids:mode==='all'?ids:bound.map(i=>i.id),
          total_amount_cents:bound.reduce((sum,i)=>sum+i.next_amount_cents,0),payment_url:'/pay/'+first.payment_card_token}
    }
    for (const id of new Set(unpaid.flatMap(i=>i.payment_card_id?[i.payment_card_id]:[]))) {
      const old = cards.find(c=>c.id===id)
      if (!old || old.paid_at || old.provider_payment_id || !['open','expired','cancelled'].includes(old.status))
        fail(409,'PAYMENT_PENDING','Check the previous payment first')
      await assertNoPending(tx,id,rows.filter(i=>i.payment_card_id===id).map(i=>i.id))
      await tx.query(`UPDATE d4u_custom_payment_card SET status='cancelled',version=version+1,updated_at=now()
        WHERE id=$1 AND status='open'`,[id])
    }
    if (!charges.length) return {status:'confirmed_no_payment',item_ids:ids,total_amount_cents:0,payment_url:null}
    if (!link.customer_id || !link.customer_email) fail(400,'BILLING_EMAIL_REQUIRED','Missing billing customer')
    const card = await issueFlowCard(tx,rt,{...link,customer_id:link.customer_id,customer_email:link.customer_email},charges.map(i=>{
      const {product_title,thumbnail_url}=display(orders.get(i.order_id)!)
      const milestone = i.milestone_label ?? i.focus_stage?.toUpperCase() ?? 'Milestone'
      return {item_type:'flow_order_milestone',progress_link_item_id:i.id,order_id:i.order_id,
        order_no:i.order_no,focus_stage:i.focus_stage,milestone_label:i.milestone_label,
        amount_cents:i.next_amount_cents,label:product_title+' · '+milestone,thumbnail_url}
    }))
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
