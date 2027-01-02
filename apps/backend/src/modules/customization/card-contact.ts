import type { PaymentIntent } from '../../adapters/custom-payment-gateway'
import { Quarantine } from '../../lib/notification-scan'
import { ContractValidationError, type CardPaymentAddress, type CardPaymentSubmittedContact } from '../../shared/contracts'
import { businessEnvironment } from '../payment-shared/environment'
import { readCardPaymentContact } from '../payment-shared/payment-contact'
import { isOceanInstallment } from './payment-provider'
import type { Connection, Row } from './store'

type CaptureBinding = Pick<PaymentIntent, 'id'|'intent_no'|'payment_card_id'|'target_type'|'status'|'customer_id'|
  'selected_order_ids_json'|'payment_mode'|'return_path'|'request_fingerprint'|
  'customer_email'|'currency_code'|'amount_cents'|'payment_provider'|'payment_method'|'captured_at'|'provider_payment_id'>

const fields = ['first_name','last_name','address_1','address_2','city','province','postal_code','country_code','phone'] as const
const normalized = (s: unknown) => String(s ?? '').trim().toLowerCase()

// Used inside the locked allocation and, after commit, only for the winning tranche.
export async function resolveSettledCardContact(db: Connection, intent: CaptureBinding): Promise<CardPaymentSubmittedContact> {
  if (!intent.payment_card_id || intent.target_type !== 'payment_card' ||
      !['captured_pending_allocation','settled'].includes(intent.status) ||
      !intent.provider_payment_id || !intent.captured_at) return { source:'conflict' }
  const provider = intent.payment_provider === 'ocean_card' && isOceanInstallment(intent.payment_method)
    ? intent.payment_method : intent.payment_provider
  try {
    const contact = await readCardPaymentContact(db, { ...intent, payment_provider:provider })
    if (!contact) return { source:'unavailable' }
    const {rows} = await db.query(`SELECT 1 FROM d4u_custom_payment_card c
      JOIN d4u_payment_gateway_evidence e ON e.target_type='custom_order' AND e.target_ref=c.id
      WHERE c.id=$1 AND c.deleted_at IS NULL AND c.customer_id=$2 AND lower(c.customer_email)=lower($3)
        AND c.currency_code=$4 AND e.currency_code=$4 AND e.amount_minor=$5 AND e.business_env=$6
        AND e.session_id=$7 AND e.psp_transaction_id=$8 AND e.gateway_family=$9 AND e.allocation_status='allocated'
        AND ($10='captured_pending_allocation' OR (c.status='paid' AND c.provider_payment_id=$8
          AND c.receipt_json->>'payment_intent_id'=$11 AND c.provider=$12))`,
      [intent.payment_card_id,intent.customer_id,intent.customer_email,intent.currency_code,intent.amount_cents,
        businessEnvironment(),intent.intent_no,intent.provider_payment_id,provider.startsWith('paypal_')?'paypal':'ocean',
        intent.status,intent.id,provider])
    if (rows.length!==1) return { source:'conflict' }
    return { source:'payment_card_frozen', provider_id:provider, payment_intent_id:intent.id,
      captured_at:new Date(intent.captured_at).toISOString(), email:contact.email, same_address:contact.same_address,
      billing_address:contact.billing_address, shipping_address:contact.shipping_address }
  } catch (e) {
    if (e instanceof Quarantine || e instanceof ContractValidationError) return { source:'conflict' }
    throw e
  }
}

// PostgreSQL errors abort a transaction until ROLLBACK TO SAVEPOINT. Isolate both
// lookup and attachment, without catching any error in the money-writing code.
export async function contactSavepoint<T>(db:Connection, run:()=>Promise<T>):Promise<T|undefined> {
  await db.query('SAVEPOINT card_contact')
  try {
    return await run()
  } catch {
    await db.query('ROLLBACK TO SAVEPOINT card_contact')
    console.warn('Card address sync unavailable. Review the settled payment in Admin.')
  } finally {
    await db.query('RELEASE SAVEPOINT card_contact')
  }
}

function normalizeJsonShippingAddress(a: Row | null | undefined) {
  if (!a || typeof a !== 'object') return null
  return {
    first_name: a.first_name ?? null,
    last_name: a.last_name ?? null,
    address_1: a.address_1 ?? null,
    address_2: a.address_2 ?? null,
    city: a.city ?? null,
    province: a.province ?? null,
    postal_code: a.postal_code ?? null,
    country_code: a.country_code ?? null,
    phone: a.phone ?? null,
    company: a.company ?? null,
  }
}

export async function currentShippingAddress(db:Connection, orderId:string) {
  const {rows:[custom]} = await db.query(`SELECT c.medusa_order_id,to_jsonb(c)->'shipping_address_json' AS shipping_address_json
    FROM d4u_custom_order c
    WHERE c.id=$1 AND c.deleted_at IS NULL`,[orderId])
  if (!custom) return null
  // When a native Medusa anchor exists, the ownership-protected native order_address is authoritative
  // (matching order-center-query.ts); fall back to shipping_address_json only if native address is absent.
  if (custom.medusa_order_id) {
    if ((await db.query("SELECT to_regclass('order_address') IS NOT NULL AS ready")).rows[0].ready) {
      const {rows:[a]} = await db.query(`SELECT a.first_name,a.last_name,a.address_1,a.address_2,a.city,
          a.province,a.postal_code,a.country_code,a.phone,a.company
        FROM d4u_custom_order c JOIN "order" o ON o.id=c.medusa_order_id AND o.deleted_at IS NULL
          AND o.customer_id=c.customer_id AND o.metadata->>'custom_order_id'=c.id
          AND o.metadata->>'is_invoice' IS DISTINCT FROM 'true'
        JOIN order_address a ON a.id=o.shipping_address_id AND a.deleted_at IS NULL
        WHERE c.id=$1 AND c.deleted_at IS NULL`,[orderId])
      if (a) return a
    }
  }
  return normalizeJsonShippingAddress(custom.shipping_address_json)
}

export async function submittedCardContact(db:Connection, orderId:string, trancheId:string,
  current: Row|null):Promise<CardPaymentSubmittedContact> {
  const {rows:[i]} = await db.query<CaptureBinding>(`SELECT i.id,i.intent_no,i.payment_card_id,i.target_type,i.status,
      i.selected_order_ids_json,i.payment_mode,i.return_path,i.request_fingerprint,
      i.customer_id,i.customer_email,i.currency_code,i.amount_cents,i.payment_provider,i.payment_method,
      i.captured_at,i.provider_payment_id
    FROM d4u_custom_payment_tranche t
    JOIN d4u_custom_payment_intent i ON i.id=t.metadata_json->>'payment_intent_id'
      AND i.payment_card_id=t.payment_card_id AND i.provider_payment_id=t.provider_payment_id
      AND i.status='settled' AND i.deleted_at IS NULL AND i.currency_code=t.currency_code
    JOIN d4u_custom_order c ON c.id=t.custom_order_id AND c.customer_id=i.customer_id
      AND c.currency_code=i.currency_code AND c.deleted_at IS NULL
    WHERE t.custom_order_id=$1 AND t.id=$2 AND t.status='captured' AND t.deleted_at IS NULL
      AND t.provider=CASE WHEN i.payment_provider='ocean_card' AND i.payment_method IN ('klarna','afterpay')
        THEN i.payment_method ELSE i.payment_provider END
      AND i.selected_order_ids_json @> jsonb_build_array(t.custom_order_id)
      AND i.settlement_receipt_json->'card'->'settled_items' @> jsonb_build_array(jsonb_build_object(
        'custom_order_id',t.custom_order_id,'allocated_amount_cents',t.amount_cents))
      AND i.settlement_receipt_json->'receipts' @> jsonb_build_array(jsonb_build_object('tranche_id',t.id,
        'order',jsonb_build_object('id',t.custom_order_id)))`,[orderId,trancheId])
  if (!i) return { source:'conflict' }
  const contact = await resolveSettledCardContact(db,i)
  if (contact.source!=='payment_card_frozen') return contact
  return { ...contact, shipping_address_differs: fields.some(k =>
    normalized(current?.[k])!==normalized(contact.shipping_address[k])) }
}

// Fill only blanks in an incomplete, compatible address. Never combine two
// recipients or replace a usable address (including a verified one).
export function canAttachShipping(existing:Row, incoming:CardPaymentAddress) {
  if (normalized(existing.company) || fields.some(k => normalized(existing[k]) &&
      normalized(existing[k])!==normalized(incoming[k]))) return false
  return ['first_name','last_name','address_1','city','postal_code','country_code','phone']
    .some(k=>!normalized(existing[k]) && normalized(incoming[k as keyof CardPaymentAddress]))
}
