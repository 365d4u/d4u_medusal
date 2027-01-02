import { notifyInstallmentChange } from '../../lib/klarna-notifications'
import { paymentAlert } from '../../lib/payment-alerts'
import { isOceanAdjustment, isPayPalAdjustment, recordExternalNotice } from '../../modules/payment-shared/external-notices'
import { assertNoPending, canCancel, closed, logRecovery, paid, pendingIntent, probeId, recovery, recoveryView, type Observation, type Recovery } from '../../modules/customization/card-recovery'
import { blockedByUnified, customKeys, lockTarget } from '../../modules/payment-shared/target'
import { recordEvidence, updateCustomEvidence } from '../../modules/payment-shared/evidence'
import { cardContactFingerprint, cardSubmissionClient, freezePaymentContact, readCardPaymentContact } from '../../modules/payment-shared/payment-contact'
import { recordCheckoutSmsConsentAudit } from '../../modules/payment-shared/order-notification-consent'
import { assertCardOceanMode, assertCardPaymentContact, buildOrderNotificationConsentRecord } from '../../shared/contracts'
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { CaptureOptions, GatewayNotification, GatewaySession, PaymentIntent, VerifiedCapture } from '../../adapters/custom-payment-gateway'
import { customProviders, embeddedOcean } from '../../adapters/custom-payment-gateway'
import { currentPhysicalAnchor } from '../../adapters/pg-customization-acl'
import { oceanHostedBillingFields } from '../../modules/oceanpayment/session'
import { installmentItems, installmentLines } from '../../modules/oceanpayment/installments'
import { intentProviderSql, isOceanInstallment, storedProvider } from '../../modules/customization/payment-provider'
import { sha256, sameOriginReturnPath } from '../../modules/payment-shared/security'
import { assertNonEmptyString, formatCentsToMajorString, isSimpleEmail, paymentTargetId, ContractErrorCode, ContractValidationError } from '../../shared/contracts'
import { isGuestDepositCard, assertMutable, conflict, CustomizationError, forbidden, getCard, getOrder, insert, newId, notFound, requireDirectPaymentAccess, update,
  type Connection, type CustomizationRuntime, type CustomOrder, type PaymentCard, type Row, type Transaction } from '../../modules/customization/store'
import { requirePaidReceipt, progress } from '../../modules/customization/queries'
import { paymentEvent } from '../../modules/customization/outbox'
import { projectPaidOrder } from '../../modules/customer-account/paid-order-projection'
import { claimCapture, isOcean, paymentInput, postTranche, requestFingerprint } from './payment-allocation'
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
  const r = recovery(i)
  if (r.prepared && checkout?.fields) {
    const { signValue, ...fields } = checkout.fields
    checkout = { ...checkout, fields, deferred:true }
  }
  if (r.close_requested || r.manual_review || r.authorized || r.dispatched || i.capture_lease_until ||
      r.classification === 'in_flight_or_authorized') checkout = undefined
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
  return i.status === 'pending_gateway' && isOcean(i.payment_provider) && i.gateway_session_json?.checkout?.mode === undefined
}
// Failed session creation can be retried. A verified decline consumed the
// merchant order number and must never reissue that form, even on a late save.
function declined(i: PaymentIntent) {
  return i.status === 'failed' && i.failure_code==='PAYMENT_FAILED'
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
export async function validateSingle(rt: CustomizationRuntime, db: Connection, order: Awaited<ReturnType<typeof getOrder>>,
  fields: Row) {
  assertMutable(order)
  const p = paymentInput(order, fields)
  if (fields.expected_version !== undefined && fields.expected_version !== order.version) conflict('Order version changed')
  if (p.amount_cents > (await progress(db, order)).remaining_balance_cents) conflict('Payment exceeds current balance')
  await currentPhysicalAnchor(rt.acl, order)
}

// Called only after locking the bearer card and its sole draft, resolving pending
// checkouts and checking the current balance. Never edit or claim a native account.
export async function correctGuestContact(tx: Connection, card: PaymentCard, orders: CustomOrder[], email: string) {
  if (email === card.customer_email.trim().toLowerCase()) return
  const [draft] = orders
  if (card.status !== 'open' || card.source !== 'storefront_self_serve' || card.paid_at ||
      card.provider_payment_id || card.receipt_json || card.items_json.length !== 1 ||
      card.items_json[0].item_kind !== 'new_draft_deposit' || orders.length !== 1 ||
      draft.status !== 'draft' || draft.medusa_order_id || draft.promoted_at || Number(draft.paid_total_cents) !== 0 ||
      draft.spec_json?.origin !== 'guest_self_serve' || draft.spec_json.guest_card_id !== card.id)
    conflict('Deposit checkout unavailable')
  const { rows } = await tx.query<PaymentIntent>(`SELECT * FROM d4u_custom_payment_intent
    WHERE payment_card_id=$1 OR custom_order_id=$2 OR selected_order_ids_json ? $2 FOR UPDATE`, [card.id,draft.id])
  if (rows.some(i => paid(i) || i.status === 'settled' || i.status === 'captured_pending_allocation' ||
      i.status === 'unallocated_needs_refund' || recovery(i).authorized || i.capture_lease_until) ||
      (await tx.query(`SELECT 1 FROM d4u_payment_gateway_evidence
        WHERE target_type='custom_order' AND target_ref IN ($1,$2) LIMIT 1`, [card.id,draft.id])).rows.length)
    conflict('Deposit checkout unavailable')

  // An edited guest address proves neither account ownership nor a login. Use
  // the guest card's isolated identity so neither mailbox inherits account access.
  const owner = { customer_id: card.id, customer_email: email }
  Object.assign(draft, await update(tx, 'order', draft.id, owner))
  Object.assign(card, await update(tx, 'payment_card', card.id, owner))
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
  if (card && isGuestDepositCard(card) && !contact) invalid('Payment contact required')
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
  const items = card && hostedOcean ? installmentItems({ items: card.items_json
    .filter(item => selected.includes(paymentTargetId(item)))
    .map(item => ({ ...(item.item_type==='flow_order_milestone'
      ? {id:item.physical_sku,title:'Custom jewelry'}
      : {id:item.item_type==='shipping_fee_bill'?item.bill_no:item.custom_order_no,title:item.label}),
      quantity:1,unit_price:formatCentsToMajorString(item.suggested_amount_cents) })) }) : undefined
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
  const guard=async (tx:Connection)=>{
    if (await blockedByUnified(tx,customKeys(card?.id??null,selected),undefined,true))
      throw new CustomizationError(409,'PAYMENT_PENDING','Please check the previous payment first.')
  }
  await rt.transaction(guard)
  let intent = await prior(rt.reader)
  if (!intent) {
    if (order) assertMutable(order)
    // Before locking the card for a new payment intent, safely inspect and retire
    // any confirmed-unpaid prior intent on the same card so shoppers who returned
    // unpaid from PayPal, Ocean Card, Apple Pay, Klarna, or Afterpay can freely
    // switch payment methods or update contact details without hitting a deadlock.
    if (card && cardInput) {
      const rawExisting = await pendingIntent(rt.reader, card.id, selected)
      if (rawExisting && 'unified' in rawExisting) conflict('Payment pending')
      const existing = rawExisting ? normalized(rawExisting) : undefined
      if (existing && existing.payment_card_id === card.id &&
          ['pending_gateway', 'expired'].includes(existing.status) &&
          existing.provider_session_id && !paid(existing) &&
          !recovery(existing).prepared && !recovery(existing).manual_review &&
          (!recovery(existing).authorized || isOcean(existing.payment_provider)) && !existing.capture_lease_until) {
        try {
          const obs = await observePayment(rt, existing, false)
          if (obs.capture) {
            await finishAllocation(rt, await rememberCapture(rt, existing.id, obs.capture))
          } else if (!obs.authorized && (['unapproved', 'paypal_not_found', 'signed_no_order', 'confirmed_failed_or_closed'].includes(obs.classification) || !!obs.closableTrade)) {
            await cancelReturnedIntent(rt, existing, obs, true)
          }
        } catch {
          // Leave existing intent untouched if gateway verification fails unexpectedly.
        }
      }
    }
    const config = await gateway.lockConfig(provider)
    intent = await rt.transaction(async tx => {
      await guard(tx)
      const locked = card ? await getCard(tx, card.id, false, true) : await getOrder(tx, target.id, true)
      if (card && locked.access_token !== card.access_token) notFound()
      const previous = await prior(tx)
      if (previous) return previous
      let total: number, versions: Record<string, number>
      if (card && cardInput) {
        const prepared = await prepareCard(rt, tx, locked as typeof card, cardInput, true)
        // The card and all selected targets (including drafts and shipping bills) are locked.
        // An unsigned wallet preview can be superseded. The dispatch CAS must lose to this update.
        await tx.query(`UPDATE d4u_custom_payment_intent SET status='cancelled',version=version+1,updated_at=now(),
          failure_code='UNISSUED' WHERE payment_card_id=$1 AND status='pending_gateway'
          AND gateway_session_json#>>'{recovery,prepared}'='true' AND provider_payment_id IS NULL
          AND gateway_session_json#>>'{recovery,webhook_seen}' IS DISTINCT FROM 'true'
          AND gateway_session_json#>>'{recovery,authorized}' IS DISTINCT FROM 'true'
          AND captured_at IS NULL AND verified_capture_json IS NULL AND settlement_receipt_json IS NULL
          AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.session_id=d4u_custom_payment_intent.intent_no)
          AND capture_lease_until IS NULL AND deleted_at IS NULL`,[card.id])
        await assertNoPending(tx,card.id,selected)
        for (const o of prepared.orders) if (selected.includes(o.id)) await tx.checkOrder?.(o,'pay')
        if (contact && isGuestDepositCard(locked as PaymentCard))
          await correctGuestContact(tx, locked as PaymentCard, prepared.orders, contact.email)
        total = prepared.plan.total_charged_cents
        versions = Object.fromEntries(prepared.orders.filter(o => selected.includes(o.id)).map(o => [o.id, o.version]))
      } else {
        const current = locked as NonNullable<typeof order>
        requireDirectPaymentAccess(current, actor)
        await tx.checkOrder?.(current,'pay',amount)
        if ((await tx.query('SELECT id FROM d4u_custom_payment_tranche WHERE custom_order_id=$1 AND idempotency_key=$2',[current.id,key])).rows.length)
          conflict('Idempotency key already used by a recorded payment')
        await validateSingle(rt, tx, current, { ...body, payment_mode: mode })
        total = amount
        versions = { [current.id]: current.version }
      }
      if (plan && items) {
        try { installmentLines(items,formatCentsToMajorString(total),provider==='klarna'?'Klarna':'Afterpay') }
        catch { invalid('Invalid installment items') }
      }
      const id = newId('pi')
      const created = normalized(await insert<PaymentIntent>(tx, 'payment_intent', { id, return_token_hash: sha256(returnRef(rt, id)), intent_no: newId('d4u_ci'),
        target_type: card ? 'payment_card' : 'custom_order', [targetColumn]: target.id, customer_id: locked.customer_id,
        customer_email: locked.customer_email, amount_cents: total, raw_amount_cents: JSON.stringify({ value: String(total), precision: 20 }),
        currency_code: target.currency_code, payment_provider: storedProvider(provider), payment_mode: mode, payment_method: provider,
        selected_order_ids_json: selected, amount_overrides_json: overrides, order_versions_json: versions, return_path: path,
        idempotency_key: key, request_fingerprint: fingerprint, payment_config_version: config.version, environment_config_json: config.environmentSnapshot ?? null,
        expires_at: new Date(Math.min(Date.now() + 30*60_000, card?.expires_at ? new Date(card.expires_at).getTime() : Infinity)) }))
      const consentGranted = typeof body.order_notification_consent === 'boolean' ? body.order_notification_consent : undefined
      const consentRecord = consentGranted !== undefined
        ? buildOrderNotificationConsentRecord(consentGranted, { sourcePath: '/pay' })
        : undefined
      if (card && contact) await freezePaymentContact(tx, {
        session_id: created.intent_no, collection_id: 'card/' + locked.id, target_type: 'payment_card', target_id: locked.id,
        provider_id: provider, payment_version: 'v1/' + created.id, customer_id: locked.customer_id, owner_email: locked.customer_email,
        email: contact.email, shipping_address: contact.shipping_address, billing_address: contact.billing_address,
        same_address: contact.same_address, ocean_mode: oceanMode,
        ...(consentRecord && { order_notification_consent: consentRecord }),
        amount: formatCentsToMajorString(total), currency_code: created.currency_code,
      })
      return created
    })
    if (card && contact && body.order_notification_consent === true) {
      const submissionClient = cardSubmissionClient.getStore()
      await recordCheckoutSmsConsentAudit(rt.reader, {
        first_name: contact.shipping_address.first_name,
        last_name: contact.shipping_address.last_name,
        email: contact.email,
        phone: contact.shipping_address.phone,
        source_url: '/pay',
        ip_address: ip || submissionClient?.client_ip_address,
        user_agent: submissionClient?.client_user_agent,
      })
    }
  }
  if (intent.failure_code==='SESSION_LOCAL_FAILED') {
    intent = await rt.transaction(async tx=>{
      await guard(tx)
      if (card) await getCard(tx,card.id,false,true)
      if (card) await assertNoPending(tx,card.id,selected,intent!.id)
      await tx.query(`UPDATE d4u_custom_payment_intent SET status='created',failure_code=NULL,updated_at=now()
        WHERE id=$1 AND failure_code='SESSION_LOCAL_FAILED' AND status='failed' AND provider_session_id IS NULL`,[intent!.id])
      return getIntent(tx,intent!.id)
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
      WHERE id=$1 AND status='created' AND provider_session_id IS NULL
      AND capture_lease_until IS NULL AND expires_at>clock_timestamp() RETURNING id`, [intent!.id]))
    if (!lease.rows.length) throw new CustomizationError(409, 'SESSION_NOT_READY', 'The gateway session is being created')
  }
  let session
  let dispatched = false
  try {
    session = await gateway.createSession(sessionIntent(rt, intent), billing, ip, items,
      contact ? { ...contact.shipping_address } : undefined, { mode:oceanMode, defaultReturn:body.return_path === undefined,onDispatch:()=>{dispatched=true} })
  } catch (error) {
    if (hostedOcean && !dispatched) {
      await rt.transaction(tx=>tx.query(`UPDATE d4u_custom_payment_intent SET status='failed',failure_code='SESSION_LOCAL_FAILED',
        capture_lease_until=NULL,version=version+1,updated_at=now() WHERE id=$1 AND status IN ('created','failed')
        AND provider_session_id IS NULL`,[intent!.id]))
      if (error instanceof CustomizationError) throw error
      throw new CustomizationError(502,'SESSION_FAILED','Gateway session unavailable')
    }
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
  if (card && body.defer_wallet === true && provider === 'ocean_applepay' && session.checkout.mode === 'embedded')
    session.recovery = {prepared:true}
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
  try {
    return await rt.transaction(async tx => {
      await prepareAllocation(rt, tx, intent)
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
      provider_session_id: session.id, gateway_session_json: current.gateway_session_json?.recovery
        ? {...session,recovery:{...recovery(current),...session.recovery}} : session, failure_code: null, failure_reason: null }))
  })
}

function financialException(): never {
  throw new CustomizationError(409, 'UNALLOCATED_NEEDS_REFUND', 'Payment was captured and requires refund review')
}

export async function prepareAllocation(rt: CustomizationRuntime, tx: Transaction, i: PaymentIntent, capturedAt?: string) {
  const at = capturedAt ?? new Date().toISOString()
  const fields = { amount_cents: i.amount_cents, currency_code: i.currency_code, payment_provider: i.payment_provider, payment_mode: i.payment_mode,
    idempotency_key: i.idempotency_key, installment_metadata: i.verified_capture_json?.installment_metadata }
  const actor = { type: 'customer' as const, id: i.customer_id }
  // Expiry limits new debits. A verified card debit still belongs to its unpaid,
  // unchanged allocation even if the provider cleared it after the display deadline.
  const received = !!(capturedAt && i.verified_capture_json && i.provider_payment_id)
  if (!(received && i.payment_card_id) && new Date(i.expires_at).getTime() <= Date.parse(at)) conflict('The payment intent expired')
  if (i.payment_card_id) {
    const card = await getCard(tx, i.payment_card_id, false, true)
    if (card.customer_id !== i.customer_id || card.currency_code !== i.currency_code) conflict('Payment card ownership or currency changed')
    const req = cardRequest(card, { ...fields, selected_order_ids: i.selected_order_ids_json })
    const prepared = await prepareCard(rt, tx, card, req, true, capturedAt, i)
    for (const o of prepared.orders)
      if (i.selected_order_ids_json.includes(o.id)) await tx.checkOrder?.(o,capturedAt?'post_capture':'capture',undefined,i.id)
    if (prepared.plan.total_charged_cents !== i.amount_cents) conflict('Payment card allocations changed')
    return { kind: 'card' as const, card, req, prepared }
  }
  const order = await getOrder(tx, i.custom_order_id!, true)
  requireDirectPaymentAccess(order, actor)
  if (i.order_versions_json?.[order.id]!==order.version) conflict('Payment allocation changed')
  await tx.checkOrder?.(order,capturedAt?'post_capture':'capture',i.amount_cents,i.id)
  await validateSingle(rt, tx, order, fields)
  return { kind: 'order' as const, order, actor, payment: paymentInput(order, { ...fields, paid_at: at }) }
}

export async function allocate(rt: CustomizationRuntime, tx: Transaction, i: PaymentIntent) {
  const capture = i.verified_capture_json!
  if (!i.captured_at) throw new Error('Capture time unavailable')
  const target = await prepareAllocation(rt, tx, i, new Date(i.captured_at).toISOString())
  if (i.id.startsWith('upi_')) {
    const orders=target.kind==='card'?target.prepared.orders:[target.order]
    if (orders.some(o=>i.selected_order_ids_json.includes(o.id) && i.order_versions_json[o.id]!==o.version))
      conflict('Payment allocation changed')
  }
  await claimCapture(tx, i.payment_provider, capture.provider_payment_id, i.id)
  if (target.kind === 'card') {
    return postCard(tx, target.card, { type: 'card', id: target.card.id }, target.req, target.prepared,
      capture.payment_method, capture.provider_payment_id, i.request_fingerprint, undefined, i, new Date(i.captured_at).toISOString())
  }
  return postTranche(tx, target.order, target.actor, target.payment, capture.payment_method, capture.provider_payment_id,
    { fingerprint: i.request_fingerprint, intentId: i.id })
}

function alertCard(kind:'manual_review'|'unallocated_needs_refund', i:PaymentIntent) {
  paymentAlert(kind,i.intent_no,{ref:i.payment_card_id ?? i.custom_order_id ?? i.intent_no,
    session:i.intent_no,email:i.customer_email,transaction:i.provider_payment_id ?? i.provider_session_id ?? undefined,
    channel:i.payment_provider,amount:(Number(i.amount_cents)/100).toFixed(2),currency:i.currency_code})
}

async function markUnallocated(tx: Transaction, i: PaymentIntent, code: string) {
  await updateCustomEvidence(tx,{ ...i, payment_provider: storedProvider(i.payment_provider) },'manual_resolution_required',code)
  const failed = await update<PaymentIntent>(tx, 'payment_intent', i.id, { status: 'unallocated_needs_refund',
    failure_code: code, failure_reason: 'Captured payment could not be allocated to its original target' })
  await tx.eventSink.append(tx, [paymentEvent('custom_payment_intent', i.id, 'custom_payment_intent.unallocated_needs_refund',
    'unallocated:' + i.id, { intent_no: i.intent_no, ...(i.source_intent_no && { source_intent_no: i.source_intent_no }),
      failure_code: code, amount_cents: Number(i.amount_cents), currency_code: i.currency_code })])
  alertCard('unallocated_needs_refund',i)
  return normalized(failed)
}

// Commit evidence before promotion. An extra debit remains unallocated and generates a review event.
async function rememberCapture(rt: CustomizationRuntime, id: string, capture: VerifiedCapture) {
  const observed = Date.now()
  const providerTime = Date.parse(capture.captured_at ?? '')
  const capturedAt = new Date(Number.isFinite(providerTime) && providerTime<=observed+300_000 ? providerTime : observed).toISOString()
  return rt.transaction(async tx => {
    const source=await getIntent(tx,id)
    await lockTarget(tx,customKeys(source.payment_card_id,source.selected_order_ids_json))
    const i = await getIntent(tx, id, true)
    if (!capture.provider_payment_id || capture.captured_amount_cents !== i.amount_cents || capture.currency_code !== i.currency_code)
      throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Payment differs from the saved intent')
    const record = (extra: boolean) => recordEvidence(tx,{
      family:isOcean(i.payment_provider)?'ocean':'paypal', id:capture.provider_payment_id, targetType:'custom_order',
      targetRef:i.custom_order_id ?? i.payment_card_id!, session:i.intent_no, amount:BigInt(i.amount_cents),
      currency:i.currency_code, extra,
      custom:{id:i.id,card:i.payment_card_id,selected:i.selected_order_ids_json,versions:i.order_versions_json,started:i.created_at},
    })
    if (i.provider_payment_id === capture.provider_payment_id) {
      await record(false)
      return i
    }
    const evidence = { provider_payment_id: capture.provider_payment_id, payment_method: capture.payment_method, captured_at: capturedAt,
      verified_capture_json: { ...capture, captured_at: capturedAt, observed_at:new Date(observed).toISOString() } }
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
    const allocation=await record(false)
    const saved = normalized(await update<PaymentIntent>(tx, 'payment_intent', i.id, { ...evidence,
      ...(i.gateway_session_json?.recovery && {gateway_session_json:{...i.gateway_session_json,
        recovery:{...recovery(i),classification:'captured',manual_review:false,next_recovery_at:null,rounds:0}}}),
      status: 'captured_pending_allocation', capture_lease_until: null }))
    if (allocation==='unallocated_extra_capture') return markUnallocated(tx,saved,'ADDITIONAL_CAPTURE')
    return (i.status === 'expired' && !i.payment_card_id) || closed(i) ? markUnallocated(tx, saved, 'INTENT_CLOSED') : saved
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
  try {
    return await rt.transaction(async tx => {
      const current = await getIntent(tx, i.id, true)
      if (current.status === 'settled') return current.settlement_receipt_json
      if (current.status !== 'captured_pending_allocation') financialException()
      const receipt = await allocate(rt, tx, current)
      await update(tx, 'payment_intent', i.id, { status: 'settled', settled_at: new Date().toISOString(),
        settlement_receipt_json: receipt, failure_code: null, failure_reason: null })
      if (process.env.PAID_ORDER_PROJECTION_ENABLED==='true') tx.afterCommit?.(async () => {
        try { await projectPaidOrder('intent', i.id) }
        catch { console.warn('Paid order projection deferred', { intent_id: i.id }) }
      })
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

async function reserveCapture(rt: CustomizationRuntime, id: string, approvedSession?: string) {
  return rt.transaction(async tx => {
    const source=await getIntent(tx,id)
    if (await blockedByUnified(tx,customKeys(source.payment_card_id,source.selected_order_ids_json),undefined,true))
      conflict('Payment pending')
    const i = await getIntent(tx, id, true)
    if (approvedSession && (i.provider_session_id !== approvedSession || recovery(i).retired ||
        (i.payment_card_id && await pendingIntent(tx,i.payment_card_id,i.selected_order_ids_json,i.id))))
      conflict('Payment session has changed')
    if (recovery(i).close_requested || recovery(i).manual_review || i.status !== 'pending_gateway' || i.provider_payment_id || i.failure_code === 'TARGET_NOT_PAYABLE') conflict('Payment intent is not available for capture')
    try { await prepareAllocation(rt, tx, i) } catch (error) {
      if (error instanceof CustomizationError || error instanceof ContractValidationError) conflict('Payment target is no longer payable')
      throw error
    }
    const lease = await tx.query(`UPDATE d4u_custom_payment_intent SET capture_lease_until=clock_timestamp()+interval '1 minute',
      updated_at=now(),version=version+1 WHERE id=$1 AND expires_at > clock_timestamp()
      AND (capture_lease_until IS NULL OR (payment_card_id IS NULL AND capture_lease_until <= clock_timestamp())) RETURNING id`, [id])
    if (!lease.rows.length) throw new CustomizationError(409, 'PAYMENT_PENDING', 'A new gateway capture cannot be started')
    return Number(i.version)+1
  })
}

const declinedMessage = 'Payment was declined. Please check your details or try another payment method.'

// All four observers use the same authenticated gateway result. A late decline
// cannot replace a racing capture or revive a closed checkout.
async function releaseDecline(rt: CustomizationRuntime,i: PaymentIntent) {
  await rt.transaction(async tx=>{
    const current = await getIntent(tx,i.id,true)
    if (paid(current) || closed(current) || current.provider_session_id!==i.provider_session_id) return
    await saveRecovery(tx,current,{classification:'confirmed_failed_or_closed',authorized:false,manual_review:false,retired:true},
      {status:'failed',failure_code:'PAYMENT_FAILED',capture_lease_until:null,failure_reason:declinedMessage})
  })
}

async function observeCapture(rt: CustomizationRuntime, i: PaymentIntent, options?: CaptureOptions) {
  try {
    return await intentGateway(rt).capture(i, options)
  } catch (error) {
    if (!(error instanceof CustomizationError) || error.code !== 'PAYMENT_FAILED') throw error
    await releaseDecline(rt,i)
    if (i.payment_card_id && isOceanInstallment(i.payment_provider) && recovery(i).clearing_until)
      await notifyInstallmentChange(rt.reader,i.intent_no)
    return null
  }
}

async function confirm(rt: CustomizationRuntime, i: PaymentIntent) {
  if (i.payment_card_id && !i.provider_payment_id && !closed(i)) {
    if (!i.provider_session_id) throw new CustomizationError(409,'SESSION_NOT_READY','The gateway session is being created')
    const result = await inspectIntent(rt,i,false,!isOcean(i.payment_provider))
    i = result.current
    if (!i.provider_payment_id && result.observation.classification === 'gateway_or_sig_error')
      throw new CustomizationError(422,'UNVERIFIED_PAYMENT','Gateway verification failed')
    if (!i.provider_payment_id && !closed(i))
      throw new CustomizationError(409,'PAYMENT_PENDING','Awaiting gateway confirmation')
  }
  if (declined(i) || (closed(i) && !i.provider_payment_id)) throw new CustomizationError(409, 'PAYMENT_FAILED', declinedMessage)
  if (!i.provider_payment_id) {
    if (!i.provider_session_id) throw new CustomizationError(409, 'SESSION_NOT_READY', 'The gateway session is being created')
    let capture: VerifiedCapture | null
    try { capture = await observeCapture(rt, i, { authorizeCapture: () => reserveCapture(rt, i.id) }) } catch (error) {
      if (error instanceof CustomizationError) throw error
      throw new CustomizationError(502, 'GATEWAY_UNAVAILABLE', 'Gateway confirmation unavailable')
    }
    if (capture) i = await rememberCapture(rt, i.id, capture)
    else {
      i = await getIntent(rt.reader, i.id)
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

// A card check never authorizes a PayPal debit. Only a matching PayPal return token
// or the original legacy capture endpoint can enter reserveCapture.
async function observePayment(rt: CustomizationRuntime, i: PaymentIntent, authorize = false): Promise<Observation> {
  let result: Observation = {classification:'incomplete_or_empty'}
  const start = Date.now()
  try {
    const capture = await intentGateway(rt).capture(i, { observe: o => { result = o },
      authorizeCapture: authorize ? () => reserveCapture(rt,i.id) : undefined })
    if (capture) result = {classification:'captured',capture}
  } catch (error) {
    if (error instanceof CustomizationError && error.code==='PAYMENT_FAILED') {
      await releaseDecline(rt,i)
      return {classification:'confirmed_failed_or_closed',declined:true}
    }
    if (authorize && error instanceof CustomizationError && !['PAYMENT_PENDING','UNVERIFIED_PAYMENT'].includes(error.code)) throw error
    result = error instanceof CustomizationError && error.code === 'PAYMENT_PENDING'
      ? {classification:'in_flight_or_authorized'} : {classification:'gateway_or_sig_error'}
  }
  logRecovery(i,'card_payment_lookup',{classification:result.classification,elapsed_ms:Date.now()-start,
    verified:!['gateway_or_sig_error','incomplete_or_empty'].includes(result.classification)})
  return result
}

// Check the original session again after PSP I/O. All capture writers take this intent
// lock before writing evidence. A timed-out lease is still an uncertain capture.
async function noFunds(tx: Transaction, i: PaymentIntent, paypalMissing = false, terminal = false) {
  if (paid(i) || i.capture_lease_until || (!terminal && recovery(i).authorized)) return false
  const card = i.payment_card_id && await getCard(tx,i.payment_card_id,false,true)
  if (card && (card.status === 'paid' || card.receipt_json || card.provider_payment_id || card.paid_at)) return false
  const result = await tx.query(`SELECT 1 FROM d4u_custom_payment_intent p
    WHERE p.id=$1 AND p.version=$2 AND p.deleted_at IS NULL AND p.provider_payment_id IS NULL
      AND p.captured_at IS NULL AND p.verified_capture_json IS NULL AND p.settlement_receipt_json IS NULL
      AND p.capture_lease_until IS NULL AND (NOT $3::boolean OR p.created_at <= clock_timestamp()-interval '3 hours')
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.session_id=p.intent_no
        OR (p.payment_card_id IS NOT NULL AND e.target_type='custom_order' AND e.target_ref=p.payment_card_id AND e.allocation_status<>'resolved'))
      AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_tranche t WHERE t.payment_card_id=p.payment_card_id)
      AND NOT EXISTS (SELECT 1 FROM d4u_custom_refund r WHERE r.payment_intent_id=p.id)
      AND (NOT $3::boolean OR NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e
        WHERE e.target_type='custom_order' AND e.target_ref=p.payment_card_id))
      AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_intent s WHERE s.payment_card_id=p.payment_card_id
        AND (s.provider_payment_id IS NOT NULL OR s.captured_at IS NOT NULL OR s.settlement_receipt_json IS NOT NULL)
        AND s.failure_code IS DISTINCT FROM 'CAPTURE_REFUNDED')`,[i.id,i.version,paypalMissing])
  return result.rows.length === 1
}

async function saveRecovery(tx: Transaction, i: PaymentIntent, patch: Recovery, fields: Row = {}) {
  const session = { ...i.gateway_session_json, recovery:{...recovery(i),...patch} }
  return normalized(await update<PaymentIntent>(tx,'payment_intent',i.id,{gateway_session_json:session,...fields}))
}

async function cancelReturnedIntent(rt: CustomizationRuntime, i: PaymentIntent, observation: Observation, requested: boolean) {
  const { classification, closableTrade } = observation
  const expired = new Date(i.expires_at).getTime() <= Date.now()
  const missing = classification === 'paypal_not_found'
  const r = recovery(i)
  const unissued = !!r.prepared && !r.dispatched && !r.webhook_seen && !r.authorized
  // Signed "no such order" from Oceanpayment with zero authorization/webhook evidence
  // safely retires on explicit cancel/switch, after expiry (including legacy pre-471 cards),
  // or after the propagation window for unissued wallet previews.
  const noOrder = classification === 'signed_no_order' && !r.authorized &&
    (requested || expired || (unissued && Date.now()-new Date(i.created_at).getTime() >= 120_000))
  const terminal = classification === 'confirmed_failed_or_closed' &&
    !r.authorized_trades?.some(id=>!observation.closedTrades?.includes(id))
  const unapproved = classification === 'unapproved' && !r.authorized && (requested || expired)
  const verifiedMissing = missing && !r.webhook_seen && Date.now()-new Date(i.created_at).getTime() >= 3*3600_000
  const close = requested && !!closableTrade && !r.authorized && !observation.authorized && canCancel(i,true)
  const retire = terminal || unapproved || verifiedMissing || noOrder
  if ((!retire && !close) || (r.prepared && !unissued)) return false
  const reserved = await rt.transaction(async tx => {
    if (r.prepared && i.payment_card_id) await getCard(tx,i.payment_card_id,false,true)
    const current = await getIntent(tx,i.id,true)
    if (current.version !== i.version || closed(current) || !['pending_gateway','expired','failed','created'].includes(current.status) ||
        !await noFunds(tx,current,missing,terminal)) return
    if (close) {
      if (!canCancel(current,true)) return
      // Durable before sending. A lost reply or a process restart can only re-read.
      return saveRecovery(tx,current,{close_requested:true,classification})
    }
    const decline = embeddedOcean(current) && observation.declined
    return saveRecovery(tx,current,{classification,closable:false,authorized:false,retired:true,manual_review:false},{
      status:decline ? 'failed' : requested || terminal ? 'cancelled' : 'expired',
      failure_code:decline ? 'PAYMENT_FAILED' : requested ? 'CUSTOMER_CANCELLED' : 'VERIFIED_UNPAID',
      failure_reason:decline ? declinedMessage : null })
  })
  if (!reserved) return false
  if (!close || !closableTrade) return true
  let verified = false
  try { verified = await intentGateway(rt).closeTrade(reserved,closableTrade) }
  catch { /* Only subsequent observation can establish the result. */ }
  logRecovery(i,'card_payment_close',{classification,close_verified:verified})
  if (!verified) return false
  return rt.transaction(async tx => {
    const current = await getIntent(tx,i.id,true)
    if (current.version !== reserved.version || !await noFunds(tx,current)) return false
    await saveRecovery(tx,current,{retired:true,closable:false,classification:verified?'confirmed_failed_or_closed':classification,manual_review:false},
      {status:'cancelled',failure_code:'CUSTOMER_CANCELLED',failure_reason:null})
    return true
  })
}

async function inspectIntent(rt: CustomizationRuntime, i: PaymentIntent, cancel: boolean, authorize = false) {
  let observation = await observePayment(rt,i,authorize)
  if (!observation.capture) {
    const retired = await cancelReturnedIntent(rt,i,observation,cancel)
    if (!retired && cancel && observation.closableTrade && !recovery(i).close_requested) {
      i = await getIntent(rt.reader,i.id)
      if (recovery(i).close_requested && !paid(i) && !closed(i)) {
        observation = await observePayment(rt,i)
        if (!observation.capture) await cancelReturnedIntent(rt,i,observation,false)
      }
    }
  }
  if (observation.capture) await finishAllocation(rt,await rememberCapture(rt,i.id,observation.capture))
  else await rt.transaction(async tx => {
    const current = await getIntent(tx,i.id,true)
    const prior = recovery(current)
    const isClosable = Boolean(
      observation.closableTrade ||
      (!observation.authorized && !prior.authorized &&
        ['unapproved', 'signed_no_order', 'confirmed_failed_or_closed'].includes(observation.classification))
    )
    const authorized_trades=[...new Set([...(prior.authorized_trades ?? []),...(observation.authorizedTrades ?? [])])]
    const changed = authorized_trades.length !== (prior.authorized_trades?.length ?? 0) || prior.classification !== observation.classification || !!prior.closable !== isClosable ||
      (!!observation.authorized && !prior.authorized)
    if (changed && !paid(current) && !closed(current) && (i.version === current.version || observation.authorized))
      await saveRecovery(tx,current,{classification:observation.classification,closable:isClosable,
        authorized:!!(observation.authorized || recovery(current).authorized),...(authorized_trades.length && {authorized_trades})})
  })
  return {current:await getIntent(rt.reader,i.id),observation}
}

async function boundCard(rt: CustomizationRuntime, command: Command) {
  if (command.actor.type !== 'card' || !command.cardToken) notFound()
  const card = await getCard(rt.reader,command.cardToken!,true)
  const id = command.id!
  const real = id.startsWith('probe_')
    ? (await rt.reader.query('SELECT id FROM d4u_custom_payment_intent WHERE payment_card_id=$1 AND deleted_at IS NULL',
      [card.id])).rows.find(row => probeId(row.id) === id)?.id ?? notFound()
    : id
  const i = await getIntent(rt.reader,real)
  if (i.payment_card_id !== card.id) notFound()
  return i
}

export async function dispatchWallet(rt: CustomizationRuntime, command: Command) {
  // Probe handles are read-only. Reject them before looking up the card's attempts.
  const ref = command.body.return_ref
  if (!command.id || command.id.startsWith('probe_') || typeof ref !== 'string') notFound()
  const i = await boundCard(rt,command)
  if (i.payment_provider !== 'ocean_applepay' || !embeddedOcean(i)) notFound()
  const expected = Buffer.from(verifiedReturnRef(rt,i) ?? notFound())
  const supplied = Buffer.from(ref)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied,expected)) notFound()
  await checkoutIntent(rt,i)
  return rt.transaction(async tx => {
    if (await blockedByUnified(tx,customKeys(i.payment_card_id,i.selected_order_ids_json),undefined,true))
      conflict('Payment pending')
    await getCard(tx,i.payment_card_id!,false,true)
    const current = await getIntent(tx,i.id,true)
    if (current.status !== 'pending_gateway' || !recovery(current).prepared || paid(current) ||
        current.failure_code === 'TARGET_NOT_PAYABLE' || new Date(current.expires_at).getTime() <= Date.now())
      conflict('Wallet session is closed')
    await prepareAllocation(rt,tx,current)
    if (!await noFunds(tx,current) || recovery(current).webhook_seen || recovery(current).manual_review)
      conflict('Wallet session needs verification')
    await saveRecovery(tx,current,{prepared:false,dispatched:true})
    return { signValue:current.gateway_session_json!.checkout.fields.signValue }
  })
}

async function cardResult(rt: CustomizationRuntime,i: PaymentIntent) {
  const card = await getCard(rt.reader,i.payment_card_id!)
  const safe = closed(i) && card.status === 'open' && !card.receipt_json && !card.provider_payment_id && !card.paid_at &&
    (!card.expires_at || new Date(card.expires_at).getTime() > Date.now()) &&
    !await pendingIntent(rt.reader,card.id,i.selected_order_ids_json,i.id)
  const details = {...recoveryView(i,safe),
    ...(!isOcean(i.payment_provider) && {probe_id:probeId(i.id)})}
  if (i.status === 'settled') return { ...details,status:'settled' as const,receipt:await requirePaidReceipt(rt.reader,card) }
  if (i.status === 'unallocated_needs_refund') return {...details,status:'unallocated_needs_refund' as const}
  return {...details,status:safe ? 'cancelled' as const : 'pending' as const}
}

async function checkPayment(rt: CustomizationRuntime,i: PaymentIntent,cancel: boolean,approve = false) {
  try {
    if (i.status === 'captured_pending_allocation') await finishAllocation(rt,i)
    else if (!closed(i) && !paid(i) && i.provider_session_id && !recovery(i).manual_review) {
      if (recovery(i).prepared && cancel) {
        // No signature has ever left the server. Revoke the preview under the dispatch lock.
        await cancelReturnedIntent(rt,i,{classification:'confirmed_failed_or_closed'},true)
      } else await inspectIntent(rt,i,cancel,approve && !cancel && !isOcean(i.payment_provider))
    }
  } catch (error) {
    if (!(error instanceof CustomizationError) || !['PAYMENT_PENDING','SESSION_NOT_READY','PAYMENT_CONFLICT',
        'UNALLOCATED_NEEDS_REFUND','PAYMENT_CANCELLED'].includes(error.code)) throw error
  }
  return cardResult(rt,await getIntent(rt.reader,i.id))
}

export async function checkCardIntent(rt: CustomizationRuntime, command: Command) {
  let i = await boundCard(rt,command)
  const {cancelled,sdk_event,elapsed_ms} = command.body
  if (cancelled !== undefined && typeof cancelled !== 'boolean') invalid('Invalid cancellation request')
  if (typeof sdk_event === 'string' && ['validation','error','completion','decline','wallet_closed','session_change'].includes(sdk_event)) {
    // SDK telemetry can only tighten the replay fence. It never proves a failed debit.
    if (embeddedOcean(i) && i.payment_provider === 'ocean_card' && !recovery(i).dispatched)
      i = await rt.transaction(async tx => {
        const current = await getIntent(tx,i.id,true)
        return current.status === 'pending_gateway' && !recovery(current).dispatched
          ? saveRecovery(tx,current,{dispatched:true}) : current
      })
    logRecovery(i,'card_payment_sdk',{sdk_event,elapsed_ms:Number.isSafeInteger(elapsed_ms) && elapsed_ms >= 0 && elapsed_ms <= 86400000 ? elapsed_ms : undefined})
  }
  return {...await checkPayment(rt,i,cancelled === true),intent_id:command.id!}
}

export async function confirmPaymentReturn(rt: CustomizationRuntime, { body }: Command) {
  if (typeof body.return_ref !== 'string' || !/^rt_[A-Za-z0-9_-]{43}$/.test(body.return_ref)) notFound()
  if (body.cancelled !== undefined && typeof body.cancelled !== 'boolean') invalid('Invalid cancellation request')
  for (const value of [body.provider_token, body.payer_id]) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 200)) invalid('Invalid provider reference')
  }
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE return_token_hash=$1 AND deleted_at IS NULL',
    [sha256(body.return_ref)])).rows[0] ?? notFound()
  if (row.target_type !== 'payment_card' || !row.payment_card_id)
    throw new CustomizationError(401, 'AUTH_REQUIRED', 'Sign in to confirm this order')
  if (!isOcean(row.payment_provider) && body.provider_token !== undefined && body.provider_token !== row.provider_session_id)
    throw new CustomizationError(422,'INVALID_PAYMENT_REFERENCE','Provider reference does not match')
  return checkPayment(rt,normalized(row),body.cancelled === true,!!body.provider_token)
}

export async function confirmCustomWebhook(rt: CustomizationRuntime, kind: 'paypal' | 'ocean', no: string, notification: GatewayNotification) {
  const row = (await rt.reader.query<PaymentIntent>('SELECT * FROM d4u_custom_payment_intent WHERE intent_no=$1 AND deleted_at IS NULL', [no])).rows[0]
  if (!row || (kind === 'ocean') !== isOcean(row.payment_provider) || (kind === 'paypal' && !row.provider_session_id))
    throw new CustomizationError(422, 'UNVERIFIED_PAYMENT', 'Gateway verification failed')
  // A repeated notification for an additional capture can arrive after its exception refund.
  const approval = kind === 'paypal' && notification.body.event_type === 'CHECKOUT.ORDER.APPROVED'
  const reference = notification.body.resource?.id
  if (!approval && kind === 'paypal' && row.provider_payment_id && typeof reference === 'string' && row.provider_payment_id !== reference) {
    const known = await rt.reader.query('SELECT id FROM d4u_custom_payment_intent WHERE source_intent_no=$1 AND provider_payment_id=$2', [no, reference])
    if (known.rows.length) row.provider_payment_id = reference
  }
  let capture
  try {
    capture = await observeCapture(rt, normalized(row), { notification,
      // Called only after signature, order, merchant and amount verification. The lease
      // rechecks the current intent and locks the payable card before the capture POST.
      authorizeCapture: approval ? () => reserveCapture(rt,row.id,row.provider_session_id!) : undefined })
  } catch (error) {
    // Only verified, order-bound pending notices may fence cancellation.
    if (error instanceof CustomizationError && error.code === 'PAYMENT_PENDING' && row.payment_card_id && !approval) {
      const approved=await rt.transaction(async tx => {
        const current = await getIntent(tx,row.id,true)
        const plan = isOceanInstallment(current.payment_provider)
        const preauth = plan && current.provider_session_id===notification.body.payment_id &&
          notification.body.payment_status==='-1' && ['1','3'].includes(notification.body.payment_authType) &&
          /^80000(?::|$)/.test(notification.body.payment_details)
        if (!paid(current) && !closed(current)) await saveRecovery(tx,current,{webhook_seen:true,
          authorized:!!(preauth || recovery(current).authorized),classification:'in_flight_or_authorized',
          ...(preauth && {authorized_trades:[notification.body.payment_id],clearing_until:recovery(current).clearing_until ?? new Date(Date.now()+6*3600_000).toISOString()})})
        return preauth
      })
      if (approved) await notifyInstallmentChange(rt.reader,row.intent_no)
    }
    throw error
  }
  // The adapter verifies the notice against the original merchant revision.
  if (kind==='paypal' ? isPayPalAdjustment(notification.body) : isOceanAdjustment(notification.body)) {
    await rt.transaction(tx=>recordExternalNotice(tx,kind,notification.body,no))
    return
  }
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

async function expireUnpublishedPayPal(rt: CustomizationRuntime, i: PaymentIntent) {
  // Fence a newer session write, an active Capture POST, or a callback that landed during lookup.
  await rt.transaction(tx => tx.query(`UPDATE d4u_custom_payment_intent SET status='expired',version=version+1,updated_at=now()
    WHERE id=$1 AND version=$2 AND status IN ('created','failed') AND expires_at <= now()
    AND provider_session_id IS NULL AND provider_payment_id IS NULL AND capture_lease_until IS NULL
    AND verified_capture_json IS NULL AND settlement_receipt_json IS NULL AND captured_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence WHERE session_id=$3)`, [i.id, i.version,i.intent_no]))
}

async function reconcileIntent(rt: CustomizationRuntime, i: PaymentIntent) {
  const gateway = intentGateway(rt)
  if (!i.provider_session_id && !isOcean(i.payment_provider)) {
    // No client receives a PayPal session before its local commit. Rebuild the original
    // order with its stable key while retained; never create a replacement after that window.
    if (Date.now() - new Date(i.created_at).getTime() >= 6 * 3600000) return expireUnpublishedPayPal(rt, i)
    i = await saveSession(rt, i.id, await gateway.createSession(sessionIntent(rt, i), {}))
    if (i.status !== 'pending_gateway') return
  }
  if (recovery(i).prepared) {
    if (new Date(i.expires_at).getTime() <= Date.now())
      await cancelReturnedIntent(rt,i,{classification:'confirmed_failed_or_closed'},false)
    return
  }
  await inspectIntent(rt,i,false)
}

async function scheduleRecovery(rt: CustomizationRuntime, previous: PaymentIntent, failed: boolean) {
  const manual = await rt.transaction(async tx => {
    const i = await getIntent(tx,previous.id,true)
    const r = recovery(i)
    if (closed(i) || r.manual_review || (i.status === 'expired' && !i.provider_session_id) || !['created','pending_gateway','failed','captured_pending_allocation','expired'].includes(i.status)
      || (r.rounds ?? 0) !== (recovery(previous).rounds ?? 0)) return
    const rounds = (r.rounds ?? 0)+1
    const overdue = Date.now()-new Date(i.expires_at).getTime()
    const classification = paid(i) ? 'captured' : failed ? 'gateway_or_sig_error' : r.classification ?? 'incomplete_or_empty'
    const manual_review = !(Date.parse(r.clearing_until ?? '') > Date.now()) && (overdue >= 24*3600_000 || rounds >= 32)
    const next = Date.now()+Math.min(3600_000,120_000 * 2**(rounds-1))
    const next_recovery_at = new Date(overdue < 0 ? Math.min(next,new Date(i.expires_at).getTime()) : next).toISOString()
    await saveRecovery(tx,i,{rounds,classification,next_recovery_at,manual_review})
    return {round:rounds,classification,manual_review}
  })
  if (manual?.manual_review) alertCard('manual_review',previous)
  if (manual) logRecovery(previous,manual.manual_review ? 'card_payment_manual_review' : 'card_payment_retry',
    {round:manual.round,classification:manual.classification})
}

export interface CustomPaymentRecoveryOptions {
  /** Skip intents referencing a `draft` custom order (requires native Medusa anchor when CUSTOM_NATIVE_ANCHOR_ENABLED=true). */
  skipDraftPromotions?: boolean
  /** Process ONLY intents referencing a `draft` custom order (used by 165 fallback when worker 69 handles active orders). */
  onlyDraftPromotions?: boolean
}

export async function recoverCapturedIntents(
  rt: CustomizationRuntime,
  options?: CustomPaymentRecoveryOptions,
) {
  const draftPredicate = `EXISTS (
    SELECT 1 FROM d4u_custom_order o
    WHERE o.status='draft' AND o.deleted_at IS NULL
      AND (
        o.id=d4u_custom_payment_intent.custom_order_id
        OR (jsonb_typeof(d4u_custom_payment_intent.selected_order_ids_json)='array'
            AND d4u_custom_payment_intent.selected_order_ids_json ? o.id)
      )
  )`
  const extraFilter = options?.skipDraftPromotions
    ? `AND NOT ${draftPredicate}`
    : options?.onlyDraftPromotions
      ? `AND ${draftPredicate}`
      : ''
  const due = await rt.reader.query<PaymentIntent>(`SELECT * FROM d4u_custom_payment_intent WHERE deleted_at IS NULL
    AND gateway_session_json#>>'{recovery,manual_review}' IS DISTINCT FROM 'true'
    AND coalesce((gateway_session_json#>>'{recovery,next_recovery_at}')::timestamptz,'-infinity') <= now()
    AND (status='captured_pending_allocation' OR (status IN ('created','pending_gateway','failed')
      AND failure_code IS DISTINCT FROM 'PAYMENT_FAILED' AND failure_code IS DISTINCT FROM 'SESSION_LOCAL_FAILED'
      AND (updated_at < now()-interval '2 minutes' OR expires_at <= now()))
      OR (status='expired' AND payment_card_id IS NOT NULL AND provider_session_id IS NOT NULL
        AND gateway_session_json#>>'{recovery,retired}' IS DISTINCT FROM 'true'))
    ${extraFilter}
    ORDER BY updated_at,id LIMIT 20`)
  for (const row of due.rows) {
    const i = normalized(row)
    let failed = false
    let deferredToContainer = false
    try {
      if (i.status === 'captured_pending_allocation') await finishAllocation(rt,i)
      else await reconcileIntent(rt,i)
    } catch (error) {
      if ((error as { retryable?: boolean } | null)?.retryable === true) {
        deferredToContainer = true
      } else {
        failed = true
      }
    }
    if (!deferredToContainer) await scheduleRecovery(rt,i,failed)
  }
}
