import { allocations, nativeFacts } from '../modules/customer-account/order-payment-links'
import { financeGrant } from './staff-access'
import { MedusaError } from '@medusajs/framework/utils'
import { currentShippingAddress, submittedCardContact } from '../modules/customization/card-contact'
import type { Row } from '../modules/customization/store'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { database } from '../modules/payment-shared/security'
import { unifiedPaymentSchema } from '../modules/payment-shared/target'
import { oceanPaidTimeSql, oceanHeldTimeSql } from '../modules/payment-shared/ocean-payment-time'
import type { PaymentBillAttempt, PaymentBillAuditValue, PaymentBillDetail } from '../shared/contracts'
import { invoiceHistory, invoiceNotifications, paymentDetails } from './invoice-reporting'
import { findD4uInvoiceById, isD4uInvoiceId } from './invoice-pg'
import { selectedBills, type BillAccess } from './payment-bills-query'
import { billItem, billSnapshot, cents, iso, paymentUrl, text } from './payment-bills-view'

const auditFields = new Set(`id invoice_id order_id display_id amount amount_cents captured_cents refunded_cents
  currency_code origin note email recipient_email customer_note invoice_email_enabled created_by payment_provider
  payment_version contact_version invoice_number channel recipient state attempts sent_at last_error order_no queue
  order_number order_amount order_currency payment_id payment_status payment_authType payment_details payment_risk
  status shipping_address_id billing_address_id canceled_at deleted_at no_ocean_limit company first_name last_name address_1
  address_2 city country_code province postal_code phone title subtitle unit_price item_id quantity version change_type
  description internal_note requested_by confirmed_by declined_by canceled_by requested_at confirmed_at declined_at
  decline_reason provider_id authorized_at payment_session_id captured_at refund_reason_id authorized_amount captured_amount
  refunded_amount completed_at paypal_order_id capture_id ocean_payment_id last_refund_id invoice_payment_version
  paid_intent_id paid_at paid_time_basis paid_provider_id paid_channel paid_transaction_id paid_paypal_order_id
  paid_gateway_order_no refund_id refund_channel reason external_refund_ref recorded_by refunded_at
  order_status payment_status_internal action resource`.split(/\s+/))

export function auditValue(input: Row | null): PaymentBillAuditValue | null {
  if (!input) return null
  const result: PaymentBillAuditValue = {}
  for (const [key,v] of Object.entries(input)) {
    if (key==='items' && Array.isArray(v)) {
      result.items = v.map(i=>({title:text(i?.title) ?? '',quantity:Number(i?.quantity),unit_price:Number(i?.unit_price)}))
    } else if (auditFields.has(key) && (v===null || ['string','boolean','number'].includes(typeof v))) {
      result[key] = typeof v==='string' && (key==='payment_details' || key==='payment_risk')
        ? v.replace(/(?:\d[ -]?){13,19}/g,'[redacted]') : v
    }
  }
  return result
}

function attempt(row: Row): PaymentBillAttempt {
  const safe = paymentDetails(row,row.receipt)
  const r: Row | null = safe.receipt
  return {
    id:row.id,provider_id:row.provider_id,payment_session_id:text(row.payment_session_id),
    amount_cents:cents(row.amount),currency_code:row.currency_code,status:text(row.status),
    created_at:iso(row.created_at),authorized_at:iso(row.authorized_at),captured_at:iso(row.captured_at),
    canceled_at:iso(row.canceled_at),deleted_at:iso(row.deleted_at),
    transaction_id:text(safe.transaction_id ?? row.data?.binding?.trade_id),
    gateway_order_no:text(row.gateway_order_no ?? r?.order_number),
    intent_no:text(row.intent_no),
    paypal_order_id:text(safe.provider_order_id),
    refund_id:text(safe.refund_id),receipt:r ? {
      payment_id:text(r.payment_id),order_number:text(r.order_number),order_currency:text(r.order_currency),
      order_amount:text(r.order_amount),payment_status:text(r.payment_status),payment_authType:text(r.payment_authType),
      details:text(r.details),risk:text(r.risk),card_last_four:text(r.card_last_four),
    } : null,
  }
}

// invoiceStaffDetail loads invoiceReceiptView, which may persist a quarantine
// record. Use only its pure projections and read helpers in these GET requests.
export async function paymentBillDetail(access: BillAccess, params: Row, before?: unknown): Promise<PaymentBillDetail> {
  if (before!==undefined && (typeof before!=='string' || !/^\d{1,19}$/.test(before) || BigInt(before)>9223372036854775807n))
    throw new MedusaError(MedusaError.Types.INVALID_DATA,'Invalid history cursor.')
  const [row] = await selectedBills(access,[params])
  const item = billItem(row,access.grant)
  const detail: PaymentBillDetail = {
    ...item,...billSnapshot(row),creator_name:item.created_by,payment_url:paymentUrl(row),contact_version:null,no_ocean_limit:null,
    attempts:[],payments:[],captures:[],refunds:[],ocean_verified_receipt:null,notifications:[],receipt_events:[],
    legacy_receipt_review:item.risk_reasons.includes('LEGACY_RECEIPT_REVIEW'),audit_history:[],audit_next_cursor:null,
  }
  const db = database(process.env.DATABASE_URL!)
  const orders=access.grant.super_admin || access.grant.pages.some(p=>p==='orders'||p==='custom-orders')
  if (orders && item.source!=='woo_legacy') {
    detail.payment_links=item.payment_links??[]
    const available=detail.payment_links.filter(l=>l.target_kind==='unallocated').reduce((n,l)=>n+BigInt(l.delta_cents),0n)
    detail.claimable_cents='0'
    if (process.env.PAID_ORDER_PROJECTION_ENABLED==='true' && item.source==='medusa_invoice' && available>0n &&
        financeGrant(access.grant) && row.risk==='clear') {
      try {
        const facts=await nativeFacts(db,row.medusa_id)
        if (facts.length===1 && facts[0].kind==='invoice') {
          const ledger=await allocations(db,facts[0])
          await ledger.verify()
          if (facts[0].refunds.every(r=>ledger.existing('refund:'+r.id).length))
            detail.claimable_cents=String(ledger.balance('unallocated'))
        }
      } catch {
        // Keep the posted audit trail visible even while a source needs review.
      }
    }
  }
  for (const event of row.manual_events??[]) {
    const fact=detail.payment_links?.find(l=>l.id===event.id)?.manual_refund
    detail.refunds.push({id:event.id,payment_id:fact?.source_payment_link_id??'',amount_cents:event.amount_cents,
      created_at:iso(event.created_at),status:'manual',note:fact?.reason??null,provider_refund_id:fact?.external_refund_ref??null})
  }
  if (item.source==='self_serve_deposit') {
    // selectedBills has already authorized this exact deposit via billAccess.
    detail.shipping_address = await currentShippingAddress(db,row.ref)
    detail.submitted_contact = row.info.card_tranche_id
      ? await submittedCardContact(db,row.ref,row.info.card_tranche_id,detail.shipping_address)
      : {source:'unavailable'}
    return detail
  }
  if (item.source==='woo_legacy') {
    const events = await db.query(`SELECT method,transaction_id,state,amount,created_at FROM public.d4u_woo_receipt
      WHERE order_number=$1 ORDER BY created_at,method,transaction_id,state`,[row.number])
    detail.receipt_events = events.rows.map(e=>({
      method:e.method,transaction_id:e.transaction_id,state:e.state,amount_cents:cents(e.amount),created_at:iso(e.created_at),
      time_basis:e.state==='captured' ? (e.created_at ? 'receipt_received_at' : 'missing_review') : 'unpaid',
    }))
    return detail
  }
  if (item.source==='medusa_invoice' && isD4uInvoiceId(row.medusa_id)) {
    const inv = await findD4uInvoiceById(db, row.medusa_id)
    if (!inv) throw new MedusaError(MedusaError.Types.NOT_FOUND, 'Payment bill not found.')
    const uSchema = await unifiedPaymentSchema(db)
    const [intents, notifications, history, names] = await Promise.all([
      uSchema.installed
        ? db.query(
            `SELECT id, intent_no, gateway_order_no, provider_id, channel, status, amount_cents,
                    currency_code, provider_session_id, provider_payment_id, created_at, authorized_at, captured_at
               FROM d4u_payment_intent
              WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
              ORDER BY created_at DESC, id DESC`,
            [businessEnvironment(), inv.payment_target_id],
          )
        : Promise.resolve({ rows: [] as Row[] }),
      invoiceNotifications(inv.id),
      invoiceHistory(row.number, before),
      db.query("SELECT to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL AS ready"),
    ])
    if (names.rows[0]?.ready && item.created_by) {
      const result = await db.query('SELECT d4u_invoice_actor_name($1) AS name', [item.created_by])
      detail.creator_name = result.rows[0]?.name || item.created_by
    }
    detail.contact_version = inv.contact_version
    detail.no_ocean_limit = inv.no_ocean_limit
    detail.attempts = intents.rows.map(u => ({
      id: u.id,
      provider_id: u.provider_id,
      payment_session_id: text(u.intent_no),
      amount_cents: Number(u.amount_cents),
      currency_code: u.currency_code,
      status: text(u.status),
      created_at: iso(u.created_at),
      authorized_at: iso(u.authorized_at),
      captured_at: iso(u.captured_at),
      canceled_at: null,
      deleted_at: null,
      transaction_id: text(u.provider_payment_id),
      gateway_order_no: text(u.gateway_order_no),
      intent_no: text(u.intent_no),
      paypal_order_id: u.channel === 'paypal' ? text(u.provider_session_id) : null,
      refund_id: null,
      receipt: null,
    }))
    if (inv.paid_at && inv.paid_provider_id) {
      const paidPaymentId = inv.paid_intent_id ?? inv.id
      detail.payments = [{
        id: paidPaymentId,
        provider_id: inv.paid_provider_id,
        payment_session_id: text(intents.rows.find(u => u.id === inv.paid_intent_id)?.intent_no),
        amount_cents: inv.captured_cents,
        currency_code: inv.currency_code,
        status: 'captured',
        created_at: inv.paid_at,
        authorized_at: inv.held_at,
        captured_at: inv.paid_at,
        canceled_at: null,
        deleted_at: null,
        transaction_id: text(inv.paid_transaction_id),
        gateway_order_no: text(inv.paid_gateway_order_no),
        intent_no: text(intents.rows.find(u => u.id === inv.paid_intent_id)?.intent_no),
        paypal_order_id: text(inv.paid_paypal_order_id),
        refund_id: null,
        receipt: null,
      }]
      detail.captures = [{
        id: inv.paid_transaction_id ?? paidPaymentId,
        payment_id: paidPaymentId,
        amount_cents: inv.captured_cents,
        created_at: inv.paid_at,
      }]
      if (inv.held_at) {
        detail.receipt_events.push({
          state: 'pending',
          method: inv.paid_provider_id,
          transaction_id: inv.paid_transaction_id ?? '',
          amount_cents: inv.captured_cents,
          created_at: inv.held_at,
          time_basis: inv.paid_time_basis ?? 'receipt_received_at',
        })
      }
      detail.receipt_events.push({
        state: 'captured',
        method: inv.paid_provider_id,
        transaction_id: inv.paid_transaction_id ?? '',
        amount_cents: inv.captured_cents,
        created_at: inv.paid_at,
        time_basis: inv.paid_time_basis ?? 'payment_captured_at',
      })
    }
    for (const r of inv.refunds) {
      detail.refunds.push({
        id: r.id,
        payment_id: inv.paid_intent_id ?? inv.id,
        status: 'manual',
        note: text(r.reason),
        amount_cents: Number(r.amount_cents),
        created_at: iso(r.refunded_at),
        provider_refund_id: text(r.external_refund_ref),
      })
    }
    detail.notifications = notifications.rows.map(n => ({
      type: n.type, channel: n.channel, recipient: n.recipient, state: n.state,
      attempts: Number(n.attempts ?? 0), sent_at: iso(n.sent_at), last_error: text(n.last_error),
    }))
    detail.audit_history = history.events.map(h => ({
      id: String(h.id), occurred_at: iso(h.occurred_at)!, source: h.source,
      operation: h.operation, actor: text(h.actor), actor_name: text(h.actor_name), provenance: text(h.provenance),
      before_value: auditValue(h.before_value), after_value: auditValue(h.after_value),
    }))
    detail.audit_next_cursor = text(history.next_cursor)
    return detail
  }
  const checkout=item.source==='standard_checkout'
  const collection = [checkout?row.info.collections:[row.payload.payment_collection_id]]
  const uSchema = await unifiedPaymentSchema(db)
  const hasUpiRefs = uSchema.installed && (uSchema.hasIntentNo || uSchema.hasGatewayOrderNo)
  const upiGwExpr = uSchema.hasGatewayOrderNo ? 'u.gateway_order_no' : 'NULL::text'
  const upiIntentExpr = uSchema.hasIntentNo ? 'u.intent_no' : 'NULL::text'
  const [sessions,payments,captures,refunds,notifications,history,names,directIntents] = await Promise.all([
    db.query(`SELECT s.*,r.payload AS receipt,${checkout?'NULL':oceanHeldTimeSql('s')} AS held_at,
        ${hasUpiRefs ? `${upiGwExpr} AS gateway_order_no,${upiIntentExpr} AS intent_no` : 'NULL::text AS gateway_order_no,NULL::text AS intent_no'}
      FROM payment_session s LEFT JOIN d4u_content_record r
      ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
      ${hasUpiRefs ? `LEFT JOIN d4u_payment_intent u ON u.business_env=$2 AND (u.id=s.data->>'unified_posting' OR u.posting_session_id=s.id)` : ''}
      WHERE s.payment_collection_id=ANY($1::text[]) ORDER BY s.created_at DESC,s.id`,
      hasUpiRefs ? [...collection, businessEnvironment()] : collection),
    db.query(`SELECT p.*,r.payload AS receipt,${checkout?'NULL':oceanPaidTimeSql} AS callback_at,
        ${hasUpiRefs ? `${upiGwExpr} AS gateway_order_no,${upiIntentExpr} AS intent_no` : 'NULL::text AS gateway_order_no,NULL::text AS intent_no'}
      FROM payment p LEFT JOIN d4u_content_record r
      ON r.key='ocean-receipt:'||coalesce(p.payment_session_id,p.data#>>'{binding,session_id}') AND r.deleted_at IS NULL
      ${hasUpiRefs ? `LEFT JOIN d4u_payment_intent u ON u.business_env=$2 AND (u.id=p.data->>'unified_posting' OR u.posting_session_id=p.payment_session_id)` : ''}
      WHERE p.payment_collection_id=ANY($1::text[]) ORDER BY p.created_at DESC,p.id`,
      hasUpiRefs ? [...collection, businessEnvironment()] : collection),
    db.query(`SELECT c.id,c.payment_id,c.amount,c.created_at FROM capture c JOIN payment p ON p.id=c.payment_id
      WHERE p.payment_collection_id=ANY($1::text[]) AND c.deleted_at IS NULL AND p.deleted_at IS NULL ORDER BY c.created_at,c.id`,collection),
    db.query(`SELECT r.id,r.payment_id,r.amount,r.status,r.created_at,r.note,g.psp_refund_id
      FROM refund r JOIN payment p ON p.id=r.payment_id AND p.deleted_at IS NULL
      LEFT JOIN d4u_payment_refund_guard g ON g.business_env=$2 AND g.session_id=p.payment_session_id
        AND g.request_key=encode(sha256(convert_to(coalesce(r.idempotency_key,r.id),'UTF8')),'hex')
      WHERE p.payment_collection_id=ANY($1::text[]) AND r.deleted_at IS NULL ORDER BY r.created_at DESC,r.id`,[...collection,businessEnvironment()]),
    checkout?{rows:[]}:invoiceNotifications(row.medusa_id),
    checkout?{events:[],next_cursor:null}:invoiceHistory(row.number,before),
    db.query("SELECT to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL AS ready"),
    !checkout && uSchema.installed
      ? db.query(
          `SELECT id, intent_no, ${uSchema.hasGatewayOrderNo ? 'gateway_order_no' : 'NULL::text AS gateway_order_no'},
                  provider_id, channel, status, amount_cents, currency_code,
                  provider_session_id, provider_payment_id, created_at, authorized_at,
                  coalesce(captured_at, settled_at) AS captured_at, posting_session_id
             FROM d4u_payment_intent
            WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
              AND posting_session_id IS NULL
            ORDER BY created_at DESC, id DESC`,
          [businessEnvironment(), row.medusa_id],
        )
      : Promise.resolve({ rows: [] as Row[] }),
  ])
  if (names.rows[0].ready && item.created_by) {
    const result = await db.query('SELECT d4u_invoice_actor_name($1) AS name',[item.created_by])
    detail.creator_name = result.rows[0].name || item.created_by
  }
  if (!checkout) {
    detail.contact_version = Number(row.payload.contact_version ?? 0)
    detail.no_ocean_limit = row.info.no_ocean_limit===true
  }
  detail.attempts = sessions.rows.map(attempt)
  detail.payments = payments.rows.map(attempt)
  detail.receipt_events = callbackEvents(sessions.rows,payments.rows)
  detail.ocean_verified_receipt = [...detail.payments,...detail.attempts].find(p=>p.receipt)?.receipt ?? null
  detail.captures = captures.rows.map(c=>({id:c.id,payment_id:c.payment_id,amount_cents:cents(c.amount),created_at:iso(c.created_at)}))
  if (directIntents.rows.length) {
    for (const u of directIntents.rows) {
      detail.attempts.push({
        id: u.id,
        provider_id: u.provider_id,
        payment_session_id: text(u.intent_no),
        amount_cents: Number(u.amount_cents),
        currency_code: u.currency_code,
        status: text(u.status),
        created_at: iso(u.created_at),
        authorized_at: iso(u.authorized_at),
        captured_at: iso(u.captured_at),
        canceled_at: null,
        deleted_at: null,
        transaction_id: text(u.provider_payment_id),
        gateway_order_no: text(u.gateway_order_no),
        intent_no: text(u.intent_no),
        paypal_order_id: u.channel === 'paypal' ? text(u.provider_session_id) : null,
        refund_id: null,
        receipt: null,
      })
    }
    const settledDirect = directIntents.rows.find(u => u.status === 'settled' && u.provider_payment_id)
    if (settledDirect && detail.payments.length === 0) {
      const timeBasis = settledDirect.channel === 'paypal' ? 'payment_captured_at' : 'receipt_received_at'
      detail.payments.push({
        id: settledDirect.id,
        provider_id: settledDirect.provider_id,
        payment_session_id: text(settledDirect.intent_no),
        amount_cents: Number(settledDirect.amount_cents),
        currency_code: settledDirect.currency_code,
        status: 'captured',
        created_at: iso(settledDirect.captured_at),
        authorized_at: iso(settledDirect.authorized_at),
        captured_at: iso(settledDirect.captured_at),
        canceled_at: null,
        deleted_at: null,
        transaction_id: text(settledDirect.provider_payment_id),
        gateway_order_no: text(settledDirect.gateway_order_no),
        intent_no: text(settledDirect.intent_no),
        paypal_order_id: settledDirect.channel === 'paypal' ? text(settledDirect.provider_session_id) : null,
        refund_id: null,
        receipt: null,
      })
      detail.captures.push({
        id: text(settledDirect.provider_payment_id) ?? settledDirect.id,
        payment_id: settledDirect.id,
        amount_cents: Number(settledDirect.amount_cents),
        created_at: iso(settledDirect.captured_at),
      })
      if (settledDirect.authorized_at) {
        detail.receipt_events.push({
          state: 'pending',
          method: settledDirect.provider_id,
          transaction_id: settledDirect.provider_payment_id,
          amount_cents: Number(settledDirect.amount_cents),
          created_at: iso(settledDirect.authorized_at),
          time_basis: 'receipt_received_at',
        })
      }
      detail.receipt_events.push({
        state: 'captured',
        method: settledDirect.provider_id,
        transaction_id: settledDirect.provider_payment_id,
        amount_cents: Number(settledDirect.amount_cents),
        created_at: iso(settledDirect.captured_at),
        time_basis: timeBasis,
      })
    }
  }
  detail.refunds.push(...refunds.rows.map(r=>({id:r.id,payment_id:r.payment_id,status:r.status,note:text(r.note),
    amount_cents:cents(r.amount),created_at:iso(r.created_at),provider_refund_id:text(r.psp_refund_id)})))
  detail.notifications = notifications.rows.map(n=>({type:n.type,channel:n.channel,recipient:n.recipient,state:n.state,
    attempts:Number(n.attempts ?? 0),sent_at:iso(n.sent_at),last_error:text(n.last_error)}))
  detail.audit_history = history.events.map(h=>({id:String(h.id),occurred_at:iso(h.occurred_at)!,source:h.source,
    operation:h.operation,actor:text(h.actor),actor_name:text(h.actor_name),provenance:text(h.provenance),
    before_value:auditValue(h.before_value),after_value:auditValue(h.after_value)}))
  detail.audit_next_cursor = text(history.next_cursor)
  return detail
}

// Native receipt events are separate from Medusa's immutable capture audit.
export function callbackEvents(sessions: Row[], payments: Row[]): PaymentBillDetail['receipt_events'] {
  const events: PaymentBillDetail['receipt_events'] = []
  for (const s of sessions) {
    if (!s.held_at || !s.receipt?.payment_id) continue
    if (String(s.receipt.payment_status)==='1' && !payments.some(p=>p.callback_at && new Date(p.callback_at)>new Date(s.held_at) &&
      p.payment_session_id===s.id && p.receipt?.payment_id===s.receipt.payment_id)) continue
    events.push({state:'pending',method:s.provider_id,transaction_id:s.receipt.payment_id,
      amount_cents:cents(s.amount),created_at:iso(s.held_at),time_basis:'receipt_received_at'})
  }
  for (const p of payments) {
    if (!p.callback_at || !p.receipt?.payment_id) continue
    events.push({state:'captured',method:p.provider_id,transaction_id:p.receipt.payment_id,
      amount_cents:cents(p.amount),created_at:iso(p.callback_at),time_basis:'receipt_received_at'})
  }
  return events.sort((a,b)=>(a.created_at??'').localeCompare(b.created_at??''))
}
