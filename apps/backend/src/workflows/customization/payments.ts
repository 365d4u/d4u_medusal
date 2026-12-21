import { customProviders } from '../../adapters/custom-payment-gateway'
import { isOceanInstallment } from '../../modules/customization/payment-provider'
import { confirmReferencedIntent } from './intents'
import { isDeepStrictEqual } from 'node:util'
import { currentPhysicalAnchor } from '../../adapters/medusa-customization-acl'
import { ContractErrorCode, assertNonEmptyString, type PaymentProviderCode } from '../../shared/contracts'
import { evaluateOrderProgress } from '../../shared/customization-core'
import { claimCapture, enforceOcean, isOcean, oceanOverLimit, paymentInput, postTranche, requestFingerprint } from './payment-allocation'
import { assertMutable, conflict, CustomizationError, getOrder, requireDirectPaymentAccess, requireFinance, resolveCustomOrderId,
  type Actor, type Connection, type CustomizationRuntime, type Row } from '../../modules/customization/store'
import { progressInput } from '../../modules/customization/queries'
import type { Command } from './orders'

export const onlineProviders: ReadonlySet<PaymentProviderCode> = new Set([
  'paypal_ppcp', 'ocean_card', 'ocean_applepay', 'klarna', 'afterpay', 'affirm', 'paypal_pay_in_4',
])

export function requiresBoundIntent(actor: Actor, provider: PaymentProviderCode) {
  // Finance can still record external BNPL receipts with merchant evidence.
  return actor.type === 'staff' ? !isOceanInstallment(provider) && customProviders.some(channel => channel === provider) : onlineProviders.has(provider)
}

export function requirePaymentAccess(rt: CustomizationRuntime, actor: Actor) {
  if (actor.type === 'staff') requireFinance(actor)
  else if (!rt.gateway && !rt.intentGateway) throw new CustomizationError(503, 'GATEWAY_UNAVAILABLE', 'Payment verification is unavailable')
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
  const orderId = actor.type === 'staff' ? await resolveCustomOrderId(rt.reader, id!) : id!
  const snapshot = await getOrder(rt.reader, orderId)
  requireDirectPaymentAccess(snapshot, actor)
  const p = paymentInput(snapshot, { ...body, payment_provider: requestedProvider(body, actor) })
  const details = paymentDetails(actor, p.payment_provider, body)
  const priorPayment = (db: Connection) => db.query('SELECT * FROM d4u_custom_payment_tranche WHERE custom_order_id=$1 AND idempotency_key=$2', [snapshot.id, p.idempotency_key])
  const previous = (await priorPayment(rt.reader)).rows[0]
  if (rt.intentGateway && !rt.gateway && requiresBoundIntent(actor, p.payment_provider) && (!previous || previous.metadata_json.payment_intent_id))
    return await confirmReferencedIntent(rt, snapshot.id, false, p, details.reference!) as Awaited<ReturnType<typeof postTranche>>
  const fingerprint = requestFingerprint({ actor_type: actor.type, custom_order_id: p.custom_order_id, amount_cents: p.amount_cents,
    currency_code: p.currency_code, payment_provider: p.payment_provider, payment_mode: p.payment_mode, payment_method: details.method,
    receipt_reference: details.reference, provider_transaction_id: details.transactionId, installment: p.installment_metadata,
    note: p.note, paid_at: p.paid_at ? new Date(p.paid_at).toISOString() : undefined })
  const policy = isOcean(p.payment_provider) ? await rt.oceanPolicy?.() : undefined
  let reference: string | null = null
  if (!previous) {
    assertMutable(snapshot)
    if (p.amount_cents > evaluateOrderProgress(await progressInput(rt.reader, snapshot)).remaining_balance_cents) conflict('Payment exceeds current balance')
    await currentPhysicalAnchor(rt.acl, snapshot)
    enforceOcean(p.payment_provider, oceanOverLimit(p.amount_cents, snapshot.currency_code, policy))
    reference = await captureReference(rt, actor, snapshot.id, p.idempotency_key, p.amount_cents, snapshot.currency_code, p.payment_provider, details)
  }
  return rt.transaction(async tx => {
    const o = await getOrder(tx, snapshot.id, true)
    requireDirectPaymentAccess(o, actor)
    const prior = (await priorPayment(tx)).rows[0]
    if (prior) {
      if (prior.payment_card_id) conflict('Idempotency key already used')
      if (prior.metadata_json.request_fingerprint !== fingerprint) {
        if (prior.metadata_json.request_fingerprint || !matchesLegacyManualPayment(prior, actor, p, details)) conflict('Idempotency key already used')
        await tx.query(`UPDATE d4u_custom_payment_tranche SET metadata_json=jsonb_set(metadata_json, '{request_fingerprint}', to_jsonb($2::text))
          WHERE id=$1`, [prior.id, fingerprint])
      }
      return prior.metadata_json.receipt as Awaited<ReturnType<typeof postTranche>>
    }
    if (previous) conflict('The saved payment changed during verification')
    assertMutable(o)
    await tx.checkOrder?.(o,'record_payment',p.amount_cents)
    if (o.version !== (body.expected_version ?? snapshot.version)) conflict('Order changed since payment was initiated')
    if (p.amount_cents > evaluateOrderProgress(await progressInput(tx, o)).remaining_balance_cents) conflict('Payment exceeds current balance')
    await currentPhysicalAnchor(rt.acl, o)
    enforceOcean(p.payment_provider, oceanOverLimit(p.amount_cents, o.currency_code, policy))
    await claimCapture(tx, p.payment_provider, reference)
    return postTranche(tx, o, actor, p, details.method, reference, { fingerprint })
  })
}

export { claimCapture, enforceOcean, isOcean, oceanOverLimit, paymentInput, postTranche, requestFingerprint } from './payment-allocation'
