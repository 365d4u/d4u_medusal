import { decimal } from '../../modules/payment-shared/security'
import { wooError } from '../../lib/woocommerce-contract'
import { validateInvoiceContact } from '../../lib/invoices'

export type MobileFee = {id: number, name: string, total: string, tax_status: 'taxable' | 'none'}
export type MobileAmount = {fees: MobileFee[], note: string, email: string}
const emptyAmount: MobileAmount = {fees: [], note: '', email: ''}
const invalid = (message: string) => wooError('rest_invalid_param', message)
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)
const empty = (value: unknown) => value == null || value === ''
const amountFields = new Set(['fee_lines','line_items','shipping_lines','coupon_lines','status','customer_note','customer_id','currency','billing','shipping','dp','meta_data','set_paid','payment_method','payment_method_title'])

function fees(value: unknown, previous: MobileFee[]): MobileFee[] {
  if (!Array.isArray(value) || value.length > 60) throw invalid('Invalid fee lines.')
  // iOS clears the amount when deleting a saved fee. Android 26.1 clears
  // only its name and resends the previous amount.
  const saved = new Map(previous.map(fee => [fee.id, fee]))
  const seen = new Set<number>()
  let next = Math.max(0, ...saved.keys()) + 1
  for (const row of value) {
    if (!object(row) || Object.keys(row).some(key => !['id','name','total','tax_status','tax_class'].includes(key))) throw invalid('Unsupported fee line fields.')
    const id = row.id ?? 0
    if (!Number.isSafeInteger(id) || id < 0 || (id && (!saved.has(id) || seen.has(id)))) throw invalid('Unknown or repeated fee line ID.')
    let total: string
    if (!['string','number'].includes(typeof row.total) || String(row.total).length > 32) throw invalid('Enter an amount in dollars and cents.')
    // Accept Woo decimal strings with insignificant trailing zeros from its dp setting.
    try { total = decimal(String(row.total).replace(/(\.\d{2})0+$/, '$1')) } catch { throw invalid('Enter an amount in dollars and cents.') }
    if (id) seen.add(id)
    if (id && ((row.name == null && total === '0.00') || (row.name === null && total === saved.get(id)?.total))) {
      saved.delete(id)
      continue
    }
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name) || Number(total) <= 0 || Number(total) > 1000000) throw invalid('Each fee needs a name and a positive amount.')
    const taxStatus = row.tax_status ?? 'none'
    if (!empty(row.tax_class) || !['none','taxable'].includes(taxStatus)) throw invalid('This store supports fixed-price fees with no additional tax.')
    const feeId = id || next++
    saved.set(feeId, {id: feeId, name, total, tax_status: taxStatus})
  }
  const result = [...saved.values()]
  if (result.length > 30 || result.reduce((sum, row) => sum + Math.round(Number(row.total) * 100), 0) > 100000000) throw invalid('The invoice exceeds the store limit.')
  return result
}

export function parseMobileAmount(input: unknown, previous: MobileAmount = emptyAmount) {
  if (!object(input) || Object.keys(input).some(key => !amountFields.has(key))) throw invalid('Only named custom amounts are supported.')
  for (const field of ['line_items','shipping_lines','coupon_lines']) {
    if (field in input && (!Array.isArray(input[field]) || input[field].length)) throw invalid('Use a custom amount without catalog items, shipping or coupons.')
  }
  if (!empty(input.currency) && (typeof input.currency !== 'string' || input.currency.toUpperCase() !== 'USD')) throw invalid('The store invoices in USD.')
  if (!empty(input.customer_id) && input.customer_id !== 0) throw invalid('This flow supports guest invoices only.')
  if ((input.set_paid !== undefined && input.set_paid !== false) || !empty(input.payment_method) || !empty(input.payment_method_title)) throw invalid('Payment cannot be recorded from this screen.')
  if (input.dp !== undefined && (!['string','number'].includes(typeof input.dp) || !/^\d{1,2}$/.test(String(input.dp)))) throw invalid('Invalid decimal places.')
  const metadata = input.meta_data ?? []
  if (!Array.isArray(metadata) || metadata.some(row => !object(row) ||
      Object.keys(row).some(key => !['id','key','value'].includes(key)) ||
      (row.id != null && (!Number.isSafeInteger(row.id) || row.id < 0)) ||
      row.key !== '_wc_order_attribution_source_type' || row.value !== 'mobile_app')) {
    throw invalid('Unsupported order metadata.')
  }
  let email = previous.email
  for (const field of ['billing','shipping']) {
    if (input[field] == null) continue
    if (!object(input[field])) throw invalid('Invalid order address.')
    for (const [key,value] of Object.entries(input[field])) {
      // Address.encode sends null to explicitly clear an email and omits the
      // field when the existing email should be preserved.
      if (field === 'billing' && key === 'email' && (typeof value === 'string' || value === null)) email = value ?? ''
      else if (!empty(value)) throw invalid('Only the billing email is supported on a custom amount invoice.')
    }
  }
  if (input.customer_note !== undefined && (typeof input.customer_note !== 'string' || input.customer_note.includes('\0'))) throw invalid('Invalid customer note.')
  let contact: {email: string, note: string}
  try { contact = validateInvoiceContact({email, note: input.customer_note ?? previous.note}) } catch (error) { throw invalid((error as Error).message) }
  const status = input.status
  if (status !== undefined && !['auto-draft','checkout-draft','pending'].includes(status)) throw invalid('Select Pending payment to create this invoice.')
  return {status, amount: {...contact, fees: input.fee_lines === undefined ? previous.fees : fees(input.fee_lines, previous.fees)}}
}
