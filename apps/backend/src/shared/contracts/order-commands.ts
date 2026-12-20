// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { ShippingBillOverrideInput } from './shipping-fee-bill'
import { ContractValidationError } from './errors'

export type OrderPrincipal = { type: 'customer' | 'staff'; id: string }
export type DeliveryAddress = {
  first_name: string; last_name: string; address_1: string; address_2?: string
  city: string; province?: string; country_code: string; postal_code: string; phone: string
}
type Funds = { amount_minor: number; currency_code: string }
export type OrderCommand = { version: string; idempotency_key: string } & (
  | { action: 'propose_quote'; product_minor: number; shipping_minor: number; reason: string }
  | { action: 'confirm_quote'; revision: number; evidence?: string }
  | { action: 'void_quote'; revision: number; reason: string }
  | ({ action: 'pay'; payment_provider: string; return_path?: string; billing_address?: DeliveryAddress } & Funds)
  | ({ action: 'record_payment'; reference: string; reason: string } & Funds)
  | ({ action: 'refund'; allocation_id: string; reason: string; offline_reference?: string } & Funds)
  | { action: 'review_artifact'; artifact_id: string; decision: 'approved' | 'revision_requested'; evidence?: string }
  | { action: 'cancel'; reason: string }
  | { action: 'set_address'; address: DeliveryAddress }
  | { action: 'verify_address' }
  | ({ action: 'fulfill'; package_id: string; location_id: string; items: { id: string; quantity: number }[] } & ShippingBillOverrideInput)
  | ({ action: 'ship'; carrier: string; tracking_number: string; fulfillment_id?: string } & ShippingBillOverrideInput)
  | { action: 'complete'; fulfillment_id?: string }
)
export interface OrderCommandReceipt {
  action_id: string
  order_id: string
  action: OrderCommand['action']
  status: 'applied' | 'pending'
  resource_id?: string
  previous_version: string
  /** Customer only. Returned by the existing checkout provider, never copied into the action log. */
  checkout?: unknown
}

function invalid(): never {
  throw new ContractValidationError('INVALID_ORDER_ACTION','Invalid order action')
}
function record(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string,unknown>
}
function fields(row: Record<string,unknown>, required: string[], optional: string[] = []) {
  if (Object.keys(row).some(key => !required.includes(key) && !optional.includes(key)) ||
      required.some(key => !Object.hasOwn(row,key))) invalid()
}
function positive(value: unknown, min=1) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value<min) invalid()
}
function string(value: unknown): string {
  if (typeof value !== 'string' || value.trim() !== value || !value || value.length>256 || /[\x00-\x1f\x7f]/.test(value)) invalid()
  return value
}
const inputs: Record<OrderCommand['action'], [string[],string[]?]> = {
  propose_quote:[['product_minor','shipping_minor','reason']],confirm_quote:[['revision'],['evidence']],
  void_quote:[['revision','reason']],cancel:[['reason']],set_address:[['address']],verify_address:[[]],
  review_artifact:[['artifact_id','decision'],['evidence']],
  pay:[['amount_minor','currency_code','payment_provider'],['return_path','billing_address']],
  record_payment:[['amount_minor','currency_code','reference','reason']],
  refund:[['amount_minor','currency_code','allocation_id','reason'],['offline_reference']],
  fulfill:[['package_id','location_id','items'],['force_ship_with_unpaid_shipping_bill','force_ship_reason']],
  ship:[['carrier','tracking_number'],['fulfillment_id','force_ship_with_unpaid_shipping_bill','force_ship_reason']],
  complete:[[],['fulfillment_id']],
}
export function parseOrderCommand(input: unknown): OrderCommand {
  const row=record(input)
  const action=string(row.action)
  if (!Object.hasOwn(inputs,action) || !/^[a-f0-9]{64}$/.test(string(row.version)) ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(string(row.idempotency_key))) invalid()
  const [required,optional]=inputs[action as OrderCommand['action']]
  fields(row,['action','version','idempotency_key',...required],optional)
  for (const [key,value] of Object.entries(row)) {
    if (key==='address' || key==='billing_address') {
      const address=record(value)
      fields(address,['first_name','last_name','address_1','city','country_code','postal_code','phone'],['address_2','province'])
      Object.values(address).forEach(string)
      if (!/^[a-z]{2}$/.test(string(address.country_code))) invalid()
    } else if (key==='items') {
      if (!Array.isArray(value) || !value.length || value.length>100) invalid()
      const ids=new Set<string>()
      for (const entry of value) {
        const item=record(entry)
        fields(item,['id','quantity'])
        ids.add(string(item.id))
        positive(item.quantity)
      }
      if (ids.size!==value.length) invalid()
    } else if (key==='force_ship_with_unpaid_shipping_bill') {
      if (typeof value!=='boolean') invalid()
    } else if (key==='force_ship_reason') {
      if (typeof value!=='string') invalid()
    } else if (key==='shipping_minor') positive(value,0)
    else if (['amount_minor','product_minor','revision'].includes(key)) positive(value)
    else string(value)
  }
  if (row.currency_code && !/^[a-z]{3}$/.test(string(row.currency_code))) invalid()
  if (row.decision && !['approved','revision_requested'].includes(string(row.decision))) invalid()
  return input as OrderCommand
}

/** A confirmed reduction cannot justify refunding an unrelated surplus. */
export function approvedDifference(total: number, net: number, reserved: number, ceiling: number): number {
  if (![total,net,reserved,ceiling].every(n=>Number.isSafeInteger(n)&&n>=0) || net>ceiling) return 0
  return Math.max(0,net-total-reserved)
}
