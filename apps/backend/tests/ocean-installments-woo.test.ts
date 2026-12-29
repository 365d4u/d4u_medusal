import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fundsSchema } from '../src/modules/payment-shared/schema'
import { recordEvidence } from '../src/modules/payment-shared/evidence'
import { PGlite } from '@electric-sql/pglite'
import { GET, POST } from '../src/api/webhooks/woo-legacy/[gateway]/route'
import {
  availablePlans, planCredentials, closePendingInstallment, installmentItems, installmentRequest, plans, sendTrade, verifyPlanIdentity,
} from '../src/modules/oceanpayment/installments'
import { RESPONSE_FIELDS } from '../src/modules/oceanpayment/protocol'
import { database, sha256 } from '../src/modules/payment-shared/security'

const credentials = { account: 'fixture', terminal: 'test', code: 'offline' }
test('installment cancellation requires a confirmed close for the bound trade', async () => {
  const order = 'order_fixture', trade = 'trade_fixture'
  const respond = (orderNumber: string, details: string): typeof fetch => async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/gateway/service/auth')
    const request = new URLSearchParams(String(init?.body))
    assert.equal(request.get('payment_id'), trade)
    assert.equal(request.get('order_number'), order)
    assert.equal(request.get('payment_authType'), '4')
    const reply = { account: credentials.account, terminal: credentials.terminal, payment_id: trade,
      order_number: orderNumber, payment_status: '1', payment_details: details }
    const signValue = sha256(Object.values(reply).join('') + credentials.code)
    return new Response('<response>' + Object.entries({ ...reply, signValue })
      .map(([key, value]) => `<${key}>${value}</${key}>`).join('') + '</response>')
  }
  const close = (number: string, details: string) => closePendingInstallment(credentials, order, trade, respond(number, details))
  assert.equal(await close(order, '80103:closed'), true)
  assert.equal(await close('', '50009:closed'), true)
  assert.equal(await close('other', '80103:closed'), false)
  assert.equal(await close(order, 'pending'), false)
})

const input = {
  id: 'cart_fixture', method: '', amount: '12.01', currency_code: 'usd',
  email: 'customer@example.test', ip: '127.0.0.1', storefront: 'https://store.invalid',
  backUrl: 'https://store.invalid/return', noticeUrl: 'https://api.invalid/notice',
  address: { first_name: 'A', last_name: 'B', address_1: '1 Main', city: 'New York', country_code: 'us', province: 'NY', postal_code: '10001', phone: '+12125552345' },
}
for (const plan of plans) {
  const gateway = plan.method.toLowerCase()
  const env = {
    [plan.prefix + '_ACCOUNT']: credentials.account,
    [plan.prefix + '_TERMINAL']: credentials.terminal,
    [plan.prefix + '_SECURE_CODE']: credentials.code,
    ['OCEAN_' + plan.method.toUpperCase() + '_ENABLED']: 'true',
  }
  test(plan.method + ' eligibility, exact item totals and verified redirect', async () => {
    const native = 'OCEAN_' + plan.method.toUpperCase()
    assert.deepEqual(planCredentials(plan,env),credentials)
    assert.deepEqual(planCredentials(plan,{...env,[native+'_ACCOUNT']:'native',[native+'_TERMINAL']:' ',
      [native+'_SECURE_CODE']:'new'}),{account:'native',terminal:credentials.terminal,code:'new'})
    const ocean = { enabled: true, environment: 'production' }
    assert.deepEqual(availablePlans(ocean, env).map(p => p.id), [plan.id])
    assert.deepEqual(availablePlans({ ...ocean, environment: 'sandbox' }, env), [])
    assert.deepEqual(availablePlans(ocean, { ...env, [plan.prefix + '_TERMINAL']: '' }), [])
    const items = installmentItems({
      items: [{ id: 'ring', title: 'Ring', quantity: 2, total: '10.01', tax_total: '0.21' }],
      shipping_total: '2.00',
    }, true)
    const fields: Record<string,string> = installmentRequest(credentials, input, plan.method, input.address, items)
    assert.deepEqual(Object.keys(fields).filter(k => k.startsWith('ship_')), [])
    assert.equal(fields.productPrice, '5.00,5.01')
    assert.equal(JSON.parse(fields.itemList)['2'].type, '4')
    for (const amount of ['12.00','12.02','2.01','25.00']) {
      const lines=JSON.parse(installmentRequest(credentials,{...input,amount},plan.method,input.address,items).itemList)
      assert.equal(Array.isArray(lines),false)
      assert.equal(Object.values<any>(lines).reduce((sum,row)=>sum+Math.round(Number(row.price)*100)*Number(row.quantity),0),Math.round(Number(amount)*100))
    }
    assert.throws(() => installmentRequest(credentials, { ...input, currency_code: 'cad' }, plan.method, input.address, items), /market/)
    const approval = 'https://secure.oceanpayment.com/approve'
    const respond = (pay_url: string) => async (_url:unknown,init?:RequestInit) => {
      const form=new URLSearchParams(String(init?.body))
      assert.deepEqual([...form.keys()].filter(k => k.startsWith('ship_')), [])
      assert.equal(form.get('billing_address'), input.address.address_1)
      const reply = { account: fields.account, terminal: fields.terminal, order_number: input.id,
        order_currency: 'USD', order_amount: input.amount, order_notes: '', payment_id: 'trade-1',
        pay_url, pay_results: '1', pay_details: 'ok' }
      const signValue = sha256(Object.values(reply).join('') + credentials.code)
      return new Response('<response>' + Object.entries({ ...reply, signValue })
        .map(([key, value]) => '<' + key + '>' + value + '</' + key + '>').join('') + '</response>')
    }
    assert.deepEqual(await sendTrade(fields, credentials.code, respond(approval)), {
      paymentId: 'trade-1', approval_url: approval,
    })
    await assert.rejects(sendTrade(fields, credentials.code, respond('https://elsewhere.invalid')), /destination/)
    const binding = { method: plan.method, trade_id: 'trade-1' }
    const notice = { methods: plan.method, payment_id: 'trade-1', response_type: '1', notice_type: 'transaction' }
    verifyPlanIdentity(plan.method, binding, notice)
    assert.throws(() => verifyPlanIdentity(plan.method, binding, { ...notice, payment_id: 'other' }), /mismatch/)
  })

  test('Woo ' + gateway + ' returns are read-only and repeated signed webhook receipts settle once', async t => {
    const previous = process.env
    process.env = { ...previous, ...env, DATABASE_URL: 'postgres://woo-' + gateway + '-fixture', WOO_INVOICE_LINKS_ENABLED: 'true' }
    const pg = new PGlite()
    const pool = database(process.env.DATABASE_URL!)
    t.after(async () => { process.env = previous; await pool.end(); await pg.close() })
    t.mock.method(pool, 'connect', async () => ({
      release() {},
      query: async (sql: string, args?: unknown[]) => {
        const result = await pg.query(sql, args)
        return { rows: result.rows, rowCount: result.rows.length }
      },
    }))
    await pg.exec(readFileSync('../../scripts/sql/woo-payment-links.sql', 'utf8'))
    await pg.exec(`CREATE TABLE d4u_content_record (key text PRIMARY KEY, payload jsonb, deleted_at timestamptz, updated_at timestamptz);
      INSERT INTO d4u_content_record VALUES ('order:100123','{"currency":"USD","total_amount":"12.01","status":"wc-pending"}');`)
    const ref = plan.method[0] + '100123-' + 'a'.repeat(20)
    await pg.query(`INSERT INTO d4u_woo_payment_link(order_number,key_hash,token,amount,deferred_ref,deferred_id)
      VALUES (100123,'test',$1,12.01,$2,'trade-1')`, ['b'.repeat(64), ref])
    const data: Record<string, string> = {
      account: credentials.account, terminal: credentials.terminal, order_number: ref,
      order_currency: 'USD', order_amount: input.amount, payment_id: 'trade-1',
      notice_type: 'transaction', payment_status: '1', payment_authType: '0',
    }
    data.signValue = sha256(RESPONSE_FIELDS.map(k => data[k] ?? '').join('') + credentials.code)
    const invoke = async (method: 'GET' | 'POST', name: string, body = data) => {
      const headers: Record<string,string> = {}
      const res: any = {
        setHeader(k: string, v: string) { headers[k] = v },
        status(n: number) { this.code = n; return this },
        type() { return this }, send(value: string) { this.value = value },
        sendStatus(n: number) { this.code = n },
        redirect(n: number, path: string) { this.code = n; this.path = path },
      }
      await (method === 'GET' ? GET : POST)({
        method, params: { gateway: name }, query: body, body: Buffer.from(new URLSearchParams(body).toString()),
        scope: { resolve: () => ({ warn() {}, execute: (key: string, run: () => unknown) => {
          assert.equal(key, 'woo-bill:100123')
          return run()
        } }) },
      } as any, res)
      if (method === 'POST') assert.equal(headers['Cache-Control'], 'no-store')
      return res
    }
    assert.equal((await invoke('GET', gateway)).code, 405)
    assert.equal((await invoke('POST', gateway, { ...data, signValue: '' })).code, 400)
    const returned = await invoke('GET', gateway + '-return')
    assert.equal(returned.code, 303)
    assert.match(returned.path, /^\/pay\/inv_/)
    const bill = async () => (await pg.query<{payload: any}>("SELECT payload FROM d4u_content_record WHERE key='order:100123'")).rows[0].payload
    assert.equal((await bill()).status, 'wc-pending')
    assert.equal((await invoke('POST', gateway)).value, 'receive-ok')
    const saved = await bill()
    assert.equal(saved.status, 'wc-processing')
    assert.equal(saved.payment_method, plan.woo)
    assert.equal((await invoke('POST', gateway)).code, 200)
    assert.deepEqual(await bill(), saved)
    assert.equal((await pg.query('SELECT * FROM d4u_woo_receipt')).rows.length, 1)
    // Converted invoices share the same one-winner ledger with native debits.
    for (const sql of fundsSchema) await pg.query(sql)
    await pg.exec(`CREATE TABLE payment(payment_collection_id text,captured_at timestamptz,deleted_at timestamptz);
      UPDATE d4u_content_record SET payload='{"currency":"USD","total_amount":"12.01","status":"wc-pending","medusa_invoice_id":"ord"}'`)
    const invoice = {display_id:100123,created_by:'api:woo-bill',token:'b'.repeat(64),order_id:'ord',
      payment_collection_id:'pc',amount:'12.01',currency_code:'usd'}
    await pg.query("INSERT INTO d4u_content_record VALUES ('invoice:100123',$1)",[{...invoice,token:'wrong'}])
    assert.equal((await invoke('POST',gateway)).code,400)
    await pg.query("UPDATE d4u_content_record SET payload=$1 WHERE key='invoice:100123'",[invoice])
    const native = () => pg.transaction(tx=>recordEvidence(tx,{family:'paypal',id:'native-capture',targetType:'invoice',
      targetRef:'ord',session:'payses_native',amount:1201n,currency:'USD'}))
    const nativeFirst = gateway==='klarna'
    if (nativeFirst) assert.equal(await native(),'allocated')
    assert.equal((await invoke('POST',gateway)).code,200)
    assert.equal((await invoke('POST',gateway)).code,200)
    if (!nativeFirst) assert.equal(await native(),'unallocated_extra_capture')
    assert.equal((await bill()).legacy_receipt_review,true)
    assert.equal((await bill()).status,nativeFirst?'wc-pending':'wc-processing')
    const evidence=await pg.query("SELECT session_id,allocation_status FROM d4u_payment_gateway_evidence ORDER BY allocation_status")
    assert.deepEqual(evidence.rows,[
      {session_id:nativeFirst?'payses_native':'woo:100123',allocation_status:'allocated'},
      {session_id:nativeFirst?'woo:100123':'payses_native',allocation_status:'unallocated_extra_capture'},
    ])
    process.env.WOO_INVOICE_LINKS_ENABLED = 'false'
    assert.equal((await invoke('POST', gateway)).code, 200)
    process.env.WOO_LEGACY_WEBHOOKS_ENABLED = 'false'
    assert.equal((await invoke('POST', gateway)).code, 404)
  })
}
