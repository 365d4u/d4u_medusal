import { hasOceanAddressText } from '../../shared/contracts/card-payment-contact'
import { publicIp } from '../../lib/client-ip'
import { signOceanHostedRequest, signRequest } from './protocol'

const clean = (value: unknown) => String(value || '').replace(/["<>]/g, '').trim()

function hasRequiredBillingText(address: Record<string, unknown>) {
  return [clean(address.first_name), clean(address.last_name), address.address_1, address.phone].every(hasOceanAddressText)
}

export function oceanHostedBillingFields(address: Record<string, string>, email: unknown, ip: unknown) {
  const fields = {
    billing_firstName: clean(address.first_name), billing_lastName: clean(address.last_name), billing_email: clean(email),
    billing_phone: address.phone || '', billing_country: (address.country_code || '').toUpperCase(),
    billing_state: address.province || '', billing_city: address.city || '', billing_zip: address.postal_code || '',
    billing_address: [address.address_1, address.address_2].filter(Boolean).join(' '),
    billing_ip: publicIp(ip),
  }
  if (!hasRequiredBillingText(address) || !fields.billing_email || !/^[A-Z]{2}$/.test(fields.billing_country) ||
      (['US', 'CA'].includes(fields.billing_country) && !fields.billing_state.trim())) return null
  const limits = { billing_firstName: 50, billing_lastName: 50, billing_email: 100, billing_phone: 50,
    billing_state: 100, billing_city: 500, billing_address: 500, billing_zip: 50 }
  for (const [key, max] of Object.entries(limits)) {
    if (Array.from(fields[key]).length > max) return null
  }
  return fields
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
  const { id, address } = input
  const email = clean(input.email)
  const ip = publicIp(input.ip)
  if (!ip) console.warn('Oceanpayment checkout missing public client IP')
  if (!email || Array.from(email).length > 100 || !hasRequiredBillingText(address)) throw new Error("Complete billing address, email and phone are required")
  const fields: Record<string, string> = {
    account: credentials.account, terminal: credentials.terminal, methods: input.method,
    order_number: id, order_currency: input.currency_code.toUpperCase(), order_amount: input.amount, order_notes: "",
    billing_firstName: clean(address.first_name), billing_lastName: clean(address.last_name), billing_email: email, billing_ip: ip,
    billing_phone: String(address.phone), billing_country: String(address.country_code).toUpperCase(), billing_state: String(address.province || ""), billing_city: String(address.city || ""), billing_address: `${address.address_1} ${address.address_2 || ""}`.trim(), billing_zip: String(address.postal_code || ""),
    backUrl: input.backUrl, noticeUrl: input.noticeUrl,
    pay_website: new URL(input.storefront).hostname, productName: "365D4U Jewelry", productNum: "1", productSku: id, productPrice: input.amount, cart_info: "Medusa|365D4U", cart_api: "V1.0",
  }
  if(input.method==="Credit Card"&&input.publicKey)fields.key=input.publicKey
  fields.signValue = signRequest(fields, credentials.code)
  return fields
}
