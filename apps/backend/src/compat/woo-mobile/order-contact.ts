import { Quarantine } from '../../lib/notification-scan'
import { address } from '../../lib/woocommerce-contract'
import { WooRepository } from '../../lib/woocommerce-repository'
import { receiptContact } from '../../modules/payment-shared/payment-contact'

export function mobileOrderRepository(scope: any, pool?: any) {
  return new WooRepository(scope, pool, undefined, mobileInvoiceContact)
}

// Invoice checkout freezes addresses separately from order_address. Use the same
// identity and capture checks as the receipt, without sending or queuing anything.
export async function mobileInvoiceContact(pool: any, order: any, invoice: any, payments: any[]) {
  if (order.metadata?.is_invoice !== true || invoice?.order_id !== order.id ||
      !invoice.payment_collection_id || (order.shipping_address?.address_1 && order.billing_address?.address_1)) return null
  const captured = payments.filter(p => p.captured_at)
  const payment = captured[0]
  if (captured.length !== 1 || payment.canceled_at || !payment.payment_session_id ||
      payment.payment_collection_id !== invoice.payment_collection_id) return null
  try {
    const {order: contact} = await receiptContact(pool, {
      ...order, total: order.total ?? invoice.amount,
      payment_collections: [{id: invoice.payment_collection_id, payments: captured}],
    })
    // Never mix parts of the checkout snapshot with a later delivery correction.
    return {
      shipping_address: order.shipping_address?.address_1 ? order.shipping_address : contact.shipping_address,
      billing_address: order.billing_address?.address_1 ? order.billing_address : contact.billing_address,
      email: contact.email,
    }
  } catch (error) {
    if (error instanceof Quarantine) return null
    throw error
  }
}

export function shippingNote(shipping: unknown) {
  const a = address(shipping)
  const clean = (s: unknown) => typeof s === 'string' ? s.replace(/\s+/g,' ').trim() : ''
  const line = (...values: unknown[]) => values.map(clean).filter(Boolean).join(' ')
  if (!clean(a.address_1)) return ''
  const name = line(a.first_name, a.last_name)
  return [name && '收件人：'+name, clean(a.phone) && '电话：'+clean(a.phone),
    '收件地址：'+[a.company,a.address_1,a.address_2,a.city,line(a.state,a.postcode),a.country]
      .map(clean).filter(Boolean).join(', ')].filter(Boolean).join('\n')
}
