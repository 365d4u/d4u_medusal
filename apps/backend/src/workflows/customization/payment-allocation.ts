import { customReceipt } from '../../lib/tracking/authoritative'
import { attachCardShipping } from '../../adapters/medusa-customization-acl'
import type { CardPaymentAddress } from '../../shared/contracts'
import { enqueueDepositNotice, enqueueReceipt } from '../../modules/customization/outbox'
import { sha256 } from '../../modules/payment-shared/security'
import { oceanAllowed } from '../../lib/payment-policy'
import { assertRecordPaymentTrancheRequest, formatCentsToMajorString, type CustomOrderDomainWebhookEvent, type PaymentProviderCode } from '../../shared/contracts'
import { evaluateAutoReleases, evaluateOrderProgress } from '../../shared/customization-core'
import { assertMutable, conflict, CustomizationError, insert, newId, update,
  type Actor, type CustomOrder, type CustomizationRuntime, type Row, type Transaction } from '../../modules/customization/store'
import { progressInput, publicOrder } from '../../modules/customization/queries'
import { domainEvent, stageEvent } from '../../modules/customization/events'

type OceanPolicy = Awaited<ReturnType<NonNullable<CustomizationRuntime['oceanPolicy']>>>
const oceanProviders: PaymentProviderCode[] = ['ocean_card','ocean_applepay','klarna','afterpay']
export const isOcean = (provider: PaymentProviderCode) => oceanProviders.includes(provider)
export function oceanOverLimit(amount: number, currency: string, policy?: OceanPolicy) {
  return !oceanAllowed(formatCentsToMajorString(amount), currency, false, policy)
}
export function enforceOcean(provider: PaymentProviderCode, overLimit: boolean, exempt = false) {
  if (isOcean(provider) && overLimit && !exempt)
    throw new CustomizationError(422, 'OCEAN_LIMIT_EXCEEDED', 'Select another payment provider')
}

export async function claimCapture(tx: Transaction, provider: PaymentProviderCode, reference: string | null, ownIntent?: string) {
  if (!reference) return
  // Serialize claims across the two receipt indexes, including soft-deleted captures.
  const providers = provider.startsWith('paypal_') ? ['paypal_ppcp','paypal_pay_in_4']
    : isOcean(provider) ? oceanProviders : [provider]
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([providers[0], reference])])
  const { rows } = await tx.query(`SELECT id FROM d4u_custom_payment_card WHERE provider=ANY($1::text[]) AND provider_payment_id=$2
    UNION ALL SELECT id FROM d4u_custom_payment_tranche WHERE provider=ANY($1::text[]) AND provider_payment_id=$2 AND payment_card_id IS NULL
    UNION ALL SELECT id FROM d4u_custom_payment_intent WHERE payment_provider=ANY($1::text[]) AND provider_payment_id=$2 AND id IS DISTINCT FROM $3 LIMIT 1`,
    [providers, reference, ownIntent ?? null])
  if (rows.length) conflict('Payment reference already recorded')
}

export function requestFingerprint(fields: Record<string, unknown>) {
  // Callers supply a fixed field order and sort variable-length maps and sets.
  return sha256(JSON.stringify(fields))
}

export function paymentInput(o: CustomOrder, b: Row) {
  const p = assertRecordPaymentTrancheRequest({ custom_order_id: o.id, amount_cents: b.amount_cents,
    currency_code: b.currency_code === undefined ? o.currency_code : b.currency_code, payment_mode: b.payment_mode === undefined ? 'partial' : b.payment_mode,
    payment_provider: b.payment_provider, idempotency_key: b.idempotency_key,
    installment_metadata: b.installment_metadata, paid_at: b.paid_at, note: b.note })
  if (p.currency_code !== o.currency_code) conflict('Payment currency differs from the order')
  return p
}

// The caller owns the card (if present) and all affected order locks.
export async function postTranche(tx: Transaction, o: CustomOrder, actor: Actor, p: ReturnType<typeof paymentInput>,
  method: string, providerPaymentId: string | null, origin: ({ fingerprint: string } | { cardId: string; cardNo: string; shipping?:CardPaymentAddress }) & { intentId?: string }) {
  assertMutable(o)
  const cardId = 'cardId' in origin ? origin.cardId : null
  const state = await progressInput(tx, o)
  const before = evaluateOrderProgress(state)
  if (p.amount_cents > before.remaining_balance_cents) conflict('Payment exceeds current balance')
  const captured = o.paid_total_cents + p.amount_cents
  const after = { ...state, status: 'active' as const, tranches: [{ amount_cents: p.amount_cents, status: 'captured' as const }] }
  const evaluation = evaluateAutoReleases(after)
  const promoted = o.status === 'draft'
  const now = new Date().toISOString()
  const paidAt = p.paid_at ? new Date(p.paid_at).toISOString() : now
  const shipping = 'cardId' in origin ? origin.shipping : undefined
  const medusaId = promoted ? await tx.promoteDraftToMedusaOrder(o,shipping) : o.medusa_order_id
  if (!promoted && medusaId && shipping) await attachCardShipping(tx,o,medusaId,shipping)
  const order = await update<CustomOrder>(tx, 'order', o.id, { paid_total_cents: captured, status: 'active',
    medusa_order_id: medusaId, promoted_at: promoted ? now : o.promoted_at,
    stage_started: evaluation.current_unlocked_stage > 0, current_stage: evaluation.current_unlocked_stage || 1 })
  const trancheId = newId('tr')
  const totals = { total_paid_cents: evaluation.total_paid_cents, grand_total_cents: evaluation.grand_total_cents, currency_code: o.currency_code }
  const events: CustomOrderDomainWebhookEvent[] = []
  if (promoted) events.push(domainEvent(order, 'custom_order.promoted', 'promoted:' + o.id, { ...totals, previous_status: 'draft',
      new_status: order.stage_started ? 'in_concept_design' : 'paid_pending_onboarding', first_payment_tranche_id: trancheId,
      first_payment_amount_cents: p.amount_cents, physical_sku: o.sku }))
  const payment = domainEvent(order, 'custom_order.payment_recorded', 'captured:' + trancheId, {
    ...totals, payment_tranche_id: trancheId, ...(cardId ? { batch_payment_id: cardId } : {}),
    amount_cents: p.amount_cents, payment_mode: p.payment_mode, payment_provider: p.payment_provider,
    remaining_balance_cents: evaluation.remaining_balance_cents, paid_ratio_bps: evaluation.paid_ratio_bps, is_fully_paid: evaluation.is_fully_paid })
  events.push(payment)
  if (!before.is_fully_paid && evaluation.is_fully_paid)
    events.push(domainEvent(order, 'custom_order.fully_paid', 'fully-paid:' + o.id, totals))
  for (const stage of evaluation.stages.slice(before.current_unlocked_stage, evaluation.current_unlocked_stage))
    events.push(stageEvent(order, stage, evaluation.total_paid_cents, { release_mode: 'auto_threshold_met' }))
  const receipt = { tranche_id: trancheId, order: publicOrder(order), medusa_order_id: medusaId, progress: evaluation, events }
  // The order lock gives even two equal payments distinct, stable sequence
  // numbers. Only new gateway allocations opt into staff notifications.
  const selfServe = order.source === 'storefront_self_serve' && origin.intentId && providerPaymentId
  const sequence = selfServe && !promoted ? (await tx.query(
    'SELECT count(*)::int + 1 AS seq FROM d4u_custom_payment_tranche WHERE custom_order_id=$1', [o.id]
  )).rows[0].seq : 1
  await insert(tx, 'payment_tranche', { id: trancheId, custom_order_id: o.id, payment_card_id: cardId ?? null,
    amount_cents: p.amount_cents, currency_code: o.currency_code, provider: p.payment_provider, payment_method: method,
    provider_payment_id: providerPaymentId, status: 'captured', paid_at: paidAt, idempotency_key: p.idempotency_key,
    actor_type: actor.type, actor_id: actor.id, metadata_json: { ...(origin.intentId ? { payment_intent_id: origin.intentId } : {}),
      ...(selfServe ? { storefront_payment_sequence: sequence } : {}),
      ...('fingerprint' in origin ? { request_fingerprint: origin.fingerprint } : {}), details: { mode: p.payment_mode, installment: p.installment_metadata, note: p.note }, receipt } })
  tx.afterCommit?.(db=>customReceipt(db,order,{payment_id:trancheId,card_id:cardId,time:paidAt,
    card_no:'cardNo' in origin ? origin.cardNo : undefined,
    value_cents:p.amount_cents,payment_stage:promoted ? 'custom_deposit' :
      evaluation.is_fully_paid ? 'custom_final' : 'custom_installment'}))
  await tx.eventSink.append(tx, events, cardId ?? undefined)
  if (promoted && order.source==='storefront_self_serve')
    await enqueueDepositNotice(tx, payment, order.id, trancheId, paidAt, cardId ? 'card-settled:'+cardId : payment.idempotency_key)
  if (!cardId) await enqueueReceipt(tx, payment, { recipient: order.customer_email, currency_code: order.currency_code, paid_at: paidAt,
    items: [receiptItem(receipt, p.amount_cents)] })
  return receipt
}

export function receiptItem(receipt: { order: ReturnType<typeof publicOrder>; progress: ReturnType<typeof evaluateOrderProgress> },
  amount_cents: number, label?: string) {
  return { order_id: receipt.order.id, order_no: receipt.order.order_no, label: label ?? receipt.order.title,
    amount_cents, total_paid_cents: receipt.progress.total_paid_cents, grand_total_cents: receipt.progress.grand_total_cents,
    stage: receipt.progress.current_unlocked_stage }
}
