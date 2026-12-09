import { randomBytes } from 'node:crypto'
import { assertCreateCombinedPaymentCardRequest, assertExecuteCombinedPaymentCardRequest, assertNonEmptyString,
  type CombinedPaymentCardItemDTO } from '../../shared/contracts'
import { planCombinedPaymentAllocations, type LiveCustomOrderSnapshot } from '../../shared/customization-core'
import { conflict, forbidden, getCard, insert, newId, notFound, ordersById, staff, update,
  type Connection, type CustomOrder, type CustomizationRuntime, type PaymentCard } from '../../modules/customization/store'
import { domainStatus, physicalAnchor, progress, publicCard } from '../../modules/customization/queries'
import type { Command } from './orders'
import { captureReference, enforceOcean, paymentInput, paymentMethod, postTranche } from './payments'

async function snapshots(db: Connection, orders: CustomOrder[], customerId: string) {
  const live = new Map<string, LiveCustomOrderSnapshot>()
  for (const o of orders) {
    if (o.customer_id !== customerId) conflict('Card items must belong to the same customer')
    const p = await progress(db, o)
    live.set(o.id, { custom_order_id: o.id, custom_order_no: o.order_no, customer_email: o.customer_email,
      currency_code: o.currency_code, status: domainStatus(o), grand_total_cents: p.grand_total_cents,
      remaining_balance_cents: p.remaining_balance_cents, total_paid_cents: p.total_paid_cents, physical_anchor: physicalAnchor(o) })
  }
  return live
}
export async function createCombinedPaymentCard(rt: CustomizationRuntime, { actor, body }: Command): Promise<PaymentCard> {
  const employee = staff(actor)
  const exempt = body.request_ocean_limit_exemption === true
  if (exempt && !employee.can_manage_payment_limit && !employee.is_superadmin) forbidden()
  return rt.transaction(async tx => {
    const ids: string[] = Array.isArray(body.items) ? body.items.map(item => assertNonEmptyString(item?.custom_order_id, 'custom_order_id')) : []
    const orders = await ordersById(tx, ids, true)
    if (ids.length && new Set(ids).size !== orders.length) notFound()
    const customerId = body.customer_id ?? orders[0]?.customer_id
    const live = await snapshots(tx, orders, customerId)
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
        allow_customer_deselect: item.allow_customer_deselect ?? true, allow_amount_edit: item.allow_amount_edit ?? false,
        expected_order_status: o.status, expected_remaining_balance_cents: o.remaining_balance_cents, physical_anchor: o.physical_anchor }
    })
    const card = { card_id: newId('cc'), customer_email: req.customer_email, currency_code: req.currency_code!,
      status: 'open' as const, items, expires_at: req.expires_at }
    const plan = planCombinedPaymentAllocations(card, ids, live, { batch_idempotency_key: card.card_id })
    const created = await insert<PaymentCard>(tx, 'payment_card', { id: card.card_id, card_no: newId('CC'), access_token: randomBytes(32).toString('base64url'),
      customer_id: customerId, customer_email: card.customer_email, currency_code: card.currency_code, total_amount_cents: plan.total_charged_cents,
      raw_total_amount_cents: JSON.stringify({ value: String(plan.total_charged_cents), precision: 20 }),
      ocean_exempt_by_staff_id: exempt ? employee.id : null,
      ocean_over_limit: plan.requires_ocean_limit_waiver, items_json: items, expires_at: card.expires_at ?? null, created_by_staff_id: employee.id })
    return { ...created, total_amount_cents: plan.total_charged_cents }
  })
}
export async function cancelPaymentCard(rt: CustomizationRuntime, { actor, id }: Command) {
  staff(actor)
  return rt.transaction(async tx => {
    const card = await getCard(tx, id!, false, true)
    if (card.status !== 'open') conflict('Only open cards can be cancelled')
    return update(tx, 'payment_card', card.id, { status: 'cancelled' })
  })
}
export async function settleCombinedPaymentCard(rt: CustomizationRuntime, { id, actor, body }: Command) {
  return rt.transaction(async tx => {
    const byToken = actor.type === 'card'
    if (!byToken && actor.type !== 'staff') forbidden()
    const card = await getCard(tx, id!, byToken, true)
    const key = assertNonEmptyString(body.idempotency_key, 'idempotency_key')
    if (card.status === 'paid' && key === card.idempotency_key && card.receipt_json) return card.receipt_json
    if (card.status !== 'open') conflict('Card is closed')
    const ids = card.items_json.map(i => i.custom_order_id)
    const orders = await ordersById(tx, ids, true)
    const live = await snapshots(tx, orders, card.customer_id)
    const req = assertExecuteCombinedPaymentCardRequest({ ...body, idempotency_key: key, card_id: card.id,
      selected_order_ids: body.selected_order_ids ?? ids, payment_mode: body.payment_mode ?? 'partial',
      payment_provider: body.payment_provider ?? 'manual_recorded' })
    const plan = planCombinedPaymentAllocations({ card_id: card.id, customer_email: card.customer_email, currency_code: card.currency_code,
      status: 'open', items: card.items_json, expires_at: card.expires_at ? new Date(card.expires_at).toISOString() : undefined },
      req.selected_order_ids, live, { batch_idempotency_key: key, amount_overrides_cents: req.amount_overrides_cents })
    await enforceOcean(rt, req.payment_provider, plan.total_charged_cents, card.currency_code, !!card.ocean_exempt_by_staff_id)
    const reference = await captureReference(rt, actor, card.id, key, plan.total_charged_cents, card.currency_code, req.payment_provider, body)
    const byId = new Map(orders.map(o => [o.id, o]))
    const receipts: Awaited<ReturnType<typeof postTranche>>[] = []
    for (const a of plan.allocations) {
      const o = byId.get(a.custom_order_id)!
      const p = paymentInput(o, { ...req, amount_cents: a.allocated_amount_cents, idempotency_key: a.tranche_idempotency_key })
      receipts.push(await postTranche(tx, o, byToken ? { type: 'card', id: card.id } : actor, p, paymentMethod(body), reference, card.id))
    }
    const receipt = { card: publicCard({ ...card, status: 'paid' }), total_charged_cents: plan.total_charged_cents, receipts }
    await update(tx, 'payment_card', card.id, { status: 'paid', idempotency_key: key, provider: req.payment_provider,
      provider_payment_id: reference, paid_at: new Date().toISOString(), receipt_json: receipt })
    return receipt
  })
}
