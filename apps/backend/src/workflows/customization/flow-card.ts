import { checkCharge } from '../../modules/customer-account/progress-owner'
import { assertNoPending } from '../../modules/customization/card-recovery'
import { randomBytes } from 'node:crypto'
import { assertPhysicalJewelryAnchor, assertPaymentCardItem, DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
  type FlowMilestoneCardItem, type FlowMilestoneDisplay, type FlowMilestoneMetadata } from '../../shared/contracts'
import { CardConflict, insert, newId, type CustomizationRuntime, type Connection, type PaymentCard, type Transaction } from '../../modules/customization/store'
import { currentOrders, readItems, type Link } from '../../modules/customer-account/progress-read'
import { oceanOverLimit } from './payment-allocation'

function invalid(): never { throw new CardConflict([{reason:'CARD_NOT_PAYABLE'}]) }

type Issuer = Pick<PaymentCard,'customer_id'|'customer_email'|'currency_code'> & { expires_at:Date; created_by:string }
type Charge = FlowMilestoneMetadata & Pick<FlowMilestoneDisplay,'label'|'thumbnail_url'|'amount_cents'>

// Only called with locked, server-priced progress items. No draft, promotion,
// native order or custom-order tranche is created for an existing Flow piece.
export async function issueFlowCard(tx:Transaction, rt:CustomizationRuntime, issuer:Issuer, charges:Charge[],
  policy:Parameters<typeof oceanOverLimit>[2]) {
  const anchor = assertPhysicalJewelryAnchor(await rt.acl.resolvePhysicalAnchorSku({}))
  if (anchor.product_classification!=='physical_custom_jewelry' || anchor.physical_sku!==DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU) invalid()
  const items:FlowMilestoneCardItem[] = charges.map(charge => ({
    ...charge,...anchor,category:'physical_custom_jewelry',card_item_id:newId('ci'),
    kind:'flow_order_milestone',item_kind:'flow_order_milestone',target_type:'flow_order_milestone',
    allow_customer_deselect:false,allow_amount_edit:false,suggested_amount_cents:charge.amount_cents,
  }))
  items.forEach(assertPaymentCardItem)
  const total = items.reduce((n,i)=>n+i.amount_cents,0)
  if (!total || new Set(items.map(i=>i.order_id)).size!==items.length) invalid()
  const card = await insert<PaymentCard>(tx,'payment_card',{
    id:newId('cc'),card_no:newId('CC'),access_token:randomBytes(32).toString('base64url'),
    source:'admin_workbench',created_by_staff_id:issuer.created_by,
    customer_id:issuer.customer_id,customer_email:issuer.customer_email,currency_code:issuer.currency_code,
    items_json:items,total_amount_cents:total,raw_total_amount_cents:JSON.stringify({value:String(total),precision:20}),
    ocean_over_limit:oceanOverLimit(total,issuer.currency_code,policy),expires_at:issuer.expires_at,
  })
  return {...card,total_amount_cents:total}
}

// The caller holds the card lock before locking allocations. The same lock
// order is used for consolidation so capture cannot race a replacement.
export async function validateFlowCard(db:Connection,rt:CustomizationRuntime,card:PaymentCard,
  items:FlowMilestoneCardItem[],lock:boolean) {
  if (!items.length) return 0
  const total = items.reduce((sum,i)=>sum+i.amount_cents,0)
  if (items.length!==card.items_json.length || total!==Number(card.total_amount_cents)) invalid()
  const {rows} = await db.query(`SELECT i.* FROM public.d4u_order_progress_link_item i
    WHERE i.payment_card_id=$1 AND i.confirmed_at IS NOT NULL AND i.paid_at IS NULL
    ORDER BY i.sort_order,i.id ${lock?'FOR UPDATE OF i':''}`,[card.id])
  if (rows.length!==items.length || new Set(rows.map(i=>i.link_id)).size!==1) invalid()
  const {rows:[link]} = await db.query<Link>('SELECT * FROM public.d4u_order_progress_link WHERE id=$1 AND revoked_at IS NULL',[rows[0].link_id])
  if (!link || link.customer_id!==card.customer_id || link.customer_email!==card.customer_email ||
      card.currency_code!==link.currency_code) invalid()
  // The primary billing account may be bound to a different piece on this link.
  const allocations=await readItems(db,[link.id])
  const orders=await currentOrders(db,link,allocations,lock)
  for (const i of allocations) if (i.payment_card_id===card.id)
    checkCharge(orders.get(i.order_id)!,i.next_amount_cents,i.card_paid_cents)
  // Distinct links for one piece have distinct allocation IDs. Serialize on
  // the formal orders above, then include sibling allocations in recovery.
  if (lock) {
    const siblings=await db.query(`SELECT id FROM d4u_order_progress_link_item
      WHERE order_id=ANY($1::text[]) AND payment_card_id<>$2 AND paid_at IS NULL`,
      [rows.map(r=>r.order_id),card.id])
    if (siblings.rows.length) await assertNoPending(db,null,siblings.rows.map(r=>r.id))
  }
  const anchor = assertPhysicalJewelryAnchor(await rt.acl.resolvePhysicalAnchorSku({}))
  for (const item of items) {
    assertPaymentCardItem(item)
    assertPhysicalJewelryAnchor(item)
    const row = rows.find(r=>r.id===item.progress_link_item_id)
    if (!row || row.payment_card_token!==card.access_token || row.order_id!==item.order_id ||
        row.order_no!==item.order_no || row.focus_stage!==item.focus_stage ||
        row.milestone_label!==item.milestone_label || row.next_amount_cents!==item.amount_cents ||
        item.product_classification!==item.category ||
        item.physical_sku!==DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU || item.physical_sku!==anchor.physical_sku ||
        item.physical_product_id!==anchor.physical_product_id || item.physical_variant_id!==anchor.physical_variant_id ||
        item.category!=='physical_custom_jewelry' || anchor.product_classification!==item.category) invalid()
  }
  return total
}
