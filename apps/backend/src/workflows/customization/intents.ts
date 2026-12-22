import { recordEvidence, updateCustomEvidence } from '../../modules/payment-shared/evidence'
import { cardContactFingerprint, freezePaymentContact, readCardPaymentContact } from '../../modules/payment-shared/payment-contact'
import { assertCardOceanMode, assertCardPaymentContact } from '../../shared/contracts'
import { createHmac } from 'node:crypto'
import type { CaptureOptions, GatewayNotification, GatewaySession, PaymentIntent, VerifiedCapture } from '../../adapters/custom-payment-gateway'
import { customProviders, embeddedOcean } from '../../adapters/custom-payment-gateway'
import { currentPhysicalAnchor } from '../../adapters/medusa-customization-acl'
import { oceanHostedBillingFields } from '../../modules/oceanpayment/session'
import { installmentItems } from '../../modules/oceanpayment/installments'
import { intentProviderSql, isOceanInstallment, storedProvider } from '../../modules/customization/payment-provider'
import { sha256, sameOriginReturnPath } from '../../modules/payment-shared/security'
import { assertNonEmptyString, formatCentsToMajorString, isSimpleEmail, paymentTargetId, type PaymentReturnResult, ContractErrorCode, ContractValidationError } from '../../shared/contracts'
import { isGuestDepositCard, assertMutable, conflict, CustomizationError, forbidden, getCard, getOrder, insert, newId, notFound, requireDirectPaymentAccess, update,
  type Connection, type CustomizationRuntime, type Row, type Transaction } from '../../modules/customization/store'
import { requirePaidReceipt, progress } from '../../modules/customization/queries'
import { paymentEvent } from '../../modules/customization/outbox'
import { claimCapture, enforceOcean, isOcean, oceanOverLimit, paymentInput, postTranche, requestFingerprint } from './payment-allocation'
import { cardRequest, prepareCard, postCard } from './card-allocation'
import type { Command } from './orders'

export function intentGateway(rt: CustomizationRuntime) {
  if (!rt.intentGateway) throw new CustomizationError(503, 'GATEWAY_UNAVAILABLE', 'Payment gateway is unavailable')
  return rt.intentGateway
}
function normalized(row: PaymentIntent): PaymentIntent {
  const provider = row.payment_provider === 'ocean_card' && isOceanInstallment(row.payment_method) ? row.payment_method : row.payment_provider
  return { ...row, payment_provider: provider, amount_cents: Number(row.amount_cents) }
}
export async function getIntent(db: Connection, id: string, lock = false) {
  const row = (await db.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE id=$1 AND deleted_at IS NULL' +
    (lock ? ' FOR UPDATE' : ''), [id])).rows[0] ?? notFound()
  return normalized(row)
}
// The intent ID contains fresh CSPRNG entropy. A domain-separated keyed PRF lets
// idempotent replays reconstruct the opaque reference without persisting it.
function returnRef(rt: CustomizationRuntime, id: string) {
  const key = rt.returnRefSecret
  if (!key?.length) throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Return verification key unavailable')
  return 'rt_' + createHmac('sha256', key).update('custom-checkout-return:v1:' + id).digest('base64url')
}

function verifiedReturnRef(rt: CustomizationRuntime, i: PaymentIntent) {
  if (!i.return_token_hash) return undefined
  const ref = returnRef(rt, i.id)
  if (sha256(ref) !== i.return_token_hash)
    throw new CustomizationError(503, 'PAYMENT_CONFIG_UNAVAILABLE', 'Original return verification key unavailable')
  return ref
}

function sessionIntent(rt: CustomizationRuntime, i: PaymentIntent) {
  const ref = verifiedReturnRef(rt, i)
  if (!ref) return { ...i, return_path: '/pay/return' }
  const url = new URL(i.return_path, 'https://store.invalid')
  url.searchParams.set('ref', ref)
  return { ...i, return_path: url.pathname + url.search + url.hash }
}

export function intentView(rt: CustomizationRuntime, i: PaymentIntent) {
  const return_ref = verifiedReturnRef(rt, i)
  let checkout = i.gateway_session_json?.checkout
  if (return_ref && checkout?.fields?.backUrl) {
    const url = new URL(checkout.fields.backUrl)
    url.searchParams.set('ref', return_ref)
    checkout = { ...checkout, fields: { ...checkout.fields, backUrl: url.href } }
  }
  return { return_ref, id: i.id, intent_no: i.intent_no, status: i.status, amount_cents: Number(i.amount_cents), currency_code: i.currency_code,
    payment_provider: i.payment_provider, expires_at: i.expires_at,
    ...(i.status === 'pending_gateway' && i.failure_code !== 'TARGET_NOT_PAYABLE' && new Date(i.expires_at).getTime() > Date.now() ? { session: checkout } : {}) }
}
function invalid(message: string): never { throw new CustomizationError(400, 'INVALID_INTENT', message) }
function hasLegacyOceanSession(i: PaymentIntent) {
  return i.status === 'pending_gateway' && isOcean(i.payment_provider) && i.gateway_session_json?.checkout.mode === undefined
}
// Failed session creation can be retried. A verified decline consumed the
// merchant order number and must never reissue that form, even on a late save.
function declined(i: PaymentIntent) {
  return i.status === 'failed' && embeddedOcean(i)
}
function returnPath(value: unknown) {
  try {
    const url = new URL(sameOriginReturnPath(value, '/pay/return'), 'https://store.invalid')
    decodeURIComponent(url.pathname + url.search + url.hash) // Reject malformed escapes before using the path.
    if (!url.pathname.startsWith('/pay/') || [...url.searchParams.keys()].some(key =>
      /^(?:access_token|card_token|customer_id|crm_contact_id|crm_conversation_id|crm_agent_id)$/i.test(key)))
      return invalid('Expected a /pay/ return path without private identifiers')
    url.searchParams.delete('ref')
    return url.pathname + url.search + url.hash
  } catch { return invalid('Expected a same-origin /pay/ return path') }
}
const billingKeys = ['first_name','last_name','address_1','address_2','phone','country_code','province','city','postal_code','email']
function billingAddress(input: unknown, hostedOcean: boolean) {
  if (input === undefined) return {}
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !billingKeys.includes(k)))
    invalid('Invalid billing address')
  return Object.fromEntries(billingKeys.filter(k => k in input).map(k => {
    const value = input[k]
    if (typeof value !== 'string' || (!hostedOcean && value.length > 250)) invalid('Invalid billing address')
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
  if (order) requireDirectPaymentAccess(order, actor)
  const target = (card ?? order)!
  const provider = body.payment_provider
  if (!customProviders.includes(provider)) invalid('Unsupported payment provider')
  const key = assertNonEmptyString(body.idempotency_key, 'idempotency_key', ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED)
  if (key.length > 200) invalid('Invalid idempotency key')
  const plan = isOceanInstallment(provider)
  const mode = body.payment_mode === undefined ? (provider === 'paypal_pay_in_4' || plan ? 'installment' : 'partial') : body.payment_mode
  const oceanMode = card ? assertCardOceanMode(body) : 'hosted'
  const path = returnPath(body.return_path)
  if (card && decodeURIComponent(path).includes(card.access_token)) invalid('Return path contains a private credential')
  const hostedOcean = isOcean(provider)
  const contact = card ? assertCardPaymentContact(body, provider) : undefined
  if (card && isGuestDepositCard(card) && contact?.email.trim().toLowerCase() !== card.customer_email.trim().toLowerCase())
    throw new CustomizationError(400, 'DEPOSIT_EMAIL_MISMATCH', 'Use the email you entered for your deposit or start again with another email.')
  const billing = contact ? { ...contact.billing_address, email: contact.email } : billingAddress(body.billing_address, hostedOcean)
  if (billing.email !== undefined && !isSimpleEmail(billing.email)) invalid('Invalid billing email')
  const billingEmail = card ? billing.email : target.customer_email
  if (hostedOcean && (!isSimpleEmail(billingEmail) || !oceanHostedBillingFields(billing, billingEmail, ip)))
    invalid('Invalid Oceanpayment billing details')
  if (plan && (target.currency_code.toLowerCase() !== 'usd' || billing.country_code.toUpperCase() !== 'US'))
    invalid('Installments require USD and a US billing address')
  const amount = card ? undefined : body.amount_cents
  if (card && (body.amount_cents !== undefined || body.expected_version !== undefined)) invalid('Use card allocations for this target')
  if (!card && (body.selected_order_ids !== undefined || body.amount_overrides_cents !== undefined)) invalid('Selection requires a payment card')
  if (body.currency_code !== undefined && (typeof body.currency_code !== 'string' || body.currency_code.toLowerCase() !== target.currency_code)) invalid('Currency differs from the target')
  const cardInput = card && cardRequest(card, { ...body, payment_mode: mode })
  const selected = cardInput ? [...cardInput.selected_order_ids].sort() : [target.id]
  // Preserve the fixed-amount fingerprint and non-null JSON column for idempotent retries.
  const overrides = {}
  const fingerprint = contact ? cardContactFingerprint(target.id,provider,mode,selected,target.currency_code,path,contact,oceanMode)
    : requestFingerprint({ target: target.id, provider, mode, amount, selected, overrides, currency: target.currency_code,
      expected_version: body.expected_version, path, billing })
  const targetColumn = card ? 'payment_card_id' : 'custom_order_id'
  const prior = async (db: Connection) => {
    const previous = (await db.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE ' + targetColumn + '=$1 AND idempotency_key=$2',
      [target.id, key])).rows[0]
    if (!previous) return null
    if (previous.deleted_at || previous.request_fingerprint !== fingerprint) conflict('Idempotency key already used')
    if (!previous.return_token_hash) conflict('This checkout predates payment returns. Refresh the payment target.')
    const saved = normalized(previous)
    if (contact && !(await readCardPaymentContact(db,saved)))
      conflict('Saved payment contact differs')
    return saved
  }
  let intent = await prior(rt.reader)
  if (!intent) {
    if (order) assertMutable(order)
    const config = await gateway.lockConfig(provider)
    const policy = isOcean(provider) ? await rt.oceanPolicy?.() : undefined
    intent = await rt.transaction(async tx => {
      const locked = card ? await getCard(tx, card.id, false, true) : await getOrder(tx, target.id, true)
      const previous = await prior(tx)
      if (previous) return previous
      let total: number, versions: Record<string, number>
      if (card && cardInput) {
        const prepared = await prepareCard(rt, tx, locked as typeof card, cardInput, policy, true)
        for (const o of prepared.orders) if (selected.includes(o.id)) await tx.checkOrder?.(o,'pay')
        total = prepared.plan.total_charged_cents
        versions = Object.fromEntries(prepared.orders.filter(o => selected.includes(o.id)).map(o => [o.id, o.version]))
      } else {
        const current = locked as NonNullable<typeof order>
        requireDirectPaymentAccess(current, actor)
        await tx.checkOrder?.(current,'pay',amount)
        if ((await tx.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1 AND idempotency_key=$2',[current.id,key])).rows.length)
          conflict('Idempotency key already used by a recorded payment')
        await validateSingle(rt, tx, current, { ...body, payment_mode: mode }, policy)
        total = amount
        versions = { [current.id]: current.version }
      }
      const id = newId('pi')
      const created = normalized(await insert<PaymentIntent>(tx, 'payment_intent', { id, return_token_hash: sha256(returnRef(rt, id)), intent_no: newId('d4u_ci'),
        target_type: card ? 'payment_card' : 'custom_order', [targetColumn]: target.id, customer_id: locked.customer_id,
        customer_email: locked.customer_email, amount_cents: total, raw_amount_cents: JSON.stringify({ value: String(total), precision: 20 }),
        currency_code: target.currency_code, payment_provider: storedProvider(provider), payment_mode: mode, payment_method: provider,
        selected_order_ids_json: selected, amount_overrides_json: overrides, order_versions_json: versions, return_path: path,
        idempotency_key: key, request_fingerprint: fingerprint, payment_config_version: config.version, environment_config_json: config.environmentSnapshot ?? null,
        expires_at: new Date(Math.min(Date.now() + 30*60_000, card?.expires_at ? new Date(card.expires_at).getTime() : Infinity)) }))
      if (card && contact) await freezePaymentContact(tx, {
        session_id: created.intent_no, collection_id: 'card/' + locked.id, target_type: 'payment_card', target_id: locked.id,
        provider_id: provider, payment_version: 'v1/' + created.id, customer_id: locked.customer_id, owner_email: locked.customer_email,
        email: contact.email, shipping_address: contact.shipping_address, billing_address: contact.billing_address,
        same_address: contact.same_address, ocean_mode: oceanMode, amount: formatCentsToMajorString(total), currency_code: created.currency_code,
      })
      return created
    })
  }
  intent = await checkoutIntent(rt, intent)
  // An idempotent replay can find a pre-Hosted form. Re-sign the same intent and pinned terminal.
  if (declined(intent) || (!['created','failed'].includes(intent.status) && !hasLegacyOceanSession(intent))) {
    if (intent.status === 'pending_gateway' && isOcean(intent.payment_provider)) {
      await gateway.validateConfig(intent)
      intent = await checkoutIntent(rt, intent)
    }
    return intentView(rt, intent)
  }
  // sendTrade creates a payable trade. Only one caller may issue it for this
  // intent, without holding a database transaction during the network call.
  if (plan) {
    const lease = await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent
      SET capture_lease_until=clock_timestamp()+interval '1 minute',version=version+1,updated_at=now()
      WHERE id=$1 AND status IN ('created','failed') AND provider_session_id IS NULL
      AND (capture_lease_until IS NULL OR capture_lease_until<=clock_timestamp()) RETURNING id`, [intent!.id]))
    if (!lease.rows.length) throw new CustomizationError(409, 'SESSION_NOT_READY', 'The gateway session is being created')
  }
  let session
  try {
    const items = plan && card ? installmentItems({ items: card.items_json
      .filter(item => selected.includes(paymentTargetId(item)))
      .map(item => ({ id: item.item_type === 'shipping_fee_bill' ? item.bill_no : item.custom_order_no,
        title: item.label, quantity: 1, unit_price: formatCentsToMajorString(item.suggested_amount_cents) })) }) : undefined
    session = await gateway.createSession(sessionIntent(rt, intent), billing, ip, items,
      contact ? { ...contact.shipping_address } : undefined, { mode:oceanMode, defaultReturn:body.return_path === undefined })
  } catch (error) {
    if (error instanceof CustomizationError && error.code === 'PAYMENT_CONFIG_UNAVAILABLE') {
      if (plan) await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET capture_lease_until=NULL
        WHERE id=$1 AND status IN ('created','failed')`, [intent!.id]))
      throw error
    }
    await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET status='failed',failure_code='SESSION_FAILED',
      failure_reason='Gateway session unavailable',capture_lease_until=NULL,version=version+1,updated_at=now()
      WHERE id=$1 AND status IN ('created','failed') AND provider_session_id IS NULL`, [intent!.id]))
    const saved = await getIntent(rt.reader, intent.id)
    const current = await checkoutIntent(rt, saved)
    if (current.provider_session_id && !hasLegacyOceanSession(current)) return intentView(rt, current)
    throw new CustomizationError(502, 'SESSION_FAILED', 'Gateway session unavailable')
  }
  return intentView(rt, await checkoutIntent(rt, await saveSession(rt, intent.id, session)))
}

// Check before issuing or re-signing a form and again after PSP I/O, since closing the
// order or settling a sibling checkout can race session creation. PSP calls stay outside ledger locks.
async function checkoutIntent(rt: CustomizationRuntime, intent: PaymentIntent) {
  const open = (i: PaymentIntent) => !declined(i) && ['created','failed','pending_gateway'].includes(i.status)
  if (intent.status === 'expired' || intent.status === 'cancelled' || intent.failure_code === 'TARGET_NOT_PAYABLE') conflict('Payment intent is closed')
  if (!open(intent)) return intent
  // Natural expiry blocks dispatch immediately. The recovery job still checks unpublished sessions for a lost PSP acknowledgement.
  if (new Date(intent.expires_at).getTime() <= Date.now()) conflict('Payment intent has expired')
  const policy = isOcean(intent.payment_provider) ? await rt.oceanPolicy?.() : undefined
  try {
    return await rt.transaction(async tx => {
      await prepareAllocation(rt, tx, intent, undefined, policy)
      const current = await getIntent(tx, intent.id)
      if (current.status === 'expired' || current.status === 'cancelled' || current.failure_code === 'TARGET_NOT_PAYABLE' ||
          (open(current) && new Date(current.expires_at).getTime() <= Date.now())) conflict('Payment intent is closed')
      return current
    })
  } catch (error) {
    if (!(error instanceof ContractValidationError || (error instanceof CustomizationError && error.httpStatus < 500 && error.httpStatus !== 429))) throw error
    // Keep the original PSP capture window and readback for pending sales, while revoking checkout.
    // Lock only the intent here, after releasing target locks. A racing verified capture wins.
    const current = await rt.transaction(async tx => {
      const saved = await getIntent(tx, intent.id, true)
      if (open(saved) && !saved.provider_payment_id) {
        await tx.query(`UPDATE d4u_custom_payment_intent SET status=CASE WHEN status='pending_gateway' THEN status ELSE 'expired' END,
          failure_code='TARGET_NOT_PAYABLE',updated_at=now(),version=version+1 WHERE id=$1`, [saved.id])
      }
      return saved
    })
    if (current.status === 'settled' || current.status === 'captured_pending_allocation') return current
    if (error instanceof CustomizationError && error.httpStatus === 409) throw error
    conflict('Payment target is no longer payable')
  }
}

async function saveSession(rt: CustomizationRuntime, id: string, session: GatewaySession) {
  return rt.transaction(async tx => {
    const current = await getIntent(tx, id, true)
    if (current.provider_session_id && current.provider_session_id !== session.id) conflict('Gateway session changed')
    if (declined(current) || current.failure_code === 'TARGET_NOT_PAYABLE' || (!['created','failed'].includes(current.status) && !hasLegacyOceanSession(current))) return current
    // Ocean signs the complete backUrl. Persist its base and signature, then
    // restore the exact URL in intentView when returning the signed form.
    if (current.return_token_hash && session.checkout.fields?.backUrl) {
      const url = new URL(session.checkout.fields.backUrl)
      url.searchParams.delete('ref')
      session = { ...session, checkout: { ...session.checkout, fields: { ...session.checkout.fields, backUrl: url.href } } }
    }
    return normalized(await update<PaymentIntent>(tx, 'payment_intent', current.id, { status: 'pending_gateway',
      ...(isOceanInstallment(current.payment_provider) && { capture_lease_until: null }),
      provider_session_id: session.id, gateway_session_json: session, failure_code: null, failure_reason: null }))
  })
}

function financialException(): never {
  throw new CustomizationError(409, 'UNALLOCATED_NEEDS_REFUND', 'Payment was captured and requires refund review')
}

async function prepareAllocation(rt: CustomizationRuntime, tx: Transaction, i: PaymentIntent, capturedAt?: string, policy?: OceanPolicy) {
  const at = capturedAt ?? new Date().toISOString()
  const fields = { amount_cents: i.amount_cents, currency_code: i.currency_code, payment_provider: i.payment_provider, payment_mode: i.payment_mode,
    idempotency_key: i.idempotency_key, installment_metadata: i.verified_capture_json?.installment_metadata }
  const actor = { type: 'customer' as const, id: i.customer_id }
  if (new Date(i.expires_at).getTime() <= Date.parse(at)) conflict('The payment intent expired')
  if (i.payment_card_id) {
    const card = await getCard(tx, i.payment_card_id, false, true)
    if (card.customer_id !== i.customer_id || card.currency_code !== i.currency_code) conflict('Payment card ownership or currency changed')
    const req = cardRequest(card, { ...fields, selected_order_ids: i.selected_order_ids_json })
    const prepared = await prepareCard(rt, tx, card, req, policy, true, capturedAt, i)
    for (const o of prepared.orders)
      if (i.selected_order_ids_json.includes(o.id)) await tx.checkOrder?.(o,capturedAt?'post_capture':'capture',undefined,i.id)
    if (prepared.plan.total_charged_cents !== i.amount_cents) conflict('Payment card allocations changed')
    return { kind: 'card' as const, card, req, prepared }
  }
  const order = await getOrder(tx, i.custom_order_id!, true)
  requireDirectPaymentAccess(order, actor)
  await tx.checkOrder?.(order,capturedAt?'post_capture':'capture',i.amount_cents,i.id)
  await validateSingle(rt, tx, order, fields, policy)
  return { kind: 'order' as const, order, actor, payment: paymentInput(order, { ...fields, paid_at: at }) }
}

async function allocate(rt: CustomizationRuntime, tx: Transaction, i: PaymentIntent, policy?: OceanPolicy) {
  const capture = i.verified_capture_json!
  if (!i.captured_at) throw new Error('Capture time unavailable')
  const target = await prepareAllocation(rt, tx, i, new Date(i.captured_at).toISOString(), policy)
  await claimCapture(tx, i.payment_provider, capture.provider_payment_id, i.id)
  if (target.kind === 'card') {
    return postCard(tx, target.card, { type: 'card', id: target.card.id }, target.req, target.prepared,
      capture.payment_method, capture.provider_payment_id, i.request_fingerprint, undefined, i, new Date(i.captured_at).toISOString())
  }
  return postTranche(tx, target.order, target.actor, target.payment, capture.payment_method, capture.provider_payment_id,
    { fingerprint: i.request_fingerprint, intentId: i.id })
}

async function markUnallocated(tx: Transaction, i: PaymentIntent, code: string) {
  await updateCustomEvidence(tx,{ ...i, payment_provider: storedProvider(i.payment_provider) },'manual_resolution_required',code)
  const failed = await update<PaymentIntent>(tx, 'payment_intent', i.id, { status: 'unallocated_needs_refund',
    failure_code: code, failure_reason: 'Captured payment could not be allocated to its original target' })
  await tx.eventSink.append(tx, [paymentEvent('custom_payment_intent', i.id, 'custom_payment_intent.unallocated_needs_refund',
    'unallocated:' + i.id, { intent_no: i.intent_no, ...(i.source_intent_no && { source_intent_no: i.source_intent_no }),
      failure_code: code, amount_cents: Number(i.amount_cents), currency_code: i.currency_code })])
  return normalized(failed)
}

// Commit evidence before attempting any native promotion. A second debit owns its own refund reservation and outbox event.
async function rememberCapture(rt: CustomizationRuntime, id: string, capture: VerifiedCapture) {
  const observed = Date.now()
  const providerTime = Date.parse(capture.captured_at ?? '')
  const capturedAt = new Date(Number.isFinite(providerTime) ? providerTime : observed).toISOString()
  return rt.transaction(async tx => {
    const i = await getIntent(tx, id, true)
    if (!capture.provider_payment_id || capture.captured_amount_cents !== i.amount_cents || capture.currency_code !== i.currency_code)
      throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Payment differs from the saved intent')
    const record = (extra: boolean) => recordEvidence(tx,{
      family:isOcean(i.payment_provider)?'ocean':'paypal', id:capture.provider_payment_id, targetType:'custom_order',
      targetRef:i.custom_order_id ?? i.payment_card_id!, session:i.intent_no, amount:BigInt(i.amount_cents),
      currency:i.currency_code, extra,
    })
    if (i.provider_payment_id === capture.provider_payment_id) {
      await record(false)
      return i
    }
    const evidence = { provider_payment_id: capture.provider_payment_id, payment_method: capture.payment_method, captured_at: capturedAt,
      verified_capture_json: { ...capture, captured_at: capturedAt } }
    if (i.provider_payment_id) {
      const saved = (await tx.query<PaymentIntent>(`SELECT * FROM d4u_custom_payment_intent WHERE source_intent_no=$1
        AND provider_payment_id=$2 AND deleted_at IS NULL`, [i.intent_no, capture.provider_payment_id])).rows[0]
      if (saved) return normalized(saved)
      // Acquire the target FK lock before the shared funds-reference lock, as the ledger writers do.
      const target = i.payment_card_id ? 'd4u_custom_payment_card' : 'd4u_custom_order'
      await tx.query('SELECT id FROM ' + target + ' WHERE id=$1 FOR KEY SHARE', [i.payment_card_id ?? i.custom_order_id])
      await claimCapture(tx, i.payment_provider, capture.provider_payment_id)
      await record(true)
      const exceptionId = newId('pi')
      const exception = await insert<PaymentIntent>(tx, 'payment_intent', { id: exceptionId, intent_no: newId('exception'),
        source_intent_no: i.intent_no, target_type: i.target_type, custom_order_id: i.custom_order_id, payment_card_id: i.payment_card_id,
        customer_id: i.customer_id, customer_email: i.customer_email, currency_code: i.currency_code,
        amount_cents: i.amount_cents, raw_amount_cents: i.raw_amount_cents, payment_provider: storedProvider(i.payment_provider), payment_mode: i.payment_mode,
        selected_order_ids_json: i.selected_order_ids_json, amount_overrides_json: i.amount_overrides_json, order_versions_json: i.order_versions_json,
        return_path: i.return_path, request_fingerprint: i.request_fingerprint, idempotency_key: exceptionId,
        payment_config_version: i.payment_config_version, environment_config_json: i.environment_config_json, expires_at: i.expires_at, ...evidence })
      return markUnallocated(tx, exception, 'ADDITIONAL_CAPTURE')
    }
    await claimCapture(tx, i.payment_provider, capture.provider_payment_id)
    await record(false)
    const saved = normalized(await update<PaymentIntent>(tx, 'payment_intent', i.id, { ...evidence,
      status: 'captured_pending_allocation', capture_lease_until: null }))
    return i.status === 'expired' || i.status === 'cancelled' ? markUnallocated(tx, saved, 'INTENT_CLOSED') : saved
  })
}

async function finishAllocation(rt: CustomizationRuntime, i: PaymentIntent): Promise<Row> {
  if (i.status === 'settled') return i.settlement_receipt_json
  if (i.status === 'unallocated_needs_refund') financialException()
  if (i.status === 'cancelled' && i.failure_code === 'CAPTURE_REFUNDED')
    throw new CustomizationError(409, 'CAPTURE_REFUNDED', 'The unallocated payment has been refunded')
  if (i.status === 'captured_pending_allocation' && !i.captured_at) {
    // A pre-upgrade retry may have overwritten the first local confirmation time.
    const proof = await intentGateway(rt).capture(i)
    if (!proof || proof.provider_payment_id !== i.provider_payment_id || proof.currency_code !== i.currency_code ||
        proof.captured_amount_cents !== i.amount_cents || !Number.isFinite(Date.parse(proof.captured_at ?? '')))
      throw new CustomizationError(503, 'CAPTURE_TIME_UNCONFIRMED', 'Awaiting the original gateway capture time')
    await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET captured_at=$2 WHERE id=$1
      AND status='captured_pending_allocation' AND captured_at IS NULL`, [i.id,proof.captured_at]))
  }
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
    if (error instanceof CustomizationError && (error.httpStatus >= 500 || error.httpStatus === 429)) throw error
    if (!(error instanceof CustomizationError || error instanceof ContractValidationError || (error as Row).code === '23505')) throw error
    const saved = await rt.transaction(async tx => {
      const current = await getIntent(tx, i.id, true)
      if (current.status !== 'captured_pending_allocation') return current
      const code = error instanceof CustomizationError || error instanceof ContractValidationError ? error.code : 'ALLOCATION_CONFLICT'
      return markUnallocated(tx, current, code)
    })
    if (saved.status === 'settled') return saved.settlement_receipt_json
    financialException()
  }
}

async function reserveCapture(rt: CustomizationRuntime, id: string) {
  await rt.transaction(async tx => {
    const i = await getIntent(tx, id, true)
    if (i.status !== 'pending_gateway' || i.provider_payment_id || i.failure_code === 'TARGET_NOT_PAYABLE') conflict('Payment intent is not available for capture')
    try { await prepareAllocation(rt, tx, i) } catch (error) {
      if (error instanceof CustomizationError || error instanceof ContractValidationError) conflict('Payment target is no longer payable')
      throw error
    }
    const lease = await tx.query(`UPDATE d4u_custom_payment_intent SET capture_lease_until=clock_timestamp()+interval '1 minute',
      updated_at=now(),version=version+1 WHERE id=$1 AND expires_at > clock_timestamp()
      AND (capture_lease_until IS NULL OR capture_lease_until <= clock_timestamp()) RETURNING id`, [id])
    if (!lease.rows.length) throw new CustomizationError(409, 'PAYMENT_PENDING', 'A new gateway capture cannot be started')
  })
}

const declinedMessage = 'Payment was declined. Please check your details or try another payment method.'

// All four observers use the same authenticated gateway result. A late decline
// cannot replace a racing capture or revive a closed checkout.
async function observeCapture(rt: CustomizationRuntime, i: PaymentIntent, options?: CaptureOptions) {
  try {
    return await intentGateway(rt).capture(i, options)
  } catch (error) {
    if (!embeddedOcean(i) || !(error instanceof CustomizationError) || error.code !== 'PAYMENT_FAILED') throw error
    await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET status='failed',failure_code='PAYMENT_FAILED',
      failure_reason=$2,version=version+1,updated_at=now() WHERE id=$1 AND status='pending_gateway'
      AND provider_payment_id IS NULL AND deleted_at IS NULL`, [i.id, declinedMessage]))
    return null
  }
}

async function confirm(rt: CustomizationRuntime, i: PaymentIntent, mayCapture = true, returning = false) {
  if (declined(i)) throw new CustomizationError(409, 'PAYMENT_FAILED', declinedMessage)
  if (!i.provider_payment_id) {
    if (!i.provider_session_id) throw new CustomizationError(409, 'SESSION_NOT_READY', 'The gateway session is being created')
    let capture: VerifiedCapture | null
    try { capture = await observeCapture(rt, i, { authorizeCapture: mayCapture ? () => reserveCapture(rt, i.id) : undefined, returning }) } catch (error) {
      if (error instanceof CustomizationError) throw error
      throw new CustomizationError(502, 'GATEWAY_UNAVAILABLE', 'Gateway confirmation unavailable')
    }
    if (capture) i = await rememberCapture(rt, i.id, capture)
    else {
      if (embeddedOcean(i)) i = await getIntent(rt.reader, i.id)
      if (declined(i)) throw new CustomizationError(409, 'PAYMENT_FAILED', declinedMessage)
      if (!i.provider_payment_id) throw new CustomizationError(409, 'PAYMENT_PENDING', 'Awaiting gateway confirmation')
    }
  }
  return finishAllocation(rt, i)
}

export async function capturePaymentIntent(rt: CustomizationRuntime, { actor, id, cardToken, body }: Command) {
  const i = await getIntent(rt.reader, id!)
  if (actor.type === 'card') {
    if (!cardToken || !i.payment_card_id || (await getCard(rt.reader, cardToken, true)).id !== i.payment_card_id) notFound()
  } else if (i.payment_card_id || actor.type !== 'customer' || actor.id !== i.customer_id ||
      (body.order_id !== undefined && i.custom_order_id !== body.order_id)) notFound()
  return confirm(rt, i)
}

async function cancelReturnedIntent(rt: CustomizationRuntime, i: PaymentIntent, closePending = true): Promise<boolean> {
  if (!['pending_gateway','expired'].includes(i.status) || !i.provider_session_id ||
      i.provider_payment_id || i.capture_lease_until) return false
  try {
    if (!await intentGateway(rt).cancelUnpaid(i, closePending)) return false
  } catch (error) {
    if (error instanceof CustomizationError) throw error
    throw new CustomizationError(502, 'GATEWAY_UNAVAILABLE', 'Could not verify the payment cancellation')
  }
  // A concurrent capture starts under reserveCapture's lock and changes the version.
  const result = await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent
    SET status='cancelled',failure_code='CUSTOMER_CANCELLED',failure_reason=NULL,version=version+1,updated_at=now()
    WHERE id=$1 AND version=$2 AND deleted_at IS NULL AND status IN ('pending_gateway','expired')
    AND provider_payment_id IS NULL AND capture_lease_until IS NULL RETURNING id`, [i.id,i.version]))
  return result.rows.length > 0
}

export async function confirmPaymentReturn(rt: CustomizationRuntime, { body }: Command): Promise<PaymentReturnResult> {
  if (typeof body.return_ref !== 'string' || !/^rt_[A-Za-z0-9_-]{43}$/.test(body.return_ref)) notFound()
  if (body.cancelled !== undefined && typeof body.cancelled !== 'boolean') invalid('Invalid cancellation request')
  const cancelling = body.cancelled === true
  for (const value of [body.provider_token, body.payer_id]) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 200)) invalid('Invalid provider reference')
  }
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE return_token_hash=$1 AND deleted_at IS NULL',
    [sha256(body.return_ref)])).rows[0] ?? notFound()
  if (row.target_type !== 'payment_card' || !row.payment_card_id)
    throw new CustomizationError(401, 'AUTH_REQUIRED', 'Sign in to confirm this order')
  const settled = async () => ({ status: 'settled' as const,
    receipt: await requirePaidReceipt(rt.reader,await getCard(rt.reader, row.payment_card_id!)) })
  if (row.status === 'settled') return settled()
  if (row.status === 'cancelled' || (!cancelling && row.status === 'expired')) return { status: 'cancelled' }
  if (row.status === 'unallocated_needs_refund') return { status: 'unallocated_needs_refund' }
  // Older return clients only unlock a fresh checkout on confirmed non-payment.
  if (declined(row)) return { status: 'cancelled' }
  if (row.status === 'failed') return { status: 'failed' }
  if (row.status === 'created') return { status: 'pending' }
  const paypal = !isOcean(row.payment_provider)
  if (paypal && body.provider_token !== undefined && body.provider_token !== row.provider_session_id)
    throw new CustomizationError(422, 'INVALID_PAYMENT_REFERENCE', 'Provider reference does not match')
  try {
    if (cancelling && await cancelReturnedIntent(rt, normalized(row))) return { status: 'cancelled' }
    // Without PayPal's matching order token, observe only. A verified capture or
    // a signed Ocean sale can still be allocated after a WebView switch.
    await confirm(rt, normalized(row), !cancelling && (!paypal || body.provider_token === row.provider_session_id), true)
    return settled()
  } catch (error) {
    if (!(error instanceof CustomizationError)) throw error
    if (error.code === 'PAYMENT_CANCELLED') return { status: 'cancelled' }
    if (error.code === 'UNALLOCATED_NEEDS_REFUND') return { status: 'unallocated_needs_refund' }
    // Oceanpayment uses one browser return URL for both completed and declined checkouts.
    if (embeddedOcean(row) && error.code === 'PAYMENT_FAILED') return { status: 'cancelled' }
    if (!paypal && !cancelling && error.code === 'PAYMENT_FAILED' && await cancelReturnedIntent(rt, normalized(row), false))
      return { status: 'cancelled' }
    if (['PAYMENT_FAILED','CAPTURE_REFUNDED'].includes(error.code)) return { status: 'failed' }
    if (!['PAYMENT_PENDING','SESSION_NOT_READY','PAYMENT_CONFLICT'].includes(error.code)) throw error
    const current = await getIntent(rt.reader, row.id)
    if (current.status === 'settled') return settled()
    if (current.status === 'cancelled') return { status: 'cancelled' }
    if (current.status === 'unallocated_needs_refund') return { status: 'unallocated_needs_refund' }
    if (cancelling) return { status: 'pending' }
    const card = await getCard(rt.reader, row.payment_card_id)
    if (card.status !== 'open' || new Date(current.expires_at).getTime() <= Date.now()) return { status: 'cancelled' }
    return { status: 'pending' }
  }
}

export async function confirmCustomWebhook(rt: CustomizationRuntime, kind: 'paypal' | 'ocean', no: string, notification: GatewayNotification) {
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE intent_no=$1 AND deleted_at IS NULL', [no])).rows[0]
  if (!row || (kind === 'ocean') !== isOcean(row.payment_provider) || (kind === 'paypal' && !row.provider_session_id))
    throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Gateway verification failed')
  // A repeated notification for an additional capture can arrive after its exception refund.
  const reference = notification.body.resource?.id
  if (kind === 'paypal' && row.provider_payment_id && typeof reference === 'string' && row.provider_payment_id !== reference) {
    const known = await rt.reader.query('SELECT id FROM d4u_custom_payment_intent WHERE source_intent_no=$1 AND provider_payment_id=$2', [no, reference])
    if (known.rows.length) row.provider_payment_id = reference
  }
  const capture = await observeCapture(rt, normalized(row), { notification })
  if (capture) await finishAllocation(rt, await rememberCapture(rt, row.id, capture))
}

// Phase 2A completion routes accept the bound intent/session/PSP reference. Validate
// their existing request shape before passing the original intent to the single allocator.
export async function confirmReferencedIntent(rt: CustomizationRuntime, target: string, card: boolean, body: Row, reference: string) {
  const column = card ? 'payment_card_id' : 'custom_order_id'
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE ' + column +
    `=$1 AND idempotency_key=$2 AND ${intentProviderSql}=$3 AND deleted_at IS NULL`, [target, body.idempotency_key, body.payment_provider])).rows[0]
  if (!row || ![row.id,row.intent_no,row.provider_session_id,row.provider_payment_id].includes(reference))
    throw new CustomizationError(422, 'INVALID_PAYMENT_REFERENCE', 'A bound payment session is required')
  if ((!card && Number(row.amount_cents) !== body.amount_cents) || (body.payment_mode && body.payment_mode !== row.payment_mode) ||
      (body.currency_code && body.currency_code.toLowerCase() !== row.currency_code)) conflict('Payment differs from the saved intent')
  if (card) {
    const selected = [...body.selected_order_ids].sort()
    if (JSON.stringify(selected) !== JSON.stringify([...row.selected_order_ids_json].sort()) ||
        Object.keys(row.amount_overrides_json).length) conflict('Card allocations differ from the saved intent')
  }
  return confirm(rt, normalized(row))
}

async function expireUnpaid(rt: CustomizationRuntime, i: PaymentIntent) {
  // Fence a newer session write, an active Capture POST, or a callback that landed during lookup.
  await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET status='expired',version=version+1,updated_at=now()
    WHERE id=$1 AND version=$2 AND status IN ('created','failed','pending_gateway') AND expires_at <= now()
    AND (capture_lease_until IS NULL OR capture_lease_until <= now())`, [i.id, i.version]))
}

async function reconcileIntent(rt: CustomizationRuntime, i: PaymentIntent) {
  const gateway = intentGateway(rt)
  if (!i.provider_session_id && !isOcean(i.payment_provider)) {
    // No client receives a PayPal session before its local commit. Rebuild the original
    // order with its stable key while retained; never create a replacement after that window.
    if (Date.now() - new Date(i.created_at).getTime() >= 6 * 3600000) return expireUnpaid(rt, i)
    i = await saveSession(rt, i.id, await gateway.createSession(sessionIntent(rt, i), {}))
    if (i.status !== 'pending_gateway') return
  }
  const capture = await observeCapture(rt, i)
  if (capture) await finishAllocation(rt, await rememberCapture(rt, i.id, capture))
  else if (new Date(i.expires_at).getTime() <= Date.now()) await expireUnpaid(rt, i)
}

export async function recoverCapturedIntents(rt: CustomizationRuntime) {
  const due = await rt.reader.query<PaymentIntent>(`SELECT * FROM d4u_custom_payment_intent WHERE deleted_at IS NULL AND (
    status='captured_pending_allocation' OR (status IN ('created','pending_gateway','failed')
    AND failure_code IS DISTINCT FROM 'PAYMENT_FAILED'
    AND (updated_at < now()-interval '2 minutes' OR expires_at <= now())))
    ORDER BY updated_at,id LIMIT 20`)
  for (const row of due.rows) {
    const i = normalized(row)
    try {
      if (i.status === 'captured_pending_allocation') await finishAllocation(rt, i)
      else await reconcileIntent(rt, i)
    } catch (error) {
      if (!(error instanceof CustomizationError && error.code === 'PAYMENT_PENDING')) {
        await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET failure_code='RECOVERY_RETRY',
          failure_reason='Payment reconciliation temporarily unavailable' WHERE id=$1 AND version=$2 AND failure_code IS DISTINCT FROM 'TARGET_NOT_PAYABLE'`, [i.id, i.version]))
      }
    }
    // Move unresolved rows to the back of the queue even on an empty/indeterminate lookup.
    await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET updated_at=now() WHERE id=$1 AND version=$2
      AND status IN ('created','pending_gateway','failed','captured_pending_allocation')`, [i.id, i.version]))
  }
}
