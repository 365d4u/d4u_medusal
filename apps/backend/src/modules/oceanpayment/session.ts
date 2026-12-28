import { normalizePaymentPhoneToE164, validatePaymentAddress, validatePaymentEmail } from '../../shared/contracts/card-payment-contact'
import { publicIp } from '../../lib/client-ip'
import { signOceanHostedRequest, signRequest } from './protocol'

const trimmed = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function oceanHostedBillingFields(address: Record<string, any>, email: unknown, ip: unknown) {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return null
  if (validatePaymentEmail(email) !== null) return null
  if (Object.keys(validatePaymentAddress(address, { postalRequiredMode: 'us_ca' })).length > 0) return null
  return {
    billing_firstName: trimmed(address.first_name),
    billing_lastName: trimmed(address.last_name),
    billing_email: trimmed(email),
    billing_phone: normalizePaymentPhoneToE164(address.phone, trimmed(address.country_code)) ?? trimmed(address.phone),
    billing_country: trimmed(address.country_code).toUpperCase(),
    billing_state: trimmed(address.province),
    billing_city: trimmed(address.city),
    billing_zip: trimmed(address.postal_code),
    billing_address: [trimmed(address.address_1), trimmed(address.address_2)].filter(Boolean).join(' '),
    billing_ip: publicIp(ip),
  }
}

export function oceanHostedSessionFields(credentials: { account: string; terminal: string; code: string }, input: {
  id: string; method: string; amount: string; currency_code: string; email: unknown; ip: unknown; address: Record<string, string>
  storefront: string; backUrl: string; noticeUrl: string
}) {
  const billing = oceanHostedBillingFields(input.address, input.email, input.ip)
  if (!billing) throw new Error('Invalid Oceanpayment Hosted Checkout billing details')
  if (!billing.billing_ip) console.warn('Oceanpayment checkout missing public client IP')
  const fields = {
    account: credentials.account, terminal: credentials.terminal, methods: input.method,
    backUrl: input.backUrl, noticeUrl: input.noticeUrl, order_number: input.id, order_currency: input.currency_code.toUpperCase(),
    order_amount: input.amount, order_notes: '', ...billing, pay_website: new URL(input.storefront).hostname,
    productName: '365D4U Jewelry', productNum: '1', productSku: input.id, productPrice: input.amount,
    cart_info: 'Medusa|365D4U', cart_api: 'V1.0',
  }
  return { ...fields, signValue: signOceanHostedRequest(fields, credentials.code) }
}

export function oceanSessionFields(credentials: { account: string; terminal: string; code: string }, input: {
  id: string; method: string; amount: string; currency_code: string; email: unknown; ip: unknown; address: Record<string, any>
  storefront: string; backUrl: string; noticeUrl: string; publicKey?: string
}) {
  const { id } = input
  const billing = oceanHostedBillingFields(input.address, input.email, input.ip)
  if (!billing) throw new Error("Complete billing address, email and phone are required")
  if (!billing.billing_ip) console.warn('Oceanpayment checkout missing public client IP')
  const fields: Record<string, string> = {
    account: credentials.account, terminal: credentials.terminal, methods: input.method,
    order_number: id, order_currency: input.currency_code.toUpperCase(), order_amount: input.amount, order_notes: "",
    billing_firstName: billing.billing_firstName, billing_lastName: billing.billing_lastName, billing_email: billing.billing_email, billing_ip: billing.billing_ip,
    billing_phone: billing.billing_phone, billing_country: billing.billing_country, billing_state: billing.billing_state, billing_city: billing.billing_city, billing_address: billing.billing_address, billing_zip: billing.billing_zip,
    backUrl: input.backUrl, noticeUrl: input.noticeUrl,
    pay_website: new URL(input.storefront).hostname, productName: "365D4U Jewelry", productNum: "1", productSku: id, productPrice: input.amount, cart_info: "Medusa|365D4U", cart_api: "V1.0",
  }
  if(input.method==="Credit Card"&&input.publicKey)fields.key=input.publicKey
  fields.signValue = signRequest(fields, credentials.code)
  return fields
}
