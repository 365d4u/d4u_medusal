import { StartRejected, type StartTrace } from '../payment-shared/start-trace'
import { gatewayFetch, gatewayRead } from '../payment-shared/gateway-budget'
import { validatePaymentEmail } from '../../shared/contracts/card-payment-contact'
import { oceanXml } from './protocol'
import { decimal, equal, sha256 } from '../payment-shared/security'
import { oceanHostedSessionFields } from './session'

export const plans = [
  { id:'pp_oceanpayment-klarna_oceanpayment', method:'Klarna', label:'Klarna', woo:'oceanpayment_klarana', prefix:'WOO_KLARNA' },
  { id:'pp_oceanpayment-afterpay_oceanpayment', method:'Afterpay', label:'Cash App Afterpay', woo:'oceanpayment_afterpay', prefix:'WOO_AFTERPAY' },
] as const
type Plan = typeof plans[number]
type Credentials = {account:string; terminal:string; code:string}
export const installmentProvider = (id:string) => plans.find(p => p.id === id)

type Environment = 'sandbox' | 'production'
// Only production may fall back to legacy Woo credentials.
// Turning off checkout must not disable verification of an outstanding payment.
export function planCredentials(plan:Plan, env = process.env, environment:Environment = 'production'): Credentials {
  const read = (suffix:string) => {
    const value = env['OCEAN_'+plan.method.toUpperCase()+'_'+suffix]
    return environment !== 'production' || value?.trim() ? value : env[plan.prefix+'_'+suffix]
  }
  const account = read('ACCOUNT'), terminal = read('TERMINAL'), code = read('SECURE_CODE')
  if (!account?.trim() || !terminal?.trim() || !code?.trim()) throw new Error('Missing installment terminal')
  return {account, terminal, code}
}
export function availablePlans(ocean:{enabled:boolean; environment:string}, env = process.env) {
  const {environment} = ocean
  if (!ocean.enabled || (environment !== 'production' && environment !== 'sandbox')) return []
  return plans.filter(p => {
    if (env['OCEAN_'+p.method.toUpperCase()+'_ENABLED'] !== 'true') return false
    try { planCredentials(p,env,environment); return true } catch { return false }
  }).map(({id,label}) => ({id,label,enabled:true}))
}

type Item = {type:'1'|'4'; title:string; sku:string; quantity:number; cents:number; tax:number}
const amount = (cents:number) => (cents/100).toFixed(2)
const minor = (value:unknown) => Math.round(Number(value)*100)

// Medusa cart totals already include line discounts and tax. Invoices are
// fixed-price items. Never take prices or shipping fees from the browser.
export function installmentItems(order:any, cart = false): Item[] {
  const items:Item[] = order.items.map((line:any) => ({
    type:'1', title:String(line.title || line.product_title || '365D4U Jewelry'),
    sku:String(line.variant?.sku || line.variant_sku || line.id), quantity:Number(line.quantity),
    cents:cart ? minor(line.total) : minor(line.unit_price)*Number(line.quantity),
    tax:cart ? minor(line.tax_total ?? 0) : 0,
  }))
  if (cart && minor(order.shipping_total)>0) items.push({type:'4',title:'Shipping',sku:'shipping',quantity:1,
    cents:minor(order.shipping_total),tax:minor(order.shipping_tax_total ?? 0)})
  return items
}

export function installmentLines(items:Item[], total:string, method:Plan['method']) {
  const rows:Record<string,string>[] = [], products:string[][] = []
  let sum = 0
  const target = minor(total)
  if (!Array.isArray(items) || !Number.isSafeInteger(target) || target<=0 || amount(target)!==total || total.length>10)
    throw new Error('Invalid installment items')
  const subtotal = items.reduce((n,item)=>n+item.cents,0)
  if (!Number.isSafeInteger(subtotal) || !items.some(item=>item.type==='1')) throw new Error('Invalid installment items')
  // Distribute discounts/partial payments across the original lines. Cumulative
  // rounding conserves every cent without negative prices or unsupported row types.
  if (subtotal>target) {
    let running=0, allocated=0
    items=items.map(item=>{
      running+=item.cents
      const next=Number((BigInt(running)*BigInt(target)+BigInt(Math.floor(subtotal/2)))/BigInt(subtotal))
      const cents=next-allocated
      allocated=next
      return {...item,cents,tax:Math.min(cents,Math.round(item.tax*target/subtotal))}
    })
  } else if (subtotal<target) {
    items=[...items,{type:'4',title:'Shipping and adjustments',sku:'adjustment',quantity:1,cents:target-subtotal,tax:0}]
  }
  for (const {type,title,sku,quantity,cents,tax} of items) {
    if (!['1','4'].includes(type) || !title || !sku || !Number.isSafeInteger(quantity) || quantity<1 ||
        !Number.isSafeInteger(cents) || !Number.isSafeInteger(tax) || tax<0 || cents<tax)
      throw new Error('Invalid installment item')
    sum += cents
    const unit = Math.floor(cents/quantity), extra = cents % quantity
    const rate = cents>tax ? (tax*100/(cents-tax)).toFixed(2) : '0.00'
    let remaining = tax
    // Split a discounted line when one unit price cannot represent its exact total.
    for (const [count,price] of [[quantity-extra,unit],[extra,unit+1]]) {
      if (!count) continue
      const groupTax = price===unit ? Math.round(tax*count/quantity) : remaining
      remaining -= groupTax
      const cleanMerchantText = (value: string, max: number, fallback: string) =>
        Array.from(
          value
            .replace(/[\uD800-\uDFFF]/g, ' ')
            .replace(/\p{Extended_Pictographic}|[\u2600-\u27BF\uFE0F\u200D]/gu, ' ')
            .replace(/[\x00-\x1f\x7f"'<>\\&;|%]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        ).slice(0, max).join('').trim() || fallback
      const cleanTitle = cleanMerchantText(title, 255, '365D4U Jewelry')
      const cleanSku = cleanMerchantText(sku, 100, 'bundle')
      rows.push({type,title:cleanTitle,sku:cleanSku,quantity:String(count),price:amount(price),total_amount:amount(price*count),
        taxRate:rate,taxPrice:amount(groupTax),
        ...(method==='Klarna' ? {image_url:'',product_url:'',remark:''} : {})})
      if (type==='1') products.push([cleanTitle.replace(/,/g,' ').replace(/\s+/g,' ').trim() || '365D4U Jewelry',
        cleanSku.replace(/,/g,' ').replace(/\s+/g,' ').trim() || 'bundle',String(count),amount(price)])
    }
  }
  if (!products.length || sum!==target) throw new Error('Invalid installment items')
  if (rows.length>100) return installmentLines([{type:'1',title:'365D4U Jewelry',sku:'bundle',quantity:1,cents:target,tax:0}],total,method)
  const fields:Record<string,string> & {itemList:string} = {itemList:JSON.stringify({...rows})}
  for (const [i,key] of ['productName','productSku','productNum','productPrice'].entries()) {
    fields[key] = products.map(p=>p[i]).join(',')
    if (Array.from(fields[key]).length > (i===2 ? 50 : 500))
      return {...fields,productName:'365D4U Jewelry',productSku:'bundle',productNum:'1',productPrice:total}
  }
  return fields
}

export function installmentRequest(credentials:Credentials, input:Parameters<typeof oceanHostedSessionFields>[1],
  method:Plan['method'], _shipping:Record<string,string>, items:Item[]) {
  if (validatePaymentEmail(input.email) !== null) throw new Error('Invalid installment email')
  const email = String(input.email).trim()
  const base = oceanHostedSessionFields(credentials, {...input,email,method})
  if (base.billing_country!=='US' || base.order_currency!=='USD') throw new Error('Unsupported installment market')
  return {...base,...installmentLines(items,base.order_amount,method),pay_website:new URL(input.storefront).origin+'/',
    pages:'0'}
}

const redirectKeys = ['account','terminal','order_number','order_currency','order_amount','order_notes','payment_id','pay_url','pay_results','pay_details']
const gatewayOrigin = (environment:Environment) => environment === 'production'
  ? 'https://secure.oceanpayment.com' : 'https://test-secure.oceanpayment.com'
// https://dev.oceanpayment.com/en/docs/response-code/payment/
// Only allow documented request-validation codes to establish a pre-trade
// failure. In particular, 20061/20062 indicate a possible existing payment.
function validationCode(n:number) {
  return (n>=20001 && n<=20025) || (n>=20044 && n<=20060) || (n>=20063 && n<=20072) ||
    (n>=20081 && n<=20090) || n===20092 || n===20316 || (n>=20260 && n<=20280) ||
    n===20300 || (n>=10000 && n<=10005) || (n>=30001 && n<=30012) || (n>=30014 && n<=30018)
}

function responseCode(reply:Record<string,string>) {
  // Discard all free text, including error_info. Only accept a numeric
  // prefix there when it follows the gateway's "code:description" format.
  const values=[reply.error_code,reply.pay_details,reply.payment_details]
  if (reply.error_info?.includes(':')) values.push(reply.error_info)
  const codes=values.map(v=>/^(\d{4,5})(?=:|$)/.exec(v?.trim())?.[1]).filter(Boolean)
  if (new Set(codes).size!==1) return
  const code=codes[0]
  if (!code) return
  if (validationCode(Number(code)) || ['0000','20061','20062','29999','30013','80000','80003','80014'].includes(code)) return code
}

export function verifyRedirect(xml:string, request:Record<string,string>, code:string, environment:Environment = 'production',
  trace?:StartTrace) {
  if (trace) trace.reason='invalid_xml'
  const reply=oceanXml(xml)
  const fail=(reason:StartTrace['reason'],message:string):never=>{
    if (trace) trace.reason=reason
    throw new Error(message)
  }
  const status=trace?.httpStatus??200
  const issue=responseCode(reply)
  if (trace) {
    trace.reason='invalid_response'
    trace.upstreamCode=issue
    trace.hasPaymentId=!!reply.payment_id?.trim()
  }
  const noTrade=!reply.payment_id?.trim() && !reply.pay_url?.trim() && !reply.payment_status &&
    !reply.payment_results && (!reply.pay_results || reply.pay_results==='0')
  // Validation errors can precede the signed redirect envelope. A duplicate
  // (20061/20062), unknown response or a contradictory binding is not proof of absence.
  const validation=validationCode(Number(issue))
  const bound=['account','terminal','order_number','order_currency','order_notes']
  if (bound.some(k=>reply[k]!==undefined && request[k]!==reply[k]) ||
      (reply.order_amount!==undefined && decimal(reply.order_amount)!==request.order_amount))
    fail('binding_mismatch','Installment session mismatch')
  if (reply.signValue || !noTrade) {
    if (![...redirectKeys,'signValue'].every(k=>typeof reply[k]==='string') ||
        !/^[a-f0-9]{64}$/i.test(reply.signValue) ||
        !equal(sha256(redirectKeys.map(k=>reply[k]).join('')+code),reply.signValue.toLowerCase()))
      fail('invalid_signature','Invalid installment signature')
  }
  const signedFailure=reply.signValue && reply.pay_results==='0' && !reply.error_code &&
    !reply.payment_details && !reply.error_info && !/^\d/.test(reply.pay_details.trim())
  if (noTrade && (validation || signedFailure)) {
    if (trace) trace.reason='rejected'
    throw new StartRejected()
  }
  if (status!==200 || validation || reply.pay_results!=='1' || !reply.payment_id?.trim())
    fail('invalid_response','Installment session unavailable')
  if (trace) trace.reason='invalid_destination'
  const url = new URL(reply.pay_url)
  if (url.protocol!=='https:' || url.origin!==gatewayOrigin(environment) || url.username || url.password)
    throw new Error('Invalid installment destination')
  if (trace) trace.reason=undefined
  return {paymentId:String(reply.payment_id),approval_url:String(reply.pay_url)}
}

const rejectedHttp=(status:number)=>[400,401,403,404,405,413,414,415,422].includes(status)
async function gatewayRequest(operation:'sendTrade'|'auth', fields:Record<string,string>, send:typeof fetch,
  environment:Environment,trace?:StartTrace) {
  const response = await gatewayFetch('ocean',send,gatewayOrigin(environment)+'/gateway/service/'+operation, {method:'POST',redirect:'error',
    ...(operation==='sendTrade' && {headers:{'Content-Type':'application/x-www-form-urlencoded'}}),
    body:new URLSearchParams(fields),
    signal:AbortSignal.timeout(operation==='auth'?8000:20000)})
  if (trace) {
    if (response.status!==200) trace.reason='http_error'
    trace.httpStatus=response.status
    trace.stage='response'
  }
  if (response.status!==200 && (operation!=='sendTrade' || !rejectedHttp(response.status))) {
    throw new Error('Installment gateway unavailable')
  }
  if (!response.body) {
    if (rejectedHttp(response.status)) throw new StartRejected()
    throw new Error('Installment gateway unavailable')
  }
  const reader = response.body.getReader(), chunks:Buffer[] = []
  let size = 0
  for (;;) {
    const {done,value} = await gatewayRead('ocean',reader.read())
    if (done) break
    size += value.byteLength
    if (size>65536) { await reader.cancel(); throw new Error('Oversized installment response') }
    chunks.push(Buffer.from(value))
  }
  const body=Buffer.concat(chunks).toString('utf8')
  if (rejectedHttp(response.status) && /^(?:bad request|unauthorized|forbidden|not found|method not allowed|unsupported media type|unprocessable entity)?$/i.test(body.trim()))
    throw new StartRejected()
  return body
}

export async function sendTrade(fields:Record<string,string>, code:string, send = fetch, environment:Environment = 'production',
  trace:StartTrace={stage:'sendTrade'}) {
  trace.stage='sendTrade'
  return verifyRedirect(await gatewayRequest('sendTrade',fields,send,environment,trace),fields,code,environment,trace)
}

// Only the exact pending trade from the signed checkout binding can be closed.
// An expired local session or an HTTP 200 alone does not retire a payable trade.
export async function closePendingTrade(credentials:Credentials, order:string, trade:string, send = fetch, environment:Environment = 'production') {
  if (!order || !trade || order.length>50 || trade.length>50) return false
  const {account,terminal,code} = credentials
  const prefix = account+terminal+trade
  let result: Record<string, string>
  try {
    result = oceanXml(await gatewayRequest('auth', {
      account, terminal, payment_id:trade, order_number:order, payment_authType:'4',
      signValue:sha256(prefix+order+'4'+code),
    },send,environment))
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'ocean_close_pending_trade_error',
      order_number: order,
      error_name: error instanceof Error ? error.name : 'UnknownError',
    }))
    return false
  }
  // The gateway may send an empty order_number in the signed close response.
  const validShape = result.account===account && result.terminal===terminal && result.payment_id===trade &&
      (result.order_number===order || result.order_number==='') && result.payment_status==='1' &&
      /^(80103|50009):/.test(result.payment_details) && /^[a-f0-9]{64}$/i.test(result.signValue)
  if (!validShape) {
    console.warn(JSON.stringify({
      event: 'ocean_close_pending_trade_unconfirmed',
      order_number: order,
      payment_status: result.payment_status ?? null,
      payment_details: result.payment_details ? result.payment_details.slice(0, 120) : null,
    }))
    return false
  }
  const signed = equal(result.signValue.toLowerCase(),
    sha256(prefix+result.order_number+result.payment_status+result.payment_details+code))
  if (!signed) {
    console.warn(JSON.stringify({
      event: 'ocean_close_pending_trade_bad_signature',
      order_number: order,
      payment_status: result.payment_status ?? null,
    }))
  }
  return signed
}
export const closePendingInstallment = closePendingTrade

export function matchesPlanReceipt(binding:Record<string,unknown>, receipt:Record<string,unknown>) {
  return plans.some(p=>p.method===binding.method && p.method.toLowerCase()===String(receipt.methods).toLowerCase()) &&
    !!binding.trade_id && receipt.payment_id===binding.trade_id &&
    receipt.response_type==='1' && receipt.notice_type==='transaction'
}

export function verifyPlanIdentity(method:string, binding:Record<string,string>, receipt:Record<string,string>) {
  if (plans.some(p=>p.method===method) && (binding.method!==method || !matchesPlanReceipt(binding,receipt)))
    throw new Error('Installment transaction mismatch')
}
