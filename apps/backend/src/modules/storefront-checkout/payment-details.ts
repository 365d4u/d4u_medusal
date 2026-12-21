import { validInvoiceEmail } from '../../lib/invoice-note'
import { CheckoutError } from './database'

type Address = Record<string, unknown>
type PaymentCart = {
  email?: unknown
  shipping_address?: Address | null
  billing_address?: Address | null
  shipping_methods?: ({ shipping_option_id?: unknown } | null | undefined)[] | null
}

function present(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.trim().length <= 200
}

function complete(address?: Address | null) {
  if (!address || !['first_name', 'last_name', 'address_1', 'city', 'phone'].every(key => present(address[key])))
    return false
  const country = typeof address.country_code === 'string' ? address.country_code.trim().toLowerCase() : ''
  return /^[a-z]{2}$/.test(country) && (!['us', 'ca'].includes(country) ||
    (present(address.province) && present(address.postal_code)))
}

// Both storefronts persist a copy of shipping when billing is the same.
// Validate the locked cart, never provider data supplied by the browser.
export function requirePaymentDetails(cart?: PaymentCart) {
  const email = typeof cart?.email === 'string' ? cart.email.trim() : ''
  if (!validInvoiceEmail(email) || /^\.|\.\.|\.@/.test(email) ||
      !complete(cart?.shipping_address) || !complete(cart?.billing_address) ||
      !cart?.shipping_methods?.some(method => present(method?.shipping_option_id)))
    throw new CheckoutError(400, 'CART_INCOMPLETE')
}
