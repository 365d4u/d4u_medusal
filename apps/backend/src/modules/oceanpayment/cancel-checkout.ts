import { configuredPaymentOptions } from '../../lib/payment-connections'
import { decimal, equal, seal } from '../payment-shared/security'
import { isOcean80000Details, isOceanPendingPreauthQuery, isOceanVoidedPreauthQuery, oceanFinality } from '../payment-shared/ocean-finality'
import { recordOceanNotice } from '../payment-shared/native-receipts'
import { closePendingTrade, planCredentials, plans } from './installments'
import { verifyStoredNotification } from './protocol'
import { oceanOrderRequest, signedOceanAbsence, signedOceanInterfaceBlocked } from './order-api'

type Fields = Record<string,string>
type Credentials = { account: string; terminal: string; code: string }
export type OceanResult = 'paid' | 'pending_or_authorized' | 'closed' | 'not_found' | 'uncertain'
export const retiredOcean = (result:OceanResult) => result==='closed' || result==='not_found'

export async function cancelOceanOrder(credentials: Credentials, order: string, currency: string, amount: string,
  production: boolean, options: { send?: typeof fetch; timeout?: number; closePending?: boolean; trade?:string; pendingTrade?:string
    retirement?:boolean; onPaid?:(row:Fields)=>Promise<void> } = {}):Promise<OceanResult> {
  const send = options.send ?? fetch
  let rows:Fields[]
  try {
    rows = await oceanOrderRequest('check/normal',{order_number:order},credentials,production,send,options.timeout ?? 6500,'cancellation')
    if (!rows.length) return 'uncertain'
    if (options.retirement && rows.some(row=>isOcean80000Details(row.payment_details))) return 'uncertain'
    if (signedOceanAbsence(rows,currency,amount)) {
      if (rows[0].payment_results==='14' && (options.trade || options.pendingTrade)) return 'uncertain'
      return 'not_found'
    }
    if (rows.some(row=>signedOceanInterfaceBlocked(row,currency,amount)
      ? Boolean(options.trade && row.payment_id && options.trade!==row.payment_id)
      : (!row.payment_id || row.order_currency!==currency || decimal(row.order_amount)!==amount ||
          (options.trade && options.trade!==row.payment_id)))) return 'uncertain'
  } catch { return 'uncertain' }
  // Cutover cannot discard a preauthorization or paid/approved trade. Only a
  // signed, unapproved 14 or non-80000 pending -1 with auth_status=0 can be
  // closed via closePendingTrade in this path; signed interface-blocked 17 with
  // empty/0 auth_status is already terminal declined.
  if (options.retirement && rows.some(row=>!signedOceanInterfaceBlocked(row,currency,amount) &&
      (row.auth_status!=='0' || !['0','15','14','-1'].includes(row.payment_results)))) return 'uncertain'
  const sales=rows.filter(row=>oceanFinality('query',row)==='captured')
  if (sales.length) {
    for (const row of sales) await options.onPaid?.(row)
    return 'paid'
  }
  // A failed sibling trade cannot retire a known open authorization.
  if (options.pendingTrade && !rows.some(row=>row.payment_id===options.pendingTrade)) return 'uncertain'
  const isProtectedRow = (row: Fields) =>
    isOceanPendingPreauthQuery(row) || isOcean80000Details(row.payment_details)
  const open=rows.filter(row=>
    isProtectedRow(row) || (
      !signedOceanInterfaceBlocked(row,currency,amount) &&
      !isOceanVoidedPreauthQuery(row) &&
      (!['0','15'].includes(row.payment_results) || row.auth_status !== '0')
    )
  )
  if (!open.length) return 'closed'
  if (open.length!==1 || (!production && !options.trade) || options.closePending===false || open[0].auth_status!=='0' ||
      isOcean80000Details(open[0].payment_details) || !['-1','14'].includes(open[0].payment_results)) return 'pending_or_authorized'
  return await closePendingTrade(credentials,order,open[0].payment_id,send,production?'production':'sandbox') ? 'closed' : 'uncertain'
}

// Preserve the signed query unchanged for verification when Medusa authorizes.
// Its projection uses sale authType 0 only after a signed query proves a debit.
export function queryReceipt(row:Fields, binding:Fields) {
  return {...row,query_evidence:row,payment_status:'1',payment_authType:'0',
    methods:binding.method,notice_type:'transaction',response_type:'1'}
}

export async function cancelOceanCheckout(data:Record<string,unknown>, secret:string, receipt?:Fields,
  closePending=true, retirement=false):Promise<OceanResult> {
  const binding=data.binding as Fields
  if (!binding?.session_id || !equal(String(data.seal || ''),seal(binding,secret))) return 'uncertain'
  const plan=plans.find(p=>p.method===binding.method)
  const apple=binding.method==='ApplePay'
  if (plan ? !binding.trade_id : !apple && binding.method!=='Credit Card') return 'uncertain'
  const options=plan ? null : await configuredPaymentOptions(apple ? 'applepay' : 'ocean', {
    database_url:process.env.DATABASE_URL!,session_secret:secret,runtime_config:true,
    account:'',terminal:'',secure_code:'',applepay_terminal:'',applepay_secure_code:'',environment:'',
  },data)
  // Before sandbox support all signed installment bindings were production-only.
  const production=plan ? (binding.environment ?? 'production')==='production' : options?.environment==='production'
  const credentials=plan ? planCredentials(plan,process.env,production?'production':'sandbox') : {account:options!.account,
    terminal:apple && options!.applepay_terminal || options!.terminal,
    code:apple && options!.applepay_secure_code || options!.secure_code}
  const order=binding.order_number || binding.ocean_order_number || binding.session_id
  if (receipt && receipt.payment_status==='-1') {
    try {
      verifyStoredNotification(receipt,credentials.account,credentials.terminal,credentials.code)
      if (receipt.order_number!==order || receipt.order_currency!==binding.currency ||
          decimal(receipt.order_amount)!==binding.amount || (plan && receipt.payment_id!==binding.trade_id)) return 'uncertain'
    } catch { return 'uncertain' }
  }
  const authorized=receipt && ['1','3'].includes(receipt.payment_authType) && receipt.payment_status==='-1'
  const result=await cancelOceanOrder(credentials,order,binding.currency,binding.amount,production,{
    trade:binding.trade_id,pendingTrade:receipt?.payment_status==='-1' ? receipt.payment_id : undefined,
    closePending:closePending && !authorized,
    retirement,onPaid:retirement?undefined:async row=>{await recordOceanNotice(process.env.DATABASE_URL!,binding,queryReceipt(row,binding))},
  })
  if (result==='not_found' && authorized) return 'uncertain'
  return result
}
