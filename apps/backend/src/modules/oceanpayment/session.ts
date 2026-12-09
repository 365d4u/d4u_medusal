import { isIP } from 'node:net'
import { signRequest } from './protocol'

const clean = (value: unknown) => String(value || '').replace(/["'<>]/g, '').trim()

export function validOceanBilling(address: Record<string, unknown>, email: unknown, ip: unknown) {
  return Boolean(isIP(String(ip || '').replace(/^::ffff:/, '')) && clean(email) &&
    ['first_name','last_name','address_1','phone','country_code'].every(key => clean(address[key])))
}

export function oceanSessionFields(credentials: { account: string; terminal: string; code: string }, input: {
  id: string; method: string; amount: string; currency_code: string; email: unknown; ip: unknown; address: Record<string, any>
  storefront: string; backUrl: string; noticeUrl: string; publicKey?: string
}) {
  const { id, address } = input
  const email = clean(input.email)
  const ip = String(input.ip || "").replace(/^::ffff:/, "")
  if (!isIP(ip)) throw new Error("A valid billing IP address is required")
  if (!email || !address.first_name || !address.last_name || !address.address_1 || !address.phone) throw new Error("Complete billing address, email and phone are required")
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
