import { customSource } from '../../lib/tracking/authoritative'
import { bindCrmCustomer, crmAudit, resolveCrmCustomer, selfServeIssuer } from '../../modules/customization/crm'
import { confirmReferencedIntent } from './intents'
import { randomBytes } from 'node:crypto'
import { cardRequest, prepareCard, postCard, snapshots } from './card-allocation'
import { billsById, changeBill, requirePayable, shippingMetadata } from '../../modules/customization/shipping-bills'
import { paymentTargetId, assertCreateCombinedPaymentCardRequest, assertIssuePaymentCardInput, isNonEmptyString, type CombinedPaymentCardItemDTO, type StoredPaymentCardItem } from '../../shared/contracts'
import { planCombinedPaymentAllocations } from '../../shared/customization-core'
import { hasCardExpired } from '../../modules/customization/queries'
import { assertCustomWritable, CardConflict, conflict, CustomizationError, forbidden, getCard, insert, newId, notFound, ordersById, staff, staffCapabilities, update,
  type CustomizationRuntime, type PaymentCard, type Transaction, type Row, type CustomOrder } from '../../modules/customization/store'
import { claimCapture, requestFingerprint } from './payment-allocation'
import type { Command } from './orders'
import { requiresBoundIntent, captureReference, paymentDetails, requestedProvider, requirePaymentAccess } from './payments'

export async function createCombinedPaymentCard(rt: CustomizationRuntime, { actor, body }: Command): Promise<PaymentCard> {
  const employee = staff(actor)
  const exempt = body.request_ocean_limit_exemption === true
  if (exempt && !staffCapabilities(employee).can_exempt_ocean) forbidden()
  const audit = crmAudit(body, employee)
  return rt.transaction(tx => issueCard(tx, rt, body, { audit, creator: employee.id, exempt }))
}

// Caller supplies only the newly persisted Draft and server-side price.
export function issueDepositCard(tx: Transaction, rt: CustomizationRuntime,
  cardId: string, draft: CustomOrder, deposit: number) {
  return issueCard(tx, rt, {
    customer_id: draft.customer_id,
    items: [{ custom_order_id: draft.id, item_kind: 'new_draft_deposit', amount_cents: deposit,
      label: draft.title, allow_customer_deselect: false }],
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  }, { ...selfServeIssuer, exempt: false, cardId })
}

async function issueCard(tx: Transaction, rt: CustomizationRuntime, body: Row,
  { audit, creator, exempt, cardId }: {
    audit: ReturnType<typeof crmAudit>
    creator: string; exempt: boolean; cardId?: string
  }) {
  const input = assertIssuePaymentCardInput(body)
  const custom = input.items.filter(i => i.custom_order_id !== undefined)
  const ids = custom.map(item => item.custom_order_id)
  const shipping = new Map(input.items.filter(i => i.shipping_fee_bill_id !== undefined).map(i => [i.shipping_fee_bill_id,i]))
  const billIds = [...shipping.keys()]
  if (audit.source === 'crm_inbox' && billIds.length) forbidden()
  await assertCustomWritable(tx,null,[...ids,...billIds])
  const orders = await ordersById(tx, ids, true)
  const bills = await billsById(tx,billIds,true)
  if (ids.length !== orders.length || bills.length !== billIds.length) notFound()
  let customerId = input.customer_id ?? orders[0]?.customer_id ?? bills.find(b => b.customer_id)?.customer_id
  const email = input.customer_email ?? orders[0]?.customer_email ?? bills[0].customer_email
  const currency = input.currency_code ?? orders[0]?.currency_code ?? 'usd'
  const totalShipping = bills.reduce((sum,b) => sum + b.amount_cents,0)
  for (const b of bills) {
    requirePayable(b,email,currency,customerId)
    const item = shipping.get(b.id)!
    if ([item.suggested_amount_cents,item.amount_cents].some(v => v !== undefined && v !== b.amount_cents))
      throw new CustomizationError(400,'COMBINED_CARD_ITEM_INVALID','Shipping amount is fixed by the bill')
  }
  if (audit.crm_contact_id || !orders.length) {
    // Separate legacy bills can be issued at once for the same new mailbox.
    if (!customerId && bills.length) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['shipping-customer:'+email])
    const customer = await resolveCrmCustomer(rt, tx, audit, { customer_id: customerId, customer_email: email })
    customerId = customer.id
    await bindCrmCustomer(tx, audit, customer.id)
  }
  if (!customerId) conflict('Card customer unavailable')
  for (const b of bills) if (!b.customer_id) await changeBill(tx,b.id,{ customer_id: customerId })
  for (const o of orders) await tx.checkOrder?.(o,'pay')
  const live = await snapshots(rt, tx, orders, customerId)
  const req = custom.length ? assertCreateCombinedPaymentCardRequest({ ...body, customer_email: email,
    currency_code: currency, created_by_staff_id: creator,
    items: custom.map(i => ({ ...i, suggested_amount_cents: i.suggested_amount_cents ?? i.amount_cents,
      item_kind: i.item_kind ?? (live.get(i.custom_order_id)!.status === 'draft' ? 'new_draft_deposit' : 'active_order_installment') })) }) : null
  const orderItems: CombinedPaymentCardItemDTO[] = (req?.items ?? []).map(item => {
    const o = live.get(item.custom_order_id)!
    if ((item.item_kind === 'new_draft_deposit') !== (o.status === 'draft')) conflict('Card item kind differs from order status')
    return { ...item, ...(bills.length && { item_type: 'custom_order' as const }), card_item_id: newId('ci'),
      label: item.label ?? o.custom_order_no, custom_order_no: o.custom_order_no,
      allow_customer_deselect: item.allow_customer_deselect ?? true, allow_amount_edit: false,
      expected_order_status: o.status, expected_remaining_balance_cents: o.remaining_balance_cents, physical_anchor: o.physical_anchor }
  })
  const card = { card_id: cardId ?? newId('cc'), customer_email: email.trim().toLowerCase(), currency_code: currency,
    status: 'open' as const, items: orderItems, expires_at: req?.expires_at ?? input.expires_at }
  const orderTotal = ids.length ? planCombinedPaymentAllocations(card, ids, live, { batch_idempotency_key: card.card_id }).total_charged_cents : 0
  if (!ids.length && card.expires_at && hasCardExpired(card.expires_at)) throw new CardConflict([{ reason: 'CARD_EXPIRED' }])
  const ordersByTarget = new Map(orderItems.map(item => [item.custom_order_id,item]))
  const billsByTarget = new Map(bills.map(b => [b.id,b]))
  const items: StoredPaymentCardItem[] = input.items.map(i => {
    if (i.item_type !== 'shipping_fee_bill') return ordersByTarget.get(i.custom_order_id!)!
    const b = billsByTarget.get(i.shipping_fee_bill_id)!
    return { ...shippingMetadata(b), card_item_id: newId('ci'), item_kind: 'shipping_fee_bill', target_type: 'shipping_fee_bill',
      label: isNonEmptyString(i.label) ? i.label.trim() : 'Shipping · ' + b.requested_shipping_method,
      suggested_amount_cents: b.amount_cents, allow_amount_edit: false, allow_customer_deselect: i.allow_customer_deselect ?? true }
  })
  const total = orderTotal + totalShipping
  if (!Number.isSafeInteger(total)) conflict('Card total exceeds safe integer cents')
  const created = await insert<PaymentCard>(tx, 'payment_card', { ...audit, id: card.card_id, card_no: newId('CC'), access_token: randomBytes(32).toString('base64url'),
    customer_id: customerId, customer_email: card.customer_email, currency_code: card.currency_code, total_amount_cents: total,
    raw_total_amount_cents: JSON.stringify({ value: String(total), precision: 20 }),
    ocean_exempt_by_staff_id: exempt ? creator : null,
    ocean_over_limit: false, items_json: items, expires_at: card.expires_at ?? null, created_by_staff_id: creator })
  if (audit.source !== selfServeIssuer.audit.source) {
    for (const order of orders) tx.afterCommit?.(db=>customSource(db,order,body.attribution,audit.crm_contact_id))
  }
  return { ...created, total_amount_cents: total }
}
export async function cancelPaymentCard(rt: CustomizationRuntime, { actor, id }: Command) {
  staff(actor)
  return rt.transaction(async tx => {
    const snapshot=await getCard(tx,id!)
    await assertCustomWritable(tx,snapshot.id,snapshot.items_json.map(paymentTargetId))
    const card = await getCard(tx, id!, false, true)
    if (card.status !== 'open') conflict('Only open cards can be cancelled')
    if (hasCardExpired(card.expires_at)) throw new CustomizationError(409, 'CARD_EXPIRED', 'Payment card has expired')
    return update<PaymentCard>(tx, 'payment_card', card.id, { status: 'cancelled' })
  })
}

export async function settleCombinedPaymentCard(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const byToken = actor.type === 'card'
  if (!byToken && actor.type !== 'staff') forbidden()
  requirePaymentAccess(rt, actor)
  const card = await getCard(rt.reader, id!, byToken)
  const req = cardRequest(card, { ...body, payment_provider: requestedProvider(body, actor) })
  const key = req.idempotency_key
  const details = paymentDetails(actor, req.payment_provider, body)
  if (rt.intentGateway && !rt.gateway && requiresBoundIntent(actor, req.payment_provider) && (card.status !== 'paid' || card.receipt_json?.payment_intent_id))
    return confirmReferencedIntent(rt, card.id, true, req, details.reference!)
  if (!rt.gateway && card.items_json.some(i => i.item_type==='flow_order_milestone'))
    throw new CustomizationError(422,'PAYMENT_EVIDENCE_REQUIRED','Flow payments require an original gateway checkout')
  // The shipping refund ledger requires a verified original gateway intent.
  if (!rt.gateway && card.items_json.some(i => i.item_type === 'shipping_fee_bill' && req.selected_order_ids.includes(i.shipping_fee_bill_id)))
    throw new CustomizationError(422,'PAYMENT_EVIDENCE_REQUIRED','Shipping bills require an original gateway checkout')
  const fingerprint = requestFingerprint({ actor_type: actor.type, card_id: card.id, payment_provider: req.payment_provider,
    payment_mode: req.payment_mode, payment_method: details.method, selected_order_ids: [...req.selected_order_ids].sort(),
    amount_overrides_cents: [], // Preserve the fingerprint of existing fixed-amount settlements.
    receipt_reference: details.reference, provider_transaction_id: details.transactionId,
    installment: req.installment_metadata, note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined })

  let reference: string | null = null
  let verifiedAmount: number | undefined
  if (card.status !== 'paid') {
    const { plan } = await rt.transaction(async tx => {
      await assertCustomWritable(tx,card.id,req.selected_order_ids)
      return prepareCard(rt, tx, await getCard(tx,card.id,false,true), req, true)
    })
    verifiedAmount = plan.total_charged_cents
    reference = await captureReference(rt, actor, card.id, key, verifiedAmount, card.currency_code, req.payment_provider, details)
  }
  return rt.transaction(async tx => {
    if (card.status!=='paid') await assertCustomWritable(tx,card.id,req.selected_order_ids)
    const current = await getCard(tx, id!, byToken, true)
    if (current.status === 'paid' && key === current.idempotency_key && current.receipt_json) {
      if (current.receipt_json.request_fingerprint !== fingerprint)
        throw new CardConflict([{ reason: 'CARD_NOT_PAYABLE' }], 'Idempotency key already used')
      const { request_fingerprint, payment_intent_id, payment_method, ...receipt } = current.receipt_json
      return receipt
    }
    const prepared = await prepareCard(rt, tx, current, req, true)
    for (const o of prepared.orders) if (req.selected_order_ids.includes(o.id)) await tx.checkOrder?.(o,'record_payment')
    if (verifiedAmount !== prepared.plan.total_charged_cents) conflict('Payment card changed during verification')
    await claimCapture(tx, req.payment_provider, reference)
    return postCard(tx, current, actor, req, prepared, details.method, reference, fingerprint, body.note)
  })
}
