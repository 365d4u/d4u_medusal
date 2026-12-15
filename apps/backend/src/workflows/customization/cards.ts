import { customSource } from '../../lib/tracking/authoritative'
import { bindCrmCustomer, crmAudit, resolveCrmCustomer } from '../../modules/customization/crm'
import { confirmReferencedIntent } from './intents'
import { randomBytes } from 'node:crypto'
import { cardRequest, prepareCard, postCard, snapshots } from './card-allocation'
import { assertCreateCombinedPaymentCardRequest, assertNonEmptyString, type CombinedPaymentCardItemDTO } from '../../shared/contracts'
import { planCombinedPaymentAllocations } from '../../shared/customization-core'
import { hasCardExpired } from '../../modules/customization/queries'
import { CardConflict, conflict, CustomizationError, forbidden, getCard, insert, newId, notFound, ordersById, staff, staffCapabilities, update,
  type CustomizationRuntime, type PaymentCard } from '../../modules/customization/store'
import { claimCapture, oceanOverLimit, requestFingerprint } from './payment-allocation'
import type { Command } from './orders'
import { requiresBoundIntent, captureReference, paymentDetails, requestedProvider, requirePaymentAccess } from './payments'

export async function createCombinedPaymentCard(rt: CustomizationRuntime, { actor, body }: Command): Promise<PaymentCard> {
  const employee = staff(actor)
  const exempt = body.request_ocean_limit_exemption === true
  if (exempt && !staffCapabilities(employee).can_exempt_ocean) forbidden()
  const audit = crmAudit(body, employee)
  const policy = await rt.oceanPolicy?.()
  return rt.transaction(async tx => {
    const ids: string[] = Array.isArray(body.items) ? body.items.map(item => assertNonEmptyString(item?.custom_order_id, 'custom_order_id')) : []
    const orders = await ordersById(tx, ids, true)
    if (ids.length && new Set(ids).size !== orders.length) notFound()
    const customerId = body.customer_id ?? orders[0]?.customer_id
    if (audit.crm_contact_id && orders.length) {
      const customer = await resolveCrmCustomer(rt, tx, audit, { customer_id: customerId, customer_email: body.customer_email })
      await bindCrmCustomer(tx, audit, customer.id)
    }
    for (const o of orders) await tx.checkOrder?.(o,'pay')
    const live = await snapshots(rt, tx, orders, customerId)
    const req = assertCreateCombinedPaymentCardRequest({ ...body, customer_email: body.customer_email ?? orders[0]?.customer_email,
      currency_code: body.currency_code ?? orders[0]?.currency_code, created_by_staff_id: employee.id,
      items: ids.map((id, i) => {
        const input = body.items[i], o = live.get(id)!
        return { ...input, suggested_amount_cents: input.suggested_amount_cents ?? input.amount_cents,
          item_kind: input.item_kind ?? (o.status === 'draft' ? 'new_draft_deposit' : 'active_order_installment') }
      }) })
    const items: CombinedPaymentCardItemDTO[] = req.items.map(item => {
      const o = live.get(item.custom_order_id)!
      if ((item.item_kind === 'new_draft_deposit') !== (o.status === 'draft')) conflict('Card item kind differs from order status')
      return { ...item, card_item_id: newId('ci'), label: item.label ?? o.custom_order_no, custom_order_no: o.custom_order_no,
        allow_customer_deselect: item.allow_customer_deselect ?? true, allow_amount_edit: false,
        expected_order_status: o.status, expected_remaining_balance_cents: o.remaining_balance_cents, physical_anchor: o.physical_anchor }
    })
    const card = { card_id: newId('cc'), customer_email: req.customer_email, currency_code: req.currency_code!,
      status: 'open' as const, items, expires_at: req.expires_at }
    const plan = planCombinedPaymentAllocations(card, ids, live, { batch_idempotency_key: card.card_id })
    const created = await insert<PaymentCard>(tx, 'payment_card', { ...audit, id: card.card_id, card_no: newId('CC'), access_token: randomBytes(32).toString('base64url'),
      customer_id: customerId, customer_email: card.customer_email, currency_code: card.currency_code, total_amount_cents: plan.total_charged_cents,
      raw_total_amount_cents: JSON.stringify({ value: String(plan.total_charged_cents), precision: 20 }),
      ocean_exempt_by_staff_id: exempt ? employee.id : null,
      ocean_over_limit: oceanOverLimit(plan.total_charged_cents, card.currency_code, policy), items_json: items, expires_at: card.expires_at ?? null, created_by_staff_id: employee.id })
    for (const order of orders) tx.afterCommit?.(db=>customSource(db,order,body.attribution,audit.crm_contact_id))
    return { ...created, total_amount_cents: plan.total_charged_cents }
  })
}
export async function cancelPaymentCard(rt: CustomizationRuntime, { actor, id }: Command) {
  staff(actor)
  return rt.transaction(async tx => {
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
  const fingerprint = requestFingerprint({ actor_type: actor.type, card_id: card.id, payment_provider: req.payment_provider,
    payment_mode: req.payment_mode, payment_method: details.method, selected_order_ids: [...req.selected_order_ids].sort(),
    amount_overrides_cents: [], // Preserve the fingerprint of existing fixed-amount settlements.
    receipt_reference: details.reference, provider_transaction_id: details.transactionId,
    installment: req.installment_metadata, note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined })

  const policy = await rt.oceanPolicy?.()
  let reference: string | null = null
  let verifiedAmount: number | undefined
  if (card.status !== 'paid') {
    const { plan } = await prepareCard(rt, rt.reader, card, req, policy, false)
    verifiedAmount = plan.total_charged_cents
    reference = await captureReference(rt, actor, card.id, key, verifiedAmount, card.currency_code, req.payment_provider, details)
  }
  return rt.transaction(async tx => {
    const current = await getCard(tx, id!, byToken, true)
    if (current.status === 'paid' && key === current.idempotency_key && current.receipt_json) {
      if (current.receipt_json.request_fingerprint !== fingerprint)
        throw new CardConflict([{ reason: 'CARD_NOT_PAYABLE' }], 'Idempotency key already used')
      const { request_fingerprint, payment_intent_id, payment_method, ...receipt } = current.receipt_json
      return receipt
    }
    const prepared = await prepareCard(rt, tx, current, req, policy, true)
    for (const o of prepared.orders) if (req.selected_order_ids.includes(o.id)) await tx.checkOrder?.(o,'record_payment')
    if (verifiedAmount !== prepared.plan.total_charged_cents) conflict('Payment card changed during verification')
    await claimCapture(tx, req.payment_provider, reference)
    return postCard(tx, current, actor, req, prepared, details.method, reference, fingerprint, body.note)
  })
}
