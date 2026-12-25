import { businessEnvironment } from '../modules/payment-shared/environment'
import { database } from '../modules/payment-shared/security'

const reasons = {
  extra_capture: '同一笔业务出现额外扣款，请核对流水',
  captured_order_pending: '已扣款，订单尚未完成',
  manual_resolution_required: '已收款，需人工核对入账',
  invoice_posting_failed: '账单已有收款证据，入账失败',
  unallocated_needs_refund: '支付卡未入账，请人工核对退款',
  manual_review: '支付状态需人工复核',
  dispute: 'PayPal 争议状态变更',
  refunded: 'PayPal 外部退款',
  reversed: 'PayPal 撤单',
  webhook_5xx: '五分钟内至少三次回调服务错误',
  gateway_connection: '五分钟内至少三次网关超时或连接失败',
}
type Kind = keyof typeof reasons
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

async function send(text:string) {
  const env=process.env
  const receive_id=env.PAYMENT_ALERT_FEISHU_CHAT_ID!.trim()
  const hook=env.PAYMENT_ALERT_FEISHU_WEBHOOK_URL?.trim()
  if (hook) return post(hook,{msg_type:'text',content:{text}})
  for (const prefix of ['PAYMENT_ALERT_FEISHU','FEISHU','DAILY_FEISHU']) {
    const id=env[prefix+'_APP_ID']?.trim(), secret=env[prefix+'_APP_SECRET']?.trim()
    if (!id || !secret) continue
    const bearer=await tenantToken(id,secret)
    return post(api+'im/v1/messages?receive_id_type=chat_id',{receive_id,msg_type:'text',content:JSON.stringify({text})},bearer)
  }
}

// Select individual reconciliation fields only. Never interpolate gateway errors,
// payer input, raw response bodies, return URLs or arbitrary event properties.
function safe(value:unknown, email=false) {
  const raw=String(value ?? '')
  if (!raw || /^(?!d4u_)[A-Za-z0-9_-]{43}$/.test(raw)) return '-'
  for (const [name,secret] of Object.entries(process.env)) {
    if (secret && secret.length>=6 && /(?:SECRET|SECURE_CODE|WEBHOOK_URL|ACCESS_TOKEN)$/.test(name) && raw.includes(secret)) return '-'
  }
  if (/(?:access_token|(?:^|\b)(?:inv|pay|irt|rt|pt|wc_order)_|secret|secure_code|cvv)/i.test(raw)) return '-'
  // Do not discard valid long processor identifiers such as date-based
  // Ocean references. Exclude potential PANs, including embedded numbers.
  for (const [match] of raw.matchAll(/(?:\d[ .-]?){13,19}/g)) {
    const digits=match.replace(/\D/g,'')
    const checksum=[...digits].reverse().reduce((total,n,i)=>{
      const value=Number(n)*(i%2?2:1)
      return total+(value>9?value-9:value)
    },0)
    if (checksum%10===0) return '-'
  }
  if (email) return /^[^\s<>/\\?#=&:]+@[^\s<>/\\?#=&:]+$/.test(raw) ? raw : '-'
  return /^[\w.:-]{1,160}$/.test(raw) ? raw : '-'
}

function message(kind:Kind,d:Details) {
  const env=process.env
  const label=env.PAYMENT_ALERT_ENV_LABEL?.replace(/^\[|\]$/g,'').toUpperCase()
  const tag=label && /^[A-Z0-9_-]{1,24}$/.test(label) ? label :
    businessEnvironment()==='production' && !/test|staging|localhost/i.test(env.STOREFRONT_URL ?? '') ? 'PROD' : 'TEST'
  let admin='https://madmin.365d4u.com'
  try {
    const url=new URL(env.ADMIN_PUBLIC_URL || admin)
    if (['https:','http:'].includes(url.protocol)) admin=url.origin
  } catch { /* Use the public admin origin. */ }
  return ['['+tag+'] '+kind+' '+reasons[kind],
    '业务单号 '+safe(d.ref),'客户邮箱 '+safe(d.email,true),'金额 '+safe(d.amount)+' '+safe(d.currency),
    '渠道 '+safe(d.channel),'网关流水 '+safe(d.transaction),
    ...(d.event ? ['事件 '+safe(d.event)] : []),admin+'/app/payment-bills'].join('\n')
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

export function paymentAlert(kind:Kind, key:string, details:Details) {
  if (!enabled()) return
  const now=Date.now(), id=kind+':'+key
  if ((cooldown.get(id) ?? 0)>now) return
  for (const [k,until] of cooldown) {
    if (until>now && cooldown.size<10000) break
    cooldown.delete(k)
  }
  cooldown.set(id,now+600_000)
  void enrich(details).catch(()=>details).then(data=>send(message(kind,data))).catch(()=>{})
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
