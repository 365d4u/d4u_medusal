import { AsyncLocalStorage } from 'node:async_hooks'
import type { TrackingClient } from '../tracking/service'
import { validInvoiceEmail } from '../../lib/invoice-note'
import { Quarantine, reviewNotification } from '../../lib/notification-scan'
import type { Connection, Row } from '../customization/store'
import { businessEnvironment } from './environment'
import { decimal } from './money-amount'
import { sha256 } from './security'
import { assertStoredCardPaymentContact, formatCentsToMajorString, normalizePaymentPhoneToE164, type CardOceanMode, type CardPaymentChannel, type CardPaymentContactV1, type OrderNotificationConsentRecord } from '../../shared/contracts'

const email = (value:unknown) => String(value ?? '').trim().toLowerCase()
function address(input: Row) {
  const keys=['first_name','last_name','company','address_1','address_2','city','province','postal_code','country_code','phone']
  const out = Object.fromEntries(keys.map(k=>[k,String(input?.[k]??'').trim()]))
  if (out.phone) {
    out.phone = normalizePaymentPhoneToE164(out.phone, out.country_code || undefined) ?? out.phone
  }
  return out
}

type Contact = {
  session_id:string; collection_id:string; provider_id:string
  target_id:string; payment_version:string
  customer_id?:string|null; owner_email?:string|null; email:string; shipping_address:Row; billing_address:Row
  amount:unknown; currency_code:string
  order_notification_consent?: OrderNotificationConsentRecord
} & ({target_type:'invoice';payerClient?:TrackingClient} | {target_type:'cart'} | {target_type:'payment_card';same_address:boolean;ocean_mode?:CardOceanMode})

// Scope the card request to its own async chain. No tracking fields on the
// payment command, signed contact, gateway request, order or webhook payload.
export const cardSubmissionClient = new AsyncLocalStorage<TrackingClient>()

// Immutable even on a provider retry or after the native session is removed.
export async function freezePaymentContact(db: Connection, c: Contact) {
  const client = c.target_type==='payment_card' ? cardSubmissionClient.getStore()
    : c.target_type==='invoice' ? c.payerClient : undefined
  const data={...(client && Object.keys(client).length && {payer_client:client}),
    ...(c.order_notification_consent && {order_notification_consent:c.order_notification_consent}),
    customer_id:c.customer_id??null,owner_email:email(c.owner_email),email:email(c.email),
    ...(c.target_type==='payment_card'
      ? {shipping_address:c.shipping_address,billing_address:c.billing_address,same_address:c.same_address,
        ...(c.ocean_mode==='embedded' && {ocean_mode:c.ocean_mode})}
      : {shipping_address:address(c.shipping_address),billing_address:address(c.billing_address)}),
    amount:decimal(c.amount),currency_code:c.currency_code.toLowerCase()}
  const {rows}=await db.query(`INSERT INTO d4u_payment_contact AS f
    (business_env,session_id,collection_id,target_type,target_id,provider_id,payment_version,contact_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (business_env,session_id) DO UPDATE SET session_id=f.session_id
    -- First submission wins. A retry from a different device cannot replace
    -- hints, backfill a legacy row or bypass equality of any contact field.
    WHERE (f.collection_id,f.target_type,f.target_id,f.provider_id,f.payment_version,f.contact_json-'payer_client'-'order_notification_consent')=
      (excluded.collection_id,excluded.target_type,excluded.target_id,excluded.provider_id,excluded.payment_version,excluded.contact_json-'payer_client'-'order_notification_consent')
    RETURNING session_id`,[businessEnvironment(),c.session_id,c.collection_id,c.target_type,c.target_id,
      c.provider_id,c.payment_version,JSON.stringify(data)])
  if (!rows.length) throw new Quarantine('SESSION_CONTACT_CONFLICT')
}

type CardBinding = {
  id:string; intent_no:string; payment_card_id:string|null; customer_id:string; customer_email:string
  payment_provider:CardPaymentChannel; currency_code:string; amount_cents:number
  selected_order_ids_json:string[]; payment_mode:string; return_path:string; request_fingerprint:string
}

// Canonical v1 only. The normalized contact includes the effective billing address.
export function cardContactFingerprint(target:string, provider:CardPaymentChannel, mode:string, selected:string[],
  currency:string, path:string, contact:CardPaymentContactV1, oceanMode?:CardOceanMode) {
  // Bind the opt-in, even on a hosted fallback. Keep pre-upgrade fingerprints unchanged.
  return sha256(JSON.stringify({target,provider,mode,selected:[...selected].sort(),currency,path,contact,
    ...(oceanMode==='embedded' && {ocean_mode:oceanMode})}))
}

// Reconstruct a whitelisted contact only after binding it to the exact payment attempt.
export async function readCardPaymentContact(db:Connection, i:CardBinding) {
  const {rows:[f]}=await db.query(`SELECT * FROM d4u_payment_contact WHERE business_env=$1 AND session_id=$2`,
    [businessEnvironment(),i.intent_no])
  if (!f) return undefined
  const c=f.contact_json
  if (!i.payment_card_id || f.business_env!==businessEnvironment() || f.session_id!==i.intent_no ||
      f.target_type!=='payment_card' || f.target_id!==i.payment_card_id ||
      f.collection_id!=='card/'+i.payment_card_id || f.payment_version!=='v1/'+i.id || f.provider_id!==i.payment_provider ||
      c?.customer_id!==i.customer_id || c.owner_email!==email(i.customer_email) ||
      c.amount!==formatCentsToMajorString(Number(i.amount_cents)) || c.currency_code!==i.currency_code ||
      typeof c.same_address!=='boolean' || !c.billing_address)
    throw new Quarantine('SESSION_BINDING_CONFLICT')
  const contact = assertStoredCardPaymentContact({...c,contact_version:1},i.payment_provider)
  if (!contact || cardContactFingerprint(i.payment_card_id,i.payment_provider,i.payment_mode,i.selected_order_ids_json,
    i.currency_code,i.return_path,contact,c.ocean_mode)!==i.request_fingerprint) throw new Quarantine('SESSION_CONTACT_CONFLICT')
  return contact
}

// Both native cart API and managed checkout reach this before a gateway action is returned.
// Never derive ownership or addresses from Store API payment_session.data.
export async function freezeCartContact(db:Connection, sessionId:string) {
  const {rows}=await db.query(`SELECT s.id AS session_id,s.payment_collection_id AS collection_id,s.provider_id,
    'cart' AS target_type,c.id AS target_id,c.customer_id,c.email AS owner_email,c.email,
    coalesce(a.cart_revision,c.updated_at::text) AS payment_version,s.amount,s.currency_code,
    c.metadata->'order_notification_consent' AS order_notification_consent,
    to_jsonb(sh) AS shipping_address,coalesce(to_jsonb(b),to_jsonb(sh)) AS billing_address
    FROM payment_session s JOIN cart_payment_collection l ON l.payment_collection_id=s.payment_collection_id AND l.deleted_at IS NULL
    JOIN cart c ON c.id=l.cart_id AND c.deleted_at IS NULL
    LEFT JOIN cart_address sh ON sh.id=c.shipping_address_id AND sh.deleted_at IS NULL
    LEFT JOIN cart_address b ON b.id=c.billing_address_id AND b.deleted_at IS NULL
    LEFT JOIN d4u_storefront_checkout_attempt a ON a.cart_id=c.id AND a.payment_session_id=s.id AND a.deleted_at IS NULL
    WHERE s.id=$1 AND s.deleted_at IS NULL`,[sessionId])
  if (rows.length!==1) throw new Quarantine('AMBIGUOUS_CART')
  await freezePaymentContact(db,rows[0] as Contact)
}

export function capturedSessions(order:Row) {
  return (order.payment_collections??[]).flatMap((c:Row)=>(c.payments??[])
    .filter((p:Row)=>p.captured_at || p.captures?.some((a:Row)=>!a.deleted_at))
    .map((p:Row)=>({...p,collection_id:c.id}))) as Row[]
}

export async function receiptContact(db:Connection, order:Row) {
  const payments=capturedSessions(order)
  const p=payments[0]
  const session=p?.payment_session_id
  if (payments.length!==1 || !session || (p.data?.binding?.session_id && p.data.binding.session_id!==session))
    throw new Quarantine('CAPTURE_SESSION_UNVERIFIED')
  const {rows:[f]}=await db.query(`SELECT f.*,EXISTS(SELECT 1 FROM order_cart l WHERE l.order_id=$3
      AND l.cart_id=f.target_id AND l.deleted_at IS NULL) AS cart_match,
    EXISTS(SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=f.business_env AND e.allocation_status<>'resolved'
      AND (e.session_id=f.session_id OR (e.target_ref IN (f.target_id,f.collection_id) AND e.target_type IN ('invoice','storefront_checkout')))
      AND (e.allocation_status<>'allocated' OR e.session_id<>f.session_id OR
        e.target_type<>CASE WHEN f.target_type='invoice' THEN 'invoice' ELSE 'storefront_checkout' END OR
        (e.target_ref<>f.target_id AND (f.target_type='invoice' OR e.target_ref<>f.collection_id)))) AS conflict
    FROM d4u_payment_contact f WHERE business_env=$1 AND session_id=$2`,[businessEnvironment(),session,order.id])
  if (!f) throw new Quarantine('MISSING_SESSION_CONTACT')
  const c=f.contact_json
  const invoice=f.target_type==='invoice'
  const expectedTargetId=order.storage_backend==='d4u_invoice' ? (order.payment_target_id ?? order.id) : order.id
  const expectedOwnerEmail=order.storage_backend==='d4u_invoice'
    ? order.owner_email
    : (order.metadata?.is_invoice===true && order.owner_email!==undefined ? order.owner_email : order.email)
  if (f.target_type==='payment_card' || f.conflict || f.provider_id!==p.provider_id || f.collection_id!==p.collection_id ||
    invoice!==(order.metadata?.is_invoice===true) || (invoice ? f.target_id!==expectedTargetId : !f.cart_match) ||
    c.currency_code!==order.currency_code || !f.payment_version ||
    (invoice && String(p.data?.invoice_payment_version??0)!==f.payment_version) ||
    c.amount!==decimal(p.amount) || c.amount!==decimal(order.total))
    throw new Quarantine('SESSION_BINDING_CONFLICT')
  if (c.customer_id!==(order.customer_id??null) || c.owner_email!==email(expectedOwnerEmail) ||
    (!invoice && c.email!==email(order.email))) throw new Quarantine('OWNER_CHANGED')
  if (!invoice && c.customer_id) {
    const {rows:[owner]}=await db.query('SELECT email,has_account FROM customer WHERE id=$1 AND deleted_at IS NULL',[c.customer_id])
    if (!owner || (owner.has_account && email(owner.email)!==c.email)) throw new Quarantine('OWNER_CHANGED')
  }
  if (typeof c.email!=='string' || !validInvoiceEmail(c.email) || ![c.shipping_address,c.billing_address].every(a=>a?.address_1 && a.city && a.country_code))
    throw new Quarantine('INVALID_SESSION_CONTACT')
  return {session_id:session,payment_version:f.payment_version,target_type:f.target_type,order:{...order,email:c.email,
    shipping_address:c.shipping_address,billing_address:c.billing_address}}
}

export async function invoiceReceiptView(db:Connection,order:Row) {
  if (!capturedSessions(order).length && !(order.payment_collections??[]).some((c:Row)=>Number(c.captured_amount)>0)) return order
  try { return (await receiptContact(db,order)).order }
  catch (error) {
    if (!(error instanceof Quarantine)) throw error
    await reviewNotification(db,'receipt',order.id,String(order.display_id),error.message)
    return {...order,email:'',shipping_address:null,billing_address:null}
  }
}
