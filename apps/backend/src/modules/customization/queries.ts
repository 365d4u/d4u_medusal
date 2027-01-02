import { summary } from './order-center'
import { currentShippingAddress, submittedCardContact } from './card-contact'
import { authoritativeOrder, internalAccess } from './order-authority'
import { purchaseEventId, recentCapture } from '../../lib/tracking/authoritative'
import { depositOrderNumbers } from '../../lib/deposit-bill'
import { purchaseSignals, cardTargetType, paymentTargetId, type CardPaymentSubmittedContact } from '../../shared/contracts'
import { crmCustomerFilter } from './crm'
import type { CustomOrderStatus, StageOverrideAuditDTO, FulfillmentStageNo, PublicPaymentCardItemDTO, PublicPaymentCard, PaymentCardReceipt } from '../../shared/contracts'
import { evaluateOrderProgress, calculateCancellationRefund, type OrderProgressInput } from '../../shared/customization-core'
import { CustomizationError, getOrder, owned, resolveCustomOrderId, type Actor, type Connection, type CustomOrder, type PaymentCard, type Row } from './store'
import { orderRefundableCents } from './refund-eligibility'

export function domainStatus(o: CustomOrder): CustomOrderStatus {
  if (o.status !== 'active') return o.status
  if (!o.stage_started) return 'paid_pending_onboarding'
  return (['in_concept_design', 'in_3d_design', 'in_production', 'ready_to_ship'] as const)[o.current_stage - 1]
}
export async function progressInput(db: Connection, o: CustomOrder): Promise<OrderProgressInput> {
  const approved = await db.query('SELECT DISTINCT stage FROM d4u_custom_artifact WHERE custom_order_id=$1 AND stage < 4 AND customer_confirmed_at IS NOT NULL AND deleted_at IS NULL', [o.id])
  const overrides = await db.query<{ target_stage_no: FulfillmentStageNo; final_approval: StageOverrideAuditDTO | null }>(
    `SELECT target_stage AS target_stage_no, CASE WHEN target_stage=4 AND override_type='superadmin_final_shipment_override'
      AND btrim(approval_ref)=snapshot_json->>'superadmin_approval_ref' AND actor_staff_id=snapshot_json->>'approved_by_staff_id'
      AND (snapshot_json->>'is_superadmin' IS NULL OR snapshot_json->>'is_superadmin'='true') THEN snapshot_json END AS final_approval
      FROM d4u_custom_stage_override WHERE custom_order_id=$1 AND target_stage IS NOT NULL AND deleted_at IS NULL`, [o.id])
  return { custom_order_id: o.id, status: o.status, product_total_cents: o.product_total_cents, shipping_fee_cents: o.shipping_fee_cents,
    policy: o.threshold_policy_snapshot_json, custom_stage_thresholds_cents: o.custom_stage_thresholds_json ?? undefined,
    current_unlocked_stage: o.stage_started ? o.current_stage : 0, approved_artifact_stages: approved.rows.map(a => a.stage),
    stage_overrides: overrides.rows, refunded_cents: o.refunded_total_cents,
    // Gross captured principal is incremented in the same transaction as its immutable tranches.
    prior_captured_cents: o.paid_total_cents, tranches: [] }
}
export async function progress(db: Connection, o: CustomOrder) {
  return evaluateOrderProgress(await progressInput(db, o))
}
export function publicOrder(o: CustomOrder) {
  const { id, order_no, bundle_group_no, title, status, current_stage, stage_started, sku, currency_code,
    product_total_cents, shipping_fee_cents, paid_total_cents, refunded_total_cents, version,
    shipping_carrier, tracking_number, tracking_url, shipped_at, completed_at } = o
  return { id, order_no, bundle_group_no, title, status, current_stage, stage_started, sku, currency_code,
    product_total_cents, shipping_fee_cents, paid_total_cents, refunded_total_cents, version,
    shipping_carrier, tracking_number, tracking_url, shipped_at, completed_at }
}

// Only format outward reads. publicOrder and publicCard also build immutable ledger snapshots.
async function customerOrders(db: Connection, customerId: string, orders: CustomOrder[]) {
  const ids = orders.filter(o=>o.source==='storefront_self_serve' && (o.promoted_at || o.medusa_order_id)).map(o=>o.id)
  const numbers = await depositOrderNumbers(db,customerId,ids)
  return orders.map(o=>({ ...publicOrder(o), order_no:numbers.get(o.id) ?? o.order_no }))
}

// V1 cards stored the captured amounts in their per-order payment events. Their execution-time Ocean policy was not recorded.
function publicShippingItem(item: Row) {
  const { shipping_fee_bill_id, bill_no, source_order_type, source_order_id, source_order_no, original_shipping_method, requested_shipping_method } = item
  return { item_type: 'shipping_fee_bill' as const, shipping_fee_bill_id, bill_no, source_order_type, source_order_id,
    source_order_no, original_shipping_method, requested_shipping_method }
}

function flowMetadata(i: Row) {
  return {item_type:'flow_order_milestone' as const,progress_link_item_id:i.progress_link_item_id,
    order_id:i.order_id,order_no:i.order_no,focus_stage:i.focus_stage,milestone_label:i.milestone_label}
}

function settledCard(c: PaymentCard) {
  const receipt = c.receipt_json
  if (!receipt || c.status !== 'paid') return {}
  const saved = receipt.card
  if (Array.isArray(saved?.settled_items)) {
    return { settled_total_cents: saved.settled_total_cents,
      settled_items: saved.settled_items.map((item: Row) => item.item_type==='flow_order_milestone'
        ? {...flowMetadata(item),amount_cents:item.allocated_amount_cents,allocated_amount_cents:item.allocated_amount_cents}
        : item.item_type === 'shipping_fee_bill'
        ? { ...publicShippingItem(item), allocated_amount_cents: item.allocated_amount_cents }
        : { custom_order_id: item.custom_order_id, custom_order_no: item.custom_order_no, allocated_amount_cents: item.allocated_amount_cents }),
      deselected_order_ids: saved.deselected_order_ids, executed_at: saved.executed_at, settled_ocean_over_limit: saved.settled_ocean_over_limit }
  }
  const items = (receipt.receipts ?? []).map(r => {
    const capture = r.events?.find(e => e.event_type === 'custom_order.payment_recorded')
    return { custom_order_id: r.order.id, custom_order_no: r.order.order_no, allocated_amount_cents: capture?.payload.amount_cents }
  })
  const selected = new Set(items.map(i => i.custom_order_id))
  return { settled_total_cents: receipt.total_charged_cents, settled_items: items,
    deselected_order_ids: c.items_json.map(paymentTargetId).filter(id => !selected.has(id)),
    executed_at: c.paid_at, settled_ocean_over_limit: null }
}
export function hasCardExpired(expiresAt: PaymentCard['expires_at']) {
  return expiresAt !== null && new Date(expiresAt).getTime() <= Date.now()
}
function maskEmail(email: string) {
  const at = email.lastIndexOf('@')
  return at > 0 ? email.slice(0, 1) + '***' + email.slice(at) : '***'
}

export function paidCardReceipt(card: PaymentCard): PaymentCardReceipt | null {
  if (card.status !== 'paid' || !card.receipt_json) return null
  const summary = settledCard(card)
  const receipts: Row[] = card.receipt_json.receipts ?? []
  // Only project persisted receipts. Skip the in-transaction card snapshot and shipping-only bills.
  const purchases = recentCapture(card.paid_at) && card.receipt_json.request_fingerprint ? purchaseSignals(receipts.flatMap(r=>{
    const item = summary.settled_items?.find(i=>i.custom_order_id === r.order?.id)
    if (!r.tranche_id || !item) return []
    try {
      return [{event_id:purchaseEventId('custom',r.tranche_id),value_cents:item.allocated_amount_cents,
        currency:card.currency_code.toUpperCase(),content_ids:[r.order.sku || r.order.id]}]
    } catch { return [] }
  })) : []
  return {
    ...(purchases.length && {tracking_purchases:purchases}),
    amount_cents: summary.settled_total_cents, currency_code: card.currency_code, payment_method: card.receipt_json.payment_method ?? card.provider,
    masked_customer_email: maskEmail(card.customer_email), paid_at: new Date(card.paid_at).toISOString(),
    items: (summary.settled_items ?? []).map(item => item.item_type==='flow_order_milestone' ? {
      ...flowMetadata(item),order_no:item.order_no,amount_cents:item.allocated_amount_cents,
      title:card.items_json.find(i=>paymentTargetId(i)===item.progress_link_item_id)?.label ?? 'Custom jewelry',
    } : item.item_type === 'shipping_fee_bill' ? {
      ...publicShippingItem(item), order_no: item.bill_no, amount_cents: item.allocated_amount_cents,
      title: card.items_json.find(i => i.shipping_fee_bill_id === item.shipping_fee_bill_id)?.label ?? item.bill_no,
    } : {
      order_no: item.custom_order_no, title: receipts.find(r => r.order?.id === item.custom_order_id)?.order.title
        ?? card.items_json.find(i => i.custom_order_id === item.custom_order_id)?.label ?? item.custom_order_no,
      amount_cents: item.allocated_amount_cents,
    }),
  }
}
async function numberDepositReceipt(db: Connection, card: PaymentCard, receipt: PaymentCardReceipt | null) {
  const [item] = card.items_json
  if (card.source==='storefront_self_serve' && card.items_json.length===1 &&
      item.item_kind==='new_draft_deposit' && item.custom_order_id &&
      receipt?.items.length===1 && receipt.items[0].order_no===item.custom_order_no) {
    receipt.is_self_serve_deposit = true
    try {
      const numbers = await depositOrderNumbers(db,card.customer_id,[item.custom_order_id])
      receipt.items[0].order_no = numbers.get(item.custom_order_id) ?? '—'
    } catch {
      // A failed display lookup must not invalidate a settled payment or expose the draft reference.
      receipt.items[0].order_no = '—'
    }
  }
}
export async function requirePaidReceipt(db: Connection, card: PaymentCard) {
  const receipt = paidCardReceipt(card)
  if (!receipt) throw new CustomizationError(503, 'RECEIPT_UNAVAILABLE', 'Payment receipt unavailable')
  await numberDepositReceipt(db,card,receipt)
  return receipt
}
export function publicCard(c: PaymentCard, snapshotStatus = c.status): PublicPaymentCard {
  const expiresAt = c.expires_at ? new Date(c.expires_at).toISOString() : null
  const expired = (snapshotStatus === 'open' || snapshotStatus === 'processing') && hasCardExpired(c.expires_at)
  const effective = expired ? 'expired' : snapshotStatus
  return {
    masked_customer_email: maskEmail(c.customer_email), receipt: paidCardReceipt(c), card_no: c.card_no,
    status: c.status, effective_status: effective, currency_code: c.currency_code,
    total_amount_cents: Number(c.total_amount_cents), suggested_total_cents: Number(c.total_amount_cents), expires_at: expiresAt,
    ocean_over_limit: false, ocean_exempt: Boolean(c.ocean_exempt_by_staff_id), items: c.items_json.map((i): PublicPaymentCardItemDTO => i.item_type==='flow_order_milestone' ? {
      ...flowMetadata(i),kind:i.kind,item_kind:i.item_kind,target_type:i.target_type,label:i.label,
      thumbnail_url:i.thumbnail_url,amount_cents:i.amount_cents,suggested_amount_cents:i.amount_cents,
      allow_amount_edit:false,allow_customer_deselect:false,
    } : i.item_type === 'shipping_fee_bill' ? {
      ...publicShippingItem(i), label: i.label, item_kind: 'shipping_fee_bill', target_type: 'shipping_fee_bill',
      amount_cents: i.suggested_amount_cents, suggested_amount_cents: i.suggested_amount_cents,
      allow_amount_edit: false, allow_customer_deselect: i.allow_customer_deselect,
    } : ({
      ...(i.item_type && { item_type: i.item_type }), label: i.label, item_kind: i.item_kind, target_type: cardTargetType(i.item_kind),
      custom_order_no: i.custom_order_no, custom_order_id: i.custom_order_id, amount_cents: i.suggested_amount_cents,
      suggested_amount_cents: i.suggested_amount_cents, allow_amount_edit: false, allow_customer_deselect: i.allow_customer_deselect,
    })), ...settledCard(c) }
}
// Only the payment page needs a preview. Never expose the brief, uploaded
// reference images or the generic fulfillment SKU to a shared-link holder.
export async function checkoutCard(db: Connection, card: PaymentCard) {
  const view = publicCard(card)
  if (view.receipt) await numberDepositReceipt(db, card, view.receipt)
  if (view.effective_status !== 'open') return view
  const ids = view.items.flatMap(item => item.item_kind === 'new_draft_deposit' ? [item.custom_order_id] : [])
  if (!ids.length) return view

  try {
    const { rows } = await db.query<{ id: string; thumbnail: string | null }>(`SELECT o.id,
      coalesce(nullif(trim(o.spec_json->>'thumbnail'),''), nullif(trim(p.thumbnail),''),
        (SELECT i.url FROM image i WHERE i.product_id=p.id AND i.deleted_at IS NULL
          ORDER BY i.rank,i.id LIMIT 1)) AS thumbnail
      FROM d4u_custom_order o
      LEFT JOIN product p ON p.id=o.spec_json->>'reference_product_id'
        AND p.deleted_at IS NULL AND p.status='published'
      WHERE o.id=ANY($1::text[]) AND o.deleted_at IS NULL`, [ids])
    const thumbnails = new Map(rows.map(row => [row.id, row.thumbnail]))
    return { ...view, items: view.items.map(item => {
      const thumbnail = item.item_kind === 'new_draft_deposit' && thumbnails.get(item.custom_order_id)
      return thumbnail ? { ...item, thumbnail } : item
    }) }
  } catch {
    // A catalog lookup failure must not prevent payment.
    return view
  }
}

export function stripInternalOrderStorage<T extends Row>(o: T): T {
  const { shipping_address_json: _addr, shipping_address_updated_at: _addrAt, ...clean } = o
  return clean as T
}

export async function orderDetail(db: Connection, identifier: string, actor: Actor) {
  const id = actor.type === 'staff' ? await resolveCustomOrderId(db, identifier) : identifier
  const o = await getOrder(db, id)
  owned(o, actor)
  const p = await progress(db, o)
  if (p.can_ship) {
    const authId=o.medusa_order_id ?? (o.promoted_at ? o.id : null)
    const ready=authId && (await db.query("SELECT to_regclass('order_address') IS NOT NULL AS ready")).rows[0].ready
    const native=ready ? await authoritativeOrder(db,authId!,internalAccess) : null
    if (!native || native.custom_id!==o.id || !summary(native,internalAccess).allowed_actions.includes('ship')) {
      p.can_ship=false
      p.ship_blocked_reason='ORDER_NOT_READY_TO_SHIP'
    }
  }
  const history = async (table: string) => (await db.query(`SELECT * FROM d4u_custom_${table}
    WHERE custom_order_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`, [id])).rows
  const artifacts = await history('artifact')
  if (actor.type !== 'staff') return { can_ship: p.can_ship, ship_blocked_reason: p.ship_blocked_reason,
    order: (await customerOrders(db,actor.id,[o]))[0], stages: p.stages.map(s => ({
    stage_no: s.stage_no, label: s.label, unlock_threshold_cents: s.unlock_threshold_cents,
    is_already_unlocked: s.is_already_unlocked, is_threshold_met: s.is_threshold_met, shortfall_cents: s.shortfall_cents,
  })), remaining_balance_cents: p.remaining_balance_cents, artifacts: artifacts.map(a => ({
    id: a.id, stage: a.stage, kind: a.kind, title: a.title, media_urls: a.media_urls, customer_confirmed_at: a.customer_confirmed_at,
    review_status: a.review_status, review_channel: a.review_channel, reviewed_at: a.reviewed_at,
    ...(a.review_channel === 'customer_self' && { review_note: a.review_note }),
  })) }
  const { rows: payments } = await db.query(`SELECT t.*, COALESCE(r.refunded, 0) AS refunded_cents,
    COALESCE(r.pending, 0) AS pending_refund_cents FROM d4u_custom_payment_tranche t
    LEFT JOIN (
      SELECT tranche_id, SUM(amount_cents) FILTER (WHERE status='succeeded') AS refunded,
        SUM(amount_cents) FILTER (WHERE status='pending') AS pending
      FROM d4u_custom_refund WHERE custom_order_id=$1 AND status IN ('pending','succeeded')
      GROUP BY tranche_id
    ) r ON r.tranche_id=t.id
    WHERE t.custom_order_id=$1 AND t.deleted_at IS NULL ORDER BY t.created_at,t.id`, [id])
  const pending = await db.query("SELECT COALESCE(sum(amount_cents),0) AS cents FROM d4u_custom_refund WHERE custom_order_id=$1 AND status='pending'", [id])
  const order_refundable_cents = orderRefundableCents(o, Number(pending.rows[0].cents))
  // The CRM integration can be represented by a staff actor but is not an Admin reader.
  const staffOnly = !actor.crm
  const shipping_address = staffOnly && (o.medusa_order_id || o.promoted_at || o.shipping_address_json) ? await currentShippingAddress(db,id) : null
  const contacts = new Map<string,CardPaymentSubmittedContact>()
  if (staffOnly) for (const t of payments) {
    if (t.status!=='captured') continue
    contacts.set(t.id, t.payment_card_id && t.metadata_json?.payment_intent_id
      ? await submittedCardContact(db,id,t.id,shipping_address) : {source:'unavailable'})
  }
  return { can_ship: p.can_ship, ship_blocked_reason: p.ship_blocked_reason, order_refundable_cents,
    order: { ...stripInternalOrderStorage(o), ...(staffOnly && { shipping_address }) }, progress: p, cancellation_preview: o.cancellation_summary_json ?? calculateCancellationRefund({
    custom_order_id: id, highest_started_stage_no: p.current_unlocked_stage, total_paid_cents: p.total_paid_cents, thresholds: p.thresholds }),
    artifacts, quote_revisions: await history('quote_revision'), stage_overrides: await history('stage_override'),
    payments: payments.map(({ metadata_json, refunded_cents, pending_refund_cents, ...t }) => {
      const refundable = t.status === 'captured' ? Math.max(0, Number(t.amount_cents) - Number(refunded_cents) - Number(pending_refund_cents)) : 0
      return { ...t, ...(contacts.has(t.id) && { submitted_contact:contacts.get(t.id) }),
        metadata_json: metadata_json.details, refunded_cents: Number(refunded_cents), pending_refund_cents: Number(pending_refund_cents),
        refundable_cents: refundable, effective_refundable_cents: Math.min(refundable, order_refundable_cents) }
    }) }
}
export async function listOrders(db: Connection, filter: Row, actor: Actor) {
  const args: any[] = []
  const where = ['deleted_at IS NULL']
  if (actor.type === 'customer')
    where.push("(spec_json->>'origin' IS DISTINCT FROM 'guest_self_serve' OR promoted_at IS NOT NULL OR medusa_order_id IS NOT NULL)")
  const filters = actor.type === 'customer' ? { customer_id: actor.id } : filter
  for (const key of ['customer_id','crm_contact_id','customer_email','status','bundle_group_no']) {
    if (filters[key] === undefined) continue
    if (typeof filters[key] !== 'string') throw new CustomizationError(400, 'INVALID_FILTER', 'Invalid order filter')
    args.push(key === 'customer_email' ? filters[key].toLowerCase() : filters[key])
    where.push(key === 'crm_contact_id' ? crmCustomerFilter(args.length) : key + '=$' + args.length)
  }
  const limit = Number(filter.limit ?? 50), offset = Number(filter.offset ?? 0)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    throw new CustomizationError(400, 'INVALID_PAGE', 'Invalid limit or offset')
  const from = ' FROM d4u_custom_order WHERE ' + where.join(' AND ')
  const count = Number((await db.query('SELECT count(*) AS count' + from, args)).rows[0].count)
  const { rows } = await db.query<CustomOrder>('SELECT *' + from + ` ORDER BY created_at DESC,id LIMIT $${args.length + 1} OFFSET $${args.length + 2}`, [...args, limit, offset])
  return { orders: actor.type === 'staff' ? rows.map(stripInternalOrderStorage) : await customerOrders(db,actor.id,rows), count, limit, offset }
}
