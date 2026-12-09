import { assertNonEmptyString, assertRecordPaymentTrancheRequest, formatCentsToMajorString,
  type CustomOrderDomainWebhookEvent, type PaymentProviderCode } from '../../shared/contracts'
import { evaluateOrderProgress } from '../../shared/customization-core'
import { oceanAllowed } from '../../lib/payment-policy'
import { assertMutable, conflict, CustomizationError, getOrder, insert, newId, owned, update,
  type Actor, type CustomOrder, type CustomizationRuntime, type Row, type Transaction } from '../../modules/customization/store'
import { physicalAnchor, progressInput, publicOrder } from '../../modules/customization/queries'
import { domainEvent, stageEvent } from '../../modules/customization/events'
import type { Command } from './orders'

export async function enforceOcean(rt: CustomizationRuntime, provider: PaymentProviderCode, amount: number, currency: string, exempt = false) {
  if ((provider === 'ocean_card' || provider === 'ocean_applepay') && !oceanAllowed(formatCentsToMajorString(amount), currency, exempt, await rt.oceanPolicy?.()))
    throw new CustomizationError(422, 'OCEAN_LIMIT_EXCEEDED', 'Select another payment provider')
}
export async function captureReference(rt: CustomizationRuntime, actor: Actor, id: string, key: string,
  amount: number, currency: string, provider: PaymentProviderCode, body: Row) {
  if (actor.type === 'staff') return body.provider_transaction_id ?? null
  if (!rt.gateway) throw new CustomizationError(503, 'GATEWAY_UNAVAILABLE', 'Payment verification is unavailable')
  const receipt = await rt.gateway.verifyCapture({ resource_id: id, idempotency_key: key, amount_cents: amount,
    currency_code: currency, provider, receipt_reference: body.receipt_reference })
  return assertNonEmptyString(receipt.provider_payment_id, 'verified provider payment ID')
}

export function paymentInput(o: CustomOrder, b: Row) {
  const p = assertRecordPaymentTrancheRequest({ custom_order_id: o.id, amount_cents: b.amount_cents,
    currency_code: b.currency_code ?? o.currency_code, payment_mode: b.payment_mode ?? 'partial',
    payment_provider: b.payment_provider ?? 'manual_recorded', idempotency_key: b.idempotency_key,
    installment_metadata: b.installment_metadata, paid_at: b.paid_at, note: b.note })
  if (p.currency_code !== o.currency_code) conflict('Payment currency differs from the order')
  return p
}
// The caller owns the card (if present) and all affected order locks.
export async function postTranche(tx: Transaction, o: CustomOrder, actor: Actor, p: ReturnType<typeof paymentInput>,
  method: string, providerPaymentId: string | null, cardId?: string) {
  assertMutable(o)
  physicalAnchor(o)
  const state = await progressInput(tx, o)
  const before = evaluateOrderProgress(state)
  if (p.amount_cents > before.remaining_balance_cents) conflict('Payment exceeds current balance')
  const captured = o.paid_total_cents + p.amount_cents
  const after = { ...state, tranches: [{ amount_cents: captured, status: 'captured' as const }] }
  let evaluation = evaluateOrderProgress(after)
  while (evaluation.can_auto_unlock_next_stage && evaluation.next_stage_no) {
    after.current_unlocked_stage = evaluation.next_stage_no
    evaluation = evaluateOrderProgress(after)
  }
  const promoted = o.status === 'draft'
  const now = new Date().toISOString()
  const medusaId = promoted ? await tx.acl.promoteDraftToMedusaOrder(o) : o.medusa_order_id
  const order = await update<CustomOrder>(tx, 'order', o.id, { paid_total_cents: captured, status: 'active',
    medusa_order_id: medusaId, promoted_at: promoted ? now : o.promoted_at,
    stage_started: after.current_unlocked_stage > 0, current_stage: after.current_unlocked_stage || 1 })
  const trancheId = newId('tr')
  const totals = { total_paid_cents: evaluation.total_paid_cents, grand_total_cents: evaluation.grand_total_cents, currency_code: o.currency_code }
  const events: CustomOrderDomainWebhookEvent[] = []
  if (promoted) events.push(domainEvent(order, 'custom_order.promoted', 'promoted:' + o.id, { ...totals, previous_status: 'draft',
      new_status: order.stage_started ? 'in_concept_design' : 'paid_pending_onboarding', first_payment_tranche_id: trancheId,
      first_payment_amount_cents: p.amount_cents, physical_sku: o.sku }))
  events.push(domainEvent(order, 'custom_order.payment_recorded', 'captured:' + trancheId, {
      ...totals, payment_tranche_id: trancheId, ...(cardId ? { batch_payment_id: cardId } : {}),
      amount_cents: p.amount_cents, payment_mode: p.payment_mode, payment_provider: p.payment_provider,
      remaining_balance_cents: evaluation.remaining_balance_cents, paid_ratio_bps: evaluation.paid_ratio_bps, is_fully_paid: evaluation.is_fully_paid }))
  for (const stage of evaluation.stages.slice(before.current_unlocked_stage, evaluation.current_unlocked_stage))
    events.push(stageEvent(order, stage, evaluation.total_paid_cents, { release_mode: 'auto_threshold_met' }))
  const receipt = { tranche_id: trancheId, order: publicOrder(order), medusa_order_id: medusaId, progress: evaluation, events }
  await insert(tx, 'payment_tranche', { id: trancheId, custom_order_id: o.id, payment_card_id: cardId ?? null,
    amount_cents: p.amount_cents, currency_code: o.currency_code, provider: p.payment_provider, payment_method: method,
    provider_payment_id: providerPaymentId, status: 'captured', paid_at: p.paid_at ?? now, idempotency_key: p.idempotency_key,
    actor_type: actor.type, actor_id: actor.id, metadata_json: { details: { mode: p.payment_mode, installment: p.installment_metadata, note: p.note }, receipt } })
  await tx.eventSink?.append(tx, events)
  return receipt
}
export function paymentMethod(b: Row) {
  return assertNonEmptyString(b.payment_method ?? (b.payment_provider === 'ocean_applepay' ? 'apple_pay' : 'standard'), 'payment_method')
}
export async function recordCustomPayment(rt: CustomizationRuntime, { id, actor, body }: Command) {
  if (['approved_refund_cents', 'refund_approved_by_staff_id', 'approval_ref', 'override', 'request_ocean_limit_exemption',
    'ocean_exempt_by_staff_id', 'no_ocean_limit_waiver_granted'].some(key => key in body))
    throw new CustomizationError(400, 'INVALID_PAYMENT_FIELD', 'Approval fields are not accepted on payments')
  // Observe the version before queuing for a write lock. Racing partial payments cannot both post.
  const snapshot = await getOrder(rt.reader, id!)
  owned(snapshot, actor)
  return rt.transaction(async tx => {
    const o = await getOrder(tx, id!, true)
    owned(o, actor)
    const p = paymentInput(o, body)
    const prior = (await tx.query('SELECT * FROM d4u_custom_payment_tranche WHERE custom_order_id=$1 AND idempotency_key=$2',
      [o.id, p.idempotency_key])).rows[0]
    if (prior) {
      if (prior.payment_card_id || prior.amount_cents !== p.amount_cents || prior.provider !== p.payment_provider) conflict('Idempotency key already used')
      return prior.metadata_json.receipt as Awaited<ReturnType<typeof postTranche>>
    }
    assertMutable(o)
    if (o.version !== (body.expected_version ?? snapshot.version)) conflict('Order changed since payment was initiated')
    if (p.amount_cents > evaluateOrderProgress(await progressInput(tx, o)).remaining_balance_cents) conflict('Payment exceeds current balance')
    await enforceOcean(rt, p.payment_provider, p.amount_cents, o.currency_code)
    const reference = await captureReference(rt, actor, o.id, p.idempotency_key, p.amount_cents, o.currency_code, p.payment_provider, body)
    return postTranche(tx, o, actor, p, paymentMethod(body), reference)
  })
}
