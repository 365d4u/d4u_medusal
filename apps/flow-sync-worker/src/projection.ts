import { flowPreviewUrl } from './flow-preview'
import { flowProductType } from './flow-product-type'

export interface DirectoryRow {
  customer_no:string
  merged_into_customer_no:string|null
  is_deleted:boolean
  deleted_at:Date|null
  updated_at:string|null
  emails:string[]
  conflict_emails:string[]
  phone:string|null
  contact_channel:string|null
  crm_id:string|null
}

export interface ProgressRow {
  product_stage:string|null
  current_stage_status:string|null
  english_label:string|null
  logistics_current_status:string|null
  after_sale:boolean|null
}

export interface PreviewRow {
  product_no:string
  preview_image_raw:string|null
  media_preview:string|null
}

export function preview(row:PreviewRow) {
  const raw=row.preview_image_raw?.trim()
  if (!raw) return flowPreviewUrl(row.media_preview)
  if (/^https?:/i.test(raw)) return flowPreviewUrl(raw)
  let items:unknown
  try { items=JSON.parse(raw) } catch { return null }
  if (!Array.isArray(items)) return null
  // Flow stores the primary flag inside the attachment, not on the media index.
  const primary=items.find(item=>item?.is_primary===true)
  const link=(item:unknown)=>{
    if (!item || typeof item!=='object') return flowPreviewUrl(item)
    const file=item as Record<string,unknown>
    return flowPreviewUrl(file.url || file.media_url || file.link)
  }
  if (primary) return link(primary)
  return items.length?items.map(link).find(Boolean)??null:flowPreviewUrl(row.media_preview)
}

export interface ProductRow extends ProgressRow,PreviewRow {
  product_type:string|null
  custom_type:string|null
  compat_type:string|null
  customer_no:string|null
  title:string|null
  product:string|null
  shipping:string|null
  paid:string|null
}

export interface MediaRow {order_no:string,source_media_id:string,source_url:string}

// Free text can be shortened. Never truncate an identifier or a mailbox into another owner's key.
export function plain(value:string|null,limit:number) {
  return value?.replace(/<[^>]*>/g,' ').replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim()
    .slice(0,limit).replace(/[\uD800-\uDBFF]$/,'').trim() || null
}

export function key(value:string|null) {
  const text=value?.trim().toUpperCase()
  return text && text.length<=128 && !/[\p{Cc}\p{Cf}]/u.test(text)?text:null
}

export function customer(row:DirectoryRow,merges:Map<string,string>) {
  const customer_no=key(row.customer_no)
  if (!customer_no) return null
  const parent=key(row.merged_into_customer_no)??merges.get(customer_no)
  const emails=(items:string[])=>items.filter(e=>e.trim() && e.length<=254 && !/[\p{Cc}\p{Cf}\s]/u.test(e))
  const valid=emails(row.emails)
  // A partial snapshot could revoke previously valid grants.
  if (valid.length>100 || valid.length!==row.emails.length) return null
  return {customer_no,merged_into_customer_no:parent===customer_no?null:parent??null,
    is_deleted:row.is_deleted,deleted_at:row.deleted_at,updated_at:row.updated_at,emails:valid,conflict_emails:emails(row.conflict_emails),
    phone:plain(row.phone,128),contact_channel:plain(row.contact_channel,128),crm_id:key(row.crm_id)}
}

const stages=new Map([['首稿阶段','sketch'],['3D阶段','cad'],['生产阶段','production'],
  ['库存阶段','ready'],['物流阶段','shipping']])
export function progress(row:ProgressRow) {
  const phase=plain(row.product_stage,100)??''
  const state=plain(row.current_stage_status,100)??''
  const label=plain(row.english_label,100)??''
  const values=[phase,state,label]
  // Resolve terminal states before the broad production phase. A cancellation can
  // occur under sketch, 3D or production even when the phase itself never changes.
  if (values.some(v=>/取消|cancel/i.test(v))) return {status:'cancelled',current_stage:null}
  const completed=values.some(v=>/^(已完成阶段|已完成|完成阶段|completed)$/i.test(v))
  const delivered=values.some(v=>/^(已签收|签收完成|delivered)$/i.test(v)) ||
    /^(已签收|delivered)$/i.test(row.logistics_current_status?.trim()??'')
  const stage=stages.get(phase)
  const signed=delivered && (!stage || stage==='shipping')
  if (completed) return {status:'completed',current_stage:signed?'delivered':null}
  if (row.after_sale) return {status:'hold',current_stage:null}
  if (signed) return {status:'delivered',current_stage:'delivered'}
  if (stage==='ready' || stage==='shipping') return {status:stage,current_stage:stage}
  return {status:stage?'active':'hold',current_stage:stage??null}
}

export function order(row:ProductRow) {
  const order_no=key(row.product_no)
  if (!order_no || (row.customer_no?.trim() && !key(row.customer_no))) return null
  const product=row.product==null || Number(row.product)<0?null:Number(row.product)
  const shipping=Math.max(0,Number(row.shipping??0))
  const paid=Math.max(0,Number(row.paid??0))
  const grand=product===null?null:product+shipping
  if (![product,shipping,grand,paid].every(n=>n===null || Number.isSafeInteger(n))) return null
  const type=flowProductType(row.product_type)
  // Abort the snapshot before advancing any watermark on a new Flow enum.
  if (type==='unknown') throw new Error('Unknown Flow product type')
  const legacy=row.custom_type?.trim() || row.compat_type?.trim() || ''
  const fulfillment_mode=type?.fulfillment_mode ?? (['定制品','高定品','半定品'].includes(legacy)?'bespoke':'standard')
  return {order_no,preview_url:preview(row),customer_no:key(row.customer_no),product_type:type?.product_type??null,fulfillment_mode,title:plain(row.title,500)??'Custom jewelry',
    ...progress(row),product_total_cents:product,shipping_total_cents:shipping,grand_total_cents:grand,total_paid_cents:paid}
}

export function shippingMedia(row:MediaRow) {
  const order_no=key(row.order_no),source_url=row.source_url.trim()
  if (!order_no || source_url.length>2048 || /[\\\s\p{Cc}]/u.test(source_url) || !URL.canParse(source_url)) return null
  const url=new URL(source_url)
  if (url.protocol!=='https:' || url.username || url.password || url.hash || url.href.length>2048) return null
  if (url.origin==='https://img.3654u.top' &&
    (url.search || !/\.(mp4|mov|webm|m4v|jpe?g|png|gif|webp|avif)$/i.test(url.pathname))) return null
  return {order_no,source_media_id:row.source_media_id,source_url:url.href}
}
