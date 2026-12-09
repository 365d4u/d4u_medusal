import type { GatewayNotification, PaymentIntent, VerifiedCapture } from '../../adapters/custom-payment-gateway'
import { customProviders } from '../../adapters/custom-payment-gateway'
import { currentPhysicalAnchor } from '../../adapters/medusa-customization-acl'
import { sameOriginReturnPath } from '../../modules/payment-shared/security'
import { assertNonEmptyString, ContractErrorCode, ContractValidationError } from '../../shared/contracts'
import { assertMutable, conflict, CustomizationError, forbidden, getCard, getOrder, insert, newId, notFound, owned, update,
  type Connection, type CustomizationRuntime, type Row, type Transaction } from '../../modules/customization/store'
import { progress } from '../../modules/customization/queries'
import { paymentEvent } from '../../modules/customization/outbox'
import { claimCapture, enforceOcean, isOcean, oceanOverLimit, paymentInput, postTranche, requestFingerprint } from './payment-allocation'
import { cardRequest, prepareCard, postCard } from './card-allocation'
import type { Command } from './orders'

export function intentGateway(rt: CustomizationRuntime) {
  if (!rt.intentGateway) throw new CustomizationError(503, 'GATEWAY_UNAVAILABLE', 'Payment gateway is unavailable')
  return rt.intentGateway
}
function normalized(row: PaymentIntent): PaymentIntent { return { ...row, amount_cents: Number(row.amount_cents) } }
export async function getIntent(db: Connection, id: string, lock = false) {
  const row = (await db.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE id=$1 AND deleted_at IS NULL' +
    (lock ? ' FOR UPDATE' : ''), [id])).rows[0] ?? notFound()
  return normalized(row)
}
export function intentView(i: PaymentIntent) {
  return { id: i.id, intent_no: i.intent_no, status: i.status, amount_cents: Number(i.amount_cents), currency_code: i.currency_code,
    payment_provider: i.payment_provider, expires_at: i.expires_at,
    ...(i.status === 'pending_gateway' ? { session: i.gateway_session_json?.checkout } : {}) }
}
function invalid(message: string): never { throw new CustomizationError(400, 'INVALID_INTENT', message) }
function returnPath(value: unknown) {
  try { return sameOriginReturnPath(value) } catch { return invalid('Expected a same-origin return path') }
}
const billingKeys = ['first_name','last_name','address_1','address_2','phone','country_code','province','city','postal_code']
function billingAddress(input: unknown) {
  if (input === undefined) return {}
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !billingKeys.includes(k)))
    invalid('Invalid billing address')
  return Object.fromEntries(billingKeys.filter(k => k in input).map(k => {
    const value = input[k]
    if (typeof value !== 'string' || value.length > 250) invalid('Invalid billing address')
    return [k, value.trim()]
  }))
}
type OceanPolicy = Awaited<ReturnType<NonNullable<CustomizationRuntime['oceanPolicy']>>>
async function validateSingle(rt: CustomizationRuntime, db: Connection, order: Awaited<ReturnType<typeof getOrder>>,
  fields: Row, policy?: OceanPolicy) {
  assertMutable(order)
  const p = paymentInput(order, fields)
  if (fields.expected_version !== undefined && fields.expected_version !== order.version) conflict('Order version changed')
  if (p.amount_cents > (await progress(db, order)).remaining_balance_cents) conflict('Payment exceeds current balance')
  await currentPhysicalAnchor(rt.acl, order)
  enforceOcean(p.payment_provider, oceanOverLimit(p.amount_cents, order.currency_code, policy))
}

export async function createPaymentIntent(rt: CustomizationRuntime, { actor, id, body, ip }: Command) {
  if (actor.type !== 'customer' && actor.type !== 'card') forbidden()
  const gateway = intentGateway(rt)
  const card = actor.type === 'card' ? await getCard(rt.reader, id!, true) : null
  const order = card ? null : await getOrder(rt.reader, id!)
  if (order) owned(order, actor)
  const target = (card ?? order)!
  const provider = body.payment_provider
  if (!customProviders.includes(provider)) invalid('Unsupported payment provider')
  const key = assertNonEmptyString(body.idempotency_key, 'idempotency_key', ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED)
  if (key.length > 200) invalid('Invalid idempotency key')
  const mode = body.payment_mode === undefined ? (provider === 'paypal_pay_in_4' ? 'installment' : 'partial') : body.payment_mode
  const path = returnPath(body.return_path)
  if (card && path.includes(card.access_token)) invalid('Return path contains a private credential')
  const billing = billingAddress(body.billing_address)
  const amount = card ? undefined : body.amount_cents
  if (card && (body.amount_cents !== undefined || body.expected_version !== undefined)) invalid('Use card allocations for this target')
  if (!card && (body.selected_order_ids !== undefined || body.amount_overrides_cents !== undefined)) invalid('Selection requires a payment card')
  if (body.currency_code !== undefined && (typeof body.currency_code !== 'string' || body.currency_code.toLowerCase() !== target.currency_code)) invalid('Currency differs from the target')
  const cardInput = card && cardRequest(card, { ...body, payment_mode: mode })
  const selected = cardInput ? [...cardInput.selected_order_ids].sort() : [target.id]
  const overrides = Object.fromEntries(Object.entries(cardInput?.amount_overrides_cents ?? {}).sort(([a],[b]) => a.localeCompare(b)))
  const fingerprint = requestFingerprint({ target: target.id, provider, mode, amount, selected, overrides, currency: target.currency_code,
    expected_version: body.expected_version, path, billing })
  const targetColumn = card ? 'payment_card_id' : 'custom_order_id'
  const prior = async (db: Connection) => {
    const previous = (await db.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE ' + targetColumn + '=$1 AND idempotency_key=$2',
      [target.id, key])).rows[0]
    if (!previous) return null
    if (previous.deleted_at || previous.request_fingerprint !== fingerprint) conflict('Idempotency key already used')
    return normalized(previous)
  }
  let intent = await prior(rt.reader)
  if (!intent) {
    const config = await gateway.lockConfig(provider)
    const policy = isOcean(provider) ? await rt.oceanPolicy?.() : undefined
    intent = await rt.transaction(async tx => {
      const locked = card ? await getCard(tx, card.id, false, true) : await getOrder(tx, target.id, true)
      const previous = await prior(tx)
      if (previous) return previous
      let total: number, versions: Record<string, number>
      if (card && cardInput) {
        const prepared = await prepareCard(rt, tx, locked as typeof card, cardInput, policy, true)
        total = prepared.plan.total_charged_cents
        versions = Object.fromEntries(prepared.orders.filter(o => selected.includes(o.id)).map(o => [o.id, o.version]))
      } else {
        const current = locked as NonNullable<typeof order>
        owned(current, actor)
        if ((await tx.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1 AND idempotency_key=$2',[current.id,key])).rows.length)
          conflict('Idempotency key already used by a recorded payment')
        await validateSingle(rt, tx, current, { ...body, payment_mode: mode }, policy)
        total = amount
        versions = { [current.id]: current.version }
      }
      return normalized(await insert<PaymentIntent>(tx, 'payment_intent', { id: newId('pi'), intent_no: newId('d4u_ci'),
        target_type: card ? 'payment_card' : 'custom_order', [targetColumn]: target.id, customer_id: target.customer_id,
        customer_email: target.customer_email, amount_cents: total, raw_amount_cents: JSON.stringify({ value: String(total), precision: 20 }),
        currency_code: target.currency_code, payment_provider: provider, payment_mode: mode, payment_method: provider,
        selected_order_ids_json: selected, amount_overrides_json: overrides, order_versions_json: versions, return_path: path,
        idempotency_key: key, request_fingerprint: fingerprint, payment_config_version: config.version, environment_config_json: config.environmentSnapshot ?? null,
        expires_at: new Date(Math.min(Date.now() + 30*60_000, card?.expires_at ? new Date(card.expires_at).getTime() : Infinity)) }))
    })
  }
  if (['created','failed','pending_gateway'].includes(intent.status) && new Date(intent.expires_at).getTime() <= Date.now()) {
    const expired = await rt.transaction(async tx => {
      const current = await getIntent(tx, intent!.id, true)
      return ['created','failed','pending_gateway'].includes(current.status) ? update<PaymentIntent>(tx, 'payment_intent', current.id, { status: 'expired' }) : current
    })
    return intentView(expired)
  }
  if (!['created','failed'].includes(intent.status)) return intentView(intent)
  // All concurrent/retried creations use the same PSP request ID and pinned revision.
  let session
  try { session = await gateway.createSession(intent, billing, ip) }
  catch {
    await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET status='failed',failure_code='SESSION_FAILED',
      failure_reason='Gateway session unavailable',version=version+1,updated_at=now() WHERE id=$1 AND status IN ('created','failed')`, [intent!.id]))
    const saved = await getIntent(rt.reader, intent.id)
    if (saved.provider_session_id) return intentView(saved)
    throw new CustomizationError(502, 'SESSION_FAILED', 'Gateway session unavailable')
  }
  return rt.transaction(async tx => {
    const current = await getIntent(tx, intent!.id, true)
    if (current.provider_session_id && current.provider_session_id !== session.id) conflict('Gateway session changed')
    if (!['created','failed'].includes(current.status)) return intentView(current)
    return intentView(await update<PaymentIntent>(tx, 'payment_intent', current.id, { status: 'pending_gateway',
      provider_session_id: session.id, gateway_session_json: session, failure_code: null, failure_reason: null }))
  })
}

function financialException(): never {
  throw new CustomizationError(409, 'UNALLOCATED_NEEDS_REFUND', 'Payment was captured and requires refund review')
}

async function allocate(rt: CustomizationRuntime, tx: Transaction, i: PaymentIntent, policy?: OceanPolicy) {
  const capture = i.verified_capture_json!
  const fields = { amount_cents: i.amount_cents, currency_code: i.currency_code, payment_provider: i.payment_provider, payment_mode: i.payment_mode,
    idempotency_key: i.idempotency_key, installment_metadata: capture.installment_metadata }
  const actor = { type: 'customer' as const, id: i.customer_id }
  if (new Date(i.expires_at).getTime() <= Date.now()) conflict('The payment intent expired')
  if (i.payment_card_id) {
    const card = await getCard(tx, i.payment_card_id, false, true)
    const req = cardRequest(card, { ...fields, selected_order_ids: i.selected_order_ids_json, amount_overrides_cents: i.amount_overrides_json })
    const prepared = await prepareCard(rt, tx, card, req, policy, true)
    if (prepared.plan.total_charged_cents !== i.amount_cents || prepared.orders.some(o =>
      i.selected_order_ids_json.includes(o.id) && o.version !== i.order_versions_json[o.id])) conflict('Payment card allocations changed')
    await claimCapture(tx, i.payment_provider, capture.provider_payment_id, i.id)
    return postCard(tx, card, { type: 'card', id: card.id }, req, prepared, capture.payment_method, capture.provider_payment_id, i.request_fingerprint, undefined, i.id)
  }
  const o = await getOrder(tx, i.custom_order_id!, true)
  owned(o, actor)
  await validateSingle(rt, tx, o, { ...fields, expected_version: i.order_versions_json[o.id] }, policy)
  await claimCapture(tx, i.payment_provider, capture.provider_payment_id, i.id)
  return postTranche(tx, o, actor, paymentInput(o, fields), capture.payment_method, capture.provider_payment_id, { fingerprint: i.request_fingerprint, intentId: i.id })
}

// A committed receipt survives process death and any subsequent native-promotion compensation.
async function rememberCapture(rt: CustomizationRuntime, id: string, capture: VerifiedCapture) {
  return rt.transaction(async tx => {
    const i = await getIntent(tx, id, true)
    if (!capture.provider_payment_id || capture.captured_amount_cents !== i.amount_cents || capture.currency_code !== i.currency_code)
      throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Payment differs from the saved intent')
    if (i.provider_payment_id) {
      if (i.provider_payment_id !== capture.provider_payment_id) conflict('Another capture is bound to this intent')
      return i
    }
    await claimCapture(tx, i.payment_provider, capture.provider_payment_id)
    return update<PaymentIntent>(tx, 'payment_intent', i.id, { status: 'captured_pending_allocation', provider_payment_id: capture.provider_payment_id,
      payment_method: capture.payment_method, verified_capture_json: capture })
  })
}

async function finishAllocation(rt: CustomizationRuntime, i: PaymentIntent): Promise<Row> {
  if (i.status === 'settled') return i.settlement_receipt_json
  if (i.status === 'unallocated_needs_refund') financialException()
  if (i.status === 'cancelled' && i.failure_code === 'CAPTURE_REFUNDED')
    throw new CustomizationError(409, 'CAPTURE_REFUNDED', 'The unallocated payment has been refunded')
  const policy = isOcean(i.payment_provider) ? await rt.oceanPolicy?.() : undefined
  try {
    return await rt.transaction(async tx => {
      const current = await getIntent(tx, i.id, true)
      if (current.status === 'settled') return current.settlement_receipt_json
      if (current.status !== 'captured_pending_allocation') financialException()
      const receipt = await allocate(rt, tx, current, policy)
      await update(tx, 'payment_intent', i.id, { status: 'settled', settled_at: new Date().toISOString(),
        settlement_receipt_json: receipt, failure_code: null, failure_reason: null })
      return receipt
    })
  } catch (error) {
    // Domain/unique conflicts are definitive. Transient database/service errors leave
    // captured_pending_allocation intact for safe replay of the ledger transaction.
    if (!(error instanceof CustomizationError || error instanceof ContractValidationError || (error as Row).code === '23505')) throw error
    const saved = await rt.transaction(async tx => {
      const current = await getIntent(tx, i.id, true)
      if (current.status !== 'captured_pending_allocation') return current
      const code = error instanceof CustomizationError || error instanceof ContractValidationError ? error.code : 'ALLOCATION_CONFLICT'
      const failed = await update<PaymentIntent>(tx, 'payment_intent', i.id, { status: 'unallocated_needs_refund',
        failure_code: code, failure_reason: 'Captured payment could not be allocated to its original target' })
      await tx.eventSink.append(tx, [paymentEvent('custom_payment_intent', i.id, 'custom_payment_intent.unallocated_needs_refund',
        'unallocated:' + i.id, { intent_no: i.intent_no, failure_code: code, amount_cents: Number(i.amount_cents), currency_code: i.currency_code })])
      return failed
    })
    if (saved.status === 'settled') return saved.settlement_receipt_json
    financialException()
  }
}

async function confirm(rt: CustomizationRuntime, i: PaymentIntent, notification?: GatewayNotification) {
  if (notification || !i.provider_payment_id) {
    if (!i.provider_session_id) throw new CustomizationError(409, 'SESSION_NOT_READY', 'The gateway session is being created')
    let capture: VerifiedCapture
    try { capture = await intentGateway(rt).capture(i, notification) } catch (error) {
      if (error instanceof CustomizationError) throw error
      throw new CustomizationError(502, 'GATEWAY_UNAVAILABLE', 'Gateway confirmation unavailable')
    }
    i = await rememberCapture(rt, i.id, capture)
  }
  return finishAllocation(rt, i)
}

export async function capturePaymentIntent(rt: CustomizationRuntime, { actor, id, cardToken }: Command) {
  const i = await getIntent(rt.reader, id!)
  if (actor.type === 'card') {
    if (!cardToken || !i.payment_card_id || (await getCard(rt.reader, cardToken, true)).id !== i.payment_card_id) notFound()
  } else if (actor.type !== 'customer' || actor.id !== i.customer_id) notFound()
  return confirm(rt, i)
}

export async function confirmCustomWebhook(rt: CustomizationRuntime, kind: 'paypal' | 'ocean', no: string, notification: GatewayNotification) {
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE intent_no=$1 AND deleted_at IS NULL', [no])).rows[0] ?? notFound()
  if ((kind === 'ocean') !== isOcean(row.payment_provider)) notFound()
  await confirm(rt, normalized(row), notification)
}

// Phase 2A completion routes accept the bound intent/session/PSP reference. Validate
// their existing request shape before passing the original intent to the single allocator.
export async function confirmReferencedIntent(rt: CustomizationRuntime, target: string, card: boolean, body: Row, reference: string) {
  const column = card ? 'payment_card_id' : 'custom_order_id'
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE ' + column +
    '=$1 AND idempotency_key=$2 AND payment_provider=$3 AND deleted_at IS NULL', [target, body.idempotency_key, body.payment_provider])).rows[0]
  if (!row || ![row.id,row.intent_no,row.provider_session_id,row.provider_payment_id].includes(reference))
    throw new CustomizationError(422, 'INVALID_PAYMENT_REFERENCE', 'A bound payment session is required')
  if ((!card && Number(row.amount_cents) !== body.amount_cents) || (body.payment_mode && body.payment_mode !== row.payment_mode) ||
      (body.currency_code && body.currency_code.toLowerCase() !== row.currency_code)) conflict('Payment differs from the saved intent')
  if (card) {
    const selected = [...body.selected_order_ids].sort()
    const overrides = body.amount_overrides_cents ?? {}
    if (JSON.stringify(selected) !== JSON.stringify([...row.selected_order_ids_json].sort()) ||
        Object.keys(overrides).length !== Object.keys(row.amount_overrides_json).length ||
        Object.entries(overrides).some(([k,v]) => row.amount_overrides_json[k] !== v)) conflict('Card allocations differ from the saved intent')
  }
  return confirm(rt, normalized(row))
}

// Restart recovery only replays allocations with durable PSP evidence.
export async function recoverCapturedIntents(rt: CustomizationRuntime) {
  const due = await rt.reader.query<PaymentIntent>(`SELECT * FROM d4u_custom_payment_intent
    WHERE status='captured_pending_allocation' AND deleted_at IS NULL ORDER BY updated_at,id LIMIT 20`)
  for (const row of due.rows) {
    try { await finishAllocation(rt, normalized(row)) } catch {
      await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET updated_at=now(),
        failure_code='ALLOCATION_RETRY',failure_reason='Allocation temporarily unavailable'
        WHERE id=$1 AND status='captured_pending_allocation'`, [row.id]))
    }
  }
}
