import { projectProgressCard } from '../../modules/customer-account/paid-order-projection'
import { digest, lockFacts } from '../../modules/customer-account/order-payment-links'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { changeBill, getBill, rawCents } from '../../modules/customization/shipping-bills'
import { assertRefundShippingFeeBillInput } from '../../shared/contracts'
import { customReceipt } from '../../lib/tracking/authoritative'
import { updateCustomEvidence } from '../../modules/payment-shared/evidence'
import { randomUUID } from 'node:crypto'
import type { GatewayRefund, PaymentIntent } from '../../adapters/custom-payment-gateway'
import { domainEvent } from '../../modules/customization/events'
import { paymentEvent } from '../../modules/customization/outbox'
import { refundProviderFamily } from '../../modules/customization/refund-provider'
import { intentProviderSql, isOceanInstallment, storedProvider } from '../../modules/customization/payment-provider'
import { eligibleForRefundClosure, orderRefundableCents } from '../../modules/customization/refund-eligibility'
import { conflict, CustomizationError, forbidden, staff, staffCapabilities, getOrder, insert, newId, notFound, requireFinance, resolveCustomOrderId, update,
  type CustomizationRuntime, type Row, type Transaction } from '../../modules/customization/store'
import { assertNonEmptyString, type CustomRefundAuthorization } from '../../shared/contracts'
import { getIntent, intentGateway } from './intents'
import type { Command } from './orders'

type Target = 'order' | 'intent'
type Refund = Row & { id: string; refund_no: string; status: GatewayRefund['status']; amount_cents: number; reason: string;
  provider_refund_id: string | null; created_at: Date | string; metadata_json: Row }

function publicRefund(r: Refund) {
  return { id: r.id, refund_no: r.refund_no,
    ...(r.metadata_json.shipping_fee_bill_id && { shipping_fee_bill_id: r.metadata_json.shipping_fee_bill_id }),
    custom_order_id: r.custom_order_id, tranche_id: r.tranche_id,
    payment_intent_id: r.payment_intent_id, amount_cents: Number(r.amount_cents), currency_code: r.currency_code,
    provider: r.metadata_json.payment_method ?? r.provider, provider_refund_id: r.provider_refund_id, status: r.status, failure_reason: r.failure_reason, completed_at: r.completed_at }
}
// Only bound gateway refunds share Ocean's unique transaction namespace.
// Historical external receipts keep their original provider and family.
function refundChannel(provider: string, origin?: PaymentIntent) {
  const channel = origin ? storedProvider(provider) : provider
  return { provider: channel, provider_family: refundProviderFamily(channel) }
}
async function lockTarget(tx: Transaction, target: Target, id: string) {
  return target === 'order' ? { order: await getOrder(tx, id, true) } : { intent: await getIntent(tx, id, true) }
}
async function total(tx: Transaction, column: 'tranche_id' | 'custom_order_id' | 'payment_intent_id', id: string, pendingOnly = false) {
  const statuses = pendingOnly ? ['pending'] : ['pending','succeeded']
  // Soft-deletion never frees a financial reservation.
  return Number((await tx.query(`SELECT coalesce(sum(amount_cents),0) AS n FROM d4u_custom_refund WHERE ${column}=$1 AND status=ANY($2::text[])`,
    [id, statuses])).rows[0].n)
}
async function leaseRefund(tx: Transaction, r: Refund, token: string) {
  return update<Refund>(tx, 'refund', r.id, { metadata_json: { ...r.metadata_json,
    lease_token: token, lease_until: new Date(Date.now() + 60000).toISOString() } })
}
async function executeRefund(rt: CustomizationRuntime, { actor, id: identifier, body }: Command, target: Target) {
  requireFinance(actor)
  const key = assertNonEmptyString(body.idempotency_key, 'idempotency_key')
  const reason = assertNonEmptyString(body.reason, 'reason')
  const offline = body.offline_reference === undefined ? null : assertNonEmptyString(body.offline_reference, 'offline_reference')
  const lookupId = body.provider_refund_id === undefined ? null : assertNonEmptyString(body.provider_refund_id, 'provider_refund_id')
  const approval = body.after_sales_reference === undefined ? null : assertNonEmptyString(body.after_sales_reference,'after_sales_reference')
  if (approval && (target!=='order' || approval.length>256 || offline===approval)) conflict('Invalid after-sales approval')
  const amount = body.amount_cents
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new CustomizationError(400, 'INVALID_REFUND_AMOUNT', 'Expected positive integer cents')
  const trancheId = target === 'order' ? assertNonEmptyString(body.tranche_id, 'tranche_id') : null
  const token = randomUUID()
  const reserved = await rt.transaction(async tx => {
    const id = target === 'order' ? await resolveCustomOrderId(tx, identifier!) : identifier!
    const { order, intent } = await lockTarget(tx, target, id)
    const selector = order ? 'custom_order_id=$1' : "payment_intent_id=$1 AND custom_order_id IS NULL AND metadata_json->>'shipping_fee_bill_id' IS NULL"
    let refund = (await tx.query<Refund>('SELECT * FROM d4u_custom_refund WHERE ' + selector + ' AND idempotency_key=$2 FOR UPDATE', [id, key])).rows[0]
    const retry = !!refund
    let origin: PaymentIntent | undefined = intent
    if (refund) {
      if (refund.deleted_at || refund.reason !== reason || Number(refund.amount_cents) !== amount || refund.tranche_id !== trancheId ||
          refund.metadata_json.offline_reference !== offline) conflict('Refund idempotency key already used')
      if ((refund.metadata_json.authorization?.reference??null)!==approval) conflict('Refund approval differs')
      if (lookupId && (!refund.provider.startsWith('paypal_') || offline || (refund.provider_refund_id && refund.provider_refund_id !== lookupId)))
        conflict('Refund reference differs from the saved request')
      if (refund.status !== 'pending' || Date.parse(refund.metadata_json.lease_until) > Date.now()) return { refund, execute: false }
      if (!origin && refund.payment_intent_id) origin = await getIntent(tx, refund.payment_intent_id)
    } else {
      if (lookupId) conflict('Only an existing pending PayPal refund can be reconciled by reference')
      let provider: string, currency: string
      let authorization: CustomRefundAuthorization | void = undefined
      if (order) {
        authorization=await tx.checkOrder?.(order,approval?'after_sales':'refund',amount)
        if (approval) {
          if (order.status!=='active' || (await tx.query(`SELECT 1 FROM d4u_custom_refund
            WHERE custom_order_id=$1 AND metadata_json->'authorization'->>'reference'=$2`,[id,approval])).rows.length)
            conflict('After-sales approval unavailable')
          authorization={purpose:'after_sales',reference:approval}
        }
        const tranche = (await tx.query(`SELECT * FROM d4u_custom_payment_tranche
          WHERE id=$1 AND custom_order_id=$2 AND status='captured' AND deleted_at IS NULL`, [trancheId, id])).rows[0] ?? notFound()
        const pending = await total(tx, 'custom_order_id', order.id, true)
        if (amount > orderRefundableCents(order, pending) ||
            amount + await total(tx, 'tranche_id', tranche.id) > tranche.amount_cents) conflict('Refund exceeds the available approved amount')
        provider = tranche.provider
        currency = tranche.currency_code
        if (currency!==order.currency_code) conflict('Refund currency mismatch')
        if (provider!=='manual_recorded' && !tranche.provider_payment_id) conflict('Missing original payment reference')
        const linked = (await tx.query(`SELECT id FROM d4u_custom_payment_intent WHERE status='settled'
          AND ${intentProviderSql}=$1 AND provider_payment_id=$2
          AND (custom_order_id=$3 OR payment_card_id=$4) AND deleted_at IS NULL`, [provider, tranche.provider_payment_id, id, tranche.payment_card_id])).rows[0]
        if (linked) origin = await getIntent(tx, linked.id)
      } else {
        let manualRefunded = 0
        if (intent!.status !== 'unallocated_needs_refund') {
          // Settled Flow cards have a single capture and no custom-order tranches.
          const flow = await tx.query(`SELECT id,jsonb_array_length(items_json) item_count FROM d4u_custom_payment_card WHERE id=$1 AND status='paid'
            AND provider_payment_id=$2 AND receipt_json->>'payment_intent_id'=$3 AND currency_code=$4
            AND total_amount_cents=$5 AND jsonb_array_length(items_json)>0 AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(items_json) i WHERE i->>'item_type' IS DISTINCT FROM 'flow_order_milestone')`,
            [intent!.payment_card_id,intent!.provider_payment_id,intent!.id,intent!.currency_code,intent!.amount_cents])
          if (intent!.status!=='settled' || !flow.rows.length) conflict('Only unallocated captures or settled progress cards can be refunded here')
          if (await total(tx,'payment_intent_id',intent!.id,true)) conflict('A progress refund is already pending')
          // Serialize with manual entries until the pending reservation is visible.
          const family = refundChannel(intent!.payment_provider,intent).provider_family
          const capture = intent!.provider_payment_id
          await lockFacts(tx,['K:'+digest([family,capture])])
          manualRefunded = Number((await tx.query(`SELECT coalesce(-sum(delta_cents),0) AS n FROM d4u_order_payment_link
            WHERE business_env=$1 AND gateway_family=$2 AND external_tx_id=$3 AND delta_cents<0 AND manual_refund IS NOT NULL`,
            [businessEnvironment(),family,capture])).rows[0].n)
          if (flow.rows[0].item_count>1 && (manualRefunded || amount!==intent!.amount_cents))
            conflict('A combined progress payment requires a full refund')
        }
        if (amount + manualRefunded + await total(tx, 'payment_intent_id', intent!.id) > intent!.amount_cents) conflict('Refund exceeds captured amount')
        provider = intent!.payment_provider
        currency = intent!.currency_code
      }
      if (origin && offline) conflict('Refund this capture through its payment gateway')
      if (offline) {
        const family=refundProviderFamily(provider)
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['refund',family,offline])])
        if ((await tx.query('SELECT 1 FROM d4u_custom_refund WHERE provider_family=$1 AND provider_refund_id=$2',
          [family,offline])).rows.length) conflict('Refund reference already posted')
      }
      if (!origin && !offline) throw new CustomizationError(422, 'REFUND_EVIDENCE_REQUIRED', 'Provide the audited merchant refund or offline transfer reference')
      refund = await insert<Refund>(tx, 'refund', { id: newId('rf'), refund_no: newId('d4u_rf'), custom_order_id: order?.id ?? null,
        tranche_id: trancheId, payment_intent_id: origin?.id ?? null, idempotency_key: key, amount_cents: amount,
        raw_amount_cents: JSON.stringify({ value: String(amount), precision: 20 }), currency_code: currency,
        ...refundChannel(provider, origin), provider_refund_id: offline, reason, actor_staff_id: actor.id,
        metadata_json: { offline_reference: offline, authorization, ...(origin && isOceanInstallment(provider) && { payment_method: provider }) } })
    }
    refund = await leaseRefund(tx, refund, token)
    return { refund, origin, retry, execute: true }
  })
  if (!reserved.execute) return publicRefund(reserved.refund)
  return completeReservedRefund(rt, reserved.refund, reserved.origin, reserved.retry!, lookupId)
}

// A bill uses the settled card intent, never a custom order tranche. Namespace
// its key per bill because several bills may share one provider capture.
export async function refundShippingFeeBill(rt: CustomizationRuntime, { actor, id, body }: Command) {
  requireFinance(actor)
  const { amount_cents: amount, reason, idempotency_key, provider_refund_id: lookupId } = assertRefundShippingFeeBillInput(body)
  const reserved = await rt.transaction(async tx => {
    const bill = await getBill(tx,id!,true)
    const key = JSON.stringify(['shipping',bill.id,idempotency_key])
    const linked = (await tx.query(`SELECT id FROM d4u_custom_payment_intent WHERE status='settled'
      AND payment_card_id=$1 AND ${intentProviderSql}=$2 AND provider_payment_id=$3 AND currency_code=$4
      AND selected_order_ids_json ? $5 AND deleted_at IS NULL`,
      [bill.paid_payment_card_id,bill.provider,bill.provider_payment_id,bill.currency_code,bill.id])).rows[0]
    if (!linked) conflict('A settled original payment is required')
    const origin = await getIntent(tx,linked.id)
    let refund = (await tx.query<Refund>(`SELECT * FROM d4u_custom_refund WHERE payment_intent_id=$1
      AND custom_order_id IS NULL AND idempotency_key=$2 FOR UPDATE`,[origin.id,key])).rows[0]
    const retry = !!refund
    if (refund) {
      if (refund.deleted_at || refund.metadata_json.shipping_fee_bill_id !== bill.id ||
          refund.reason !== reason || Number(refund.amount_cents) !== amount) conflict('Refund idempotency key already used')
      if (lookupId && (!refund.provider.startsWith('paypal_') || (refund.provider_refund_id && refund.provider_refund_id !== lookupId)))
        conflict('Refund reference differs from the saved request')
      if (refund.status !== 'pending' || Date.parse(refund.metadata_json.lease_until) > Date.now()) return { refund, execute: false }
    } else {
      if (lookupId) conflict('Only an existing pending PayPal refund can be reconciled by reference')
      const pending = Number((await tx.query(`SELECT coalesce(sum(amount_cents),0) AS n FROM d4u_custom_refund
        WHERE payment_intent_id=$1 AND metadata_json->>'shipping_fee_bill_id'=$2 AND status='pending'`,[origin.id,bill.id])).rows[0].n)
      if (bill.status !== 'paid' || amount > bill.paid_total_cents - bill.refunded_total_cents - pending)
        conflict('Refund exceeds available shipping payment')
      refund = await insert<Refund>(tx,'refund',{ id: newId('rf'), refund_no: newId('d4u_rf'), payment_intent_id: origin.id,
        idempotency_key: key, amount_cents: amount, raw_amount_cents: rawCents(amount), currency_code: bill.currency_code,
        ...refundChannel(origin.payment_provider, origin), reason,
        actor_staff_id: actor.id, metadata_json: { shipping_fee_bill_id: bill.id,
          ...(isOceanInstallment(origin.payment_provider) && { payment_method: origin.payment_provider }) } })
    }
    return { refund: await leaseRefund(tx,refund,randomUUID()), origin, retry, execute: true }
  })
  const refund = reserved.execute
    ? await completeReservedRefund(rt,reserved.refund,reserved.origin,reserved.retry!,lookupId)
    : publicRefund(reserved.refund)
  return { bill: await getBill(rt.reader,id!), refund }
}

async function completeReservedRefund(rt: CustomizationRuntime, reservation: Refund, origin: PaymentIntent | undefined, retry: boolean, lookupId?: string | null) {
  const amount = Number(reservation.amount_cents)
  const offline = reservation.metadata_json.offline_reference
  let result: GatewayRefund
  let unconfirmed: string | null = null
  let rejected: CustomizationError | undefined
  try {
    result = origin ? await intentGateway(rt).refund(origin, { ...reservation, amount_cents: amount,
        provider_refund_id: reservation.provider_refund_id ?? lookupId ?? null, retry })
      : { status: 'succeeded', id: offline }
    if (result.status === 'succeeded' && !result.id) throw new Error('Missing refund evidence')
  } catch (error) {
    // A timeout may follow a successful debit. Keep the reservation and replay
    // the same PSP key/query on retry. Never free these funds as a failed refund.
    unconfirmed = error instanceof CustomizationError && error.code === 'REFUND_RECONCILIATION_REQUIRED'
      ? 'Provide the PayPal refund ID for merchant reconciliation' : 'Gateway result unconfirmed'
    if (error instanceof CustomizationError && (error.code === 'PAYMENT_CONFIG_UNAVAILABLE' ||
        (lookupId && error.code === 'UNVERIFIED_PAYMENT'))) rejected = error
    result = rejected?.code === 'PAYMENT_CONFIG_UNAVAILABLE' && !retry
      ? { status: 'failed', id: null, failure_reason: rejected.code }
      : { status: 'pending', id: reservation.provider_refund_id }
  }
  const receipt = await rt.transaction(async tx => {
    const billId = reservation.metadata_json.shipping_fee_bill_id
    const bill = billId ? await getBill(tx,billId,true) : undefined
    const { order, intent } = await lockTarget(tx, reservation.custom_order_id ? 'order' : 'intent', reservation.custom_order_id ?? reservation.payment_intent_id)
    const r = (await tx.query<Refund>(`SELECT r.*, t.payment_card_id FROM d4u_custom_refund r
      LEFT JOIN d4u_custom_payment_tranche t ON t.id=r.tranche_id AND t.custom_order_id=r.custom_order_id
      WHERE r.id=$1 FOR UPDATE OF r`, [reservation.id])).rows[0]
    if (r.status !== 'pending' || r.metadata_json.lease_token !== reservation.metadata_json.lease_token) return publicRefund(r)
    const complete = result.status === 'succeeded'
    const refund = await update<Refund>(tx, 'refund', r.id, { status: result.status, provider_refund_id: result.id,
      metadata_json: { offline_reference: offline, authorization:r.metadata_json.authorization, shipping_fee_bill_id: billId,
        payment_method: r.metadata_json.payment_method }, completed_at: complete ? new Date().toISOString() : null,
      failure_reason: result.failure_reason ?? unconfirmed ?? (result.status === 'failed' ? 'Gateway declined refund' : null) })
    if (complete && order) {
      if (amount > orderRefundableCents(order, 0)) conflict('Refund exceeds approved amount')
      await update(tx, 'order', order.id, { refunded_total_cents: order.refunded_total_cents + amount })
      tx.afterCommit?.(db=>customReceipt(db,order,{payment_id:r.tranche_id,refund_id:r.id,card_id:r.payment_card_id,
        value_cents:amount,payment_stage:'refund',time:refund.completed_at}))
      await tx.eventSink.append(tx, [domainEvent(order, 'custom_order.refund_recorded', 'refund:' + r.id, {
        refund_id: r.id, tranche_id: r.tranche_id, amount_cents: amount, currency_code: order.currency_code })], r.payment_card_id ?? undefined)
    } else if (complete && bill && intent) {
      const total = bill.refunded_total_cents + amount
      if (bill.status !== 'paid' || total > bill.paid_total_cents || intent.status !== 'settled' ||
          intent.payment_card_id !== bill.paid_payment_card_id || intent.provider_payment_id !== bill.provider_payment_id ||
          r.metadata_json.shipping_fee_bill_id !== bill.id) conflict('Shipping allocation changed')
      await changeBill(tx,bill.id,{ refunded_total_cents: total, raw_refunded_total_cents: rawCents(total),
        status: total === bill.paid_total_cents ? 'refunded' : 'paid' })
      await tx.eventSink.append(tx,[paymentEvent('custom_payment_intent',intent.id,'custom_payment_intent.refund_recorded',
        'refund:' + r.id,{ shipping_fee_bill_id: bill.id, refund_id: r.id, amount_cents: amount,
          refunded_cents: total, currency_code: bill.currency_code })])
    } else if (complete && intent) {
      const paidBack = Number((await tx.query("SELECT sum(amount_cents) AS n FROM d4u_custom_refund WHERE payment_intent_id=$1 AND status='succeeded'", [intent.id])).rows[0].n)
      if (intent.status==='settled' && intent.payment_card_id) await projectProgressCard(tx,intent.id,intent.payment_card_id)
      if (paidBack === intent.amount_cents) await updateCustomEvidence(tx,{ ...intent, payment_provider: storedProvider(intent.payment_provider) },'resolved','CAPTURE_REFUNDED')
      if (paidBack === intent.amount_cents && intent.status==='unallocated_needs_refund') await update(tx, 'payment_intent', intent.id, { status: 'cancelled', failure_code: 'CAPTURE_REFUNDED',
        failure_reason: 'Unallocated capture fully refunded', settlement_receipt_json: { refunded_cents: paidBack } })
      await tx.eventSink.append(tx, [paymentEvent('custom_payment_intent', intent.id, 'custom_payment_intent.refund_recorded', 'refund:' + r.id,
        { refund_id: r.id, amount_cents: amount, refunded_cents: paidBack, currency_code: intent.currency_code })])
    }
    return publicRefund(refund)
  })
  if (rejected) throw rejected
  return receipt
}
export const refundOrder = (rt: CustomizationRuntime, c: Command) => executeRefund(rt, c, 'order')
export const refundUnallocatedIntent = (rt: CustomizationRuntime, c: Command) => executeRefund(rt, c, 'intent')

// Merchant evidence is required to close a lost acknowledgement once the PSP replay window ends.
export async function closePendingRefund(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const employee = staff(actor)
  if (!staffCapabilities(employee).can_admin) forbidden()
  const reason = assertNonEmptyString(body.reason, 'reason')
  return rt.transaction(async tx => {
    const r = (await tx.query<Refund>('SELECT * FROM d4u_custom_refund WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0] ?? notFound()
    if (r.status === 'failed' && r.metadata_json.closed_by === employee.id && r.metadata_json.closure_reason === reason) return publicRefund(r)
    if (!eligibleForRefundClosure(r, r.metadata_json.lease_until)) conflict('Refund is not eligible for merchant reconciliation')
    const closedAt = new Date().toISOString()
    return publicRefund(await update<Refund>(tx, 'refund', r.id, { status: 'failed', completed_at: closedAt,
      failure_reason: 'MERCHANT_CONFIRMED_NOT_REFUNDED', metadata_json: { ...r.metadata_json, closed_by: employee.id,
        closed_at: closedAt, closure_reason: reason } }))
  })
}

// Finance already authorized these reservations. Claim existing rows only. A
// second worker or an HTTP retry receives the same receipt and PSP request key.
export async function recoverPendingRefunds(rt: CustomizationRuntime) {
  for (let n = 0; n < 10; n++) {
    const refund = await rt.transaction(async tx => {
      const r = (await tx.query<Refund>(`SELECT * FROM d4u_custom_refund WHERE status='pending' AND deleted_at IS NULL
        AND updated_at < now()-interval '1 minute' AND coalesce((metadata_json->>'lease_until')::timestamptz,'-infinity') <= now()
        AND failure_reason IS DISTINCT FROM 'Provide the PayPal refund ID for merchant reconciliation'
        ORDER BY updated_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0]
      return r ? leaseRefund(tx, r, randomUUID()) : null
    })
    if (!refund) return
    const origin = refund.payment_intent_id ? await getIntent(rt.reader, refund.payment_intent_id) : undefined
    try { await completeReservedRefund(rt, refund, origin, true) } catch (error) {
      // The pinned merchant configuration can be unavailable for just one reservation.
      if (!(error instanceof CustomizationError && error.code === 'PAYMENT_CONFIG_UNAVAILABLE')) throw error
    }
  }
}
