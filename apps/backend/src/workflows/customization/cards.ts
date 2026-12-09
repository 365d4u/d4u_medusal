import { randomBytes } from 'node:crypto'
import { currentPhysicalAnchor } from '../../adapters/medusa-customization-acl'
import { assertCreateCombinedPaymentCardRequest, assertExecuteCombinedPaymentCardRequest, assertNonEmptyString, ContractErrorCode, ContractValidationError,
  type CombinedPaymentConflictItem, type CombinedPaymentCardItemDTO } from '../../shared/contracts'
import { planCombinedPaymentAllocations, type LiveCustomOrderSnapshot } from '../../shared/customization-core'
import { CardConflict, conflict, forbidden, getCard, insert, newId, notFound, ordersById, staff, update,
  type Transaction, type CustomOrder, type CustomizationRuntime, type PaymentCard } from '../../modules/customization/store'
import { domainStatus, progress, publicCard } from '../../modules/customization/queries'
import type { Command } from './orders'
import { captureReference, claimCapture, enforceOcean, oceanOverLimit, paymentDetails, paymentInput, postTranche, requestedProvider, requestFingerprint, requirePaymentAccess } from './payments'

async function snapshots(rt: CustomizationRuntime, db: Transaction, orders: CustomOrder[], customerId: string) {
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
export async function createCombinedPaymentCard(rt: CustomizationRuntime, { actor, body }: Command): Promise<PaymentCard> {
  const employee = staff(actor)
  const exempt = body.request_ocean_limit_exemption === true
  if (exempt && !employee.can_manage_payment_limit && !employee.is_superadmin) forbidden()
  const policy = await rt.oceanPolicy?.()
  return rt.transaction(async tx => {
    const ids: string[] = Array.isArray(body.items) ? body.items.map(item => assertNonEmptyString(item?.custom_order_id, 'custom_order_id')) : []
    const orders = await ordersById(tx, ids, true)
    if (ids.length && new Set(ids).size !== orders.length) notFound()
    const customerId = body.customer_id ?? orders[0]?.customer_id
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
      ocean_over_limit: oceanOverLimit(plan.total_charged_cents, card.currency_code, policy), items_json: items, expires_at: card.expires_at ?? null, created_by_staff_id: employee.id })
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
  const byToken = actor.type === 'card'
  if (!byToken && actor.type !== 'staff') forbidden()
  requirePaymentAccess(rt, actor)
  const policy = await rt.oceanPolicy?.()
  return rt.transaction(async tx => {
    const card = await getCard(tx, id!, byToken, true)
    const ids = card.items_json.map(i => i.custom_order_id)
    const req = assertExecuteCombinedPaymentCardRequest({ ...body, card_id: card.id,
      selected_order_ids: body.selected_order_ids === undefined ? ids : body.selected_order_ids,
      payment_mode: body.payment_mode === undefined ? 'partial' : body.payment_mode, payment_provider: requestedProvider(body, actor) })
    const key = req.idempotency_key
    const details = paymentDetails(actor, req.payment_provider, body)
    const overrides = req.amount_overrides_cents ?? {}
    const fingerprint = requestFingerprint({ actor_type: actor.type, card_id: card.id, payment_provider: req.payment_provider,
      payment_mode: req.payment_mode, payment_method: details.method, selected_order_ids: [...req.selected_order_ids].sort(),
      amount_overrides_cents: Object.keys(overrides).sort().map(id => [id, overrides[id]]),
      receipt_reference: details.reference, provider_transaction_id: details.transactionId,
      installment: req.installment_metadata, note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined })
    if (card.status === 'paid' && key === card.idempotency_key && card.receipt_json) {
      if (card.receipt_json.request_fingerprint !== fingerprint)
        throw new CardConflict([{ reason: 'CARD_NOT_PAYABLE' }], 'Idempotency key already used')
      const { request_fingerprint, ...receipt } = card.receipt_json
      return receipt
    }
    if (card.status !== 'open') throw new CardConflict([{ reason: card.status === 'expired' ? 'CARD_EXPIRED' : 'CARD_NOT_PAYABLE' }])
    const orders = await ordersById(tx, ids, true)
    const selected = new Set(req.selected_order_ids)
    const live = await snapshots(rt, tx, orders.filter(o => selected.has(o.id)), card.customer_id)
    const expiresAt = card.expires_at ? new Date(card.expires_at).toISOString() : undefined
    let plan: ReturnType<typeof planCombinedPaymentAllocations>
    try {
      plan = planCombinedPaymentAllocations({ card_id: card.id, customer_email: card.customer_email, currency_code: card.currency_code,
        status: 'open', items: card.items_json, expires_at: expiresAt }, req.selected_order_ids, live,
        { batch_idempotency_key: key, amount_overrides_cents: overrides })
    } catch (error) {
      if (!byToken || !(error instanceof ContractValidationError) || error.code !== ContractErrorCode.COMBINED_PAYMENT_CONFLICT) throw error
      const conflicts = error.details!.conflicts as CombinedPaymentConflictItem[]
      throw new CardConflict(conflicts.map(({ custom_order_id, reason }) => ids.includes(custom_order_id) ? { custom_order_id, reason } : { reason }))
    }
    const overLimit = oceanOverLimit(plan.total_charged_cents, card.currency_code, policy)
    const exempt = !!card.ocean_exempt_by_staff_id && plan.total_charged_cents <= card.total_amount_cents
    enforceOcean(req.payment_provider, overLimit, exempt)
    const reference = await captureReference(rt, actor, card.id, key, plan.total_charged_cents, card.currency_code, req.payment_provider, details)
    await claimCapture(tx, req.payment_provider, reference)
    const byId = new Map(orders.map(o => [o.id, o]))
    const receipts: Awaited<ReturnType<typeof postTranche>>[] = []
    for (const a of plan.allocations) {
      const o = byId.get(a.custom_order_id)!
      const p = paymentInput(o, { ...req, note: body.note, amount_cents: a.allocated_amount_cents, idempotency_key: a.tranche_idempotency_key })
      receipts.push(await postTranche(tx, o, byToken ? { type: 'card', id: card.id } : actor, p, details.method, reference, { cardId: card.id }))
    }
    const executedAt = new Date().toISOString()
    const settlement = { settled_total_cents: plan.total_charged_cents,
      settled_items: plan.allocations.map(({ custom_order_id, custom_order_no, allocated_amount_cents }) =>
        ({ custom_order_id, custom_order_no, allocated_amount_cents })),
      deselected_order_ids: plan.deselected_order_ids, executed_at: executedAt, settled_ocean_over_limit: overLimit }
    const receipt = { card: { ...publicCard({ ...card, status: 'paid' }), ...settlement }, total_charged_cents: plan.total_charged_cents, receipts }
    await update(tx, 'payment_card', card.id, { status: 'paid', idempotency_key: key, provider: req.payment_provider,
      provider_payment_id: reference, paid_at: executedAt, receipt_json: { ...receipt, request_fingerprint: fingerprint } })
    return receipt
  })
}
