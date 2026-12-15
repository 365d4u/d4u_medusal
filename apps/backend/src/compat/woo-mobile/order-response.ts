import { createHash } from 'node:crypto'
import { orderBase, positiveId } from '../../lib/woocommerce-contract'

function projectOrder(order: Record<string,any>, selection: unknown) {
  if (typeof selection !== 'string' || !selection.trim()) return order
  const paths = selection.split(',').map(field=>field.trim())
  const pick = (value:any, keys:string[]):any => {
    if (Array.isArray(value)) return value.map(item=>pick(item,keys))
    if (value == null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).flatMap(([key,item])=>{
      if (keys.includes(key)) return [[key,item]]
      const nested = keys.filter(path=>path.startsWith(key+'.')).map(path=>path.slice(key.length+1))
      return nested.length ? [[key,pick(item,nested)]] : []
    }))
  }
  return pick(order,paths)
}

// Official iOS decodes nested taxes and currency_symbol as required values.
// Older archives and native summaries can lack those Woo REST presentation fields.
export function mobileOrderResponse(order:any, selection?:unknown) {
  if (order.currency === undefined) return projectOrder(order,selection) // Android's ID/timestamp lookup.
  const currency = order.currency
  const symbol = /^[A-Z]{3}$/.test(currency) ? new Intl.NumberFormat('en-US',{
    style:'currency',currency,
  }).formatToParts(0).find(part => part.type === 'currency')?.value : currency
  const fields = {...orderBase(order.id),...order}
  const taxes = (lines:any[] | null | undefined) => (lines || []).map(tax=>({...tax,
    id:Number(tax.id), subtotal:String(tax.subtotal ?? ''), total:String(tax.total ?? '')}))
  const response = {...fields, currency_symbol:fields.currency_symbol || symbol,
    payment_url:fields.payment_url || null,
    line_items:fields.line_items.map((line:any) => ({...line, taxes:taxes(line.taxes), tax_class:line.tax_class ?? '',
      subtotal_tax:line.subtotal_tax ?? line.total_tax ?? '0.00', quantity:Number(line.quantity),
      price:line.price != null ? Number(line.price) : (Number(line.quantity) ? Number(line.total)/Number(line.quantity) : 0)})),
    fee_lines:fields.fee_lines.map((line:any) => ({...line,tax_class:line.tax_class ?? '',taxes:taxes(line.taxes)})),
    shipping_lines:fields.shipping_lines.map((line:any) => ({...line,taxes:taxes(line.taxes),method_id:String(line.method_id ?? '')})),
    refunds:fields.refunds.map((refund:any) => ({...refund,id:positiveId(refund.id) ? Number(refund.id) :
      parseInt(createHash('sha256').update(String(refund.id)).digest('hex').slice(0,12),16)})),
  }
  return projectOrder(response,selection)
}
