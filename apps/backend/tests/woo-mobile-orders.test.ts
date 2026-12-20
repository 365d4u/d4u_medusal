import { mobileScope } from './woo-mobile-fixture'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { parseMobileAmount } from '../src/compat/woo-mobile/order-input'
import { WooMobileOrders } from '../src/compat/woo-mobile/orders'
import { nativeOrder } from '../src/lib/woocommerce-contract'

const fee = {id: 0, name: 'Custom pendant', tax_status: 'taxable', tax_class: '', total: '12.90000000'}
const draft = {status: 'auto-draft', currency: 'USD', fee_lines: [fee], customer_id: 0, line_items: [],
  shipping_lines: [], coupon_lines: [], dp: '8', meta_data: [{id: 0, key: '_wc_order_attribution_source_type', value: 'mobile_app'}]}

test('Woo iOS custom fee payloads preserve cents and reject unsupported payment and order fields', () => {
  const {amount} = parseMobileAmount(draft)
  assert.deepEqual(amount.fees, [{id: 1, name: fee.name, total: '12.90', tax_status: 'taxable'}])
  const removed = parseMobileAmount({fee_lines: [{...fee, id: 1, name: null, total: '0.00'}]}, amount)
  assert.equal(removed.amount.fees.length, 0)
  const withEmail = parseMobileAmount({billing:{email:'buyer@example.invalid'}},amount).amount
  assert.equal(parseMobileAmount({billing:{}},withEmail).amount.email,'buyer@example.invalid')
  assert.equal(parseMobileAmount({billing:{email:null}},withEmail).amount.email,'')
  for (const patch of [{currency:'EUR'}, {customer_id: 212}, {status:'completed'}, {set_paid: true}, {fee_lines: [{...fee, total:'12.901'}]},
    {line_items:[{product_id:123}]}, {fee_lines: [{...fee, id:21}]}, {fee_lines:[{...fee, total:'1000001'}]},
    {fee_lines:[{...fee, tax_class:'reduced-rate'}]}, {billing:{city:'London'}}, {meta_data:[{key:'woo_mobile_staff_id', value:'other'}]}]) {
    assert.throws(() => parseMobileAmount({...draft,...patch}))
  }
})

test('PostgreSQL draft sync, submit, staff isolation and retry of interrupted issuance', async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE TABLE d4u_content_record(id text primary key, key text unique, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz);
      CREATE TABLE region(id text primary key, automatic_taxes boolean, deleted_at timestamptz);
      CREATE TABLE "order"(id text PRIMARY KEY, display_id integer, metadata jsonb, deleted_at timestamptz);
      CREATE TABLE d4u_custom_order(medusa_order_id text, deleted_at timestamptz);
      INSERT INTO region(id, automatic_taxes) VALUES ('reg_1', false);
      INSERT INTO d4u_content_record(id,key,payload) VALUES ('store','store','{"region_id":"reg_1"}');`)
    const scope = mobileScope()
    const issued = new Map<string,any>()
    let interrupt = true
    const service = new WooMobileOrders(scope, db, async (_scope, input, actor, requestId, options) => {
      let invoice = issued.get(requestId)
      if (!invoice) {
        invoice = {display_id: 200000 + issued.size}
        issued.set(requestId, invoice)
        assert.equal(actor, 'user_1')
        assert.equal(options?.metadata?.woo_mobile_staff_id, actor)
        assert.equal(options?.suppressEmail, true)
        assert.equal(input.items[0].unit_price, '12.90')
        await db.query('INSERT INTO "order"(id,display_id,metadata) VALUES($1,$2,$3)',
          ['order_'+invoice.display_id,invoice.display_id,JSON.stringify(options?.metadata)])
      }
      if (interrupt) { interrupt = false; throw Error('simulated loss after native order creation') }
      return invoice
    }, async number => ({partial:false, order:{id:Number(number),status:'pending',payment_url:'/invoice'}}))
    const pending = await service.create('user_1', draft, 'form-1')
    assert.ok(Number.isSafeInteger(pending.id))
    const id = String(pending.id)
    assert.equal(pending.payment_url, null)
    assert.equal(issued.size, 0)
    assert.equal((await service.create('user_1', draft, 'form-1')).id, pending.id)
    await assert.rejects(service.create('user_1', {...draft,customer_note:'changed'}, 'form-1'), /different/)
    assert.equal(await service.getDraft('user_2', id), null)
    await assert.rejects(service.update('user_2', id, {status:'pending'}), /Invalid order ID/)
    const addition = {fee_lines:[{...fee,id:1}, {...fee, name:'Engraving',total:'5.00'}]}
    const preview = await service.update('user_1', id, addition)
    assert.equal(preview.total, '17.90')
    assert.equal((await service.update('user_1', id, addition)).total, '17.90')
    const commit = {status:'pending',customer_note:'Gift', fee_lines:[{...fee,id:1},{...fee,id:2,name:'Engraving',total:'5.00'}]}
    await assert.rejects(service.update('user_1', id, commit), /simulated loss/)
    await assert.rejects(service.update('user_1', id, {...commit,customer_note:'late edit'}), /different/)
    const order = await service.update('user_1', id, commit)
    assert.equal(order.id, 200000)
    assert.equal((await service.update('user_1', id, commit)).id, order.id)
    assert.equal((await service.getDraft('user_1', id))?.id, order.id)
    await assert.rejects(service.update('user_1', String(order.id), {status:'completed'}), /Pending payment/)
    await assert.rejects(service.update('user_1', String(order.id), {customer_note:'change'}), /different/)
    assert.equal(issued.size, 1)
    const direct = {...draft,status:'pending'}
    const directOrder = await service.create('user_1', direct, 'direct-1')
    assert.equal((await service.create('user_1', direct, 'direct-1')).id, directOrder.id)
    assert.equal(issued.size, 2)
    await db.exec('UPDATE region SET automatic_taxes=true')
    await assert.rejects(service.create('user_1', direct), /non-taxable/)
  } finally { await db.close() }
})

test('a mobile invoice reads back as named Woo fees including required iOS currency and tax fields', () => {
  const savedFee = {id: 14, name: fee.name, total: '12.90', tax_status: 'taxable'}
  const order = nativeOrder({display_id: 2,currency_code:'usd',total:12.9,
    metadata: {woo_mobile_staff_id:'user_1',woo_mobile_fees:[savedFee]}, items:[{title:fee.name,quantity:1,unit_price:12.9}]},
    {status:'pending'}, {display_id:2,token:'a'.repeat(64),customer_note:'Gift'}, [], 'wc_order_key', 'https://example.invalid')
  assert.equal(order.currency_symbol, '$')
  assert.deepEqual(order.fee_lines[0], {...savedFee,tax_class:'',total_tax:'0.00',taxes:[],meta_data:[]})
  assert.equal(order.line_items.length, 0)
  assert.equal(order.needs_payment, true)
  assert.equal(order.order_key, 'wc_order_key')
  assert.match(order.payment_url, /^https:\/\/example\.invalid\/payit\/2\/wc_order_[A-Za-z0-9]{13}$/)
})
