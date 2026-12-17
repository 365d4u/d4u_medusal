import { assertShippingFeeBillSourceOrderType, assertShippingFeeBillStatus,
  type ShippingFeeBillDTO, type ShippingCardMetadata } from '../../shared/contracts'
import { CustomizationError, notFound, update, type Connection, type Row } from './store'

export const rawCents = (amount: number) => JSON.stringify({ value: String(amount), precision: 20 })

export function billView(row: Row): ShippingFeeBillDTO {
  const { raw_amount_cents, raw_paid_total_cents, raw_refunded_total_cents, ...fields } = row
  for (const key of ['amount_cents','paid_total_cents','refunded_total_cents']) fields[key] = Number(fields[key])
  for (const key of ['paid_at','cancelled_at','created_at','updated_at','deleted_at'])
    if (fields[key] != null) fields[key] = new Date(fields[key]).toISOString()
  return fields as ShippingFeeBillDTO
}

export function shippingMetadata(bill: ShippingFeeBillDTO): ShippingCardMetadata {
  const { bill_no, source_order_type, source_order_id, source_order_no, original_shipping_method, requested_shipping_method } = bill
  return { item_type: 'shipping_fee_bill', shipping_fee_bill_id: bill.id, bill_no,
    source_order_type, source_order_id, source_order_no, original_shipping_method, requested_shipping_method }
}

export async function billsById(db: Connection, ids: string[], lock = false) {
  if (!ids.length) return []
  const { rows } = await db.query(`SELECT * FROM d4u_shipping_fee_bill WHERE id=ANY($1::text[])
    AND deleted_at IS NULL ORDER BY id ${lock ? 'FOR UPDATE' : ''}`,[ids])
  return rows.map(billView)
}

export async function getBill(db: Connection, id: string, lock = false) {
  return (await billsById(db,[id],lock))[0] ?? notFound()
}

export async function changeBill(db: Connection, id: string, fields: Row) {
  return billView(await update(db,'shipping_fee_bill',id,fields))
}

export function requirePayable(bill: ShippingFeeBillDTO | undefined, email: string, currency: string, customerId?: string) {
  if (!bill || bill.status !== 'unpaid' || bill.customer_email !== email.trim().toLowerCase() ||
      bill.currency_code !== 'usd' || currency !== 'usd' || (bill.customer_id && customerId && bill.customer_id !== customerId))
    throw new CustomizationError(409,'SHIPPING_BILL_NOT_PAYABLE','Shipping bill is unavailable for this card')
  return bill
}

export async function findBills(db: Connection, filter: Row) {
  const values: string[] = []
  const conditions = ['deleted_at IS NULL']
  const invalid = () => { throw new CustomizationError(400,'INVALID_FILTER','Invalid shipping bill filter') }
  if (filter.status !== undefined) assertShippingFeeBillStatus(filter.status)
  if (filter.source_order_type !== undefined) assertShippingFeeBillSourceOrderType(filter.source_order_type)
  for (const key of ['status','source_order_type','source_order_id','source_order_no','customer_email','q']) {
    if (filter[key] === undefined) continue
    if (typeof filter[key] !== 'string') invalid()
    const value = filter[key].trim()
    values.push(key === 'customer_email' ? value.toLowerCase() : value)
    conditions.push(key === 'q' ? '(' + ['bill_no','source_order_no','customer_email','requested_shipping_method']
      .map(col => `strpos(lower(${col}),lower($${values.length}))>0`).join(' OR ') + ')' : key + '=$' + values.length)
  }
  const page = (v: unknown, fallback: number) => v === undefined ? fallback
    : typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : invalid()
  const limit = page(filter.limit,20), offset = page(filter.offset,0)
  if (limit < 1 || limit > 100) invalid()
  const from = ' FROM d4u_shipping_fee_bill WHERE ' + conditions.join(' AND ')
  const count = Number((await db.query('SELECT count(*) AS n' + from,values)).rows[0].n)
  const { rows } = await db.query('SELECT *' + from + ` ORDER BY created_at DESC,id LIMIT $${values.length+1} OFFSET $${values.length+2}`,[...values,limit,offset])
  return { bills: rows.map(billView), count, limit, offset }
}
