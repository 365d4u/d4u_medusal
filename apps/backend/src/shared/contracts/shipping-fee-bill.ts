// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { isSimpleEmail } from './custom-order'
import { ContractValidationError } from './errors'
import { isValidIsoDateTime } from './validation'

export const SHIPPING_BILL_SOURCES = ['native_order','custom_order','legacy_order'] as const
export const SHIPPING_BILL_STATUSES = ['unpaid','paid','cancelled','refunded'] as const
export type ShippingFeeBillSourceOrderType = typeof SHIPPING_BILL_SOURCES[number]
export type ShippingFeeBillStatus = typeof SHIPPING_BILL_STATUSES[number]
export interface ShippingBillOverrideAudit {
  staff_id: string
  reason: string
  action: 'ship' | 'fulfill'
  at: string
  action_id: string
}
export interface ShippingBillOverrideInput {
  force_ship_with_unpaid_shipping_bill?: boolean
  force_ship_reason?: string
}
export interface CreateShippingFeeBillInput {
  customer_id?: string | null
  customer_email: string
  currency_code?: 'usd'
  source_order_type: ShippingFeeBillSourceOrderType
  source_order_id?: string | null
  source_order_no: string
  original_shipping_method?: string | null
  requested_shipping_method: string
  amount_cents: number
  shipping_address_json?: Record<string,unknown> | null
  note?: string | null
}
export type UnpaidShippingBillWarning = {
  code: 'UNPAID_SHIPPING_BILL_WARNING'
  message: string
  unpaid_shipping_bills: (Pick<ShippingFeeBillDTO,'id' | 'bill_no' | 'source_order_type' | 'source_order_id' | 'source_order_no' |
    'original_shipping_method' | 'requested_shipping_method' | 'amount_cents' | 'currency_code'> & { status: 'unpaid' })[]
}

export interface CancelShippingFeeBillInput { reason: string }
export interface RefundShippingFeeBillInput {
  reason: string
  amount_cents: number
  idempotency_key: string
  provider_refund_id?: string
}
export interface ShippingFeeBillDTO extends Required<CreateShippingFeeBillInput> {
  id: string
  bill_no: string
  status: ShippingFeeBillStatus
  paid_total_cents: number
  refunded_total_cents: number
  paid_payment_card_id: string | null
  provider: string | null
  provider_payment_id: string | null
  paid_at: string | null
  cancelled_at: string | null
  cancelled_by_staff_id: string | null
  cancel_reason: string | null
  override_ship_audit_json: ShippingBillOverrideAudit[] | null
  created_by_staff_id: string
  version: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

function invalid(field: string): never {
  throw new ContractValidationError('INVALID_SHIPPING_BILL', 'Invalid ' + field)
}
function record(input: unknown): Record<string,unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('object')
  return input as Record<string,unknown>
}
function text(input: unknown, field: string, max = 256) {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > max || input.includes('\0')) invalid(field)
  return input.trim()
}
function cents(value: unknown, min = 1) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) invalid('integer cents')
  return value
}
export function assertShippingFeeBillSourceOrderType(value: unknown): ShippingFeeBillSourceOrderType {
  return SHIPPING_BILL_SOURCES.find(v => v === value) ?? invalid('source_order_type')
}
export function assertShippingFeeBillStatus(value: unknown): ShippingFeeBillStatus {
  return SHIPPING_BILL_STATUSES.find(v => v === value) ?? invalid('status')
}
export function assertCreateShippingFeeBillInput(input: unknown): Required<CreateShippingFeeBillInput> {
  const r = record(input)
  const type = assertShippingFeeBillSourceOrderType(r.source_order_type)
  const email = text(r.customer_email,'customer_email',320).toLowerCase()
  if (!isSimpleEmail(email)) invalid('customer_email')
  if (r.currency_code !== undefined && r.currency_code !== 'usd') invalid('currency_code')
  return {
    customer_id: r.customer_id == null ? null : text(r.customer_id,'customer_id'),
    customer_email: email, currency_code: 'usd', source_order_type: type,
    source_order_id: type === 'legacy_order' && r.source_order_id == null ? null : text(r.source_order_id,'source_order_id'),
    source_order_no: text(r.source_order_no,'source_order_no',64),
    original_shipping_method: r.original_shipping_method == null ? null : text(r.original_shipping_method,'original_shipping_method',120),
    requested_shipping_method: text(r.requested_shipping_method,'requested_shipping_method',120),
    amount_cents: cents(r.amount_cents),
    shipping_address_json: r.shipping_address_json == null ? null : record(r.shipping_address_json),
    note: r.note == null ? null : text(r.note,'note',1000),
  }
}
export function assertCancelShippingFeeBillInput(input: unknown): CancelShippingFeeBillInput {
  return { reason: text(record(input).reason,'reason',1000) }
}
export function assertRefundShippingFeeBillInput(input: unknown): RefundShippingFeeBillInput {
  const r = record(input)
  return { ...assertCancelShippingFeeBillInput(r), amount_cents: cents(r.amount_cents),
    idempotency_key: text(r.idempotency_key,'idempotency_key',200),
    ...(r.provider_refund_id !== undefined && { provider_refund_id: text(r.provider_refund_id,'provider_refund_id') }) }
}
function timestamp(value: unknown) {
  if (typeof value !== 'string' || !isValidIsoDateTime(value)) invalid('timestamp')
  return value
}
export function assertShippingBillOverrideAudit(input: unknown): ShippingBillOverrideAudit {
  const r = record(input)
  if (r.action !== 'ship' && r.action !== 'fulfill') invalid('action')
  return { staff_id: text(r.staff_id,'staff_id'), reason: text(r.reason,'reason',500), action: r.action,
    at: timestamp(r.at), action_id: text(r.action_id,'action_id') }
}
export function assertShippingFeeBillDTO(input: unknown): ShippingFeeBillDTO {
  const r = record(input)
  const fields = assertCreateShippingFeeBillInput(r)
  const status = assertShippingFeeBillStatus(r.status)
  const paid = cents(r.paid_total_cents,0), refunded = cents(r.refunded_total_cents,0)
  if (paid !== (status === 'paid' || status === 'refunded' ? fields.amount_cents : 0) ||
      refunded > paid || (status === 'refunded') !== (refunded === fields.amount_cents)) invalid('totals')
  const optional = (key: string, max = 256) => r[key] === null ? null : text(r[key],key,max)
  if (r.override_ship_audit_json !== null && !Array.isArray(r.override_ship_audit_json)) invalid('audit')
  return { ...fields, id: text(r.id,'id'), bill_no: text(r.bill_no,'bill_no'), status,
    paid_total_cents: paid, refunded_total_cents: refunded, paid_payment_card_id: optional('paid_payment_card_id'),
    provider: optional('provider'), provider_payment_id: optional('provider_payment_id'),
    paid_at: r.paid_at === null ? null : timestamp(r.paid_at), cancelled_at: r.cancelled_at === null ? null : timestamp(r.cancelled_at),
    cancel_reason: optional('cancel_reason',1000), cancelled_by_staff_id: optional('cancelled_by_staff_id'),
    override_ship_audit_json: Array.isArray(r.override_ship_audit_json) ? r.override_ship_audit_json.map(assertShippingBillOverrideAudit) : null,
    created_by_staff_id: text(r.created_by_staff_id,'created_by_staff_id'), version: cents(r.version),
    created_at: timestamp(r.created_at), updated_at: timestamp(r.updated_at), deleted_at: r.deleted_at === null ? null : timestamp(r.deleted_at) }
}
