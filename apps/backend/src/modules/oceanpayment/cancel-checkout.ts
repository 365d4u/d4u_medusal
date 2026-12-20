import { configuredPaymentOptions } from '../../lib/payment-connections'
import { decimal } from '../payment-shared/security'
import { closePendingTrade } from './installments'
import { oceanOrderRequest } from './order-api'
import { verifyNotification } from './protocol'

type Fields = Record<string,string>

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
  const order = binding.session_id
  const matches = (row: Fields) => row.order_number === order && row.order_currency === binding.currency &&
    decimal(row.order_amount) === binding.amount
  if (receipt) {
    verifyNotification(receipt,credentials.account,credentials.terminal,credentials.code)
    if (!matches(receipt) || receipt.payment_status !== '-1' || receipt.payment_authType !== '0') return false
    return production && closePendingTrade(credentials,order,receipt.payment_id)
  }
  const rows = await oceanOrderRequest('check/normal',{order_number:order},credentials,production,fetch,6500,'cancellation')
  if (!rows.length) return false
  // 2 = no such order. Merchant errors (including IP restrictions) and an
  // empty response provide no evidence of failure. Check every returned trade.
  if (rows.length === 1 && rows[0].payment_results === '2' && !rows[0].payment_id) return true
  if (!rows.every(matches)) return false
  const open = rows.filter(row => !['0','15'].includes(row.payment_results) || !['0','1'].includes(row.auth_status))
  if (!open.length) return true
  if (open.length !== 1 || !production || open[0].auth_status !== '0' ||
      !['-1','14'].includes(open[0].payment_results) || !open[0].payment_id) return false
  return closePendingTrade(credentials,order,open[0].payment_id)
}
