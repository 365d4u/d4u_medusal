import { businessEnvironment } from '../modules/payment-shared/environment'
import { database } from '../modules/payment-shared/security'

const alerts = {
  extra_capture: ['red','重复扣款 · 请核对流水'],
  captured_order_pending: ['red','已扣款 · 订单尚未完成'],
  manual_resolution_required: ['red','已收款 · 请人工核对入账'],
  invoice_posting_failed: ['red','账单已收款 · 入账失败'],
  unallocated_needs_refund: ['red','支付卡未入账 · 请核对退款'],
  manual_review: ['orange','支付状态需人工复核'],
  dispute: ['red','PayPal 争议状态变更'],
  refunded: ['blue','PayPal 外部退款'],
  reversed: ['red','PayPal 撤单'],
  webhook_5xx: ['orange','支付回调异常','五分钟内至少三次回调服务错误'],
  gateway_connection: ['orange','支付网关连接异常','五分钟内至少三次网关超时或连接失败'],
} as const
type Kind = keyof typeof alerts
const channels = new Map(Object.entries({
  paypal:'PayPal', paypal_ppcp:'PayPal', paypal_paypal:'PayPal',
  ocean:'Oceanpayment', ocean_card:'Oceanpayment 银行卡', ocean_applepay:'Oceanpayment Apple Pay',
  oceanpayment_oceanpayment:'Oceanpayment 银行卡', 'oceanpayment-applepay_oceanpayment':'Oceanpayment Apple Pay',
  klarna:'Klarna', 'oceanpayment-klarna_oceanpayment':'Klarna',
  afterpay:'Afterpay', 'oceanpayment-afterpay_oceanpayment':'Afterpay',
}))
const paypalEvents = new Map(Object.entries({
  'CUSTOMER.DISPUTE.CREATED':'争议已创建', 'CUSTOMER.DISPUTE.UPDATED':'争议已更新',
  'CUSTOMER.DISPUTE.RESOLVED':'争议已解决', 'PAYMENT.CAPTURE.REFUNDED':'已退款',
  'PAYMENT.CAPTURE.REVERSED':'已撤单',
}))
type Details = {
  ref?: string | number
  email?: string
  amount?: string | number
  currency?: string
  channel?: string
  transaction?: string
  session?: string
  event?: string
}
const cooldown = new Map<string, number>()
const windows = new Map<string, number[]>()
const requests = new Map<string,number[]>()
const windowMs=300_000
// Bound per-provider samples in high-throughput workers.
export function gatewaySample(channel:string) {
  if (!enabled()) return
  const times=requests.get(channel) ?? []
  const now=Date.now()
  while (times.length && (times[0]<=now-windowMs || times.length>=1000)) times.shift()
  times.push(now)
  requests.set(channel,times)
}
const enabled = () => process.env.PAYMENT_ALERT_FEISHU_ENABLED === 'true' &&
  !!process.env.PAYMENT_ALERT_FEISHU_CHAT_ID?.trim()
const api = 'https://open.feishu.cn/open-apis/'
let token: { id:string; secret:string; expires:number; pending:Promise<string> } | undefined

async function post(url:string, body:unknown, bearer?:string) {
  const response = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{'Content-Type':'application/json',...(bearer && {Authorization:'Bearer '+bearer})},
    body:JSON.stringify(body)})
  if (!response.ok) throw new Error('Payment alert unavailable')
  const data = await response.json()
  if ((data.code ?? data.StatusCode) !== 0) throw new Error('Payment alert rejected')
  return data
}

function tenantToken(id:string,secret:string) {
  if (token && token.id===id && token.secret===secret && token.expires>Date.now()) return token.pending
  const pending = post(api+'auth/v3/tenant_access_token/internal',{app_id:id,app_secret:secret}).then(data=>{
    if (!data.tenant_access_token) throw new Error('Missing token')
    if (token?.pending===pending) token.expires=Date.now()+Math.max(0,Number(data.expire)-60)*1000
    return String(data.tenant_access_token)
  }).catch(error=>{
    if (token?.pending===pending) token=undefined
    throw error
  })
  token={id,secret,expires:Date.now()+5000,pending}
  return pending
}

async function send(card:ReturnType<typeof message>) {
  const env=process.env
  const receive_id=env.PAYMENT_ALERT_FEISHU_CHAT_ID!.trim()
  const hook=env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL?.trim()
  if (hook) return post(hook,{msg_type:'interactive',card})
  for (const prefix of ['PAYMENT_ALERT_FEISHU','FEISHU','DAILY_FEISHU']) {
    const id=env[prefix+'_APP_ID']?.trim(), secret=env[prefix+'_APP_SECRET']?.trim()
    if (!id || !secret) continue
    const bearer=await tenantToken(id,secret)
    return post(api+'im/v1/messages?receive_id_type=chat_id',{receive_id,msg_type:'interactive',content:JSON.stringify(card)},bearer)
  }
}

// Select individual reconciliation fields only. Never interpolate gateway errors,
// payer input, raw response bodies, return URLs or arbitrary event properties.
function safe(value:unknown, email=false) {
  const raw=String(value ?? '').trim()
  if (!raw || /^(-+|null|undefined|NaN|Infinity)$/i.test(raw) || /^(?!d4u_)[A-Za-z0-9_-]{43}$/.test(raw)) return ''
  for (const [name,secret] of Object.entries(process.env)) {
    if (secret && secret.length>=6 && /(?:SECRET|SECURE_CODE|WEBHOOK_URL|ACCESS_TOKEN)$/.test(name) && raw.includes(secret)) return ''
  }
  if (/(?:access_token|(?:^|\b)(?:inv|pay|irt|rt|pt|wc_order|mo)_|[a-f0-9]{64}|secret|secure_code|cvv)/i.test(raw)) return ''
  // Do not discard valid long processor identifiers such as date-based
  // Ocean references. Exclude potential PANs, including embedded numbers.
  for (const [match] of raw.matchAll(/(?:\d[ .-]?){13,19}/g)) {
    const digits=match.replace(/\D/g,'')
    const checksum=[...digits].reverse().reduce((total,n,i)=>{
      const value=Number(n)*(i%2?2:1)
      return total+(value>9?value-9:value)
    },0)
    if (checksum%10===0) return ''
  }
  if (email) return /^[^\s<>/\\?#=&:]+@[^\s<>/\\?#=&:]+$/.test(raw) ? raw : ''
  return /^[\w.:-]{1,160}$/.test(raw) ? raw : ''
}

function message(kind:Kind,d:Details,now:number) {
  const env=process.env
  const label=env.PAYMENT_ALERT_ENV_LABEL?.replace(/^\[|\]$/g,'').toUpperCase()
  const tag=label && /^[A-Z0-9_-]{1,24}$/.test(label) ? label :
    businessEnvironment()==='production' && !/test|staging|localhost/i.test(env.STOREFRONT_URL ?? '') ? 'PROD' : 'TEST'
  let admin='https://madmin.365d4u.com'
  try {
    const url=new URL(env.ADMIN_PUBLIC_URL || admin)
    if (['https:','http:'].includes(url.protocol)) admin=url.origin
  } catch { /* Use the public admin origin. */ }
  const [template,title,description]=alerts[kind]
  const technical=kind==='webhook_5xx' || kind==='gateway_connection'
  const ref=technical ? '' : safe(d.ref)
  const transaction=technical ? '' : safe(d.transaction)
  const channel=safe(d.channel)
  const lines:string[]=[]
  function line(label:string,value?:string) {
    if (value) lines.push(label+'  '+value)
  }
  if (!technical) {
    line('业务单号',ref)
    line('客户邮箱',safe(d.email,true))
    const amount=safe(d.amount), currency=safe(d.currency).toUpperCase()
    if (/^\d+(?:\.\d+)?$/.test(amount) && /^[A-Z]{3}$/.test(currency)) {
      const [whole,fraction='']=amount.split('.')
      line('金额',whole+'.'+fraction.padEnd(2,'0')+' '+currency)
    }
  }
  line('渠道',channels.get(channel.toLowerCase().replace(/^pp_/,'')) ?? channel)
  line('网关流水',transaction)
  if (!technical) {
    const event=safe(d.event)
    line('事件',paypalEvents.get(event) ?? event)
  }
  line('触发说明',description)
  line('北京时间',new Date(now+8*3600_000).toISOString().slice(0,19).replace('T',' ')+' UTC+8')
  const target=ref || transaction
  const url=admin+'/app/payment-bills'+(target ? '?q='+encodeURIComponent(target) : '')
  return {
    header:{template,title:{tag:'plain_text',content:'['+tag+'] '+title}},
    elements:[
      {tag:'div',text:{tag:'plain_text',content:lines.join('\n')}},
      {tag:'action',actions:[{tag:'button',type:'primary',text:{tag:'plain_text',content:'查看交易与账单'},url}]},
    ],
  }
}

// Enrichment runs outside the payment transaction on the existing pool. A
// missing historic contact or a failed lookup must not suppress the alert.
async function enrich(d:Details) {
  if (!process.env.DATABASE_URL || (!d.session && !d.transaction)) return d
  const result=await database(process.env.DATABASE_URL).query(`SELECT e.psp_transaction_id, e.target_ref,
    e.gateway_family, e.amount_minor, e.currency_code, c.contact_json->>'email' AS email,
    c.provider_id, s.data->>'invoice_number' AS invoice, s.data->>'email' AS session_email,
    i.customer_email, i.payment_card_id, i.intent_no, i.custom_order_id, o.display_id, card.card_no
    FROM (SELECT $1::text AS session_id) a
    LEFT JOIN d4u_payment_gateway_evidence e ON e.business_env=$2 AND
      (CASE WHEN $3::text IS NOT NULL THEN e.psp_transaction_id=$3 AND e.gateway_family=$4
        ELSE e.session_id=a.session_id END)
    LEFT JOIN d4u_payment_contact c ON c.session_id=coalesce(a.session_id,e.session_id) AND c.business_env=$2
    LEFT JOIN payment_session s ON s.id=coalesce(a.session_id,e.session_id)
    LEFT JOIN d4u_custom_payment_intent i ON i.intent_no=coalesce(a.session_id,e.session_id)
    LEFT JOIN d4u_custom_payment_card card ON card.id=i.payment_card_id
    LEFT JOIN order_cart oc ON e.target_type='storefront_checkout' AND oc.cart_id=e.target_ref AND oc.deleted_at IS NULL
    LEFT JOIN "order" o ON o.id=coalesce(oc.order_id,CASE WHEN e.target_type='invoice' THEN e.target_ref END)
    ORDER BY (e.allocation_status='allocated') DESC LIMIT 1`,[d.session,businessEnvironment(),d.transaction,d.channel?.includes('paypal')?'paypal':'ocean'])
  const r=result.rows[0]
  if (!r) return d
  return {...d,ref:r.invoice ?? r.display_id ?? r.card_no ?? r.payment_card_id ?? r.custom_order_id ?? r.target_ref ?? d.ref ?? r.intent_no,
    email:r.email || d.email || r.session_email || r.customer_email,
    transaction:d.transaction ?? r.psp_transaction_id,channel:r.provider_id ?? d.channel ?? r.gateway_family,
    currency:d.currency ?? r.currency_code,amount:d.amount ?? (r.amount_minor && (Number(r.amount_minor)/100).toFixed(2))}
}

function muted(kind:Kind) {
  return process.env.PAYMENT_ALERT_FEISHU_MUTED_KINDS?.split(',').some(value=>value.trim()===kind)
}

// A native webhook can race the browser return. Recheck after both workflows
// have had time to commit, without holding a connection or blocking checkout.
async function stillPending(session:string) {
  const {rows}=await database(process.env.DATABASE_URL!).query(`SELECT 1 FROM d4u_storefront_checkout_attempt a
    LEFT JOIN order_cart oc ON oc.cart_id=a.cart_id AND oc.deleted_at IS NULL
    WHERE a.payment_session_id=$1 AND a.deleted_at IS NULL AND a.order_id IS NULL
      AND a.state<>'completed' AND a.recovery_status='pending' AND oc.order_id IS NULL LIMIT 1`,[session])
  return rows.length>0
}

export function paymentAlert(kind:Kind, key:string, details:Details) {
  if (!enabled() || muted(kind)) return
  const now=Date.now(), id=kind+':'+key
  if ((cooldown.get(id) ?? 0)>now) return
  for (const [k,until] of cooldown) {
    if (until>now && cooldown.size<10000) break
    cooldown.delete(k)
  }
  cooldown.set(id,now+600_000)
  const deliver=()=>enrich(details).catch(()=>details).then(data=>send(message(kind,data,now))).catch(()=>{})
  const session=details.session
  if (kind==='captured_order_pending' && session && process.env.DATABASE_URL) {
    setTimeout(()=>{
      if (!enabled() || muted(kind)) return
      void stillPending(session).then(pending=>{
        if (pending) void deliver()
        else cooldown.delete(id)
      }).catch(()=>cooldown.delete(id))
    },60_000).unref()
  } else void deliver()
}

export function paymentFailure(kind:'webhook_5xx'|'gateway_connection',channel:string) {
  if (!enabled()) return
  const key=kind+':'+channel, now=Date.now()
  const times=(windows.get(key) ?? []).filter(t=>now-t<windowMs).slice(-999)
  times.push(now)
  windows.set(key,times)
  const total=kind==='gateway_connection' ? requests.get(channel)?.length ?? 0 : 0
  if (times.length>=3 && times.length>=total*0.2) paymentAlert(kind,channel,{channel})
}
