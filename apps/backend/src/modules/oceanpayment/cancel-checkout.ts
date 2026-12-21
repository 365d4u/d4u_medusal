import { configuredPaymentOptions } from '../../lib/payment-connections'
import { decimal } from '../payment-shared/security'
import { closePendingTrade } from './installments'
import { oceanOrderRequest } from './order-api'
import { verifyNotification } from './protocol'

type Fields = Record<string,string>
type Credentials = { account: string; terminal: string; code: string }

export async function cancelOceanOrder(credentials: Credentials, order: string, currency: string, amount: string,
  production: boolean, options: { send?: typeof fetch; timeout?: number; closePending?: boolean } = {}) {
  const send = options.send ?? fetch
  const timeout = options.timeout ?? 6500
  const rows = await oceanOrderRequest('check/normal',{order_number:order},credentials,production,send,timeout,'cancellation')
  if (!rows.length) return false
  // A signed "no such order" is distinct from an empty or indeterminate query.
  if (rows.length === 1 && rows[0].payment_results === '2' && !rows[0].payment_id) return true
  if (!rows.every(row => row.order_currency === currency && decimal(row.order_amount) === amount)) return false
  const open = rows.filter(row => !['0','15'].includes(row.payment_results) || !['0','1'].includes(row.auth_status))
  if (!open.length) return true
  if (open.length !== 1 || !production || options.closePending === false || open[0].auth_status !== '0' ||
      !['-1','14'].includes(open[0].payment_results) || !open[0].payment_id) return false
  return closePendingTrade(credentials,order,open[0].payment_id,send)
}

// An embedded/hosted form has no trade ID at creation. Only use a signed
// notification or merchant query, never the browser's exit or a local timeout.
export async function cancelOceanCheckout(data: Record<string,unknown>, secret: string, receipt?: Fields) {
  const binding = data.binding as Fields
  const apple = binding.method === 'ApplePay'
  if (!apple && binding.method !== 'Credit Card') return false
  const options = await configuredPaymentOptions(apple ? 'applepay' : 'ocean', {
    database_url:process.env.DATABASE_URL!, session_secret:secret, runtime_config:true,
    account:'', terminal:'', secure_code:'', applepay_terminal:'', applepay_secure_code:'', environment:'',
  },data)
  const credentials = {account:options.account,terminal:apple && options.applepay_terminal || options.terminal,
    code:apple && options.applepay_secure_code || options.secure_code}
  const production = options.environment === 'production'
  const order = binding.order_number ?? binding.session_id
  if (receipt) {
    verifyNotification(receipt,credentials.account,credentials.terminal,credentials.code)
    if (receipt.order_number !== order || receipt.order_currency !== binding.currency ||
        decimal(receipt.order_amount) !== binding.amount ||
        receipt.payment_status !== '-1' || receipt.payment_authType !== '0') return false
    return production && closePendingTrade(credentials,order,receipt.payment_id)
  }
  return cancelOceanOrder(credentials,order,binding.currency,binding.amount,production)
}
