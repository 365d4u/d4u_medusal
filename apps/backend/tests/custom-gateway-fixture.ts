import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { createCustomPaymentGateway } from '../src/adapters/custom-payment-gateway'
import { encryptConnections, decryptConnections, environmentConnections } from '../src/lib/payment-connections'
import type { Row } from '../src/modules/customization/store'

export const billing = { email: 'payer@example.test', first_name: 'Ada', last_name: 'Test', address_1: 'One Test Street', phone: '123456', country_code: 'US', province: 'NY' }
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const json = (value: unknown) => Response.json(value)
const tags = (data: Row) => Object.entries(data).map(([key,value]) => '<' + key + '>' + value + '</' + key + '>').join('')
const xml = (data: Row | Row[]) => new Response('<response>' + (Array.isArray(data)
  ? data.map(row => '<paymentInfo>' + tags(row) + '</paymentInfo>').join('') : tags(data)) + '</response>')
export function protocolFixture(probe: (path: string) => Promise<void> = async () => {}, startingRevision = 1,
  origins: { storefront?: string; backend?: string } = { storefront: 'https://store.example.test', backend: 'https://api.example.test' }) {
  let revision = startingRevision
  const encryption = 'fixture-only-encryption'
  const config = (rev: number) => ({ ...environmentConnections({}), revision: rev,
    paypal: { enabled: true, environment: 'sandbox' as const, app_name: 'fixture', client_id: 'client-' + rev,
      client_secret: 'secret-' + rev, webhook_id: 'webhook-' + rev },
    ocean: { enabled: true, environment: 'sandbox' as const, account: '100000', terminal: 'card-' + rev, secure_code: 'c-' + rev, public_key: 'embedded-card-key' },
    applepay: { enabled: true, terminal: 'apple-' + rev, secure_code: 'a-' + rev } })
  const versions = [0,1,2].map(v => encryptConnections(config(v), encryption))
  const orders = new Map<string, Row>(), refunds = new Map<string, Row>()
  const oceanOrders = new Map<string, Row | Row[]>()
  const operations: string[] = []
  const calls = { declineCapture:false, paypal404:'', missingPaymentInfo:false, failSession: false, loseRefundResponse: false, pendingRefund: false, rejectRefund: false, refundHttpStatus: 0, oceanRefundCode: '02', forgedQuery: false }
  const signed = (fields: Row, keys: string[], secret: string) => sha(keys.map(k => fields[k] ?? '').join('') + secret)
  const capture = (order: Row, id = 'CAP-' + order.id) => {
    const unit = order.purchase_units[0]
    order.status = 'COMPLETED'
    unit.payments ??= { captures: [] }
    const saved = unit.payments.captures.find(c => c.id === id)
    if (saved) return saved
    const receipt = { id, status: 'COMPLETED', amount: { ...unit.amount }, create_time: new Date().toISOString() }
    unit.payments.captures.push(receipt)
    return receipt
  }
  const paypalNotice = (orderId: string, captureId?: string) => {
    const order = orders.get(orderId)!
    const body = { event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { ...capture(order, captureId), supplementary_data: { related_ids: { order_id: order.id } }, custom_id: order.purchase_units[0].custom_id } }
    return { body, headers: { 'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://api-m.sandbox.paypal.com/test-cert',
      'paypal-transmission-id':'fixture-message','paypal-transmission-time':'2026-12-09T00:00:00Z','paypal-transmission-sig': createHmac('sha256', 'fixture-callback').update(JSON.stringify(body)).digest('hex') } }
  }
  const oceanNotice = (fields: Row, id: string, extra: Row = {}) => {
    const rev = Number(fields.terminal.split('-')[1])
    const code = fields.methods === 'ApplePay' ? config(rev).applepay.secure_code : config(rev).ocean.secure_code
    const body: Row = { ...fields, payment_id: id, payment_authType: '0', payment_status: '1', payment_details: 'OK', ...extra }
    body.signValue = signed(body, ['account','terminal','order_number','order_currency','order_amount','order_notes',
      'card_number','payment_id','payment_authType','payment_status','payment_details','payment_risk'], code)
    return { body, headers: {} }
  }
  const transport: typeof fetch = async (url, init) => {
    assert.ok(init?.signal, 'Every remote operation requires a deadline')
    const path = new URL(String(url)).pathname
    operations.push(path)
    await probe(path)
    const headers = new Headers(init?.headers)
    if (String(url).startsWith('https://test-query.oceanpayment.com/')) {
      const f = Object.fromEntries(new URLSearchParams(String(init?.body)))
      const code = (f.terminal.startsWith('apple-') ? 'a-' : 'c-') + f.terminal.split('-')[1]
      if (path.endsWith('check/normal')) {
        assert.equal(f.signValue, signed(f, ['account','terminal','order_number'], code))
        if (calls.missingPaymentInfo) return xml({result:'empty'})
        const found = oceanOrders.get(f.order_number)
        const rows = found ? (Array.isArray(found) ? found : [found]) : []
        const keys = ['account','terminal','order_number','order_currency','order_amount','order_sourceUrl','payment_id','payment_results','payment_dateTime','auth_status']
        return xml(rows.map(row => ({ ...row, signValue: row.querySignature ?? (calls.forgedQuery ? 'unsigned' : signed(row, keys, code).toUpperCase()) })))
      }
      if (path.endsWith('applyRefund')) {
        assert.equal(f.signValue, signed(f, ['account','terminal','payment_id','refund_number','refund_type','refund_amount','refund_description'], code))
        const r = { account: f.account, terminal: f.terminal, payment_id: f.payment_id, refund_id: 'OR-' + f.refund_number,
          refund_number: f.refund_number, refund_results: calls.oceanRefundCode, refund_description: 'Accepted' }
        refunds.set(r.refund_number, r)
        return xml({ ...r, signValue: signed(r, ['account','terminal','payment_id','refund_id','refund_number','refund_results','refund_description'], code) })
      }
      if (path.endsWith('queryRefund')) {
        assert.equal(f.signValue, signed(f, ['account','terminal','refund_id','refund_number'], code))
        const r = { ...refunds.get(f.refund_number), refund_check: '00', refund_description: 'Refunded' }
        return xml({ ...r, signValue: calls.forgedQuery ? 'invalid' : signed(r, ['account','terminal','refund_id','refund_number','refund_check','refund_description'], code) })
      }
      throw new Error('Unexpected Oceanpayment route')
    }
    assert.equal(new URL(String(url)).hostname, 'api-m.sandbox.paypal.com')
    if (path.endsWith('/token')) {
      const basic = Buffer.from(headers.get('Authorization')!.slice(6), 'base64').toString()
      assert.match(basic, /^client-(\d):secret-\1$/)
      return json({ access_token: 'token-' + basic.at(-1), expires_in: 1200 })
    }
    const rev = Number(headers.get('Authorization')!.at(-1))
    const data = init?.body ? JSON.parse(String(init.body)) : {}
    if (path.endsWith('verify-webhook-signature')) {
      assert.equal(data.webhook_id, 'webhook-' + rev)
      return json({ verification_status: data.transmission_sig === createHmac('sha256','fixture-callback').update(JSON.stringify(data.webhook_event)).digest('hex') ? 'SUCCESS' : 'FAILURE' })
    }
    if (path === '/v2/checkout/orders') {
      assert.equal(data.intent,'CAPTURE')
      const key = headers.get('PayPal-Request-Id')!
      assert.ok(key.length <= 38)
      const id = 'PP-' + key
      const order = orders.get(id) ?? { id, revision: rev, status: 'APPROVED', payment_source: data.payment_source,
        purchase_units: [{ ...data.purchase_units[0], payee: { merchant_id: 'merchant-' + rev } }],
        links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=' + id }] }
      orders.set(id, order)
      if (calls.failSession) throw new Error('sensitive fixture gateway error')
      return json(order)
    }
    if (path.includes('/checkout/orders/')) {
      if (calls.paypal404) return Response.json({name:calls.paypal404},{status:404})
      const order = orders.get(path.split('/')[4])!
      assert.equal(order.revision, rev)
      if (path.endsWith('/capture') && calls.declineCapture)
        return Response.json({details:[{issue:'INSTRUMENT_DECLINED'}]},{status:422})
      if (path.endsWith('/capture')) capture(order)
      return json(order)
    }
    if (path.endsWith('/refund')) {
      const id = 'PR-' + headers.get('PayPal-Request-Id')
      assert.ok(data.custom_id)
      if (calls.refundHttpStatus) return Response.json({ name: 'UNPROCESSABLE_ENTITY',
        details: [{ issue: 'REFUND_TIME_LIMIT_EXCEEDED', description: 'private merchant note' }] }, { status: calls.refundHttpStatus })
      const found = refunds.get(id) ?? { id, links: [{ rel: 'up', href: new URL(path.slice(0, -7), String(url)).href }], status: calls.rejectRefund ? 'FAILED' : calls.pendingRefund ? 'PENDING' : 'COMPLETED', ...data }
      refunds.set(id, found)
      if (calls.loseRefundResponse) { calls.loseRefundResponse = false; throw new Error('lost refund response') }
      return json(found)
    }
    if (path.includes('/payments/refunds/')) return json(refunds.get(path.split('/').pop()!))
    throw new Error('Unexpected PayPal route')
  }
  const gateway = createCustomPaymentGateway({ transport, async assertEnabled() {}, connections: async v => decryptConnections(versions[v ?? revision], encryption),
    ...origins })
  return { gateway, orders, oceanOrders, refunds, operations, calls, paypalNotice, oceanNotice, rotate: () => { revision = 2 } }
}
