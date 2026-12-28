import { nativeProgressJoin, nativeWebsiteOrder } from './native-order-owner'
import { validInvoiceEmail } from '../../lib/invoice-note'
import { CustomizationError, type Connection } from '../customization/store'
import { resolveOrderRoot, type CustomerRoot } from './customer-root'
import { assignedOrder, progressOrderVisibility } from './order-visibility'
import type { AdminProgressOwner, StudioOrderDetail, UnifiedFulfillmentMode } from '../../shared/contracts'

// The automatic queue retains its stricter audience and production filters.
export const progressEligible = `${progressOrderVisibility}
    AND o.fulfillment_mode IN ('bespoke','standard')
    AND lower(btrim(o.status)) NOT IN ('cancelled','canceled')`

// A completed order stays readable through an existing link. The caller also
// checks every formal order against the current customer family.
const readableProgress = `${assignedOrder}
    AND lower(btrim(o.status)) NOT IN ('cancelled','canceled')`

const orderProjection = `SELECT o.id order_id,coalesce(o.customer_no,native.owner_key) customer_no,
  native.id native_id,native.email native_email,upper(btrim(o.order_no)) order_no,
  o.legacy_order_no,o.title,o.fulfillment_mode,o.status,o.shipping_carrier,o.tracking_number,
  o.line_items->0->>'product_title' product_title,o.threshold_policy_code,o.threshold_policy_snapshot_json,o.current_stage,o.currency_code,o.minor_digits,
  o.product_total_cents::text,o.shipping_fee_cents::text,o.adjustment_cents::text,
  o.grand_total_cents::text,o.total_paid_cents::text,o.paid_ratio_bps,
  CASE WHEN NOT EXISTS (SELECT 1 FROM public.d4u_order_stage_media m
    WHERE m.order_id=o.id AND m.media_url=o.preview_url AND
      (NOT m.is_visible OR (o.fulfillment_mode='standard' AND m.gallery_kind<>'finished'))) THEN o.preview_url END preview_url,
  o.sketch_at,o.cad_at,o.production_at,o.ready_at,o.shipping_at,o.delivered_at,
  ARRAY(SELECT DISTINCT upper(btrim(n)) FROM public.d4u_order_source s
    LEFT JOIN public.d4u_flow_order_staging f ON s.source_system='flow_staging' AND f.id=s.source_key
    CROSS JOIN LATERAL unnest(ARRAY[s.legacy_order_no,f.order_no,f.flow_product_no]) n
    WHERE s.order_id=o.id AND n IS NOT NULL) aliases
  FROM public.d4u_order o ${nativeProgressJoin} WHERE `

export const progressOrders = orderProjection + progressEligible
export const issuedProgressOrders = orderProjection + readableProgress
export const manualProgressOrders = `${issuedProgressOrders}
    AND lower(btrim(o.status)) NOT IN ('delivered','completed')
    AND lower(btrim(coalesce(o.current_stage,''))) NOT IN ('delivered','completed')`

export interface ProgressOrder extends Pick<StudioOrderDetail,'order_no'|'title'|'preview_url'|'current_stage'> {
  order_id:string
  customer_no:string
  native_id:string|null
  native_email:string|null
  legacy_order_no:string|null
  aliases:string[]
  fulfillment_mode:UnifiedFulfillmentMode
  status:string
  product_title:string|null
  shipping_carrier:string|null
  tracking_number:string|null
  threshold_policy_code:string|null
  threshold_policy_snapshot_json:Record<string,unknown>|null
  currency_code:string
  minor_digits:number
  product_total_cents:string|null
  shipping_fee_cents:string
  adjustment_cents:string
  grand_total_cents:string|null
  total_paid_cents:string
  paid_ratio_bps:number|null
  sketch_at:Date|null
  cad_at:Date|null
  production_at:Date|null
  ready_at:Date|null
  shipping_at:Date|null
  delivered_at:Date|null
}

export function orderNumbers(o:ProgressOrder) {
  return [o.order_no,o.legacy_order_no?.trim().toUpperCase(),...o.aliases]
}

export const matchNumbers = `(o.order_no=ANY($2::text[]) OR upper(btrim(o.order_no))=ANY($2::text[])
  OR upper(btrim(o.legacy_order_no))=ANY($2::text[]) OR EXISTS (
    SELECT 1 FROM public.d4u_order_source src
    LEFT JOIN public.d4u_flow_order_staging f ON src.source_system='flow_staging' AND f.id=src.source_key
    WHERE src.order_id=o.id AND (upper(btrim(src.legacy_order_no))=ANY($2::text[])
      OR upper(btrim(f.order_no))=ANY($2::text[]) OR upper(btrim(f.flow_product_no))=ANY($2::text[]))))`

// A profile without mailboxes can still receive a zero-amount notification.
// A blocked mailbox must never fall through to a raw order or account email.
export async function billingOwner(db:Connection,root:CustomerRoot):Promise<AdminProgressOwner|null> {
  const {rows:[profile]}=await db.query(`SELECT crm_id,
      EXISTS(SELECT 1 FROM d4u_customer_identity WHERE customer_no=ANY($2)) AS has_identity
    FROM d4u_customer_profile WHERE customer_no=$1 AND status='active'`,[root.root_customer_no,root.all_customer_nos])
  if (!profile || (profile.has_identity && !root.active_emails.length)) return null
  const {rows}=await db.query(`SELECT i.email_normalized email,c.id FROM d4u_customer_identity i
    LEFT JOIN customer c ON lower(btrim(c.email))=i.email_normalized AND c.deleted_at IS NULL
    WHERE i.customer_no=ANY($1) AND i.status='active' AND i.email_normalized=ANY($2)
      AND (i.medusa_customer_id IS NULL OR i.medusa_customer_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM customer other WHERE other.deleted_at IS NULL
        AND lower(btrim(other.email))=i.email_normalized AND other.id<>c.id)
      AND NOT EXISTS (SELECT 1 FROM d4u_customer_identity other
        WHERE other.medusa_customer_id=c.id AND other.id<>i.id AND other.status='active')
    ORDER BY i.is_primary DESC,(i.customer_no=$3) DESC,c.id IS NULL,i.email_normalized`,
    [root.all_customer_nos,root.active_emails,root.root_customer_no])
  const grant=rows.find(r=>validInvoiceEmail(r.email))
  return {customer_no:root.root_customer_no,crm_id:profile.crm_id,customer_id:grant?.id??null,
    customer_email:grant?.email??null}
}

export async function progressOwner(db:Connection,orders:ProgressOrder[],issued=false):Promise<AdminProgressOwner> {
  const first=orders[0]
  if (orders.some(o=>o.native_id)) {
    if (first.native_id && orders.every(o=>o.native_id===first.native_id && o.customer_no===first.customer_no))
      return {customer_no:first.customer_no,customer_id:first.native_id,customer_email:first.native_email,crm_id:null}
    if (issued) throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment')
    throw new CustomizationError(400,'CROSS_CUSTOMER_NOT_ALLOWED','Select orders belonging to the same customer')
  }
  const root=orders.length && await resolveOrderRoot(db,{customer_no:orders[0].customer_no})
  const sameFamily=root && orders.every(o=>root.all_customer_nos.includes(o.customer_no))
  if (!issued && root && !sameFamily)
    throw new CustomizationError(400,'CROSS_CUSTOMER_NOT_ALLOWED','Select orders belonging to the same customer')
  const owner=sameFamily && root.root_customer_no.startsWith('CUS') && await billingOwner(db,root)
  if (!owner && issued) throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment')
  if (!owner) throw new CustomizationError(400,'CUSTOMER_MISMATCH','Select orders belonging to one verified customer')
  return owner
}

// A native bearer can survive a Flow assignment only with both proofs: the
// original native orders still belong to that ID, and the ID itself has an
// active grant in the assigned family. A different primary email is harmless.
export async function verifyNativeUpgrade(db:Connection,link:AdminProgressOwner,orders:ProgressOrder[]) {
  const id=link.customer_id,email=link.customer_email
  if (id && email && orders.every(o=>!o.native_id)) {
    const root=await resolveOrderRoot(db,{email,medusa_customer_id:id})
    if (root?.active_medusa_customer_ids.includes(id) && orders.every(o=>root.all_customer_nos.includes(o.customer_no))) {
      const {rows}=await db.query(`SELECT o.id FROM public.d4u_order o JOIN public."order" n ON n.id=o.medusa_order_id
        WHERE o.id=ANY($1) AND o.customer_no=ANY($2) AND n.customer_id=$3 AND ${nativeWebsiteOrder}
          AND o.deleted_at IS NULL AND NOT o.is_test AND lower(btrim(o.status)) NOT IN ('draft','hold','review')
          AND o.detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'`,
        [orders.map(o=>o.order_id),root.all_customer_nos,id])
      if (rows.length===orders.length) return
    }
  }
  throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment')
}

export function assertSameOwner(link:AdminProgressOwner,current:AdminProgressOwner,charge:boolean) {
  if (link.customer_no!==current.customer_no || link.customer_id!==current.customer_id ||
      link.customer_email!==current.customer_email || (charge && !current.customer_email))
    throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment before continuing')
}

export function checkCharge(order:ProgressOrder,cents:number,paidAtIssue=order.total_paid_cents) {
  if (!cents) return
  if (order.grand_total_cents===null)
    throw new CustomizationError(400,'ORDER_PRICE_REQUIRED','Set an order price before requesting a payment')
  if (order.currency_code!=='usd' || order.minor_digits!==2 ||
      paidAtIssue!==order.total_paid_cents || BigInt(order.total_paid_cents)+BigInt(cents)>BigInt(order.grand_total_cents))
    throw new CustomizationError(409,'BALANCE_CHANGED','Check the outstanding balance and issue a new link')
}

export function remainingCents(order:Pick<ProgressOrder,'grand_total_cents'|'total_paid_cents'>) {
  if (order.grand_total_cents===null) return null
  const due=BigInt(order.grand_total_cents)-BigInt(order.total_paid_cents)
  return due>0n ? due : 0n
}

export function currentCharge(order:ProgressOrder,issued:number) {
  const due=remainingCents(order)
  const cents=due===null ? 0 : due<BigInt(issued) ? Number(due) : issued
  checkCharge(order,cents)
  return cents
}
