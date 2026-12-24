import { projectProgressCard } from '../../modules/customer-account/paid-order-projection'
import { validateFlowCard } from './flow-card'
import { currentPhysicalAnchor } from '../../adapters/medusa-customization-acl'
import { contactSavepoint, resolveSettledCardContact } from '../../modules/customization/card-contact'
import type { PaymentIntent } from '../../adapters/custom-payment-gateway'
import { billsById, changeBill, rawCents, requirePayable, shippingMetadata } from '../../modules/customization/shipping-bills'
import { paymentTargetId, assertExecuteCombinedPaymentCardRequest, ContractErrorCode, ContractValidationError, type CombinedPaymentConflictItem } from '../../shared/contracts'
import { planCombinedPaymentAllocations, type LiveCustomOrderSnapshot } from '../../shared/customization-core'
import { CardConflict, ordersById, update, type Actor, type Connection, type CustomOrder, type CustomizationRuntime, type PaymentCard, type Row, type Transaction } from '../../modules/customization/store'
import { enqueueReceipt, paymentEvent } from '../../modules/customization/outbox'
import { domainStatus, progress, publicCard } from '../../modules/customization/queries'
import { enforceOcean, oceanOverLimit, paymentInput, postTranche, receiptItem } from './payment-allocation'

export async function snapshots(rt: CustomizationRuntime, db: Connection, orders: CustomOrder[], customerId: string) {
  const live = new Map<string, LiveCustomOrderSnapshot>()
  for (const o of orders) {
    if (o.customer_id !== customerId) throw new CardConflict([{ custom_order_id: o.id, reason: 'CUSTOMER_MISMATCH' }])
    const p = await progress(db, o)
    live.set(o.id, { custom_order_id: o.id, custom_order_no: o.order_no, customer_email: o.customer_email,
      currency_code: o.currency_code, status: domainStatus(o), grand_total_cents: p.grand_total_cents,
      remaining_balance_cents: p.remaining_balance_cents, total_paid_cents: p.total_paid_cents, physical_anchor: await currentPhysicalAnchor(rt.acl, o) })
  }
  return live
}
type CardRequest = ReturnType<typeof assertExecuteCombinedPaymentCardRequest>

export function cardRequest(card: PaymentCard, fields: Row) {
  return assertExecuteCombinedPaymentCardRequest({ ...fields, card_id: card.id,
    selected_order_ids: fields.selected_order_ids === undefined ? card.items_json.map(paymentTargetId) : fields.selected_order_ids,
    payment_mode: fields.payment_mode === undefined ? 'partial' : fields.payment_mode })
}

export async function prepareCard(rt: CustomizationRuntime, db: Connection, card: PaymentCard, req: CardRequest,
  policy: Awaited<ReturnType<NonNullable<CustomizationRuntime['oceanPolicy']>>> | undefined, lock: boolean, at?: string, boundIntent?: PaymentIntent) {
  const ids = card.items_json.map(paymentTargetId)
  // Never start a debit on an old edited checkout. A verified historical capture
  // must still post its exact saved allocations, including during recovery.
  const legacyAmounts = boundIntent?.amount_overrides_json
  if (legacyAmounts && Object.keys(legacyAmounts).length && (!at || !boundIntent?.verified_capture_json))
    throw new CardConflict([{ reason: 'CARD_NOT_PAYABLE' }], 'Start a new fixed-amount checkout')
  const expiredAfterCapture = card.status === 'expired' && at && card.expires_at && Date.parse(at) < new Date(card.expires_at).getTime()
  if (card.status !== 'open' && !expiredAfterCapture) throw new CardConflict([{ reason: card.status === 'expired' ? 'CARD_EXPIRED' : 'CARD_NOT_PAYABLE' }])
  const flow = card.items_json.filter(item => item.item_type === 'flow_order_milestone')
  const custom = card.items_json.filter(item => item.item_type !== 'shipping_fee_bill' && item.item_type !== 'flow_order_milestone')
  const shipping = card.items_json.filter(item => item.item_type === 'shipping_fee_bill')
  const orders = await ordersById(db, custom.map(paymentTargetId), lock)
  const shippingIds = new Set(shipping.map(paymentTargetId))
  const bills = new Map((await billsById(db,[...shippingIds],lock)).map(b => [b.id,b]))
  const selected = new Set(req.selected_order_ids)
  const selectedBills = shipping.filter(i => selected.has(i.shipping_fee_bill_id)).map(item => {
    const b = requirePayable(bills.get(item.shipping_fee_bill_id),card.customer_email,card.currency_code,card.customer_id)
    if (b.amount_cents !== item.suggested_amount_cents || !b.customer_id || legacyAmounts?.[b.id] !== undefined)
      throw new CardConflict([{ reason: 'CARD_NOT_PAYABLE' }])
    return b
  })
  const selectedOrders = req.selected_order_ids.filter(id => !shippingIds.has(id) && !flow.some(i=>i.progress_link_item_id===id))
  const targets = new Set(ids)
  if (targets.size !== ids.length || req.selected_order_ids.some(id => !targets.has(id)) ||
      card.items_json.some(i => !selected.has(paymentTargetId(i)) && i.allow_customer_deselect === false))
    throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID','Invalid payment selection')
  const live = await snapshots(rt, db, orders.filter(o => selected.has(o.id)), card.customer_id)
  const expiresAt = card.expires_at ? new Date(card.expires_at).toISOString() : undefined
  let allocations: ReturnType<typeof planCombinedPaymentAllocations>['allocations'] = []
  if (!selectedOrders.length && expiresAt && new Date(expiresAt).getTime() <= (at ? Date.parse(at) : Date.now()))
    throw new CardConflict([{ reason: 'CARD_EXPIRED' }])
  try {
    if (selectedOrders.length) allocations = planCombinedPaymentAllocations({ card_id: card.id, customer_email: card.customer_email, currency_code: card.currency_code,
      status: 'open', items: custom, expires_at: expiresAt }, selectedOrders, live,
      { batch_idempotency_key: req.idempotency_key, amount_overrides_cents: at ? legacyAmounts : undefined,
        now_iso: at, bound_intent: !!boundIntent }).allocations
  } catch (error) {
    if (!(error instanceof ContractValidationError) || error.code !== ContractErrorCode.COMBINED_PAYMENT_CONFLICT) throw error
    const conflicts = error.details!.conflicts as CombinedPaymentConflictItem[]
    throw new CardConflict(conflicts.map(({ custom_order_id, reason }) => ids.includes(custom_order_id) ? { custom_order_id, reason } : { reason }))
  }
  const flowTotal = await validateFlowCard(db,rt,card,flow,lock)
  const total = flowTotal + selectedBills.reduce((sum,b) => sum + b.amount_cents,
    allocations.reduce((sum,a) => sum + a.allocated_amount_cents,0))
  if (!Number.isSafeInteger(total)) throw new CardConflict([{ reason: 'CARD_NOT_PAYABLE' }])
  const plan = { allocations, selectedBills, flow, total_charged_cents: total, deselected_order_ids: ids.filter(id => !selected.has(id)) }
  const overLimit = oceanOverLimit(plan.total_charged_cents, card.currency_code, policy)
  const exempt = !!card.ocean_exempt_by_staff_id && plan.total_charged_cents <= card.total_amount_cents
  enforceOcean(req.payment_provider, overLimit, exempt)
  return { orders, plan, overLimit }
}

export async function postCard(tx: Transaction, card: PaymentCard, actor: Actor, req: CardRequest,
  prepared: Awaited<ReturnType<typeof prepareCard>>, method: string, reference: string | null, fingerprint: string, note?: string,
  intent?: PaymentIntent, paidAt = new Date().toISOString()) {
  const { orders, plan, overLimit } = prepared
  const key = req.idempotency_key
  const byId = new Map(orders.map(o => [o.id, o]))
  const receipts: Awaited<ReturnType<typeof postTranche>>[] = []
  const intentId = intent?.id
  const contact = intent && intent.payment_card_id===card.id && plan.allocations.length
    ? await contactSavepoint(tx,()=>resolveSettledCardContact(tx,intent)) : undefined
  if (contact?.source==='conflict') console.warn('Card contact binding conflict. Address not attached.')
  for (const a of plan.allocations) {
    const o = byId.get(a.custom_order_id)!
    const p = paymentInput(o, { ...req, note, paid_at: paidAt, amount_cents: a.allocated_amount_cents, idempotency_key: a.tranche_idempotency_key })
    receipts.push(await postTranche(tx, o, actor.type === 'card' ? { type: 'card', id: card.id } : actor, p, method, reference,
      { cardId: card.id, cardNo: card.card_no, intentId,
        shipping: contact?.source==='payment_card_frozen' ? contact.shipping_address : undefined }))
  }
  for (const b of plan.selectedBills) {
    await changeBill(tx,b.id,{ status: 'paid', paid_total_cents: b.amount_cents, raw_paid_total_cents: rawCents(b.amount_cents),
      paid_payment_card_id: card.id, provider: req.payment_provider, provider_payment_id: reference, paid_at: paidAt })
  }
  if (plan.flow.length) {
    const updated = await tx.query(`UPDATE public.d4u_order_progress_link_item SET paid_at=now(),updated_at=now()
      WHERE payment_card_id=$1 AND paid_at IS NULL AND id=ANY($2::text[]) RETURNING id`,[card.id,plan.flow.map(paymentTargetId)])
    if (updated.rows.length!==plan.flow.length) throw new CardConflict([{reason:'CARD_NOT_PAYABLE'}])
  }
  const executedAt = new Date().toISOString()
  const settlement = { settled_total_cents: plan.total_charged_cents,
    settled_items: [
      ...plan.flow.map(i=>({item_type:i.item_type,progress_link_item_id:i.progress_link_item_id,
        order_id:i.order_id,order_no:i.order_no,focus_stage:i.focus_stage,
        milestone_label:i.milestone_label,amount_cents:i.amount_cents,allocated_amount_cents:i.amount_cents})),
      ...plan.allocations.map(({ custom_order_id, custom_order_no, allocated_amount_cents }) =>
        ({ custom_order_id, custom_order_no, allocated_amount_cents })),
      ...plan.selectedBills.map(b => ({ ...shippingMetadata(b), allocated_amount_cents: b.amount_cents })),
    ],
    deselected_order_ids: plan.deselected_order_ids, executed_at: executedAt, settled_ocean_over_limit: overLimit }
  const paid = { ...card, status: 'paid' as const, paid_at: paidAt, provider: req.payment_provider,
    receipt_json: { card: settlement, receipts, payment_method: method } }
  const receipt = { card: publicCard(paid), total_charged_cents: plan.total_charged_cents, receipts }
  await update(tx, 'payment_card', card.id, { status: 'paid', idempotency_key: key, provider: req.payment_provider,
    provider_payment_id: reference, paid_at: paidAt, receipt_json: { ...receipt, payment_method: method, request_fingerprint: fingerprint, ...(intentId ? { payment_intent_id: intentId } : {}) } })
  if (plan.flow.length) {
    if (!intentId) throw new CardConflict([{reason:'CARD_NOT_PAYABLE'}])
    await projectProgressCard(tx,intentId,card.id)
  }
  const event = paymentEvent('custom_payment_card', card.id, 'custom_payment_card.settled',
    'card-settled:' + card.id, { total_charged_cents: plan.total_charged_cents, currency_code: card.currency_code,
      ...(plan.selectedBills.length && { shipping_fee_cents: plan.selectedBills.reduce((n,b) => n + b.amount_cents,0) }) })
  await tx.eventSink.append(tx, [event])
  const labels = new Map(card.items_json.map(item => [paymentTargetId(item), item.label]))
  await enqueueReceipt(tx, event, { recipient: card.customer_email, paid_at: paidAt, currency_code: card.currency_code,
    items: [...plan.flow.map(i=>({item_type:i.item_type,order_id:i.progress_link_item_id,
      order_no:i.order_no,label:i.label,amount_cents:i.amount_cents})), ...receipts.map((receipt, i) => {
      const label = labels.get(receipt.order.id)
      return receiptItem(receipt, plan.allocations[i].allocated_amount_cents, label === receipt.order.order_no ? undefined : label)
    }), ...plan.selectedBills.map(b => ({ item_type: 'shipping_fee_bill' as const, order_id: b.id, order_no: b.bill_no,
      label: labels.get(b.id)!, source_order_no: b.source_order_no, amount_cents: b.amount_cents }))] })
  return receipt
}
