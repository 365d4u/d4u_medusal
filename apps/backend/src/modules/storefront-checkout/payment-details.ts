import { validatePaymentAddress, validatePaymentEmail } from '../../shared/contracts'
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
  if (!address || typeof address !== 'object' || Array.isArray(address)) return false
  return Object.keys(validatePaymentAddress(address, { postalRequiredMode: 'us_ca' })).length === 0
}

// Both storefronts persist a copy of shipping when billing is the same.
// Validate the locked cart against the shared payment contact contract.
export function requirePaymentDetails(cart?: PaymentCart) {
  if (validatePaymentEmail(cart?.email) !== null ||
      !complete(cart?.shipping_address) || !complete(cart?.billing_address) ||
      !cart?.shipping_methods?.some(method => present(method?.shipping_option_id)))
    throw new CheckoutError(400, 'CART_INCOMPLETE')
}
