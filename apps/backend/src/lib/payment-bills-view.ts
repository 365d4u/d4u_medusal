import { depositBillNumber, depositFields } from './deposit-bill'
import type { Row } from '../modules/customization/store'
import type { PaymentBillAddress, PaymentBillDetail, PaymentBillListItem } from '../shared/contracts'
import type { StaffGrant } from './staff-access'
import { invoicePayPath } from './invoices'
import { validInvoiceEmail } from './invoice-note'

export const text = (v: unknown) => typeof v==='string' || typeof v==='number' ? String(v).trim() || null : null
export const iso = (v: unknown) => v && Number.isFinite(Date.parse(String(v))) ? new Date(v as string).toISOString() : null
export function cents(value: unknown) {
  const amount = Math.round(Number(value ?? 0)*100)
  if (!Number.isSafeInteger(amount)) throw new Error('Invalid payment amount.')
  return amount
}
const array = (v: unknown): Row[] => Array.isArray(v) ? v.filter(x=>x && typeof x==='object') : []
function address(input: Row | undefined): PaymentBillAddress | null {
  if (!input) return null
  const fields: PaymentBillAddress = {}
  for (const key of ['first_name','last_name','company','address_1','address_2','city','province','postal_code','country_code','phone','email'] as const) {
    const alias = {province:'state',postal_code:'postcode',country_code:'country'}[key as string]
    const value = text(input[key] ?? (alias && input[alias]))
    if (value) fields[key] = value
  }
  return Object.keys(fields).length ? fields : null
}

export function billSnapshot(row: Row) {
  if (row.source==='self_serve_deposit') return {
    items:[{title:row.info.reference_product_title,quantity:1,unit_price_cents:cents(row.gross),total_cents:cents(row.gross)}],
    billing_address:null,shipping_address:null,note:text(row.info.customization_notes),order_status:text(row.info.order_status),
  }
  const doc = row.payload ?? {}
  const native = row.source==='medusa_invoice' || row.source==='standard_checkout'
  function getAddress(type: 'billing'|'shipping') {
    return address(native ? row.info[type] : array(doc.addresses).find(a=>a.address_type===type)
      ?? doc[type+'_address'] ?? doc[type] ?? doc.woo_rest?.[type])
  }
  const archived = [...array(doc.woo_rest?.line_items),...array(doc.woo_rest?.fee_lines)]
  const raw = native ? array(row.native_items ?? doc.items) : archived.length ? archived :
    array(doc.items).filter(i=>['line_item','fee','shipping'].includes(i.type))
  const items: PaymentBillDetail['items'] = raw.map(i=>{
    const m = i.metadata ?? {}
    const quantity = Number(i.quantity ?? m._qty) > 0 ? Number(i.quantity ?? m._qty) : 1
    const price = text(m._line_total ?? m._fee_amount ?? m.cost ?? i.total)
    const unit = text(i.unit_price)
    const amount = price!==null ? Number(price) : unit!==null ? Number(unit)*quantity : NaN
    const total = Number.isSafeInteger(Math.round(amount*100)) ? cents(amount) : null
    return { title:(text(i.title ?? i.name) ?? '').replace(/<[^>]*>/g,'').trim(),quantity,
      unit_price_cents:total===null ? null : Math.round(total/quantity),total_cents:total }
  })
  return { items, billing_address:getAddress('billing'),shipping_address:getAddress('shipping'),
    note:text(doc.note ?? doc.customer_note ?? doc.woo_rest?.customer_note),order_status:text(row.info?.order_status ?? doc.status ?? doc.woo_rest?.status) }
}

export function paymentUrl(row: Row) {
  if (row.source!=='medusa_invoice' || row.risk!=='clear' || !['unpaid','failed'].includes(row.status) ||
      row.info?.authorized || !/^[1-9]\d*$/.test(String(row.payload?.display_id)) ||
      !Number.isSafeInteger(Number(row.payload.display_id)) || !/^[a-f0-9]{64}$/.test(row.payload?.token) ||
      !/^https:\/\/[a-z0-9.-]+\/?$/i.test(process.env.STOREFRONT_URL ?? '')) return null
  return process.env.STOREFRONT_URL!.replace(/\/$/,'')+invoicePayPath(row.payload)
}

export function billItem(row: Row, grant: StaffGrant): PaymentBillListItem {
  const doc = row.payload ?? {}
  const native = row.source==='medusa_invoice' || row.source==='standard_checkout'
  const {items,billing_address:billing,shipping_address:shipping} = billSnapshot(row)
  const name = (a: PaymentBillAddress | null) => [a?.first_name,a?.last_name].filter(Boolean).join(' ')
  const captured = cents(row.captured), refunded = cents(row.refunded)
  const deposit = row.source==='self_serve_deposit' ? depositFields(row) : null
  const displayNumber = deposit ? depositBillNumber(row) : row.number
  const checkout = row.source==='standard_checkout'
  const recipient = checkout ? text(row.info?.payer) : deposit ? deposit.customer_email : native ? text(doc.email) ?? text(doc.invoice_email_recipient) : text(doc.billing_email) ?? text(billing?.email)
  const mutable = !checkout && native && !row.info?.authorized && !row.info?.unified_active &&
    row.risk==='clear' && ['unpaid','failed'].includes(row.status)
  const edit = mutable && (grant.super_admin || grant.create_invoices===true)
  const paypal = [...array(doc.meta_data),...array(doc.woo_rest?.meta_data)].find(m=>['_ppcp_paypal_order_id','_paypal_order_id'].includes(m.key))
  return {
    customer_no:text(row.customer_no??row.info?.customer_no),target_order_id:text(doc.target_order_id),
    ...(row.links?{payment_links:row.links}:{}),...(checkout?{claimable_cents:'0'}:{}),
    self_serve_deposit:deposit,pdf_available:!deposit,
    source:row.source,ref:row.ref,bill_key:row.bill_key,origin:row.origin,display_number:displayNumber,
    title:items.map(i=>i.title).filter(Boolean).join(' + ').slice(0,250) || text(doc.title) ||
      (deposit ? displayNumber : checkout ? 'Order #'+row.number : native ? 'INV-'+row.number : 'Invoice #'+row.number),
    currency_code:(text(row.info?.currency_code ?? doc.currency_code ?? doc.currency ?? doc.woo_rest?.currency) ?? 'usd').toLowerCase(),
    gross_cents:cents(row.gross),captured_cents:captured,refunded_cents:refunded,net_cents:captured-refunded,
    payment_status:row.status,risk_status:row.risk,risk_reasons:[...new Set<string>(row.issues)],
    gateway:text(row.gateway),gateway_order_no:text(row.gateway_order_no),intent_no:text(row.intent_no),
    transaction_id:text(row.tx),paypal_order_id:text(row.paypal ?? doc.paypal_order_id ?? paypal?.value),
    recipient_email:recipient,payer_email:native ? text(row.info.payer) : null,
    customer_name:text(row.info?.customer_name) || name(billing) || name(shipping) || text(doc.customer_name),created_at:iso(row.created_at),
    paid_at:iso(row.paid_at),time_basis:row.basis,created_by:text(doc.created_by),medusa_order_id:row.medusa_id,
    woo_order_number:row.woo_number,capabilities:{
      can_copy_payment_url:!!paymentUrl(row),can_edit_contact:edit,
      can_resend:edit && process.env.INVOICE_EMAIL_ENABLED==='true' && validInvoiceEmail(recipient ?? ''),
      can_void:edit && !row.info?.active,can_manage_payment_limit:mutable && (grant.super_admin || grant.manage_payment_limit===true),
      can_export_pdf:!deposit,
    },
  }
}
