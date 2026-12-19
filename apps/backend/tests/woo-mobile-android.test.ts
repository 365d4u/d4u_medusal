import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import * as orderDetailRoute from '../src/api/wp-json/wc/v3/orders/[id]/route'
import { saveMobileDraft } from '../src/compat/woo-mobile/order-routes'
import { parseMobileAmount } from '../src/compat/woo-mobile/order-input'
import { WooMobileOrders } from '../src/compat/woo-mobile/orders'

// Woo Android 26.1: OrderCreateEditRepository.createOrUpdateOrder and
// OrderRestClient.toNetworkRequest. Only the initial POST has attribution.
const fee = {id: 0, name: 'Custom ring', total: '19.95', tax_status: 'none'}
const requestBody = {line_items: [], shipping_lines: [], coupon_lines: [], customer_note: '', dp: 8}
const post = {...requestBody, status: 'auto-draft', fee_lines: [fee],
  meta_data: [{key: '_wc_order_attribution_source_type', value: 'mobile_app'}]}

test('Android PUT is registered on the actual Medusa order detail route and requires staff authentication', async () => {
  assert.equal(orderDetailRoute.PUT, saveMobileDraft)
  const previous = process.env.WOO_MOBILE_ENABLED
  process.env.WOO_MOBILE_ENABLED = 'true'
  try {
    const response = {code: 200, setHeader() {}, status(value: number) { this.code = value; return this }, json() {}}
    await orderDetailRoute.PUT({method: 'PUT', headers: {}, params: {id: '200001'}, body: post}, response)
    assert.equal(response.code, 401)
  } finally {
    if (previous === undefined) delete process.env.WOO_MOBILE_ENABLED
    else process.env.WOO_MOBILE_ENABLED = previous
  }
})

test('Android draft POST, fee update, Create PUT and retry issue one invoice under its returned real order number', async () => {
  const db = new PGlite()
  try {
    await db.exec('CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text UNIQUE, payload jsonb, created_at timestamptz, updated_at timestamptz, deleted_at timestamptz)')
    const scope = {resolve: () => ({execute: (_key: string, run: () => unknown) => run()})}
    const realNumber = 200123
    let issued = 0
    const service = new WooMobileOrders(scope, db, async (_scope, invoice, staff, _key, options) => {
      issued++
      assert.equal(staff, 'android-staff')
      assert.equal(options?.suppressEmail, true)
      assert.deepEqual(invoice.items, [{title: 'Handmade ring', quantity: 1, unit_price: '24.95'}])
      return {display_id: realNumber}
    }, async number => ({order: {id:Number(number),number,status:'pending',payment_url:'https://example.invalid/payit/' + number}, partial:false}))
    const draft = await service.create('android-staff', post)
    const draftNumber = String(draft.id)
    const changed = {...requestBody, status:'auto-draft', fee_lines:[{...fee,id:draft.fee_lines[0].id,name:'Handmade ring',total:'24.95'}]}
    assert.equal((await service.update('android-staff',draftNumber,changed)).total, '24.95')
    assert.equal((await service.update('android-staff',draftNumber,changed)).fee_lines.length, 1)
    assert.equal(issued, 0)
    const commit = {...changed, status:'pending'}
    const order = await service.update('android-staff',draftNumber,commit)
    assert.equal(order.id, realNumber)
    assert.equal(order.number, String(realNumber))
    assert.equal((await service.update('android-staff',draftNumber,commit)).id, realNumber)
    assert.equal(issued, 1)
  } finally { await db.close() }
})

test('Android fee deletion sends an explicit null name and the previous amount', () => {
  const {amount} = parseMobileAmount(post)
  const deleted = {fee_lines:[{...fee,id:1,name:null}]}
  assert.deepEqual(parseMobileAmount(deleted,amount).amount.fees, [])
  assert.throws(() => parseMobileAmount({fee_lines:[{id:1,total:'19.95'}]},amount), /name/)
  assert.throws(() => parseMobileAmount({fee_lines:[{...fee,id:7,name:null}]},amount), /Unknown/)
  assert.throws(() => parseMobileAmount({...post,coupon_lines:[{code:'coupon'}]}), /coupons/)
  assert.throws(() => parseMobileAmount({...post,billing:{address_1:'non-empty'}}), /billing email/)
})
