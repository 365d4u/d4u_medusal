import { createHmac } from 'node:crypto'
import { depositBillNumber, depositFields, depositSql } from '../lib/deposit-bill'
import type { Connection, Row } from '../modules/customization/store'
import { formatCentsToMajorString } from '../shared/contracts'

const robot = /^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+$/

function plain(raw: unknown, max = 250) {
  const text = typeof raw==='string' ? raw.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,' ').trim() : ''
  const chars = Array.from(text)
  return chars.length > max ? chars.slice(0,max-1).join('')+'…' : text || '未填写'
}

export function depositCard(row: Row, origin: string) {
  const d = depositFields(row)
  const date = new Date(row.paid_at)
  const beijing = date.toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'})
  const utc = date.toISOString().slice(0,19).replace('T',' ')
  const amount = formatCentsToMajorString(Math.round(Number(row.gross)*100))
  const number = depositBillNumber(row)
  const url = origin + '/app/payment-bills?source=self_serve_deposit&q=' + encodeURIComponent(row.number ? number : d.custom_order_no)
  const lines = [
    '订单号  '+number,
    '实付定金  '+amount+' '+row.info.currency_code.toUpperCase(),
    '支付方式  '+d.payment_method_label,
    '参考款式  '+plain(d.reference_product_title)+'  ·  SKU '+plain(d.reference_product_sku),
    '姓名  '+plain(row.info.customer_name), '邮箱  '+plain(d.customer_email), '电话  '+plain(d.customer_phone),
    '首选联系方式  '+plain(d.preferred_contact), '材质  '+plain(d.metal_preference), '尺寸  '+plain(d.size_note),
    '定制需求  '+plain(d.customization_notes,400),
    '北京时间  '+beijing, 'UTC  '+utc,
  ]
  return {
    msg_type:'interactive',
    card:{
      header:{template:'green',title:{tag:'plain_text',content:'收到新的高定自助定金'}},
      elements:[
        {tag:'div',text:{tag:'plain_text',content:lines.join('\n')}},
        {tag:'action',actions:[{tag:'button',type:'primary',text:{tag:'plain_text',content:'查看收款详情'},url}]},
      ],
    },
  }
}

export function feishuSender(db: Connection, env: NodeJS.ProcessEnv, transport: typeof fetch = fetch) {
  const url = env.CUSTOM_ORDER_FEISHU_WEBHOOK_URL?.trim()
  if (!url) return null
  // Match the complete configured URL before parsing can normalize credentials,
  // alternate ports, path traversal or backslashes. Never follow a redirect.
  if (!robot.test(url)) throw new Error('Invalid custom order notification destination')
  const consoleUrl = env.STAFF_CONSOLE_ORIGIN?.trim().replace(/\/$/,'')
  if (!consoleUrl || !URL.canParse(consoleUrl) || new URL(consoleUrl).origin!==consoleUrl || !consoleUrl.startsWith('https://'))
    throw new Error('Invalid staff console address')
  const secret = env.CUSTOM_ORDER_FEISHU_WEBHOOK_SECRET
  return async (event: {event_key:string;payload_json:Row}) => {
    const {order_id,capture_id} = event.payload_json
    if (!order_id || !capture_id || event.event_key!=='feishu-deposit:'+order_id) return 'INVALID_OUTBOX_PAYLOAD'
    const {rows:[row]} = await db.query(depositSql('notice'),[order_id,capture_id])
    if (!row) return 'SUPPRESS_LEDGER_REVIEW'
    const timestamp = Math.floor(Date.now()/1000).toString()
    const signature = secret ? {timestamp,sign:createHmac('sha256',timestamp+'\n'+secret).update('').digest('base64')} : {}
    const body = JSON.stringify({...depositCard(row,consoleUrl),...signature})
    // Do not propagate request errors, response text, credentials or the hook URL.
    try {
      const response = await transport(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body,redirect:'error',signal:AbortSignal.timeout(8000)})
      if (!response.ok) {
        await response.body?.cancel()
        return 'HTTP_'+response.status
      }
      const result = await response.json() as { code?: number; StatusCode?: number }
      return result?.code===0 || result?.StatusCode===0 ? null : 'FEISHU_REJECTED'
    } catch {
      return 'DELIVERY_UNCONFIRMED'
    }
  }
}
