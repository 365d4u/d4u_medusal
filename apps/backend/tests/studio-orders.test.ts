import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decode } from 'jsonwebtoken'
import { flowStudioOrders, flowStudioOrderDetail } from '../src/adapters/flow-studio-orders'
import { accountService } from '../src/modules/customer-account/account'
import { accountFixture } from './account-fixture'
import { fixture } from './customization-fixture'

const email = 'buyer+test@example.test'
// Never inherit a real deployment secret in these mocked transports.
delete process.env.FLOW_STUDIO_ORDERS_TOKEN
const row = {
  ID: 'CD001', 'Customer ID': 'CUS001', 'PRODUCT NAME': 'Ring',
  STATU_TS: '<b>In production</b>', 'TOTAL PRICE': '205.50', 'ALREADY PAID': 40,
  'PRODUCT PIC': [{url: 'https://example.test/tracker.png'}],
  'REFERENCE PIC': [{url: 'https://img.365d4u.cn/ring.jpg'}],
  'customer info': 'private', '2nd_paylink': 'private', record_id: 'private',
}
const read = (products: unknown[]) => flowStudioOrders(email, async () => Response.json({products}))
const detail = (products: unknown[], number = 'CD001') =>
  flowStudioOrderDetail(email, number, async () => Response.json({products}))

test('studio detail: a preview and a status never create history, stage media or payment events', async () => {
  const stages = [
    ['Flat Design in Progress', 'sketch'], ['3D Mock-up in Progress', 'cad'],
    ['3D Mock-up Review & Feedback', 'cad'], ['In Production', 'production'],
    ['Ready for Shipment', 'ready'], ['Shipping in Progress', 'shipping'], ['Delivered', 'delivered'],
    ['Cancelled', null], ['After-Sales: Repair', null], ['Unknown', null], ['', 'production'],
  ]
  for (const [status, stage] of stages) {
    const order = await detail([{...row, STATU_TS:status, 'Product Stage':'生产阶段',
      'FIRST DEPOSIT TIME':'2026-01-01', 'TOTAL PRICE':null, 'ALREADY PAID':'', flat_design:[]}])
    assert.ok(order)
    assert.equal(order.current_stage, stage)
    assert.equal(order.balance_cents, null)
    assert.equal(order.shipment, null)
    assert.deepEqual(order.galleries, [])
    assert.deepEqual(order.stage_updates, {})
    assert.deepEqual(order.payments, [])
  }
  assert.equal((await detail([{...row,'ALREADY PAID':0}]))?.balance_cents,20550)
  assert.equal((await detail([{...row,'ALREADY PAID':300}]))?.balance_cents,0)
})

test('studio detail: allowlisted fields only, no cross-order or conflicting-owner reads', async () => {
  const url = 'https://img.365d4u.cn/sketch.jpg'
  const video = 'https://img.365d4u.cn/movie.mp4'
  const product = {...row, flat_design:[url, {url}, 'https://user@img.365d4u.cn/secret.jpg',
    'https://example.test/tracker.jpg', 'javascript:alert(1)', 'https://img.365d4u.cn/1.svg'],
    '3d_design':[{url:video,type:'video/mp4'}], storefront_detail:{
      stage_updates:{sketch:'2026-01-11',cad:'2026-02-30',internal:'2026-01-12'},
      payments:[{amount:'40',paid_at:'2026-01-11T12:00:00Z',id:'private'}, {amount:-50,paid_at:'2026-01-11'}],
      shipment:{carrier:'Carrier',tracking_number:'12345',shipped_at:'bad',tracking_url:'private'},
    }}
  assert.deepEqual(await detail([{...row,ID:'CD002'},product]),{
    ...(await read([row]))[0], current_stage:'production', balance_cents:16550,
    galleries:[{kind:'sketch',media:[{type:'image',url}]},{kind:'cad',media:[{type:'video',url:video}]}],
    stage_updates:{sketch:'2026-01-11'},payments:[{amount_cents:4000,paid_at:'2026-01-11T12:00:00Z'}],
    shipment:{carrier:'Carrier',tracking_number:'12345',shipped_at:null,estimated_delivery:null},
  })
  assert.equal(await detail([product],'CD002'),null)
  await assert.rejects(detail([product,{...row,ID:'CD002','Customer ID':'CUS002'}]),{code:'STUDIO_ORDER_OWNER_CONFLICT'})
})

test('studio: compatibility request is server-owned, bounded and projects only display fields', async () => {
  const orders = await flowStudioOrders(email, async (url, options) => {
    assert.equal(String(url),'https://flow.365d4u.cn/en_products?email=buyer%2Btest%40example.test')
    assert.equal(options?.cache,'no-store')
    assert.equal(options?.redirect,'error')
    assert.deepEqual(options?.headers,{Accept:'application/json'})
    assert.ok(options?.signal)
    return Response.json({products:[row,{...row,ID:' #cd001 '}]})
  })
  assert.deepEqual(orders,[{
    order_no:'CD001', title:'Ring', status:'In production',
    preview_url:'https://img.365d4u.cn/ring.jpg', total_cents:20550, paid_cents:4000,
  }])
  assert.deepEqual(await read([]),[])
  const [missing] = await read([{...row,'ALREADY PAID':'','TOTAL PRICE':null,'REFERENCE PIC':'javascript:alert(1)'}])
  assert.equal(missing.paid_cents,null)
  assert.equal(missing.total_cents,null)
  assert.equal(missing.preview_url,null)
})

test('studio: conflicting owners, missing ownership and upstream failures never become an empty success', async () => {
  for (const owner of ['CUS002',null]) {
    await assert.rejects(read([row,{...row,'Customer ID':owner}]),{code:'STUDIO_ORDER_OWNER_CONFLICT'})
  }
  for (const response of [new Response('failed',{status:502}),new Response('{'),Response.json({}),
    new Response(' '.repeat(2*1024*1024+1))]) {
    await assert.rejects(flowStudioOrders(email,async()=>response),{code:'STUDIO_ORDERS_UNAVAILABLE'})
  }
  await assert.rejects(flowStudioOrders(email,async()=>{throw new Error(email)}),{message:'STUDIO_ORDERS_UNAVAILABLE'})
})

test('studio: authenticated reads post only the verified email and selected number, with no fallback', async t => {
  process.env.FLOW_STUDIO_ORDERS_TOKEN = 'unit-test-only'
  t.after(() => { delete process.env.FLOW_STUDIO_ORDERS_TOKEN })
  const calls: unknown[] = []
  const request: typeof fetch = async (url, options) => {
    assert.equal(String(url),'https://flow.365d4u.cn/api/integrations/storefront/studio-orders')
    assert.equal(options?.method,'POST')
    assert.equal(new Headers(options.headers).get('authorization'),'Bearer unit-test-only')
    assert.equal(options.redirect,'error')
    calls.push(JSON.parse(String(options.body)))
    return Response.json({products:[row]})
  }
  await flowStudioOrders(email,request)
  assert.equal((await flowStudioOrderDetail(email,'CD001',request))?.balance_cents,16550)
  assert.deepEqual(calls,[{email},{email,order_no:'CD001'}])
  for (const status of [401,409,503]) {
    let count = 0
    await assert.rejects(flowStudioOrderDetail(email,'CD001',async()=>{
      count++
      return Response.json({},{status})
    }),{code:status===409?'STUDIO_ORDER_OWNER_CONFLICT':'STUDIO_ORDERS_UNAVAILABLE'})
    assert.equal(count,1)
  }
})

test('studio: only verified sessions can query their mailbox and native order numbers take priority', async t => {
  const {pg,draft} = await fixture()
  t.after(()=>pg.close())
  const f = await accountFixture(pg,'local-only')
  const user = f.users[0]
  user.has_account = true
  const seen: string[] = []
  const service = accountService({...f.deps,studioOrders: async mailbox => {
    seen.push(mailbox)
    return read([row,{...row,ID:'CD002'}])
  }})
  const family = (token: string) => (decode(token) as {app_metadata:{d4u_family_id:string}}).app_metadata.d4u_family_id
  await f.deps.native.writePassword(user.id,user.email,'OldPass123')
  const untrusted = await service.login({email:user.email,password:'OldPass123'})
  await assert.rejects(service.studioOrders(user.id,'unknown'),{code:'SESSION_REVOKED'})
  for (const value of [undefined,family(untrusted.access_token)]) {
    await assert.rejects(service.studioOrders(user.id,value),{code:'STUDIO_EMAIL_VERIFICATION_REQUIRED'})
  }
  assert.deepEqual(seen,[])
  await service.requestOtp({email:user.email},'local')
  const verified = await service.verifyOtp({email:user.email,code:f.messages.at(-1)!.code})
  const session = family(verified.access_token)
  const native = await draft({customer_id:user.id,customer_email:user.email})
  const other = await draft()
  await pg.query("UPDATE d4u_custom_order SET order_no='#cd001' WHERE id=$1",[native.id])
  await pg.query("UPDATE d4u_custom_order SET order_no='CD002' WHERE id=$1",[other.id])
  const {orders} = await service.studioOrders(user.id,session)
  assert.deepEqual(orders.map(o=>o.order_no),['CD002'])
  assert.deepEqual(seen,[user.email])
  await service.requestOtp({email},'local')
  const second = await service.verifyOtp({email,code:f.messages.at(-1)!.code})
  const secondFamily = family(second.access_token)
  await assert.rejects(service.studioOrders(user.id,secondFamily),{code:'SESSION_REVOKED'})
  const result = await service.studioOrders(second.customer.id,secondFamily)
  assert.deepEqual(result.orders.map(o=>o.order_no),['CD001','CD002'])
  assert.deepEqual(seen,[user.email,email])
  const reader = accountService({...f.deps, studioOrderDetail:async (mailbox, number) => {
    assert.equal(mailbox,user.email)
    return detail([row,{...row,ID:'CD002'}],number)
  }})
  await assert.rejects(reader.studioOrder(user.id,undefined,'CD002'),{code:'STUDIO_EMAIL_VERIFICATION_REQUIRED'})
  await assert.rejects(reader.studioOrder(user.id,secondFamily,'CD002'),{code:'SESSION_REVOKED'})
  await assert.rejects(reader.studioOrder(user.id,session,'CD001'),{code:'STUDIO_ORDER_NOT_FOUND'})
  await assert.rejects(reader.studioOrder(user.id,session,'CD003'),{code:'STUDIO_ORDER_NOT_FOUND'})
  assert.equal((await reader.studioOrder(user.id,session,'CD002')).order.order_no,'CD002')
  const inFlight = accountService({...f.deps, studioOrders:async () => {
    await service.logout({all_devices:true},user.id)
    return read([row])
  }})
  await assert.rejects(inFlight.studioOrders(user.id,session),{code:'SESSION_REVOKED'})
})
