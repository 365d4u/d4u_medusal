// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { flowPreviewUrl } from './flow-preview'
import { z } from 'zod'
import { flowProductType, flowProductTypes } from './flow-product-type'

const text = (n:number) => z.string().trim().min(1).max(n).regex(/^[^\x00-\x1f\x7f]+$/)
const key = text(128).toUpperCase()
const cents = z.number().int().nonnegative()
const timestamp = z.iso.datetime({offset:true})
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const customer = z.strictObject({
  customer_no:key, emails:z.array(text(254)).max(100), conflict_emails:z.array(text(254)).max(100).default([]),
  is_deleted:z.boolean().default(false), deleted_at:timestamp.nullish(), merged_into_customer_no:key.nullish(),
  updated_at:timestamp.nullish(),
  crm_id:text(128).nullish(), phone:text(128).nullish(), contact_channel:text(128).nullish(),
})
const productType = z.string().trim().toUpperCase().transform(value=>value || null)
  .pipe(z.enum(flowProductTypes).nullable())
const order = z.strictObject({
  preview_url:z.string().transform(flowPreviewUrl).nullish(),
  product_type:productType.nullish(),
  order_no:key, customer_no:key.nullable(), fulfillment_mode:z.enum(['standard','bespoke']),
  title:text(500), status:text(100).toLowerCase(), current_stage:text(100).toLowerCase().nullable(),
  product_total_cents:cents.nullable(), shipping_total_cents:cents, grand_total_cents:cents.nullable(), total_paid_cents:cents,
}).refine(o=>{
  const type=flowProductType(o.product_type)
  return type===null || (type!=='unknown' && type.fulfillment_mode===o.fulfillment_mode)
})

// A distinct, strict request on the existing authenticated apply-batch endpoint.
// No full order, customer, cursor or notification fields are accepted.
export const flowRepairBatch = z.strictObject({
  action:z.literal('repair-fulfillment-mode'),
  apply:z.boolean().default(false),
  expected_watermark:timestamp.nullable(),
  products:z.array(z.strictObject({
    order_no:key,product_type:z.string().trim().toUpperCase().pipe(z.enum(flowProductTypes)),
  })).min(1).max(250),
}).refine(b=>new Set(b.products.map(p=>p.order_no)).size===b.products.length)
export type FlowRepairBatch = z.infer<typeof flowRepairBatch>
const media = z.strictObject({
  order_no:key, source_media_id:text(128).nullish(), source_url:text(2048).refine(value=>{
    try {
      const url=new URL(value)
      return url.protocol==='https:' && !url.username && !url.password && !url.hash && !/[\\\s]/.test(value)
    } catch { return false }
  }),
})
export const flowStreams = ['new_customers','respond_merge','new_products','new_product_payment_detail_allocations',
  'new_product_media','new_business_action_events'] as const
const cursor = z.strictObject({
  stream_key:z.enum(flowStreams),cursor_ts:timestamp,cursor_text:text(128).nullish(),
  cursor_bigint:z.string().regex(/^\d{1,19}$/).nullish(), rows:cents.optional(),
})
// Each page carries complete owner sets for its addresses. An omitted address
// is unknown, only an explicit [] certifies that it has no remaining owner.
const address = text(254).toLowerCase()
const conflictSnapshot = z.strictObject({
  snapshot_at:timestamp,
  conflict_emails:z.array(address).max(10000),
  owners:z.array(z.strictObject({email:address,customer_nos:z.array(key).max(1000)})).min(1).max(250),
}).refine(({conflict_emails,owners})=>{
  const conflicts=new Set(conflict_emails)
  return new Set(owners.map(o=>o.email)).size===owners.length && owners.every(({email,customer_nos})=>
    new Set(customer_nos).size===customer_nos.length && conflicts.has(email)===(customer_nos.length>1))
})
export const flowBatch = z.strictObject({
  customers:z.array(customer).max(250).default([]), orders:z.array(order).max(250).default([]),
  deleted_order_nos:z.array(key).max(250).default([]), shipping_media:z.array(media).max(250).default([]),
  stream_cursors:z.array(cursor).max(flowStreams.length).default([]),
  expected_watermark:timestamp.nullish(),
  conflict_snapshot:conflictSnapshot.optional(),
  reconcile_summary:z.strictObject({order_count:cents,order_digest:hash,lag_seconds:cents,lag_alert:z.boolean()}).optional(),
}).refine(b=>!b.conflict_snapshot || (!b.customers.length && b.expected_watermark!==undefined &&
  (b.expected_watermark===null || Date.parse(b.conflict_snapshot.snapshot_at)>=Date.parse(b.expected_watermark))))
export type FlowBatch = z.infer<typeof flowBatch>
export const flowPreviewBatch = z.strictObject({
  action:z.literal('backfill-preview'),
  apply:z.boolean(),
  expected_watermark:timestamp.nullable(),
  previews:z.array(z.strictObject({
    order_no:key,preview_url:z.string().trim().refine(value=>flowPreviewUrl(value)!==null),
  })).min(1).max(250),
}).refine(b=>new Set(b.previews.map(p=>p.order_no)).size===b.previews.length)
export type FlowPreviewBatch = z.infer<typeof flowPreviewBatch>
export const flowApplyRequest = z.union([flowBatch,flowRepairBatch,flowPreviewBatch])
export const flowMediaKey = /^c365\/order-media\/finished\/([0-9a-f]{2})\/([0-9a-f]{64})\.(webp|mp4)$/
const receipt = {job_id:text(128),lease:text(128).optional()}
export const flowTransfer = z.discriminatedUnion('status',[
  z.strictObject({...receipt,status:z.literal('succeeded'),r2_key:z.string().regex(flowMediaKey),
    public_url:text(2048),content_sha256:hash,media_type:z.enum(['image','video']),
    bytes_raw:cents.positive(),bytes_compressed:cents.positive()}),
  z.strictObject({...receipt,status:z.enum(['failed','skipped']),error:z.string().max(512).optional()}),
])
export type FlowTransfer = z.infer<typeof flowTransfer>
export const flowStateQuery = z.strictObject({
  media_limit:z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().max(100)).default(20),
  conflicts:z.enum(['0','1']).default('0'),
  claim:z.enum(['0','1']).default('0'),reconcile:z.enum(['0','1']).default('0'),
})
export interface FlowSyncState {
  streams:{stream_key:string,cursor_ts:string|null,cursor_text:string|null,cursor_bigint:string|null,
    last_success_at:string|null,consecutive_failures:number}[]
  conflict_emails?:string[]
  pending_media_jobs:number
  failed_media_jobs:number
  media_jobs:{job_id:string,source_url:string,lease?:string}[]
  summary?:{order_count:number,order_digest:string}
}
