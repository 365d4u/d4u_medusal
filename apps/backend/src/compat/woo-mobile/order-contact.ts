import { validInvoiceEmail } from '../../lib/invoice-note'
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
  if (order?.storage_backend === 'd4u_invoice' || invoice?.storage_backend === 'd4u_invoice') {
    if (!payments.some(p => p.captured_at)) return null
    return {
      shipping_address: order.shipping_address ?? null,
      billing_address: order.billing_address ?? null,
      email: order.email || '',
    }
  }
  // Even when both addresses exist the invoice recipient can differ from the payer.
  if (order.metadata?.is_invoice !== true || invoice?.order_id !== order.id ||
      !invoice.payment_collection_id) return null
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

const clean = (s: unknown) => typeof s === 'string' || typeof s === 'number' ? String(s).replace(/\s+/g,' ').trim() : ''
const line = (...values: unknown[]) => values.map(clean).filter(Boolean).join(' ')

function postalAddress(a: ReturnType<typeof address>) {
  if (!clean(a.address_1)) return ''
  return [a.company,a.address_1,a.address_2,a.city,line(a.state,a.postcode),a.country]
    .map(clean).filter(Boolean).join(', ')
}

// Format only customer-entered fields. Never render raw metadata or a payment payload.
export function contactNote(shipping: unknown, billing: unknown, email: unknown) {
  const a = address(shipping)
  const name = line(a.first_name, a.last_name)
  const phone = clean(a.phone)
  const mail = clean(email)
  const destination = postalAddress(a)
  const bill = postalAddress(address(billing))
  return [name && '收件人：'+name, phone && '电话：'+phone,
    validInvoiceEmail(mail) && '客户邮箱：'+mail, destination && '收件地址：'+destination,
    bill && bill.toLowerCase() !== destination.toLowerCase() && '账单地址：'+bill,
  ].filter(Boolean).join('\n')
}

// Migrated orders may have a Woo REST snapshot or separate address rows.
// Pick a whole address from the same order, never fill shipping from billing.
export function archivedContactNote(record: any) {
  function pick(type: 'shipping' | 'billing') {
    const row = Array.isArray(record.addresses) ? record.addresses.find((a:any) => a?.address_type === type) : null
    const options = [record[type], row, record[type+'_address']]
    return options.find(a => clean(a?.address_1)) || options.find(Boolean)
  }
  const shipping = pick('shipping')
  const billing = pick('billing')
  return contactNote(shipping, billing, billing?.email || record.billing?.email || record.billing_email || shipping?.email)
}
