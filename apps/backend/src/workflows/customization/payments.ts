import { sha256 } from '../../modules/payment-shared/security'
import { isDeepStrictEqual } from 'node:util'
import { currentPhysicalAnchor } from '../../adapters/medusa-customization-acl'
import { ContractErrorCode, assertNonEmptyString, assertRecordPaymentTrancheRequest, formatCentsToMajorString,
  type CustomOrderDomainWebhookEvent, type PaymentProviderCode } from '../../shared/contracts'
import { evaluateOrderProgress } from '../../shared/customization-core'
import { oceanAllowed } from '../../lib/payment-policy'
import { assertMutable, conflict, CustomizationError, getOrder, insert, newId, owned, requireFinance, update,
  type Actor, type CustomOrder, type CustomizationRuntime, type Row, type Transaction } from '../../modules/customization/store'
import { progressInput, publicOrder } from '../../modules/customization/queries'
import { domainEvent, stageEvent } from '../../modules/customization/events'
import type { Command } from './orders'

type OceanPolicy = Awaited<ReturnType<NonNullable<CustomizationRuntime['oceanPolicy']>>>
export const isOcean = (provider: PaymentProviderCode) => provider === 'ocean_card' || provider === 'ocean_applepay'
export function oceanOverLimit(amount: number, currency: string, policy?: OceanPolicy) {
  return !oceanAllowed(formatCentsToMajorString(amount), currency, false, policy)
}
export function enforceOcean(provider: PaymentProviderCode, overLimit: boolean, exempt = false) {
  if (isOcean(provider) && overLimit && !exempt)
    throw new CustomizationError(422, 'OCEAN_LIMIT_EXCEEDED', 'Select another payment provider')
}

const onlineProviders: ReadonlySet<PaymentProviderCode> = new Set([
  'paypal_ppcp', 'ocean_card', 'ocean_applepay', 'klarna', 'afterpay', 'affirm', 'paypal_pay_in_4',
])

export function requirePaymentAccess(rt: CustomizationRuntime, actor: Actor) {
  if (actor.type === 'staff') requireFinance(actor)
  else if (!rt.gateway) throw new CustomizationError(503, 'GATEWAY_UNAVAILABLE', 'Payment verification is unavailable')
}

export function requestedProvider(body: Row, actor: Actor) {
  return body.payment_provider === undefined && actor.type === 'staff' ? 'manual_recorded' : body.payment_provider
}

export function paymentDetails(actor: Actor, provider: PaymentProviderCode, body: Row) {
  const method = assertNonEmptyString(body.payment_method === undefined ? (provider === 'ocean_applepay' ? 'apple_pay' : 'standard') : body.payment_method,
    'payment_method', ContractErrorCode.INVALID_PAYMENT_TRANCHE)
  if (body.provider_transaction_id !== undefined && typeof body.provider_transaction_id !== 'string')
    throw new CustomizationError(422, 'INVALID_PAYMENT_REFERENCE', 'provider_transaction_id must be a string')
  const transactionId: string | null = body.provider_transaction_id?.trim() || null
  const online = onlineProviders.has(provider)
  if (actor.type !== 'staff' && !online)
    throw new CustomizationError(422, 'INVALID_PAYMENT_PROVIDER', 'Select an online payment provider')
  const reference = actor.type !== 'staff' || body.receipt_reference !== undefined
    ? assertNonEmptyString(body.receipt_reference, 'receipt_reference', ContractErrorCode.INVALID_PAYMENT_TRANCHE) : transactionId
  if (actor.type === 'staff' && !transactionId && (online || typeof body.note !== 'string' || !body.note.trim()))
    throw new CustomizationError(422, 'PAYMENT_EVIDENCE_REQUIRED', online ? 'Provide the provider transaction ID' : 'Provide a note or provider transaction ID')
  return { method, reference, transactionId }
}

export async function captureReference(rt: CustomizationRuntime, actor: Actor, id: string, key: string,
  amount: number, currency: string, provider: PaymentProviderCode, details: ReturnType<typeof paymentDetails>) {
  if (actor.type === 'staff' && (!onlineProviders.has(provider) || !rt.gateway)) return details.transactionId
  const receipt = await rt.gateway!.verifyCapture({ resource_id: id, idempotency_key: key, amount_cents: amount,
    currency_code: currency, provider, receipt_reference: actor.type === 'staff' ? details.transactionId! : details.reference! })
  const verified = assertNonEmptyString(receipt.provider_payment_id, 'verified provider payment ID', ContractErrorCode.INVALID_PAYMENT_TRANCHE)
  if (actor.type === 'staff' && verified !== details.transactionId)
    throw new CustomizationError(422, 'INVALID_PAYMENT_REFERENCE', 'Verified transaction differs from the supplied provider transaction ID')
  return verified
}

export async function claimCapture(tx: Transaction, provider: PaymentProviderCode, reference: string | null) {
  if (!reference) return
  // Serialize claims across the two receipt indexes, including soft-deleted captures.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([provider, reference])])
  const { rows } = await tx.query(`SELECT id FROM d4u_custom_payment_card WHERE provider=$1 AND provider_payment_id=$2
    UNION ALL SELECT id FROM d4u_custom_payment_tranche WHERE provider=$1 AND provider_payment_id=$2 AND payment_card_id IS NULL LIMIT 1`,
    [provider, reference])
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
  method: string, providerPaymentId: string | null, origin: { fingerprint: string } | { cardId: string }) {
  assertMutable(o)
  const cardId = 'cardId' in origin ? origin.cardId : null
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
  const medusaId = promoted ? await tx.promoteDraftToMedusaOrder(o) : o.medusa_order_id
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
    actor_type: actor.type, actor_id: actor.id, metadata_json: { ...('fingerprint' in origin ? { request_fingerprint: origin.fingerprint } : {}), details: { mode: p.payment_mode, installment: p.installment_metadata, note: p.note }, receipt } })
  await tx.eventSink?.append(tx, events)
  return receipt
}
function matchesLegacyManualPayment(prior: Row, actor: Actor, p: ReturnType<typeof paymentInput>, details: ReturnType<typeof paymentDetails>) {
  // V1 stored staff transaction IDs and manual evidence, but never stored the original input reference for gateway captures.
  const reference = prior.provider_payment_id?.trim() || null
  const saved = prior.metadata_json.details
  if (!saved) return false
  return actor.type === 'staff' && prior.actor_type === 'staff' && !onlineProviders.has(p.payment_provider) &&
    prior.custom_order_id === p.custom_order_id && prior.currency_code === p.currency_code && prior.amount_cents === p.amount_cents &&
    prior.provider === p.payment_provider && prior.payment_method === details.method && saved.mode === p.payment_mode &&
    details.reference === reference && details.transactionId === reference && saved.note === p.note &&
    isDeepStrictEqual(saved.installment, p.installment_metadata) && (!p.paid_at || Date.parse(p.paid_at) === new Date(prior.paid_at).getTime())
}
export async function recordCustomPayment(rt: CustomizationRuntime, { id, actor, body }: Command) {
  requirePaymentAccess(rt, actor)
  if (['approved_refund_cents', 'refund_approved_by_staff_id', 'approval_ref', 'override', 'request_ocean_limit_exemption',
    'ocean_exempt_by_staff_id', 'no_ocean_limit_waiver_granted'].some(key => key in body))
    throw new CustomizationError(400, 'INVALID_PAYMENT_FIELD', 'Approval fields are not accepted on payments')
  // Observe the version before queuing for a write lock. Racing partial payments cannot both post.
  const snapshot = await getOrder(rt.reader, id!)
  owned(snapshot, actor)
  const p = paymentInput(snapshot, { ...body, payment_provider: requestedProvider(body, actor) })
  const details = paymentDetails(actor, p.payment_provider, body)
  const fingerprint = requestFingerprint({ actor_type: actor.type, custom_order_id: p.custom_order_id, amount_cents: p.amount_cents,
    currency_code: p.currency_code, payment_provider: p.payment_provider, payment_mode: p.payment_mode, payment_method: details.method,
    receipt_reference: details.reference, provider_transaction_id: details.transactionId, installment: p.installment_metadata,
    note: p.note, paid_at: p.paid_at ? new Date(p.paid_at).toISOString() : undefined })
  const policy = isOcean(p.payment_provider) ? await rt.oceanPolicy?.() : undefined
  return rt.transaction(async tx => {
    const o = await getOrder(tx, id!, true)
    owned(o, actor)
    const prior = (await tx.query('SELECT * FROM d4u_custom_payment_tranche WHERE custom_order_id=$1 AND idempotency_key=$2',
      [o.id, p.idempotency_key])).rows[0]
    if (prior) {
      if (prior.payment_card_id) conflict('Idempotency key already used')
      if (prior.metadata_json.request_fingerprint !== fingerprint) {
        if (prior.metadata_json.request_fingerprint || !matchesLegacyManualPayment(prior, actor, p, details)) conflict('Idempotency key already used')
        await tx.query(`UPDATE d4u_custom_payment_tranche SET metadata_json=jsonb_set(metadata_json, '{request_fingerprint}', to_jsonb($2::text))
          WHERE id=$1`, [prior.id, fingerprint])
      }
      return prior.metadata_json.receipt as Awaited<ReturnType<typeof postTranche>>
    }
    assertMutable(o)
    if (o.version !== (body.expected_version ?? snapshot.version)) conflict('Order changed since payment was initiated')
    if (p.amount_cents > evaluateOrderProgress(await progressInput(tx, o)).remaining_balance_cents) conflict('Payment exceeds current balance')
    await currentPhysicalAnchor(rt.acl, o)
    enforceOcean(p.payment_provider, oceanOverLimit(p.amount_cents, o.currency_code, policy))
    const reference = await captureReference(rt, actor, o.id, p.idempotency_key, p.amount_cents, o.currency_code, p.payment_provider, details)
    await claimCapture(tx, p.payment_provider, reference)
    return postTranche(tx, o, actor, p, details.method, reference, { fingerprint })
  })
}
