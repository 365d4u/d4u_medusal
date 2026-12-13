import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import loadMedusa from '@medusajs/medusa/loaders/index'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow, createOrderPaymentCollectionWorkflow, createOrderWorkflow, refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { database } from '../src/modules/payment-shared/security'
import { guardedPayPalRefund } from '../src/modules/payment-shared/refund-guard'
import { recordOceanNotice } from '../src/modules/payment-shared/native-receipts'
import { listAdminOrders, orderReportCTE } from '../src/lib/admin-order-report'
import { createInvoice, invoiceRecord } from '../src/lib/invoices'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { ORDER_FILTERS, parseOrderQuery } from '../src/shared/contracts'
import type { Row } from '../src/modules/customization/store'

// Opt in only on a freshly migrated disposable PG17 instance. Never load
// project entry points, email jobs, or any non-local payment providers.
if (process.env.ORDER_CENTER_TEST_PG_DIR) test('PG17 Medusa capture finality and Invoice credit lines', async t => {
  const url = new URL(process.env.DATABASE_URL!)
  assert.equal(url.hostname,'127.0.0.1')
  assert.ok(Number(url.port) > 10000 && !url.search && !url.password)
  assert.equal(url.pathname,'/reads')
  assert.equal(process.env.BUSINESS_ENVIRONMENT,'test')
  const db = database(url.href)
  t.after(async () => { await db.end() })
  const { rows:[identity] } = await db.query(`SELECT current_setting('data_directory') AS directory,
    current_setting('server_version_num')::int AS version, current_database() AS name, inet_server_port() AS port`)
  assert.equal(await realpath(identity.directory),await realpath(process.env.ORDER_CENTER_TEST_PG_DIR!))
  assert.equal(identity.name,'reads')
  assert.equal(identity.port,Number(url.port))
  assert.equal(Math.floor(identity.version/10000),17)
  const directory = await mkdtemp(join(tmpdir(),'order-pg-'))
  t.after(() => rm(directory,{recursive:true,force:true}))
  await symlink(resolve('node_modules'),join(directory,'node_modules'),'dir')
  await symlink(resolve('package.json'),join(directory,'package.json'))
  await writeFile(join(directory,'medusa-config.js'),`
    const {defineConfig} = require('@medusajs/framework/utils')
    module.exports = defineConfig({projectConfig:{databaseUrl:process.env.DATABASE_URL,
      workerMode:'server',http:{jwtSecret:'test',cookieSecret:'test',storeCors:'',authCors:'',adminCors:''}}})
  `)
  const app = await loadMedusa({directory,expressApp:express(),skipLoadingEntryPoints:true})
  t.after(() => app.shutdown())
  const scope = app.container
  const channel = await scope.resolve(Modules.SALES_CHANNEL).createSalesChannels({name:'Local '+randomUUID()})
  const region = await scope.resolve(Modules.REGION).createRegions({name:'Local',currency_code:'usd'})
  const store = {region_id:region.id,sales_channel_id:channel.id}
  await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES ($1,'store',$2,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=excluded.payload`,
    [randomUUID(),JSON.stringify(store)])
  const access = {customerId:null,kinds:[...ORDER_FILTERS.order_kind],finance:true}
  const detail = async (id: string) => {
    const result = await readOrderCenter(db,access,parseOrderQuery({}),id)
    assert.ok('order' in result)
    return result.order as Row
  }
  const page = async (id: string, payment_status?: string): Promise<Row> =>
    readOrderCenter(db,access,parseOrderQuery({q:id,...payment_status && {payment_status}}))
  const payment = scope.resolve(Modules.PAYMENT)
  const report = async (id: string, env = 'test') =>
    (await db.query(orderReportCTE+' SELECT * FROM all_orders WHERE id=$2',[env,id])).rows[0]
  async function authorize(collection: string, amount: number) {
    const session = await payment.createPaymentSession(collection,{amount,currency_code:'usd',
      provider_id:'pp_system_default',data:{capture_id:'local'}})
    const auth = await payment.authorizePaymentSession(session.id,{})
    assert.ok(auth?.id)
    return {id:auth.id,session:session.id}
  }
  await t.test('unconfirmed insert, provider rollback, partial capture, final capture and replay',async () => {
    const {result:order} = await createOrderWorkflow(scope).run({input:{...store,currency_code:'usd',status:'pending',
      items:[{title:'Local',quantity:1,unit_price:399,requires_shipping:false}]}})
    const {result:[collection]} = await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:order.id,amount:399}})
    const auth = await authorize(collection.id,399)
    // Inject only at the provider boundary, leaving Medusa's capture transaction intact.
    const provider = (payment as Row).paymentProviderService_
    const capture = provider.capturePayment
    const attempt = (amount: number) => payment.capturePayment({payment_id:auth.id,amount})
    for (const [amount,prior] of [[399,0],[300,99]]) {
      if (prior) await attempt(prior)
      const before = await detail(order.id)
      assert.equal(before.amounts.net_minor,prior*100)
      assert.equal(before.payment_status,prior ? 'partial' : 'unpaid')
      let window: Row | undefined
      provider.capturePayment = async () => {
        window = {detail:await detail(order.id),list:await page(order.id),paid:await page(order.id,'settled'),
          report:await report(order.id)}
        throw new Error('local provider refused')
      }
      try { await assert.rejects(attempt(amount),/local provider refused/) }
      finally { provider.capturePayment = capture }
      assert.ok(window)
      assert.equal(window.detail.payment_status,'review')
      assert.equal(window.detail.amounts,null)
      assert.equal(window.detail.finance,undefined)
      assert.deepEqual(window.detail.allowed_actions,[])
      assert.equal(window.list.unpriced_count,1)
      assert.deepEqual(window.list.totals,[])
      assert.equal(window.paid.count,0)
      assert.equal(window.report.status,'pending')
      assert.equal((await detail(order.id)).amounts.net_minor,prior*100)
    }
    await attempt(300)
    assert.equal((await detail(order.id)).payment_status,'settled')
    assert.equal((await detail(order.id)).finance.refundable_minor,39900)
    await attempt(300)
    assert.equal((await page(order.id)).totals[0].captured_minor,39900)
    assert.equal((await report(order.id)).status,'paid')
    const [allocation] = (await detail(order.id)).finance.allocations
    assert.equal(allocation.basis,'payment')
    assert.equal(allocation.capture_refundable_minor,null)
  })
  await t.test('provider success followed by native refund rollback cannot hide behind an older refund',async () => {
    const {result:order} = await createOrderWorkflow(scope).run({input:{...store,currency_code:'usd',status:'pending',
      items:[{title:'Local',quantity:1,unit_price:399,requires_shipping:false}]}})
    const {result:[collection]} = await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:order.id,amount:399}})
    const auth = await authorize(collection.id,399)
    const provider = (payment as Row).paymentProviderService_
    const {capturePayment,refundPayment} = provider
    const capture = randomUUID()
    const data = {capture_id:capture}
    let sent = 0
    try {
      provider.capturePayment = provider.refundPayment = async () => ({data})
      await payment.capturePayment({payment_id:auth.id,amount:399})
      await payment.refundPayment({payment_id:auth.id,amount:40})
      const input = {payment_id:auth.id,amount:20,idempotency_key:randomUUID()}
      let interrupt = true
      provider.refundPayment = async (_: string, args: Row) => {
        await guardedPayPalRefund(url.href,{capture,session:auth.session,currency:'USD',key:args.context.idempotency_key,
          amount:'20.00',total:'399.00',fullyRefunded:false,previous:[]},async () => {
          sent++
          return {id:randomUUID(),amount:{value:'20.00',currency_code:'USD'},status:'COMPLETED',capture_id:capture}
        })
        if (interrupt) throw new Error('local interruption')
        return {data}
      }
      await assert.rejects(payment.refundPayment(input),/local interruption/)
      const open = await detail(order.id)
      assert.equal(open.payment_status,'review')
      assert.equal(open.finance.reserved_minor,2000)
      assert.equal(open.finance.refundable_minor,33900)
      assert.equal(open.amounts.refunded_minor,4000)
      assert.deepEqual(open.allowed_actions,[])
      interrupt = false
      await payment.refundPayment(input)
      await payment.refundPayment(input)
      assert.equal(sent,1)
      const reconciled = await detail(order.id)
      assert.equal(reconciled.finance.reserved_minor,0)
      assert.equal(reconciled.amounts.refunded_minor,6000)
      assert.equal(reconciled.finance.refundable_minor,33900)
    } finally { Object.assign(provider,{capturePayment,refundPayment}) }
  })
  await t.test('winning Invoice evidence outlives physical session deletion and a later decline',async () => {
    const view = await createInvoice(scope,{items:[{title:'Local',quantity:1,unit_price:150}]},
      'local',randomUUID(),{suppressEmail:true})
    const record = await invoiceRecord(String(view.display_id))
    const session = () => payment.createPaymentSession(record.payment_collection_id,{amount:150,currency_code:'usd',
      provider_id:'pp_system_default',data:{invoice_number:String(view.display_id)}})
    const old = await session()
    const notice = (id: string, status: string, tx: string) =>
      recordOceanNotice(url.href,{session_id:id,currency:'usd',amount:'150.00'},
        {order_number:id,payment_id:tx,payment_status:status,payment_authType:'0'})
    const tx = randomUUID()
    await notice(old.id,'0',tx)
    assert.equal((await report(view.id)).status,'failed')
    const provider = (payment as Row).paymentProviderService_
    const original = provider.deleteSession
    provider.deleteSession = async () => {
      await notice(old.id,'1',tx)
      await notice(old.id,'1',tx)
      assert.equal((await detail(view.id)).payment_status,'review')
    }
    try { await payment.deletePaymentSession(old.id) }
    finally { provider.deleteSession = original }
    assert.equal((await db.query('SELECT 1 FROM payment_session WHERE id=$1',[old.id])).rowCount,0)
    await notice((await session()).id,'0',randomUUID())
    const retired = await detail(view.id)
    assert.ok(retired.review_reasons.includes('UNRESOLVED_CAPTURE'))
    assert.equal(retired.amounts,null)
    assert.equal((await page(view.id,'unpaid')).count,0)
    assert.equal((await report(view.id)).status,'pending')
    assert.equal((await report(view.id,'production')).status,'failed')
    const listed = async () => (await listAdminOrders({source:'medusa',q:String(view.display_id),sort:'created'}))
      .orders.find((order: Row) => order.id===view.id)?.status
    assert.equal(await listed(),'pending')
    try {
      process.env.BUSINESS_ENVIRONMENT = 'production'
      assert.equal(await listed(),'failed')
    } finally { process.env.BUSINESS_ENVIRONMENT = 'test' }
  })
  await t.test('one of two units remains partial after manual fulfillment, shipment and delivery',async () => {
    const {result:order} = await createOrderWorkflow(scope).run({input:{...store,currency_code:'usd',status:'pending',
      items:[{title:'Pair',quantity:2,unit_price:50,requires_shipping:true}]}})
    const orders = scope.resolve(Modules.ORDER)
    const fulfillments = scope.resolve(Modules.FULFILLMENT)
    const {items} = await orders.retrieveOrder(order.id,{relations:['items']})
    const id = items![0].id
    for (const prefix of ['partially_','']) {
      const pack = await fulfillments.createFulfillment({provider_id:'manual_manual',location_id:'local',
        delivery_address:{address_1:'Local',country_code:'us'},order:{id:order.id},
        items:[{line_item_id:id,title:'Pair',sku:'local',barcode:'local',quantity:1}]})
      await scope.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]:{order_id:order.id},[Modules.FULFILLMENT]:{fulfillment_id:pack.id}})
      const input = {order_id:order.id,items:[{id,quantity:1}]}
      await orders.registerFulfillment(input)
      if (prefix) assert.equal((await detail(order.id)).fulfillment_status,'partially_fulfilled')
      await orders.registerShipment(input)
      await fulfillments.updateFulfillment(pack.id,{shipped_at:new Date()})
      if (prefix) assert.equal((await detail(order.id)).fulfillment_status,'partially_shipped')
      if (prefix) assert.ok((await detail(order.id)).review_reasons.includes('BALANCE_REVIEW'))
      await orders.registerDelivery(input)
      await fulfillments.updateFulfillment(pack.id,{delivered_at:new Date()})
      assert.equal((await detail(order.id)).fulfillment_status,prefix+'delivered')
      assert.ok((await detail(order.id)).review_reasons.includes('BALANCE_REVIEW'))
    }
  })
  await t.test('native Invoice refund reconciles the original bill, credit and cash once',async () => {
    const view = await createInvoice(scope,{items:[{title:'Local',quantity:1,unit_price:150}]},
      'local',randomUUID(),{suppressEmail:true})
    const record = await invoiceRecord(String(view.display_id))
    const auth = await authorize(record.payment_collection_id,150)
    await capturePaymentWorkflow(scope).run({input:{payment_id:auth.id,amount:150}})
    assert.equal((await detail(view.id)).amounts.net_minor,15000)
    const input = {payment_id:auth.id,amount:40,idempotency_key:randomUUID()}
    await refundPaymentWorkflow(scope).run({input})
    await refundPaymentWorkflow(scope).run({input})
    const bill = await detail(view.id)
    assert.ok(!bill.review_reasons.includes('INVOICE_MISMATCH'))
    assert.equal(bill.amounts.total_minor,11000)
    assert.equal(bill.amounts.captured_minor,15000)
    assert.equal(bill.amounts.refunded_minor,4000)
    assert.equal(bill.amounts.net_minor,11000)
    assert.equal(bill.finance.refundable_minor,11000)
    assert.equal((await page(view.id)).totals[0].net_minor,11000)
    assert.equal((await report(view.id)).status,'partially_refunded')
    await refundPaymentWorkflow(scope).run({input:{...input,amount:10,idempotency_key:randomUUID()}})
    const next = await detail(view.id)
    assert.equal(next.amounts.total_minor,10000)
    assert.equal(next.amounts.refunded_minor,5000)
    assert.equal(next.finance.refundable_minor,10000)
    assert.equal((await page(view.id)).totals[0].net_minor,10000)
  })
})
