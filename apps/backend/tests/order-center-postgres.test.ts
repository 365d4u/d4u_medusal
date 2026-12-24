import { createShippingFeeBill } from '../src/workflows/customization/shipping-bills'
import { getBill } from '../src/modules/customization/shipping-bills'
import cookies from 'cookie-parser'
import { register } from '../instrumentation'
import { iamConfig } from '../src/modules/staff-iam/config'
import { login, randomToken } from '../src/modules/staff-iam/sessions'
import { shippingPaymentCases } from './shipping-payment-cases'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { orderSender } from '../src/adapters/order-event-targets'
import { recordEvidence } from '../src/modules/payment-shared/evidence'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'
import { refundOrder } from '../src/workflows/customization/refunds'
import { cancelOrderWorkflow, beginOrderEditOrderWorkflow, orderEditUpdateItemQuantityWorkflow,
  requestOrderEditRequestWorkflow, confirmOrderEditRequestWorkflow } from '@medusajs/medusa/core-flows'
import orderSubscriber from '../src/subscribers/order-center-events'
import { reconcileOrderEvents, recordOrderEvents } from '../src/modules/customization/order-events'
import { dispatchOrderEvents, replayOrderEvent } from '../src/modules/customization/order-delivery'
import { reconcileInvoiceEmails } from '../src/lib/invoice-email'
import { enqueuePaidOrder } from '../src/lib/paid-notifications'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { sign } from 'jsonwebtoken'
import loadApi from '@medusajs/medusa/loaders/api'
import { asValue } from '@medusajs/framework/awilix'
import loadMedusa from '@medusajs/medusa/loaders/index'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow, createOrderPaymentCollectionWorkflow, createOrderWorkflow, refundPaymentWorkflow } from '@medusajs/medusa/core-flows'
import { database } from '../src/modules/payment-shared/security'
import { accountDatabase } from '../src/modules/customer-account/database'
import { projectPaidOrder } from '../src/modules/customer-account/paid-order-projection'
import { updateUnifiedOrderMilestones } from '../src/modules/customer-account/order-master'
import { issueSelfServeDeposit } from '../src/workflows/customization/self-serve-deposit'
import { createPaymentIntent, confirmCustomWebhook, getIntent } from '../src/workflows/customization/intents'
import { protocolFixture } from './custom-gateway-fixture'
import { guardedPayPalRefund } from '../src/modules/payment-shared/refund-guard'
import { recordOceanNotice } from '../src/modules/payment-shared/native-receipts'
import { listAdminOrders, orderReportCTE } from '../src/lib/admin-order-report'
import { freezePaymentContact } from '../src/modules/payment-shared/payment-contact'
import { createInvoice, invoiceRecord, invoiceOrder } from '../src/lib/invoices'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { guardNativeOperation } from '../src/lib/native-order-boundary'
import { executeOrderCommand } from '../src/workflows/order-center'
import { createCustomDraft, addCustomArtifact } from '../src/workflows/customization/orders'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { customizationRuntime } from '../src/adapters/medusa-customization-acl'
import { admin, finance } from './customization-fixture'
import { orderDetail } from '../src/modules/customization/queries'
import { internalAccess } from '../src/modules/customization/order-authority'
import { createDefaultGenericJewelryAnchor, parseOrderQuery } from '../src/shared/contracts'
import type { Row } from '../src/modules/customization/store'

// Opt in only on a freshly migrated disposable PG17 instance. Never load
// project entry points, email jobs, or any non-local payment providers.
if (process.env.ORDER_CENTER_TEST_PG_DIR) test('PG17 Medusa capture finality and Invoice credit lines', async t => {
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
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
  // Invoice audit normally comes from a separate operations script. Provision
  // only the log sink for this disposable test, without installing triggers.
  await db.query(`CREATE TABLE IF NOT EXISTS d4u_invoice_audit (
    invoice_number text,source text,operation text,actor text,actor_name_snapshot text,before_value jsonb,after_value jsonb,
    provenance text,occurred_at timestamptz)`)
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
  const access = internalAccess
  const runtime=customizationRuntime(scope)
  runtime.acl.resolvePhysicalAnchorSku=async()=>createDefaultGenericJewelryAnchor({
    physical_product_id:'prod_local',physical_variant_id:'variant_local'})
  const address={first_name:'Local',last_name:'Test',address_1:'10 Example',city:'Seattle',province:'WA',
    country_code:'us',postal_code:'98101',phone:'5550100'}
  const apply=(id:string,body:Row)=>executeOrderCommand(runtime,scope,admin,access,id,body)
  const act=async(id:string,fields:Row)=>apply(id,{version:(await detail(id)).version,idempotency_key:randomUUID(),...fields})
  const record=(amount_minor:number)=>({action:'record_payment',amount_minor,currency_code:'usd',reference:randomUUID(),reason:'Test'})
  const draft=async()=>createCustomDraft(runtime,{actor:admin,body:{title:'Local',product_total_cents:200000,
    shipping_fee_cents:5000,customer_email:randomUUID()+'@example.test'}})
  const deposit=(id:string,key=randomUUID())=>recordCustomPayment(runtime,{id,actor:finance,body:{
    idempotency_key:key,amount_cents:10000,note:'Local'}})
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
  const provider=(payment as Row).paymentProviderService_
  const orders=scope.resolve(Modules.ORDER)
  function latch() {
    let release!:()=>void
    const wait=new Promise<void>(resolve=>{release=resolve})
    return {wait,release}
  }
  async function paidOrder(invoice=true,requiresShipping=true) {
    const capture=randomUUID()
    const amount=invoice?150:399
    let id:string,collection:string
    if (invoice) {
      const view=await createInvoice(scope,{items:[{title:'Invoice',quantity:1,unit_price:amount}]},
        'local',randomUUID(),{suppressEmail:true})
      id=view.id
      collection=(await invoiceRecord(String(view.display_id))).payment_collection_id
    } else {
      const {result:order}=await createOrderWorkflow(scope).run({input:{...store,currency_code:'usd',status:'pending',
        shipping_address:address,items:[{title:'Pair',quantity:2,unit_price:199.5,requires_shipping:requiresShipping}]}})
      id=order.id
      const {result:[pc]}=await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:id,amount}})
      collection=pc.id
    }
    const auth=await authorize(collection,amount)
    const original=provider.capturePayment
    try {
      provider.capturePayment=async()=>({data:{capture_id:capture}})
      await capturePaymentWorkflow(scope).run({input:{payment_id:auth.id,amount}})
    } finally { provider.capturePayment=original }
    const cmd={action:'refund',allocation_id:auth.id,currency_code:'usd',amount_minor:4000,reason:'Adjustment',
      version:(await detail(id)).version,idempotency_key:randomUUID()}
    return {id,auth,collection,capture,cmd,amount}
  }
  type Paid=Awaited<ReturnType<typeof paidOrder>>
  async function effects({id,auth}:Paid) {
    const {rows:[counts]}=await db.query(`SELECT
      (SELECT count(*)::int FROM refund WHERE payment_id=$2 AND status='succeeded' AND deleted_at IS NULL) AS refunds,
      (SELECT count(*)::int FROM order_transaction WHERE order_id=$1 AND reference='refund' AND deleted_at IS NULL) AS transactions,
      (SELECT count(*)::int FROM order_credit_line l JOIN "order" o ON o.id=l.order_id AND o.version=l.version
        WHERE o.id=$1 AND l.deleted_at IS NULL) AS credits`,[id,auth.id])
    return [counts.refunds,counts.transactions,counts.credits]
  }
  async function state(p:Paid) {
    return (await db.query('SELECT * FROM d4u_order_action WHERE order_id=$1 AND action=$2',[p.id,'refund'])).rows[0]
  }
  function guarded(p:Paid,status:string,interrupt=false) {
    let sent=0,requests=0
    const original=provider.refundPayment
    const entered=latch(),resume=latch()
    provider.refundPayment=async(_:string,args:Row)=>{
      requests++
      entered.release()
      await resume.wait
      if (status==='unknown') {sent++;throw new Error('lost provider response')}
      await guardedPayPalRefund(url.href,{capture:p.capture,session:p.auth.session,currency:'USD',key:args.context.idempotency_key,
        amount:'40.00',total:p.amount+'.00',fullyRefunded:false,previous:[]},async()=>{
        sent++
        return {id:randomUUID(),amount:{value:'40.00',currency_code:'USD'},status,capture_id:p.capture}
      })
      if (interrupt && requests===1) throw new Error('lost successful guard response')
      return {data:{capture_id:p.capture}}
    }
    return {entered,resume,sent:()=>sent,restore:()=>{resume.release();provider.refundPayment=original}}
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
      assert.ok(!before.allowed_actions.includes('cancel'))
      await guardNativeOperation(db,'/admin/payments/'+auth.id+'/capture',{amount})
      await assert.rejects(guardNativeOperation(db,'/admin/payments/'+auth.id+'/capture',{amount:amount+1}),{httpStatus:409})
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
    assert.ok(!(await detail(order.id)).allowed_actions.includes('refund'))
    await assert.rejects(guardNativeOperation(db,'/admin/payments/'+auth.id+'/refund',{amount:1}),{httpStatus:409})
    await assert.rejects(act(order.id,{action:'refund',allocation_id:auth.id,currency_code:'usd',amount_minor:1,reason:'test'}),
      {httpStatus:409})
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
  await t.test('100 invalid invoice requests cannot starve the next invoice or its dependent copy',async t=>{
    const before={...process.env}
    t.after(()=>{process.env=before})
    Object.assign(process.env,{STOREFRONT_URL:'https://testmedusa.365d4u.com',INVOICE_EMAIL_ENABLED:'true',
      PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'offline',PAID_SMTP_PASSWORD:'offline',PAID_SMTP_FROM:'sender@example.test'})
    const recipient='winner@example.test'
    const view=await createInvoice(scope,{items:[{title:'Offline',quantity:1,unit_price:150}],email:recipient},
      'local',randomUUID(),{suppressEmail:true})
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      SELECT 'invalid_'||n,'invoice:invalid_'||n,jsonb_build_object('invoice_email_enabled',true,
        'invoice_email_recipient','invalid','order_id','missing_'||n),now()-interval '1 day',now()
        FROM generate_series(1,100) n`)
    await db.query(`UPDATE d4u_content_record SET payload=payload||'{"invoice_email_enabled":true}'::jsonb
      WHERE key=$1`,['invoice:'+view.display_id])
    const sent:string[]=[]
    t.mock.method(require('nodemailer'),'createTransport',()=>({close(){},async sendMail(m:Row){
      sent.push(m.to);return {accepted:[m.to],messageId:m.messageId}
    }}))
    assert.deepEqual(await reconcileInvoiceEmails(scope),{scanned:100,failures:100})
    assert.equal(sent.length,0)
    assert.deepEqual(await reconcileInvoiceEmails(scope),{scanned:1,failures:0})
    assert.deepEqual(sent,[recipient,'zsc@365d4u.com'])
    assert.deepEqual(await reconcileInvoiceEmails(scope),{scanned:0,failures:0})
    assert.equal((await db.query("SELECT 1 FROM d4u_notification_review WHERE job='invoice' AND state='quarantined'")).rows.length,100)
    assert.equal(sent.length,2)
  })
  await t.test('native Invoice refund reconciles the original bill, credit and cash once',async () => {
    const view = await createInvoice(scope,{items:[{title:'Local',quantity:1,unit_price:150}]},
      'local',randomUUID(),{suppressEmail:true})
    const record = await invoiceRecord(String(view.display_id))
    const auth = await authorize(record.payment_collection_id,150)
    await freezePaymentContact(db,{session_id:auth.session,collection_id:record.payment_collection_id,
      provider_id:'pp_system_default',target_type:'invoice',target_id:view.id,payment_version:'0',
      email:'earlier@example.test',shipping_address:address,billing_address:address,amount:150,currency_code:'usd'})
    await capturePaymentWorkflow(scope).run({input:{payment_id:auth.id,amount:150}})
    const captured=await invoiceOrder(scope,record)
    assert.equal(captured.email,'earlier@example.test')
    assert.equal(captured.shipping_address.address_1,address.address_1)
    assert.equal((await detail(view.id)).amounts.net_minor,15000)
    await runtime.transaction(tx=>recordOrderEvents(tx,view.id))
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
    for (let i=0;i<2;i++) await runtime.transaction(tx=>recordOrderEvents(tx,view.id))
    assert.deepEqual((await db.query('SELECT event_type FROM d4u_order_event WHERE order_id=$1 ORDER BY event_type',[view.id]))
      .rows.map(r=>r.event_type),['order.fully_paid','order.payment_recorded','order.refund_settled'])
    assert.equal((await page(view.id)).totals[0].net_minor,11000)
    assert.equal((await report(view.id)).status,'partially_refunded')
    await guardNativeOperation(db,'/admin/payments/'+auth.id+'/refund',{amount:10})
    await guardNativeOperation(db,'/admin/payments/'+auth.id+'/refund',{amount:0.29})
    await assert.rejects(guardNativeOperation(db,'/admin/payments/'+auth.id+'/refund',{amount:0.291}),{httpStatus:409})
    await assert.rejects(guardNativeOperation(db,'/admin/payments/'+auth.id+'/refund',{amount:111}),{httpStatus:409})
    const billRefund={action:'refund',allocation_id:auth.id,currency_code:'usd',amount_minor:1000,reason:'Return',
      version:bill.version,idempotency_key:randomUUID()}
    const interrupted={...runtime,reader:{...runtime.reader,query:(sql:string,values?:any[])=>{
      if (sql.startsWith('UPDATE d4u_order_action')) throw new Error('lost receipt connection')
      return runtime.reader.query(sql,values)
    }}} as typeof runtime
    await assert.rejects(executeOrderCommand(interrupted,scope,admin,access,view.id,billRefund),/lost receipt connection/)
    assert.equal((await detail(view.id)).allowed_actions.length,0)
    const receipt=await apply(view.id,billRefund)
    assert.deepEqual(await apply(view.id,billRefund),receipt)
    await assert.rejects(act(view.id,{action:'verify_address'}),{httpStatus:409})
    const next = await detail(view.id)
    assert.equal(next.amounts.total_minor,10000)
    assert.equal(next.amounts.refunded_minor,5000)
    assert.equal(next.finance.refundable_minor,10000)
    assert.equal((await page(view.id)).totals[0].net_minor,10000)
  })
  for (const outcome of ['COMPLETED','FAILED','PENDING','unknown']) {
    await t.test('concurrent pending replay cannot publish a terminal receipt before '+outcome,async()=>{
      const p=await paidOrder()
      const remote=guarded(p,outcome)
      try {
        const first=apply(p.id,p.cmd)
        await Promise.race([remote.entered.wait,first.then(()=>assert.fail('not suspended'))])
        const observed=await Promise.all([apply(p.id,p.cmd),apply(p.id,p.cmd)])
        assert.ok(observed.every(r=>r.status==='pending'))
        assert.equal((await state(p)).state,'running')
        await assert.rejects(act(p.id,{...p.cmd,idempotency_key:randomUUID(),version:(await detail(p.id)).version}),{httpStatus:409})
        remote.resume.release()
        if (outcome==='COMPLETED') {
          assert.equal((await first).status,'applied')
          assert.deepEqual(await apply(p.id,p.cmd),await first)
          assert.deepEqual(await effects(p),[1,1,1])
        } else {
          await assert.rejects(first,{httpStatus:409})
          await assert.rejects(apply(p.id,p.cmd),{httpStatus:409})
          assert.equal((await state(p)).state,outcome==='FAILED'?'rejected':'uncertain')
          assert.deepEqual(await effects(p),[0,0,0])
          if (outcome!=='FAILED') {
            await assert.rejects(act(p.id,{...p.cmd,idempotency_key:randomUUID(),version:(await detail(p.id)).version}),{httpStatus:409})
          }
        }
        assert.equal(remote.sent(),1)
      } finally { remote.restore() }
      if (outcome==='FAILED') {
        const receipt=await act(p.id,{...p.cmd,idempotency_key:randomUUID(),version:(await detail(p.id)).version})
        assert.equal(receipt.status,'applied')
      }
    })
  }
  await t.test('guarded success restores the exact tombstone, conflicting guards remain frozen',async()=>{
    const p=await paidOrder()
    const other=await paidOrder()
    const remote=guarded(p,'COMPLETED',true)
    remote.resume.release()
    try {
      await assert.rejects(apply(p.id,p.cmd),{httpStatus:409})
      const {rows:[failed]}=await db.query('SELECT * FROM refund WHERE payment_id=$1',[p.auth.id])
      assert.ok(failed.deleted_at)
      for (const [column,wrong,correct] of [['currency_code','EUR','USD'],['session_id',other.auth.session,p.auth.session],
        ['capture_id',other.capture,p.capture],['amount_minor',4001,4000],['business_env','other','test']]) {
        const change=async(value:string|number)=>db.query(`UPDATE d4u_payment_refund_guard SET ${column}=$1
          WHERE request_key=encode(sha256(convert_to($2,'UTF8')),'hex')`,[value,failed.idempotency_key])
        await change(wrong)
        await assert.rejects(apply(p.id,p.cmd),{httpStatus:409})
        assert.deepEqual(await effects(p),[0,0,0])
        await change(correct)
      }
      const receipt=await apply(p.id,p.cmd)
      assert.equal(receipt.status,'applied')
      assert.deepEqual(await apply(p.id,p.cmd),receipt)
      assert.equal(remote.sent(),1)
      assert.deepEqual(await effects(p),[1,1,1])
      assert.deepEqual(await effects(other),[0,0,0])
      assert.equal((await db.query('SELECT status FROM refund WHERE id=$1',[failed.id])).rows[0].status,'succeeded')
    } finally { remote.restore() }
  })
  await t.test('legacy applied/pending receipt is fenced until the original key proves completion',async()=>{
    const p=await paidOrder()
    const completed=await apply(p.id,p.cmd)
    await db.query("UPDATE d4u_order_action SET result=result||jsonb_build_object('status','pending') WHERE id=$1",
      [completed.action_id])
    assert.ok(!(await detail(p.id)).allowed_actions.includes('refund'))
    await assert.rejects(guardNativeOperation(db,'/admin/payments/'+p.auth.id+'/refund',{amount:40}),{httpStatus:409})
    assert.deepEqual(await apply(p.id,p.cmd),completed)
    assert.deepEqual(await effects(p),[1,1,1])
  })
  for (const point of ['payment','transaction','credit','receipt']) {
    await t.test('repair only missing local projections after '+point,async()=>{
      const p=await paidOrder()
      const remote=guarded(p,'COMPLETED')
      const entered=latch(),resume=latch()
      remote.resume.release()
      const method=point==='credit'?'confirmOrderChange':'addOrderTransactions'
      const original=orders[method]
      async function interrupt():Promise<never> { entered.release();await resume.wait;throw new Error('Simulated process interruption') }
      const interrupted={...runtime,reader:{...runtime.reader,query:(sql:string,params?:any[])=>
        sql.startsWith('UPDATE d4u_order_action')?interrupt():runtime.reader.query(sql,params)}} as typeof runtime
      if (point!=='receipt') (orders as Row)[method]=async(...args:any[])=>{
        if (point!=='payment') await (original as Function).apply(orders,args)
        await interrupt()
      }
      try {
        const first=executeOrderCommand(point==='receipt'?interrupted:runtime,scope,admin,access,p.id,p.cmd)
        await Promise.race([entered.wait,first.then(()=>assert.fail('interruption not reached'))])
        await assert.rejects(apply(p.id,p.cmd),{httpStatus:409})
        assert.equal((await state(p)).state,'running')
        assert.deepEqual(await effects(p),[1,point==='payment'?0:1,['credit','receipt'].includes(point)?1:0])
        resume.release()
        await assert.rejects(first)
        ;(orders as Row)[method]=original
        const receipt=await apply(p.id,p.cmd)
        assert.equal(receipt.status,'applied')
        assert.deepEqual(await apply(p.id,p.cmd),receipt)
        assert.deepEqual(await effects(p),[1,1,1])
        assert.equal((await detail(p.id)).amounts.net_minor,11000)
        assert.equal(remote.sent(),1)
      } finally {
        resume.release()
        ;(orders as Row)[method]=original
        remote.restore()
      }
    })
  }
  await t.test('rolled-back ledger promotion retains only one inaccessible physical anchor, foreign anchors block retry',async()=>{
    const o=await draft()
    const key=randomUUID()
    const faulty={...runtime,transaction:<T>(run:Parameters<typeof runtime.transaction<T>>[0])=>runtime.transaction(tx=>
      run({...tx,eventSink:{async append(){throw new Error('interrupted after anchor')}}}))}
    await assert.rejects(recordCustomPayment(faulty,{id:o.id,actor:finance,body:{
      idempotency_key:key,amount_cents:10000,note:'Local'}}),/interrupted after anchor/)
    const anchors=async(custom:string)=>(await db.query(`SELECT id,deleted_at FROM "order" WHERE metadata->>'custom_order_id'=$1`,[custom])).rows
    const [anchor]=await anchors(o.id)
    assert.ok(anchor.id && !anchor.deleted_at)
    assert.equal((await page(anchor.id)).count,0)
    await assert.rejects(guardNativeOperation(db,'/admin/orders/'+anchor.id+'/cancel',{}),{httpStatus:409})
    assert.equal((await deposit(o.id,key)).medusa_order_id,anchor.id)
    assert.equal((await anchors(o.id)).length,1)
    const foreign=await draft()
    await scope.resolve(Modules.ORDER).createOrders({currency_code:'usd',customer_id:o.customer_id,
      metadata:{custom_order_id:foreign.id}})
    await assert.rejects(deposit(foreign.id),{httpStatus:409})
    assert.equal((await anchors(foreign.id)).length,1)
  })
  await t.test('native promotion recovery and real custom address review, quote, shipment and refund exclusion',async()=>{
    const o=await draft()
    // Simulate a worker dying after the public order service committed but before the first tranche.
    const anchor=await scope.resolve(Modules.ORDER).createOrders({customer_id:o.customer_id,currency_code:'usd',
      metadata:{custom_order_id:o.id},items:[{title:'Local',quantity:1,requires_shipping:true,unit_price:2000,
        variant_id:o.variant_id,product_id:o.product_id}]})
    const key=randomUUID()
    const first=await deposit(o.id,key)
    const id=first.medusa_order_id!
    assert.equal(id,anchor.id)
    assert.equal((await deposit(o.id,key)).medusa_order_id,id)
    assert.equal((await db.query('SELECT id FROM "order" WHERE metadata->>\'custom_order_id\'=$1 AND deleted_at IS NULL',[o.id])).rows.length,1)
    assert.equal((await detail(id)).amounts.net_minor,10000)
    // The raw admin routes must not be able to transact against a physical anchor.
    const guard=(path:string,body:Row={})=>guardNativeOperation(db,path,body)
    for(const path of ['/admin/orders/'+id+'/cancel','/admin/orders/'+id+'/fulfillments',
      '/admin/draft-orders/'+id+'/convert-to-order','/store/orders/'+id+'/transfer/accept'])
      await assert.rejects(guard(path),{httpStatus:409})
    for(const path of ['/admin/order-edits','/admin/claims','/admin/exchanges','/store/returns',
      '/admin/returns','/admin/fulfillments','/admin/payment-collections'])
      await assert.rejects(guard(path,{order_id:id}),{httpStatus:409})
    const orders=scope.resolve(Modules.ORDER)
    const orphan=await orders.createOrders({currency_code:'usd',metadata:{custom_order_id:'lost-'+id}})
    await assert.rejects(guard('/admin/orders/'+orphan.id),{httpStatus:409})
    const {result:[collection]}=await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:orphan.id,amount:20}})
    const payment=await authorize(collection.id,20)
    for (const path of ['/admin/payments/'+payment.id+'/refund','/admin/payments/'+payment.id+'/capture',
      '/store/payment-collections/'+collection.id+'/payment-sessions','/admin/payment-collections/'+collection.id+'/mark-as-paid'])
      await assert.rejects(guard(path),{httpStatus:409})
    await orders.updateOrders(id,{metadata:{custom_order_id:null,order_kind:null,d4u_ledger_authority:null}})
    await assert.rejects(guard('/admin/orders/'+id),{httpStatus:409})
    await assert.rejects(act(id,record(1)),{httpStatus:409})
    await orders.updateOrders(id,{metadata:{custom_order_id:o.id,order_kind:'custom_bespoke',d4u_ledger_authority:'customization_module'}})
    const same={...record(40000),version:(await detail(id)).version,idempotency_key:randomUUID()}
    const results=await Promise.all([apply(id,same),apply(id,same)])
    assert.deepEqual(results[0],results[1])
    await assert.rejects(apply(id,{...same,idempotency_key:randomUUID()}),{code:'ORDER_VERSION_CONFLICT'})
    await act(id,{action:'propose_quote',product_minor:220000,shipping_minor:5000,reason:'size'})
    await assert.rejects(act(id,record(1)),{httpStatus:409})
    await act(id,{action:'confirm_quote',revision:1,evidence:'accepted'})
    await act(id,record(70000))
    const settle1={...record(105000),idempotency_key:randomUUID(),version:(await detail(id)).version}
    const applied1=await apply(id,settle1)
    assert.deepEqual(await apply(id,settle1),applied1)
    const sequence=async()=> (await db.query('SELECT settlement_sequence,was_due FROM d4u_order_settlement WHERE order_id=$1',[id])).rows[0]
    assert.deepEqual(await sequence(),{settlement_sequence:1,was_due:false})
    for (const stage of [1,2,3]) await addCustomArtifact(runtime,{actor:admin,id:o.id,body:{stage,kind:'other',
      url:'https://example.test/local',review:{decision:'approved',evidence_note:'test'}}})
    assert.equal((await detail(id)).fulfillment_status,'ready_to_ship')
    await act(id,{action:'propose_quote',product_minor:230000,shipping_minor:5000,reason:'extra'})
    await act(id,{action:'confirm_quote',revision:2,evidence:'accepted'})
    assert.equal((await detail(id)).custom_stage,4)
    assert.deepEqual(await sequence(),{settlement_sequence:1,was_due:true})
    const settle2={...record(10000),idempotency_key:randomUUID(),version:(await detail(id)).version}
    const replies=await Promise.all([apply(id,settle2),apply(id,settle2)])
    assert.deepEqual(replies[0],replies[1])
    await Promise.all([1,2].map(()=>runtime.transaction(tx=>recordOrderEvents(tx,id))))
    assert.deepEqual(await sequence(),{settlement_sequence:2,was_due:false})
    const events=async(type:string)=>(await db.query('SELECT * FROM d4u_order_event WHERE order_id=$1 AND event_type=$2 ORDER BY cause_key',
      [id,'order.'+type])).rows
    const fully=await events('fully_paid')
    assert.deepEqual(fully.map(e=>[e.payload.settlement_sequence,e.payload.amounts.net_minor]),[[1,225000],[2,235000]])
    assert.notEqual(fully[0].event_id,fully[1].event_id)
    assert.equal((await events('payment_recorded')).length,5)
    assert.equal((await events('fulfillment_ready')).length,0)
    const original={...process.env}
    try {
      Object.assign(process.env,{ORDER_CENTER_EVENTS_START_AT:'2020-01-01T00:00:00Z',
        ORDER_CENTER_WEBHOOK_URL:'https://hook.invalid/events',ORDER_CENTER_WEBHOOK_SECRET:'offline',
        ORDER_CENTER_AMQP_URL:'amqps://broker.invalid/test',ORDER_CENTER_AMQP_QUEUE:'center.test',
        PAID_NOTIFICATIONS_ENABLED:'true',PAID_NOTIFICATIONS_START_AT:'2020-01-01T00:00:00Z',
        STOREFRONT_URL:'https://testmedusa.365d4u.com'})
      await enqueuePaidOrder(scope,id)
      assert.equal((await db.query("SELECT id FROM d4u_content_record WHERE key LIKE 'paid-notification:%' AND payload->>'order_id'=$1",[id])).rows.length,0)
      const replay={environment:'test',from:new Date(Date.now()-3600000).toISOString(),to:new Date(Date.now()+3600000).toISOString(),
        reason:'Offline comparison',target:'amqp',event_id:fully[0].event_id}
      await assert.rejects(replayOrderEvent(runtime,admin.id,{...replay,environment:'production'}))
      await assert.rejects(replayOrderEvent(runtime,admin.id,{...replay,to:undefined}))
      for (const {event_id} of fully) for (const target of ['webhook','amqp'])
        await replayOrderEvent(runtime,admin.id,{...replay,event_id,target})
      const hooks:string[]=[],messages:string[]=[],queues:string[]=[]
      let fail=true
      const send=()=>dispatchOrderEvents(runtime,{warn(){}},{
        fetch:async(_,init)=>{hooks.push(JSON.parse(String(init!.body)).event_id);return new Response(null,{status:204})},
        connect:async()=>Object.assign(new EventEmitter(),{async close(){},async createConfirmChannel(){
          return Object.assign(new EventEmitter(),{async assertQueue(){},
            sendToQueue(queue:string,_body:Buffer,options:Row){queues.push(queue);messages.push(options.messageId)},
            async waitForConfirms(){if (fail) throw new Error('message nacked')}})
        }}) as any})
      await send()
      const statuses=async()=> (await db.query(`SELECT target,state,count(*)::int AS n FROM d4u_order_delivery
        WHERE event_id=ANY($1) GROUP BY target,state ORDER BY target`,[fully.map(e=>e.event_id)])).rows
      assert.deepEqual(await statuses(),[{target:'amqp',state:'pending',n:2},{target:'webhook',state:'sent',n:2}])
      assert.deepEqual(hooks.sort(),fully.map(e=>e.event_id).sort())
      assert.deepEqual(messages.sort(),hooks)
      fail=false
      await db.query("UPDATE d4u_order_delivery SET next_at=now() WHERE event_id=ANY($1)",[hooks])
      await send()
      assert.equal(hooks.length,2)
      assert.deepEqual(queues,Array(4).fill('center.test'))
      assert.ok((await statuses()).every(r=>r.state==='sent'))
      assert.equal((await db.query('SELECT id FROM d4u_order_replay WHERE actor_id=$1',[admin.id])).rows.length,4)
      await assert.rejects(replayOrderEvent(runtime,admin.id,replay))
      assert.deepEqual(await sequence(),{settlement_sequence:2,was_due:false})
    } finally { process.env=original }
    assert.equal((await detail(id)).amounts.net_minor,235000)
    assert.equal((await db.query("SELECT * FROM d4u_order_task WHERE order_id=$1 AND kind='production'",[id])).rows.length,1)
    // A pre-upgrade started order has no task. No later update may re-dispatch it.
    await db.query("DELETE FROM d4u_order_task WHERE order_id=$1 AND kind='production'",[id])
    for (const revision of [3,4]) {
      await act(id,{action:'propose_quote',product_minor:231000,shipping_minor:5000,reason:'Legacy'})
      await act(id,revision===3?{action:'void_quote',revision,reason:'Replace'}:{action:'confirm_quote',revision,evidence:'OK'})
    }
    await act(id,record(1000))
    assert.equal((await db.query("SELECT * FROM d4u_order_task WHERE order_id=$1 AND kind='production'",[id])).rows.length,0)
    const ship={action:'ship',carrier:'Test',tracking_number:'TEST'}
    await assert.rejects(act(id,ship),{httpStatus:409})
    await act(id,{action:'set_address',address})
    await act(id,{action:'verify_address'})
    assert.ok((await detail(id)).allowed_actions.includes('ship'))
    assert.equal((await orderDetail(db,o.id,admin)).can_ship,true)
    await act(id,{action:'set_address',address:{...address,city:'Updated'}})
    assert.equal((await orderDetail(db,o.id,admin)).can_ship,false)
    await assert.rejects(act(id,ship),{httpStatus:409})
    await act(id,{action:'verify_address'})
    assert.equal((await events('fulfillment_ready')).length,1)
    const version=(await detail(id)).version
    const refund={action:'refund',allocation_id:first.tranche_id,amount_minor:1,currency_code:'usd',reason:'Return',
      offline_reference:randomUUID()}
    const race=await Promise.allSettled([ship,refund].map(cmd=>apply(id,{...cmd,version,idempotency_key:randomUUID()})))
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
    const after=await detail(id)
    if (race[0].status==='fulfilled') {
      assert.equal(after.amounts.net_minor,236000)
      assert.equal(after.fulfillment_status,'shipped')
      await act(id,{action:'complete'})
    } else assert.equal(after.amounts.net_minor,235999)
    await assert.rejects(act(id,ship),{httpStatus:409})
  })
  async function stockedPair() {
    const fulfillment=scope.resolve(Modules.FULFILLMENT)
    const inventory=scope.resolve(Modules.INVENTORY)
    const uid=randomUUID()
    const location=await scope.resolve(Modules.STOCK_LOCATION).createStockLocations({name:uid})
    const profile=await fulfillment.createShippingProfiles({name:uid,type:'default'})
    const set=await fulfillment.createFulfillmentSets({name:uid,type:'shipping',service_zones:[
      {name:uid,geo_zones:[{type:'country',country_code:'us'}]}]})
    const [zone]=await fulfillment.listServiceZones({name:uid})
    const option=await fulfillment.createShippingOptions({name:uid,provider_id:'manual_manual',service_zone_id:zone.id,
      shipping_profile_id:profile.id,price_type:'flat',type:{code:uid,label:'Local',description:'Local'}})
    const {result:order}=await createOrderWorkflow(scope).run({input:{...store,currency_code:'usd',status:'pending',
      shipping_address:address,shipping_methods:[{shipping_option_id:option.id,name:'Local',amount:0}],
      items:[{title:'Pair',quantity:2,unit_price:199.5,requires_shipping:true}]}})
    const id=order.id
    const {items}=await scope.resolve(Modules.ORDER).retrieveOrder(id,{relations:['items']})
    const line=items![0].id
    const {result:[collection]}=await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:id,amount:399}})
    const auth=await authorize(collection.id,399)
    const fulfill={action:'fulfill',package_id:'one',location_id:location.id,items:[{id:line,quantity:1}]}
    await assert.rejects(act(id,fulfill),{httpStatus:409})
    await capturePaymentWorkflow(scope).run({input:{payment_id:auth.id,amount:399}})
    await assert.rejects(act(id,fulfill),{httpStatus:409})
    await act(id,{action:'verify_address'})
    await assert.rejects(act(id,fulfill),{httpStatus:409})
    const stock=await inventory.createInventoryItems({sku:uid,requires_shipping:true})
    const level={inventory_item_id:stock.id,location_id:location.id}
    await inventory.createInventoryLevels({...level,stocked_quantity:2})
    await inventory.createReservationItems({...level,line_item_id:line,quantity:2})
    await assert.rejects(act(id,fulfill),{httpStatus:409})
    await inventory.adjustInventory(stock.id,location.id,1)
    await guardNativeOperation(db,'/admin/orders/'+id+'/fulfillments',fulfill)
    await assert.rejects(guardNativeOperation(db,'/admin/orders/'+id+'/fulfillments',{...fulfill,delivery_address:{city:'elsewhere'}}),
      {httpStatus:409})
    await assert.rejects(act(id,{...fulfill,items:[{id:line,quantity:3}]}),{httpStatus:409})
    return {id,auth,fulfill,inventory,level}
  }
  await t.test('guest settlement preserves card and outbox without issuing CD or CUS until projection is enabled',{timeout:15000},async t=>{
    const saved={...process.env}
    t.after(()=>{process.env=saved})
    process.env.PAID_ORDER_PROJECTION_ENABLED='true'
    await db.query(`INSERT INTO product(id,title,handle,status) VALUES ('deposit-ring','Ring','deposit-ring','published');
      INSERT INTO d4u_custom_product_spec(id,product_id,deposit_cents,estimated_total_min_cents,self_serve_deposit_enabled)
      VALUES ('deposit-spec','deposit-ring',3000,5000,true)`)
    const psp=protocolFixture()
    const rt={...runtime,intentGateway:psp.gateway}
    const email='guest@example.test'
    const account=accountDatabase(db)
    const run=account.run
    const projections:Promise<unknown>[]=[]
    const gate=latch()
    t.mock.method(account,'run',(work:Parameters<typeof run>[0])=>{
      const pending=gate.wait.then(()=>run(work))
      projections.push(pending)
      return pending
    })
    const settle=async()=>{
      const issued=await issueSelfServeDeposit(rt,{product_id:'deposit-ring',idempotency_key:randomUUID()},
        {email,session:randomUUID()},undefined)
      const intent=await createPaymentIntent(rt,{actor:{type:'card',id:'guest'},id:issued.card_token,
        body:{payment_provider:'paypal_ppcp',idempotency_key:randomUUID(),contact_version:1,email,shipping_address:address}})
      await confirmCustomWebhook(rt,'paypal',intent.intent_no,psp.paypalNotice(intent.session!.order_id))
      assert.equal((await getIntent(db,intent.id)).status,'settled')
      return {issued,intent}
    }
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
    const counters=async()=>(await db.query(`SELECT last_value,is_called,
      (SELECT jsonb_object_agg(order_month,last_seq) FROM d4u_order_monthly_seq) months FROM d4u_customer_no_seq`)).rows[0]
    const before=await counters()
    const {issued,intent:guestIntent}=await settle()
    assert.equal(projections.length,1)
    gate.release()
    await projections[0]
    assert.deepEqual(await counters(),before)
    assert.equal((await db.query(`SELECT 1 FROM d4u_order_source WHERE source_system='legacy_custom_order'
      AND source_key=$1`,[issued.draft_id])).rowCount,0)
    assert.equal((await db.query(`SELECT status FROM d4u_custom_payment_card WHERE id=$1`,
      [(await getIntent(db,guestIntent.id)).payment_card_id])).rows[0].status,'paid')
    const events=async()=>(await db.query(`SELECT id FROM d4u_custom_outbox_event WHERE aggregate_id=$1
      AND event_type='custom_order.payment_recorded' AND delivery_channel IN ('webhook','amqp') ORDER BY id`,[issued.draft_id])).rows
    const outbox=await events()
    assert.equal(outbox.length,2)
    process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
    assert.deepEqual(await projectPaidOrder('intent',guestIntent.id),{state:'verified',inserted:1})
    assert.deepEqual(await events(),outbox)
    const {rows:[order]}=await db.query(`SELECT d.* FROM d4u_order_source s JOIN d4u_order d ON d.id=s.order_id
      WHERE s.source_system='legacy_custom_order' AND s.source_key=$1`,[issued.draft_id])
    assert.match(order.order_no,/^CD/)
    assert.match(order.customer_no,/^CUS\d+$/)
    assert.deepEqual([order.status,order.total_paid_cents],['active','3000'])
    const bill=await createInvoice(scope,{target_order_id:order.id,items:[{title:'Balance',quantity:1,unit_price:20}]},
      admin.id,randomUUID(),{suppressEmail:true})
    assert.equal(bill.target_order_id,order.id)
    assert.match(bill.payment_path,/^\/pay\/inv_/)
    const warn=t.mock.method(console,'warn',()=>{})
    t.mock.method(account,'run',async()=>{throw new Error('Projection unavailable')})
    const {intent}=await settle()
    assert.ok(warn.mock.calls.some(c=>c.arguments[1]?.intent_id===intent.id))
    assert.ok((await getIntent(db,intent.id)).settlement_receipt_json)
  })
  await t.test('unified milestones settle native reservations once and cancellation leaves captured funds intact',async sub=>{
    delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
    delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
    sub.after(()=>{process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'})
    for (const stage of ['shipping','delivered','fulfilled','cancelled'] as const) {
      const {id,inventory,level,auth,fulfill}=await stockedPair()
      await db.query(`INSERT INTO d4u_order(id,order_no,medusa_order_id,origin,title,status,
        product_total_cents,grand_total_cents,total_paid_cents)
        VALUES ($1,$1,$1,'website_checkout','Pair','active',39900,39900,39900)`,[id])
      const advance=(version:number,stage:'shipping'|'delivered'|'cancelled')=>accountDatabase(db).run(work=>
        updateUnifiedOrderMilestones(work,{id,version,status:stage},{scope,actorId:admin.id}))
      if (stage==='cancelled') {
        await advance(1,'cancelled')
        await advance(2,'cancelled')
        assert.equal((await orders.retrieveOrder(id)).status,'canceled')
        assert.equal((await db.query('SELECT id FROM refund WHERE payment_id=$1',[auth.id])).rows.length,0)
      } else if (stage==='fulfilled') {
        await act(id,{...fulfill,items:[{...fulfill.items[0],quantity:2}]})
        await advance(1,'shipping')
        assert.equal((await detail(id)).fulfillment_status,'fulfilled')
      } else {
        if (stage==='shipping') {
          await advance(1,'shipping')
          assert.equal((await detail(id)).fulfillment_status,'shipped')
          await advance(2,'shipping')
        }
        await advance(stage==='shipping'?3:1,'delivered')
        assert.equal((await detail(id)).fulfillment_status,'delivered')
        assert.equal((await db.query('SELECT id FROM order_fulfillment WHERE order_id=$1',[id])).rows.length,1)
      }
      const [stock]=await inventory.listInventoryLevels(level)
      assert.equal(Number(stock.stocked_quantity),stage==='cancelled'?3:1)
      assert.equal(Number(stock.reserved_quantity),0)
    }
  })
  await t.test('$399 paid order uses native reservations, two packages, two shipments and two deliveries',async()=>{
    const {id,fulfill,inventory,level}=await stockedPair()
    for(const package_id of ['one','two']) {
      const command={...fulfill,package_id,version:(await detail(id)).version,idempotency_key:randomUUID()}
      const receipt=await apply(id,command)
      assert.deepEqual(await apply(id,command),receipt)
      await assert.rejects(act(id,{...fulfill,package_id}),{httpStatus:409})
      const fulfillment_id=receipt.resource_id
      const ship={action:'ship',carrier:'Local',tracking_number:package_id,fulfillment_id}
      await act(id,ship)
      await assert.rejects(act(id,ship),{httpStatus:409})
      await act(id,{action:'complete',fulfillment_id})
      const after=await detail(id)
      assert.equal(after.fulfillment_status,package_id==='one'?'partially_delivered':'delivered')
      assert.equal(after.risk_status,'clear')
      assert.equal(after.amounts.net_minor,39900)
    }
    const [remaining]=await inventory.listInventoryLevels(level)
    assert.equal(Number(remaining.stocked_quantity),1)
    assert.equal(Number(remaining.reserved_quantity),0)
  })
  await t.test('a full refund fences even completely untouched stock and reservations',async()=>{
    const {id,auth,fulfill}=await stockedPair()
    await act(id,{action:'refund',allocation_id:auth.id,amount_minor:39900,currency_code:'usd',reason:'All items'})
    assert.equal((await detail(id)).refund_status,'full')
    await assert.rejects(act(id,fulfill),{httpStatus:409})
    await assert.rejects(guardNativeOperation(db,'/admin/orders/'+id+'/Fulfillments',fulfill),{httpStatus:409})
    assert.equal((await detail(id)).fulfillment_status,'unfulfilled')
  })
  for(const scenario of ['full','partial','partial with packing','address change']) {
    await t.test('two units and a shipped package after '+scenario,async()=>{
      const {id,auth,fulfill}=await stockedPair()
      const first=(await act(id,fulfill)).resource_id!
      const ship=(fulfillment_id:string)=>({action:'ship',carrier:'Local',tracking_number:randomUUID(),fulfillment_id})
      await act(id,ship(first))
      const second={...fulfill,package_id:'next'}
      const packed=scenario==='partial' ? undefined : (await act(id,second)).resource_id!
      await orders.updateOrders(id,{shipping_address:{...address,city:'Boston'}})
      await act(id,{action:'verify_address'})
      const base='/admin/orders/'+id+'/fulfillments'
      const complete={action:'complete',fulfillment_id:first}
      if (packed) {
        await assert.rejects(act(id,ship(packed)),{httpStatus:409})
        await assert.rejects(guardNativeOperation(db,base+'/'+packed+'/shipments',{}),{httpStatus:409})
      }
      if (scenario!=='address change') {
        const full=scenario==='full'
        await act(id,{action:'refund',allocation_id:auth.id,amount_minor:full?39900:19950,currency_code:'usd',reason:'Return'})
        const snapshot=await detail(id)
        assert.equal(snapshot.refund_status,full?'full':'partial')
        assert.equal(snapshot.blocked_actions.fulfill,'REVIEW_REQUIRED')
        assert.equal(snapshot.blocked_actions.ship,'REVIEW_REQUIRED')
        await assert.rejects(act(id,second),{httpStatus:409})
        await assert.rejects(guardNativeOperation(db,base,second),{httpStatus:409})
        await assert.rejects(act(id,ship(packed??first)),{httpStatus:409})
        if (full) {
          assert.equal(snapshot.blocked_actions.complete,'REVIEW_REQUIRED')
          await assert.rejects(act(id,complete),{httpStatus:409})
          await assert.rejects(guardNativeOperation(db,base+'/'+first+'/mark-as-delivered',{}),{httpStatus:409})
          return
        }
      }
      await guardNativeOperation(db,base+'/'+first+'/mark-as-delivered',{})
      await act(id,complete)
      assert.equal((await detail(id)).fulfillment_status,'partially_delivered')
      await assert.rejects(act(id,complete),{httpStatus:409})
    })
  }
  await t.test('native cancellation interruption freezes new actions and retries only the same projection',async()=>{
    const o=await draft()
    const first=await deposit(o.id)
    const id=first.medusa_order_id!
    const cmd={action:'cancel',reason:'Cancelled locally',version:(await detail(id)).version,idempotency_key:randomUUID()}
    const failed={...runtime,acl:{...runtime.acl,cancelMedusaOrder:async()=>{throw new Error('lost projection')}}}
    await assert.rejects(executeOrderCommand(failed,scope,admin,access,id,cmd),{code:'ORDER_ACTION_PENDING'})
    assert.deepEqual((await detail(id)).allowed_actions,[])
    await assert.rejects(act(id,record(1)),{httpStatus:409})
    const receipt=await apply(id,cmd)
    assert.equal((await detail(id)).order_status,'cancelled')
    assert.deepEqual(await apply(id,cmd),receipt)
    const native=await scope.resolve(Modules.ORDER).retrieveOrder(id)
    assert.equal(native.status,'canceled')
    const cancelled=await detail(id)
    assert.equal(cancelled.amounts.due_minor,0)
    assert.ok(cancelled.finance.approved_difference_minor<=10000)
  })
  for (const point of ['before commit','before projection','after projection']) {
    await t.test('custom cancellation survives lost reply '+point+' and simultaneous retries',async()=>{
      const o=await draft()
      const id=(await deposit(o.id)).medusa_order_id!
      const cmd={action:'cancel',reason:'Closing',version:(await detail(id)).version,idempotency_key:randomUUID()}
      const fail=()=>{throw new Error('lost commit reply')}
      const interrupted={...runtime,transaction:async run=>{
        const result=await runtime.transaction(async tx=>{
          const value=await run(tx)
          if (point==='before commit') fail()
          return value
        })
        if (point==='before projection') fail()
        return result
      },reader:{...runtime.reader,query:(sql:string,params?:any[])=>
        sql.startsWith('UPDATE d4u_order_action')?fail():runtime.reader.query(sql,params)}} as typeof runtime
      await assert.rejects(executeOrderCommand(interrupted,scope,admin,access,id,cmd),/lost commit reply/)
      const facts=async()=> (await db.query(`SELECT c.cancellation_summary_json AS approval,c.version,o.status,
        (SELECT count(*)::int FROM d4u_custom_refund WHERE custom_order_id=c.id) AS refunds,
        (SELECT state FROM d4u_order_action WHERE order_id=o.id AND action='cancel') AS action
        FROM d4u_custom_order c JOIN "order" o ON o.id=c.medusa_order_id WHERE c.id=$1`,[o.id])).rows[0]
      const before=await facts()
      assert.equal(before.status,point==='after projection'?'canceled':'pending')
      assert.equal(before.action,point==='before commit'?null:'running')
      if (point!=='before commit') {
        await assert.rejects(apply(id,{...cmd,reason:'Another reason'}),{httpStatus:409})
        await assert.rejects(executeOrderCommand(runtime,scope,{...admin,id:'other'},access,id,cmd),{httpStatus:409})
      }
      const results=await Promise.all([apply(id,cmd),apply(id,cmd)])
      assert.deepEqual(results[0],results[1])
      assert.equal(results[0].status,'applied')
      const after=await facts()
      assert.equal(after.status,'canceled')
      assert.equal(after.action,'applied')
      assert.equal(after.refunds,0)
      if (point!=='before commit') {
        assert.deepEqual(after.approval,before.approval)
        assert.equal(after.version,before.version)
      }
    })
  }
  await shippingPaymentCases(t,runtime,detail)
  await t.test('mounted Medusa admin routes authenticate live grants and fence native writes on a promoted order',async sub=>{
    const user=await scope.resolve(Modules.USER).createUsers({email:randomUUID()+'@example.test'})
    const old=process.env.STAFF_ACCESS_ENABLED
    process.env.STAFF_ACCESS_ENABLED='true'
    sub.after(()=>{ if(old===undefined) delete process.env.STAFF_ACCESS_ENABLED; else process.env.STAFF_ACCESS_ENABLED=old })
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES ($1,$2,$3,now(),now())`,[randomUUID(),'staff:'+user.id,{enabled:true,super_admin:true,pages:[]}])
    const o=await draft()
    const id=(await deposit(o.id)).medusa_order_id!
    const router=express()
    const container=scope.createScope()
    container.register('customizationRuntime',asValue(runtime))
    let disconnected=latch()
    router.use((req:any,res,next)=>{
      req.scope=container.createScope()
      if (req.headers['x-local-abort']) res.once('close',disconnected.release)
      next()
    })
    router.use(cookies())
    register()
    await loadApi({app:router,container:container as any,
      plugins:[{resolve:resolve('src'),name:'app',id:'app',version:'0.0.1',options:{}}]})
    const server=router.listen(0,'127.0.0.1')
    sub.after(()=>new Promise<void>((done,reject)=>server.close(err=>err?reject(err):done())))
    await once(server,'listening')
    const url='http://127.0.0.1:'+(server.address() as AddressInfo).port
    const bearer=sign({actor_id:user.id,actor_type:'user',auth_identity_id:randomUUID()},'test')
    const request=async(path:string,status:number,body?:Row)=>{
      const res=await fetch(url+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+bearer,
        'content-type':'application/json'},body:body?JSON.stringify(body):undefined})
      const data=await res.json() as Row
      assert.equal(res.status,status,path+' '+JSON.stringify(data))
      return data
    }
    await sub.test('shipping overrides survive real Medusa fulfillment and shipment validation only on success',async()=>{
      const {id,fulfill}=await stockedPair()
      const source=await orders.retrieveOrder(id)
      const bills='/admin/shipping-fee-bills'
      const input={source_order_type:'native_order',source_order_id:id,source_order_no:String(source.display_id),
        customer_email:randomUUID()+'@example.test',requested_shipping_method:'Express',amount_cents:1800}
      await request(bills,404,{...input,source_order_id:'order_missing'})
      await request(bills,409,{...input,source_order_no:'other'})
      const {bill}=await request(bills,201,input)
      const audit=async()=>(await request(bills+'/'+bill.id,200)).bill.override_ship_audit_json
      const path='/admin/orders/'+id+'/fulfillments'
      const body={items:fulfill.items,location_id:fulfill.location_id,no_notification:true}
      const force={force_ship_with_unpaid_shipping_bill:true,force_ship_reason:'  Release per supervisor  '}
      const warning=await request(path,409,body)
      assert.equal(warning.code,'UNPAID_SHIPPING_BILL_WARNING')
      assert.equal(warning.unpaid_shipping_bills[0].id,bill.id)
      await request(path,409,{...body,...force,force_ship_reason:' '})
      await request(path,400,{...body,...force,no_notification:123})
      assert.equal(await audit(),null)
      const result=await request(path,200,{...body,...force})
      const [pack]=await scope.resolve(Modules.FULFILLMENT).listFulfillments({location_id:fulfill.location_id})
      assert.equal(result.order.id,id)
      assert.deepEqual((await audit()).map(a=>[a.staff_id,a.reason,a.action]),[[user.id,'Release per supervisor','fulfill']])
      const ship=path+'/'+pack.id+'/shipments'
      assert.equal((await request(ship,409,{items:[]})).code,'UNPAID_SHIPPING_BILL_WARNING')
      await request(ship,400,{items:[],labels:[{}],...force})
      assert.equal((await audit()).length,1)
      await request(ship,200,{items:[],no_notification:true,...force})
      assert.deepEqual((await audit()).map(a=>a.action),['fulfill','ship'])
      assert.equal((await detail(id)).amounts.total_minor,39900)
    })
    await sub.test('invoice void respects the order lock and fences native writes until cancellation finishes',async()=>{
      const email=randomUUID()+'@example.test'
      const invoice=await createInvoice(scope,{email,items:[{title:'Setting',unit_price:20,quantity:1}]},
        user.id,randomUUID(),{suppressEmail:true})
      const path='/admin/invoices/'+invoice.display_id+'/void'
      const {payment_collection_id}=await invoiceRecord(String(invoice.display_id))
      const states=async()=> (await db.query(`SELECT state FROM d4u_order_action
        WHERE order_id=$1 AND action='native_write'`,[invoice.id])).rows
      const other=await db.connect()
      try {
        await other.query('BEGIN')
        await other.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['oc:'+invoice.id])
        await request(path,409,{})
        assert.deepEqual(await states(),[])
      } finally {await other.query('ROLLBACK');other.release()}

      const entered=latch(),resume=latch()
      const original=orders.cancel
      orders.cancel=(async(...args:any[])=>{
        entered.release()
        await resume.wait
        return (original as Function).apply(orders,args)
      }) as typeof original
      try {
        const pending=request(path,200,{})
        await Promise.race([entered.wait,pending.then(()=>assert.fail('cancellation not entered'))])
        assert.deepEqual(await states(),[{state:'running'}])
        await request('/admin/payment-collections/'+payment_collection_id+'/mark-as-paid',409,{order_id:invoice.id})
        await request('/admin/shipping-fee-bills',409,{source_order_type:'native_order',source_order_id:invoice.id,
          source_order_no:String(invoice.display_id),customer_email:email,requested_shipping_method:'Express',amount_cents:500})
        resume.release()
        assert.equal((await pending).invoice.status,'canceled')
        assert.equal((await request(path,409,{})).code,'INVOICE_CANCELED')
        assert.deepEqual(await states(),[{state:'applied'}])
      } finally {resume.release();orders.cancel=original}
    })
    await sub.test('invoice edits, resend and transactional void follow receipt and refund status',async context=>{
      const previous={...process.env}
      context.after(()=>{process.env=previous})
      Object.assign(process.env,{INVOICE_EMAIL_ENABLED:'true',STOREFRONT_URL:'https://testmedusa.365d4u.com'})
      const email=randomUUID()+'@example.test'
      const invoice=await createInvoice(scope,{email,items:[{title:'Setting',unit_price:20,quantity:1}]},
        user.id,randomUUID(),{suppressEmail:true})
      const path='/admin/invoices/'+invoice.display_id
      const record=await invoiceRecord(String(invoice.display_id))
      const session=await payment.createPaymentSession(record.payment_collection_id,{amount:20,currency_code:'usd',
        provider_id:'pp_system_default',data:{invoice_number:invoice.display_id}})
      // Exercise a signed provider result while Medusa still sees a pending session.
      await db.query("UPDATE payment_session SET provider_id='pp_paypal_paypal' WHERE id=$1",[session.id])
      const key='paypal-receipt:'+session.id
      await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
        VALUES ($1,$2,$3,now(),now())`,[randomUUID(),key,{status:'pending',reason:'ECHECK'}])
      const edit={email,note:'Updated',contact_version:0}
      const blocked=async(base:string,status:string)=>{
        const {invoice}=await request(base,200)
        assert.equal(invoice.status,status)
        if(status==='on_hold') assert.equal(invoice.payment_reason,'echeck')
        for(const suffix of ['','/resend','/void','/payment-policy']){
          const response=await request(base+suffix,409,suffix==='/payment-policy'?{no_ocean_limit:true}:edit)
          assert.equal(response.code,'INVOICE_'+status.toUpperCase())
          assert.match(response.message,/awaiting confirmation|refunded|paid|canceled/i)
        }
        assert.equal((await request(base,200)).invoice.contact_version,invoice.contact_version)
        assert.deepEqual((await db.query("SELECT id FROM d4u_order_action WHERE order_id=$1 AND action='native_write'",
          [invoice.id])).rows,[])
      }
      await blocked(path,'on_hold')
      await db.query("UPDATE d4u_content_record SET payload=$2 WHERE key=$1",[key,{status:'failed'}])
      assert.equal((await request(path,200,edit)).invoice.status,'failed')
      const sent=await fetch(url+path+'/resend',{method:'POST',headers:{authorization:'Bearer '+bearer,
        'idempotency-key':randomUUID(),'content-type':'application/json'},body:'{}'})
      assert.equal(sent.status,202)
      assert.equal((await sent.json() as Row).queued,true)
      assert.equal((await request(path+'/void',200,{})).invoice.status,'canceled')
      const paid=await paidOrder()
      const paidPath='/admin/invoices/'+(await orders.retrieveOrder(paid.id)).display_id
      await blocked(paidPath,'paid')
      await refundPaymentWorkflow(scope).run({input:{payment_id:paid.auth.id,amount:paid.amount,idempotency_key:randomUUID()}})
      await blocked(paidPath,'refunded')
    })
    await sub.test('manual invoices use an IAM SID, live grants and the real Medusa workflows',async context=>{
      const previous={...process.env}
      context.after(()=>{process.env=previous})
      const subject=randomUUID()
      Object.assign(process.env,{STAFF_IAM_ENABLED:'true',IAM_ISSUER:url+'/issuer',IAM_CLIENT_ID:randomUUID(),
        IAM_RESOURCE:url+'/resource',IAM_INTERNAL_RESOURCE:url+'/internal',IAM_CLIENT_SECRET:randomToken(),
        IAM_SCOPES:'openid profile',IAM_REDIRECT_URI:url+'/auth/staff/iam/callback',
        STAFF_IAM_TOKEN_ENCRYPTION_KEY:randomToken(),STAFF_IAM_UPSTREAM_APP_ID:'invoice-test-app',
        INVOICE_EMAIL_ENABLED:'true',STOREFRONT_URL:'https://testmedusa.365d4u.com'})
      const config=iamConfig()
      const identity={subject,sessionId:randomUUID(),clientId:config.clientId,expiresAt:new Date(Date.now()+3600000).toISOString(),
        scopes:['openid'],user:{name:'Local staff',email:randomUUID()+'@example.test',image:null},upstreamIdentity:{provider:'feishu' as const,subject}}
      await db.query(`INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,listed)
        VALUES('feishu',$1,$2,true)`,[config.appId,subject])
      await db.query(`INSERT INTO d4u_staff_direct_grant(upstream_provider,upstream_app_id,open_id,permissions)
        VALUES('feishu',$1,$2,'{invoices}')`,[config.appId,subject])
      const sid=await login(scope,config,identity,{access_token:randomToken(),expires_in:3600})
      assert.ok(sid)
      const staffId=(await db.query('SELECT user_id FROM d4u_staff_iam_binding WHERE subject=$1',[subject])).rows[0].user_id
      const grant=async (write:boolean)=>db.query(`UPDATE d4u_staff_direct_grant SET permissions=$3
        WHERE upstream_provider='feishu' AND upstream_app_id=$1 AND open_id=$2`,
        [config.appId,subject,write?['invoices','create_invoices']:['invoices']])
      const send=async(path:string,status:number,body?:Row,key:string=randomUUID())=>{
        const res=await fetch(url+'/admin/invoices'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',
          cookie:'d4u_staff_iam_sid='+sid,origin:url,'idempotency-key':key},body:body?JSON.stringify(body):undefined})
        const text=await res.text()
        assert.equal(res.status,status,path+' '+text)
        return JSON.parse(text)
      }
      await grant(false)
      await send('',403,{})
      await grant(true)
      delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
      delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
      const target=(await db.query(`SELECT id FROM d4u_order WHERE customer_no IS NOT NULL
        AND status='active' AND deleted_at IS NULL AND NOT is_test LIMIT 1`)).rows[0]
      assert.ok(target)
      const targeted={target_order_id:target.id,items:[{title:'Setting',unit_price:20,quantity:1}]}
      assert.equal((await send('',403,targeted)).code,'TRANSITION_MANAGED_BY_FLOW')
      const {invoice}=await send('',201,{email:randomUUID()+'@example.test',note:'First',items:[{title:'Setting',unit_price:20,quantity:1}]})
      const path='/'+invoice.display_id
      assert.equal(invoice.created_by,staffId)
      assert.match(invoice.payment_path,/^\/pay\/inv_/)
      assert.equal((await send('?search='+invoice.display_id,200)).invoices[0].id,invoice.id)
      assert.equal((await send(path,200)).invoice.note,'First')
      const email=randomUUID()+'@example.test'
      assert.equal((await send(path,200,{email,note:'Updated',contact_version:0})).invoice.invoice_email,email)
      const key=randomUUID()
      for (let i=0;i<2;i++) assert.equal((await send(path+'/resend',202,{},key)).queued,true)
      assert.equal((await db.query(`SELECT 1 FROM d4u_content_record WHERE key LIKE 'invoice-mail:%:resend:%'
        AND payload->>'order_id'=$1 AND payload->>'channel'='customer'`,[invoice.id])).rows.length,1)
      assert.equal((await send(path+'/void',200,{})).invoice.status,'canceled')
      assert.equal((await send(path+'/resend',409,{})).code,'INVOICE_CANCELED')
      process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
      assert.equal((await send('',201,targeted)).invoice.target_order_id,target.id)
      await grant(false)
      for (const action of ['','/resend','/void']) await send(path+action,403,{})
    })
    await sub.test('a native write retains a durable slot until the handler finishes',async()=>{
      const p=await paidOrder(false)
      const entered=latch(),resume=latch()
      const original=orders.updateOrders
      orders.updateOrders=(async(...args:any[])=>{
        entered.release()
        await resume.wait
        return (original as Function).apply(orders,args)
      }) as typeof original
      try {
        const edit=request('/admin/orders/'+p.id,200,{email:'updated@example.test'})
        await Promise.race([entered.wait,edit.then(()=>assert.fail('handler not entered'))])
        const states=async()=> (await db.query("SELECT state FROM d4u_order_action WHERE order_id=$1 AND action='native_write'",[p.id])).rows
        assert.deepEqual(await states(),[{state:'running'}])
        await assert.rejects(apply(p.id,p.cmd),{httpStatus:409})
        resume.release()
        await edit
        assert.deepEqual(await states(),[{state:'applied'}])
        await assert.rejects(apply(p.id,p.cmd),{httpStatus:409})
      } finally {resume.release();orders.updateOrders=original}
    })
    await sub.test('native Invoice reason is preserved and a replay cannot switch its evidence',async()=>{
      const p=await paidOrder()
      const reason=await payment.createRefundReasons({label:'Adjustment',code:randomUUID()})
      const path='/admin/payments/'+p.auth.id+'/refund'
      const body={amount:40,note:'Return',idempotency_key:randomUUID(),refund_reason_id:reason.id}
      assert.equal((await request(path,200,body)).payment.id,p.auth.id)
      await request(path,200,body)
      await request(path,409,{...body,refund_reason_id:randomUUID()})
      assert.deepEqual(await effects(p),[1,1,1])
      assert.equal((await detail(p.id)).amounts.total_minor,11000)
    })
    await sub.test('mixed-case operations use the same mounted native gates',async()=>{
      const p=await paidOrder(false)
      const base='/admin/orders/'+p.id
      for (const [route,body] of [
        [base+'/Fulfillments',{items:[{id:'missing',quantity:1}],location_id:'missing'}],
        [base+'/Cancel',{}],['/admin/payments/'+p.auth.id+'/Refund',{amount:999}],
        ['/admin/payments/'+p.auth.id+'/Capture',{amount:1}],
        ['/admin/payment-collections/'+p.collection+'/Mark-As-Paid',{order_id:p.id}],
        [base+'/Payment-Sessions',{}],
        [base+'/Fulfillments/unknown/Shipments',{items:[]}],
        [base+'/Fulfillments/unknown/Mark-As-Delivered',{}],
        ['/admin/orders/'+id+'/Cancel',{}],
      ] as const) assert.equal((await request(route,409,body)).code,'ORDER_ACTION_CONFLICT',route)
    })
    for (const invoice of [true,false]) for (const keyed of [true,false]) for (const unknown of [true,false]) {
      await sub.test('HTTP disconnect '+(invoice?'invoice':'standard')+(keyed?' shared key':' generated key')+
        (unknown?' unknown then reconciled':' success'),async()=>{
        const p=await paidOrder(invoice)
        const native='/admin/payments/'+p.auth.id+'/refund',center='/admin/order-center/orders/'+p.id+'/actions'
        const body={amount:40,note:p.cmd.reason,...keyed&&{idempotency_key:p.cmd.idempotency_key}}
        const controller=new AbortController()
        const entered=latch(),resume=latch()
        disconnected=latch()
        const remote=guarded(p,unknown?'PENDING':'COMPLETED')
        const original=payment.refundPayment
        payment.refundPayment=async(...args)=>{
          entered.release()
          await resume.wait
          return original.apply(payment,args)
        }
        try {
          const client=fetch(url+native,{method:'POST',headers:{authorization:'Bearer '+bearer,
            'content-type':'application/json','x-local-abort':'yes'},body:JSON.stringify(body),signal:controller.signal})
          await Promise.race([entered.wait,client.then(async r=>assert.fail('did not enter workflow '+r.status+' '+await r.text()))])
          const action=await state(p)
          assert.equal(action.state,'running')
          if (keyed) assert.equal(action.request_key,p.cmd.idempotency_key)
          await request(center,409,p.cmd)
          controller.abort()
          await assert.rejects(client,{name:'AbortError'})
          await disconnected.wait
          await request(center,409,p.cmd)
          await request(center,409,{...p.cmd,idempotency_key:randomUUID()})
          assert.deepEqual(await effects(p),[0,0,0])
          resume.release()
          await remote.entered.wait
          const replay={...p.cmd,idempotency_key:action.request_key}
          assert.equal((await request(center,202,replay)).receipt.status,'pending')
          remote.resume.release()
          for (let n=0;n<100 && (await state(p)).state==='running';n++)
            await new Promise(resolve=>setTimeout(resolve,20))
          assert.equal((await state(p)).state,unknown?'uncertain':'applied')
          if (unknown) {
            await request(center,409,replay)
            await request(center,409,{...p.cmd,version:(await detail(p.id)).version,idempotency_key:randomUUID()})
            assert.deepEqual(await effects(p),[0,0,0])
            // Simulate a merchant reconciliation on the matching guard.
            await db.query(`UPDATE d4u_payment_refund_guard SET status='succeeded'
              WHERE business_env='test' AND capture_id=$1 AND status='pending_reconciliation'`,[p.capture])
          }
          assert.equal((await request(center,200,replay)).receipt.action_id,action.id)
          if (!keyed) await request(center,409,p.cmd)
          assert.equal((await request(native,200,{...body,idempotency_key:action.request_key})).payment.id,p.auth.id)
          assert.equal(remote.sent(),1)
          assert.deepEqual(await effects(p),[1,1,1])
          assert.equal((await detail(p.id)).amounts.net_minor,(p.amount-40)*100)
        } finally {
          resume.release()
          remote.restore()
          payment.refundPayment=original
        }
      })
    }
    await request('/admin/orders/'+id+'/cancel',409,{})
    const path='/admin/order-center/orders/'+id
    const {order}=await request(path,200)
    const cmd={...record(40000),idempotency_key:randomUUID(),version:order.version}
    const first=await request(path+'/actions',200,cmd)
    assert.deepEqual(await request(path+'/actions',200,cmd),first)
    assert.equal((await request(path,200)).order.amounts.net_minor,50000)
    await db.query(`UPDATE d4u_content_record SET payload=$2 WHERE key=$1`,['staff:'+user.id,
      {enabled:true,super_admin:false,pages:['custom-orders'],custom_order_role:'staff'}])
    await request(path+'/actions',403,cmd)
    assert.equal((await detail(id)).amounts.net_minor,50000)
    const cancel={action:'cancel',version:(await detail(id)).version,idempotency_key:randomUUID(),reason:'Customer request'}
    await request(path+'/actions',400,{...cancel,approved_refund_cents:50000})
    await request(path+'/actions',200,cancel)
    const stopped=await detail(id)
    assert.equal(stopped.amounts.total_minor,10000)
    assert.equal(stopped.finance.approved_difference_minor,40000)
    const allocation=stopped.finance.allocations.find((a:Row)=>a.captured_minor===40000)
    const refund={action:'refund',allocation_id:allocation.allocation_id,currency_code:'usd',amount_minor:40000,
      reason:'Approved cancellation',offline_reference:randomUUID()}
    await request(path+'/actions',403,{...refund,version:stopped.version,idempotency_key:randomUUID()})
    await assert.rejects(act(id,{...refund,amount_minor:40001}),{httpStatus:409})
    await act(id,refund)
    const final=await detail(id)
    assert.equal(final.amounts.net_minor,10000)
    assert.equal(final.finance.approved_difference_minor,0)
    assert.ok(!final.allowed_actions.includes('refund'))
  })
  await t.test('independent connections cannot cancel and collect against the same snapshot',async()=>{
    const o=await draft()
    const first=await deposit(o.id)
    const id=first.medusa_order_id!
    const version=(await detail(id)).version
    const cancel={action:'cancel',reason:'requested',version,idempotency_key:randomUUID()}
    const race=await Promise.allSettled([apply(id,cancel),apply(id,{...record(100),version,idempotency_key:randomUUID()})])
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
    const after=await detail(id)
    assert.ok(after.order_status==='cancelled' && after.amounts.net_minor===10000 ||
      after.order_status==='active' && after.amounts.net_minor===10100)
    if (race[0].status==='fulfilled') assert.deepEqual(await apply(id,cancel),race[0].value)
  })
  const project=(id:string)=>runtime.transaction(tx=>recordOrderEvents(tx,id))
  const eventsFor=async(id:string,type:string)=>(await db.query(
    'SELECT * FROM d4u_order_event WHERE order_id=$1 AND event_type=$2 ORDER BY occurred_at,cause_key',[id,'order.'+type])).rows
  const notify=(id:string)=>orderSubscriber({container:scope,event:{name:'payment.captured',data:{id}}} as any)
  const captureDates=async(id:string)=>(await db.query(`SELECT c.created_at FROM order_payment_collection l
    JOIN payment p ON p.payment_collection_id=l.payment_collection_id JOIN capture c ON c.payment_id=p.id
    WHERE l.order_id=$1 ORDER BY c.created_at,c.id`,[id])).rows.map(r=>r.created_at.toISOString())
  for (const signals of [true,false]) await t.test('PG17 edit and top-up between projections, signals='+signals,async t=>{
    targets(t)
    const {id,auth}=await paidOrder(false)
    if (signals) await notify(auth.id)
    const item=(await orders.retrieveOrder(id,{relations:['items']})).items![0]
    await guardNativeOperation(db,'/admin/order-edits',{order_id:id})
    await beginOrderEditOrderWorkflow(scope).run({input:{order_id:id}})
    await orderEditUpdateItemQuantityWorkflow(scope).run({input:{order_id:id,items:[{id:item.id,quantity:3}]}})
    await requestOrderEditRequestWorkflow(scope).run({input:{order_id:id,requested_by:admin.id}})
    await confirmOrderEditRequestWorkflow(scope).run({input:{order_id:id,confirmed_by:admin.id}})
    assert.equal((await detail(id)).amounts.due_minor,19950)
    const {result:[next]}=await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:id,amount:199.5}})
    const extra=await authorize(next.id,199.5)
    await guardNativeOperation(db,'/admin/payments/'+extra.id+'/capture',{amount:199.5})
    await capturePaymentWorkflow(scope).run({input:{payment_id:extra.id,amount:199.5}})
    if (signals) await Promise.all(Array.from({length:6},()=>notify(extra.id)))
    for (let n=0;n<2;n++) await reconcileOrderEvents(runtime,{warn(){}})
    assert.deepEqual((await db.query(`SELECT settlement_sequence,was_due FROM d4u_order_settlement WHERE order_id=$1`,
      [id])).rows,[{settlement_sequence:2,was_due:false}])
    const paid=await eventsFor(id,'fully_paid')
    assert.deepEqual(paid.map(e=>[e.payload.settlement_sequence,e.payload.amounts.net_minor]),[[1,39900],[2,59850]])
    assert.deepEqual(paid.map(e=>e.payload.occurred_at),await captureDates(id))
    assert.equal((await eventsFor(id,'payment_recorded')).length,2)
  })
  for(const invoice of [false,true]) await t.test('PG17 delayed projection after refund, invoice='+invoice,async()=>{
    const {id,auth,cmd,amount}=await paidOrder(invoice)
    await apply(id,cmd)
    await notify(auth.id)
    await project(id)
    for(const type of ['fully_paid','payment_recorded']) {
      const rows=await eventsFor(id,type)
      assert.deepEqual(rows.map(e=>e.payload.amounts.net_minor),[amount*100])
      assert.deepEqual(rows.map(e=>e.payload.occurred_at),await captureDates(id))
    }
    const [refund]=await eventsFor(id,'refund_settled')
    assert.equal(refund.payload.amounts.net_minor,amount*100-4000)
  })
  const logger={warn(){}}
  const deliveries=async(id:string,type:string)=>(await db.query(`SELECT d.* FROM d4u_order_delivery d
    JOIN d4u_order_event e USING(event_id,business_env) WHERE order_id=$1 AND event_type=$2 ORDER BY d.target`,
    [id,'order.'+type])).rows
  const retryNow=(id:string)=>db.query(`UPDATE d4u_order_delivery d SET next_at=now() FROM d4u_order_event e
    WHERE e.event_id=d.event_id AND e.order_id=$1`,[id])
  function targets(t:TestContext) {
    const saved={...process.env}
    t.after(()=>{process.env=saved})
    Object.assign(process.env,{ORDER_CENTER_EVENTS_START_AT:new Date().toISOString(),
      ORDER_CENTER_WEBHOOK_URL:'https://hook.invalid/events',ORDER_CENTER_WEBHOOK_SECRET:'offline',
      ORDER_CENTER_AMQP_URL:'amqps://broker.invalid/test',ORDER_CENTER_AMQP_QUEUE:'center.test'})
    const received:{webhook:Row[];amqp:Row[]}={webhook:[],amqp:[]}
    const options={rejectWebhook:false,loseConfirm:false}
    const send=(rt=runtime)=>dispatchOrderEvents(rt,logger,{
      fetch:async(_,init)=>{
        if (options.rejectWebhook) return new Response(null,{status:503})
        received.webhook.push(JSON.parse(String(init!.body)))
        return new Response(null,{status:204})
      },
      connect:async()=>Object.assign(new EventEmitter(),{async close(){},async createConfirmChannel(){
        return Object.assign(new EventEmitter(),{async assertQueue(){},
          sendToQueue(_queue:string,body:Buffer){received.amqp.push(JSON.parse(body.toString()))},
          async waitForConfirms(){if (options.loseConfirm) throw new Error('lost connection')}})
      }}) as any})
    return {options,send,both:(id:string,type?:string)=>Object.values(received).map(list=>
      list.filter(e=>e.order_id===id && (!type || e.event_type==='order.'+type)))}
  }
  const custom=async(body:Row={})=>createCustomDraft(runtime,{actor:admin,body:{title:'Local',
    product_total_cents:200000,shipping_fee_cents:5000,customer_email:randomUUID()+'@example.test',...body}})
  const produce=async(body:Row={})=>{
    const order=await custom(body)
    const first=await recordCustomPayment(runtime,{id:order.id,actor:finance,body:{
      idempotency_key:randomUUID(),amount_cents:205000,note:'Local'}})
    const id=first.medusa_order_id!
    for (const stage of [1,2,3]) await addCustomArtifact(runtime,{actor:admin,id:order.id,body:{stage,kind:'other',
      url:'https://example.test/local',review:{decision:'approved',evidence_note:'test'}}})
    await act(id,{action:'set_address',address})
    return {id,first,order}
  }
  await t.test('PG17 custom shipment keeps all order totals unchanged and audits the override once',async()=>{
    const {id,order}=await produce()
    await act(id,{action:'verify_address'})
    const amounts=(await detail(id)).amounts
    const {bill}=await createShippingFeeBill(runtime,{actor:admin,body:{customer_email:order.customer_email,
      source_order_type:'custom_order',source_order_id:order.id,source_order_no:order.order_no,
      original_shipping_method:'Standard',requested_shipping_method:'Express',amount_cents:1000}})
    const ship={action:'ship',carrier:'Express',tracking_number:'TRACK'}
    await assert.rejects(act(id,ship),{code:'UNPAID_SHIPPING_BILL_WARNING'})
    const cmd={...ship,version:(await detail(id)).version,idempotency_key:randomUUID(),
      force_ship_with_unpaid_shipping_bill:true,force_ship_reason:'  Authorized  '}
    const sent=await apply(id,cmd)
    assert.deepEqual(await apply(id,cmd),sent)
    assert.deepEqual((await detail(id)).amounts,amounts)
    const updated=await getBill(db,bill.id)
    assert.equal(updated.status,'unpaid')
    assert.deepEqual(updated.override_ship_audit_json?.map(a=>[a.staff_id,a.reason]),[[admin.id,'Authorized']])
  })
  async function quote(id:string,product_minor:number,revision=1) {
    await act(id,{action:'propose_quote',product_minor,shipping_minor:5000,reason:'size'})
    await act(id,{action:'confirm_quote',revision,evidence:'approved'})
  }
  await t.test('PG17 metadata after cutover cannot redate prior payment, settlement or cancellation',async t=>{
    const {id}=await paidOrder(false)
    const {result:other}=await createOrderWorkflow(scope).run({input:{...store,currency_code:'usd',status:'pending',
      items:[{title:'Cancel',quantity:1,unit_price:12}]}})
    await cancelOrderWorkflow(scope).run({input:{order_id:other.id,canceled_by:admin.id}})
    const {send,both}=targets(t)
    await orders.updateOrders(id,{metadata:{note:'updated'}})
    await orders.updateOrders(other.id,{metadata:{note:'updated'}})
    await reconcileOrderEvents(runtime,logger)
    const [at]=await captureDates(id)
    for (const [orderId,type,time] of [[id,'fully_paid',at],[id,'payment_recorded',at],[other.id,'cancelled',
      (await db.query('SELECT canceled_at FROM "order" WHERE id=$1',[other.id])).rows[0].canceled_at.toISOString()]]) {
      const [event]=await eventsFor(orderId,type)
      assert.equal(event.payload.occurred_at,time)
      assert.deepEqual((await deliveries(orderId,type)).map(d=>d.last_error),['BEFORE_ACTIVATION','BEFORE_ACTIVATION'])
    }
    await send()
    for(const orderId of [id,other.id]) assert.deepEqual(both(orderId),[[],[]])
  })
  for (const oneSent of [false,true]) await t.test('PG17 same readiness task resumes only unsent targets, one sent='+oneSent,async t=>{
    const {send,both,options}=targets(t)
    const {id}=await produce()
    await act(id,{action:'verify_address'})
    const [ready]=await eventsFor(id,'fulfillment_ready')
    if (oneSent) {
      options.rejectWebhook=true
      await send()
      options.rejectWebhook=false
      await retryNow(id)
    }
    await quote(id,210000)
    await send()
    const blocked=await deliveries(id,'fulfillment_ready')
    assert.deepEqual(blocked.map(d=>d.state),oneSent?['sent','held']:['held','held'])
    assert.ok(blocked.filter(d=>d.state==='held').every(d=>d.last_error==='WAITING_FOR_FULFILLMENT'))
    await act(id,record(10000))
    await Promise.all([project(id),project(id)])
    await Promise.all([send(),send()])
    const [hooks,messages]=both(id,'fulfillment_ready')
    assert.deepEqual(hooks,[ready.payload])
    assert.deepEqual(messages,hooks)
    assert.deepEqual((await deliveries(id,'fulfillment_ready')).map(d=>d.state),['sent','sent'])
    assert.equal((await db.query(`SELECT 1 FROM d4u_notification_review
      WHERE job='fulfillment-resumed' AND source_id=ANY($1)`,[blocked.map(d=>d.id)])).rows.length,oneSent?1:2)
    assert.deepEqual((await db.query('SELECT kind FROM d4u_order_task WHERE order_id=$1 ORDER BY kind',[id]))
      .rows.map(r=>r.kind),['fulfillment_ready','production'])
    assert.equal((await eventsFor(id,'fully_paid')).length,2)
  })
  await t.test('PG17 readiness requires shippable lines and executable reservations at enqueue and send',async t=>{
    const {send,both}=targets(t)
    for (const physical of [false,true]) {
      const {id}=await paidOrder(false,physical)
      if (!physical) {
        const location=await scope.resolve(Modules.STOCK_LOCATION).createStockLocations({name:randomUUID()})
        const inventory=scope.resolve(Modules.INVENTORY)
        const item=await inventory.createInventoryItems({sku:randomUUID(),requires_shipping:false})
        const level={inventory_item_id:item.id,location_id:location.id}
        const line=(await orders.retrieveOrder(id,{relations:['items']})).items![0]
        await inventory.createInventoryLevels({...level,stocked_quantity:3})
        await inventory.createReservationItems({...level,line_item_id:line.id,quantity:2})
      }
      await act(id,{action:'verify_address'})
      await project(id)
      assert.equal((await eventsFor(id,'fulfillment_ready')).length,0)
      await send()
      assert.deepEqual(both(id,'fulfillment_ready'),[[],[]])
    }
    const {id,inventory,level,fulfill}=await stockedPair()
    assert.equal((await eventsFor(id,'fulfillment_ready')).length,0)
    await project(id)
    assert.equal((await eventsFor(id,'fulfillment_ready')).length,1)
    const line_item_id=fulfill.items[0].id
    const [reservation]=await inventory.listReservationItems({line_item_id})
    await inventory.deleteReservationItems(reservation.id)
    await send()
    assert.deepEqual(both(id,'fulfillment_ready'),[[],[]])
    await inventory.createReservationItems({...level,line_item_id,quantity:2})
    await project(id)
    await send()
    assert.deepEqual(both(id,'fulfillment_ready').map(list=>list.length),[1,1])
  })
  await t.test('PG17 resolving only gateway evidence reopens quarantine and preserves the old audit',async t=>{
    const {id,collection,auth}=await paidOrder(false)
    const {send,both}=targets(t)
    const capture=randomUUID()
    await runtime.transaction(tx=>recordEvidence(tx,{family:'paypal',id:capture,targetType:'storefront_checkout',
      targetRef:collection,session:auth.session,amount:39900n,currency:'usd',extra:true}))
    const scan=()=>reconcileOrderEvents(runtime,logger)
    assert.deepEqual(await scan(),{scanned:1,failures:1})
    assert.deepEqual(await scan(),{scanned:0,failures:0})
    await db.query("UPDATE d4u_payment_gateway_evidence SET allocation_status='resolved',updated_at=now() WHERE psp_transaction_id=$1",[capture])
    assert.deepEqual(await scan(),{scanned:1,failures:0})
    assert.equal((await eventsFor(id,'fully_paid')).length,1)
    assert.equal((await db.query(`SELECT 1 FROM d4u_notification_review WHERE source_id=$1 AND job='order-events'
      AND reason='UNVERIFIED_ORDER_LEDGER' AND state='resolved'`,[id])).rows.length,1)
    await send()
    assert.deepEqual(both(id),[[],[]])
  })
  await t.test('PG17 unsafe CRM values are omitted and audited for new and existing events on both targets',async t=>{
    const {send,both}=targets(t)
    const unsafe={crm_contact_id:'person@example.test',crm_channel:'/payit/inv_demo',
      crm_conversation_id:'https://example.invalid/pay/inv_demo',crm_agent_id:'Bearer fixture'}
    const {id,order}=await produce(unsafe)
    const legacy=await db.query(`SELECT payload_json FROM d4u_custom_outbox_event WHERE aggregate_id=$1
      AND delivery_channel IN ('webhook','amqp') AND event_type='custom_order.payment_recorded'`,[order.id])
    assert.equal(legacy.rows.length,2)
    assert.doesNotMatch(JSON.stringify(legacy.rows),/crm_|person@|inv_demo|Bearer/)
    assert.equal((await detail(id)).payment_status,'settled')
    const [payment]=await eventsFor(id,'payment_recorded')
    const [paid]=await eventsFor(id,'fully_paid')
    for (const e of [payment,paid]) assert.doesNotMatch(JSON.stringify(e.payload),/crm_|example|payit|Bearer/)
    // An event stored before routing validation must be safe even on first dispatch.
    await db.query('UPDATE d4u_order_event SET payload=payload||$1::jsonb WHERE event_id=$2',[unsafe,paid.event_id])
    await send()
    const [hooks,messages]=both(id)
    assert.equal(hooks.length,2)
    for (const list of [hooks,messages]) {
      assert.deepEqual(list.map(e=>e.event_id).sort(),[payment.event_id,paid.event_id].sort())
      assert.doesNotMatch(JSON.stringify(list),/crm_|example|payit|Bearer/)
    }
    const {rows:audit}=await db.query(`SELECT * FROM d4u_notification_review WHERE job='order-event-routing'
      AND source_id=ANY($1)`,[[payment.event_id,paid.event_id]])
    assert.equal(audit.length,4)
    assert.doesNotMatch(JSON.stringify(audit),/person@|inv_demo|Bearer/)
  })
  await t.test('PG17 both destinations route combined-card refunds to the original tranche conversation',async t=>{
    const {send,both}=targets(t)
    const email=randomUUID()+'@example.test'
    const origin=await custom({customer_email:email,crm_contact_id:'contact-A',crm_conversation_id:'A',
      crm_agent_id:'agent-A',crm_channel:'chat-A'})
    const other=await custom({customer_email:email,customer_id:origin.customer_id,crm_contact_id:'contact-B',
      crm_conversation_id:'B',crm_channel:'chat-B'})
    const first=await deposit(origin.id)
    await deposit(other.id)
    const card=await createCombinedPaymentCard(runtime,{actor:admin,body:{crm_conversation_id:'C',crm_channel:'chat-C',
      items:[origin,other].map(o=>({custom_order_id:o.id,amount_cents:3000}))}})
    await settleCombinedPaymentCard(runtime,{actor:finance,id:card.id,body:{idempotency_key:randomUUID(),note:'Local'}})
    const tranche=(await db.query(`SELECT id FROM d4u_custom_payment_tranche
      WHERE payment_card_id=$1 AND custom_order_id=$2`,[card.id,origin.id])).rows[0]
    const refund=await refundOrder(runtime,{actor:finance,id:origin.id,body:{idempotency_key:randomUUID(),amount_cents:100,
      tranche_id:tranche.id,reason:'Return',offline_reference:randomUUID(),after_sales_reference:randomUUID()}})
    assert.equal(refund.status,'succeeded')
    await send()
    for (const received of both(first.medusa_order_id!)) {
      const matching=received.filter(e=>e.allocation_id===tranche.id || e.refund_id===refund.id)
      assert.equal(matching.length,2)
      for (const event of matching) assert.deepEqual(Object.fromEntries(Object.entries(event).filter(([k])=>k.startsWith('crm_'))),
        {crm_conversation_id:'C',crm_channel:'chat-C'})
    }
  })
  await t.test('PG17 NFKC legacy queue collision and disabled backlog require a target-specific audited replay',async t=>{
    const {send,both}=targets(t)
    const {id}=await paidOrder(false)
    await project(id)
    const [paid]=await eventsFor(id,'fully_paid')
    process.env.CUSTOM_ORDER_AMQP_QUEUE='ｃｅｎｔｅｒ．ｔｅｓｔ'
    assert.equal(orderSender('amqp'),null)
    delete process.env.ORDER_CENTER_WEBHOOK_SECRET
    await send()
    for (const d of await deliveries(id,'fully_paid')) assert.deepEqual([d.state,d.last_error,d.attempts],
      ['held','TARGET_UNCONFIGURED',0])
    delete process.env.CUSTOM_ORDER_AMQP_QUEUE
    process.env.ORDER_CENTER_WEBHOOK_SECRET='offline'
    await send()
    assert.deepEqual(both(id),[[],[]])
    await replayOrderEvent(runtime,admin.id,{environment:'test',target:'webhook',event_id:paid.event_id,reason:'Confirmed receiver',
      from:new Date(Date.now()-3600000).toISOString(),to:new Date(Date.now()+3600000).toISOString()})
    await send()
    assert.deepEqual(both(id),[[paid.payload],[]])
    assert.deepEqual((await deliveries(id,'fully_paid')).map(d=>d.state),['held','sent'])
    const {id:next}=await paidOrder(false)
    await project(next)
    delete process.env.ORDER_CENTER_WEBHOOK_SECRET
    // An enqueue also observes downtime, even when no dispatcher runs in that window.
    await project((await paidOrder(false)).id)
    process.env.ORDER_CENTER_WEBHOOK_SECRET='offline'
    await send()
    assert.deepEqual(both(next).map(list=>list.length),[0,2])
    assert.deepEqual((await deliveries(next,'fully_paid')).map(d=>d.state),['sent','held'])
  })
  await t.test('PG17 lost sent writeback and missing publish confirmation stay held past lease expiry',async t=>{
    const {send,both,options}=targets(t)
    const {id}=await paidOrder(false)
    await project(id)
    const hook=(await deliveries(id,'fully_paid')).find(d=>d.target==='webhook')!
    options.loseConfirm=true
    const interrupted={...runtime,reader:{...runtime.reader,query:<T extends Row>(sql:string,args:any[]=[])=>{
      if (sql.includes('UPDATE d4u_order_delivery SET state=$3') && args[0]===hook.id && args[2]==='sent')
        throw new Error('writeback failed')
      return runtime.reader.query<T>(sql,args)
    }}}
    await send(interrupted)
    assert.deepEqual((await deliveries(id,'fully_paid')).map(d=>d.state),['held','sending'])
    options.loseConfirm=false
    await retryNow(id)
    await Promise.all([send(),send()])
    assert.deepEqual(both(id,'fully_paid').map(list=>list.length),[1,1])
    for (const d of await deliveries(id,'fully_paid'))
      assert.deepEqual([d.state,d.last_error,d.attempts],['held','DELIVERY_OUTCOME_UNKNOWN',1])
  })
  await t.test('PG17 only an approved price difference can accompany a custom ready event',async t=>{
    const {send,both}=targets(t)
    const {id,first,order}=await produce()
    await quote(id,190000)
    await act(id,{action:'refund',allocation_id:first.tranche_id,currency_code:'usd',amount_minor:10000,
      reason:'Approved reduction',offline_reference:randomUUID()})
    await act(id,{action:'verify_address'})
    assert.ok((await detail(id)).allowed_actions.includes('ship'))
    await quote(id,200000,2)
    await act(id,record(10000))
    await send()
    assert.equal((await eventsFor(id,'fully_paid')).length,2)
    assert.equal((await eventsFor(id,'fulfillment_ready')).length,1)
    for (const list of both(id,'fulfillment_ready')) {
      assert.equal(list.length,1)
      assert.equal(list[0].reductions_only,true)
      assert.equal(list[0].amounts.refunded_minor,10000)
    }
    await refundOrder(runtime,{actor:finance,id:order.id,body:{tranche_id:first.tranche_id,amount_cents:100,
      after_sales_reference:randomUUID(),offline_reference:randomUUID(),reason:'Return',idempotency_key:randomUUID()}})
    assert.ok(!(await detail(id)).allowed_actions.includes('ship'))
  })
  await t.test('PG17 a page of quarantined sources cannot block a subsequent healthy capture',async t=>{
    const {send,both}=targets(t)
    const bad=await orders.createOrders(Array.from({length:100},()=>({currency_code:'usd'})))
    assert.equal(bad.length,100)
    const {id}=await paidOrder(false)
    const scan=()=>reconcileOrderEvents(runtime,logger)
    assert.deepEqual(await scan(),{scanned:100,failures:100})
    assert.deepEqual(await scan(),{scanned:1,failures:0})
    assert.deepEqual(await scan(),{scanned:1,failures:0})
    await send()
    assert.deepEqual(both(id).map(list=>list.length),[2,2])
  })
  await t.test('PG17 old readiness suppression recovers after address verification, shipment ends eligibility',async t=>{
    const {send,both}=targets(t)
    const {id}=await produce()
    await act(id,{action:'verify_address'})
    await act(id,{action:'set_address',address:{...address,city:'Tacoma'}})
    await send()
    assert.deepEqual((await deliveries(id,'fulfillment_ready')).map(d=>d.state),['held','held'])
    const [legacy]=await deliveries(id,'fulfillment_ready')
    await db.query("UPDATE d4u_order_delivery SET state='suppressed',last_error='NO_LONGER_READY' WHERE id=$1",[legacy.id])
    await act(id,{action:'verify_address'})
    assert.deepEqual((await deliveries(id,'fulfillment_ready')).map(d=>d.state),['pending','pending'])
    await act(id,{action:'ship',carrier:'Local',tracking_number:randomUUID()})
    await send()
    assert.deepEqual(both(id,'fulfillment_ready'),[[],[]])
    assert.deepEqual((await deliveries(id,'fulfillment_ready')).map(d=>d.state),['suppressed','suppressed'])
    await project(id)
    assert.ok((await deliveries(id,'fulfillment_ready')).every(d=>d.last_error==='FULFILLMENT_CLOSED'))
  })
  await t.test('PG17 missing historical cancellation time is held and cannot use an unrelated edit time',async t=>{
    const {send,both}=targets(t)
    const {id}=await orders.createOrders({currency_code:'usd',status:'canceled',items:[{title:'Legacy',quantity:1,unit_price:10}]})
    await orders.updateOrders(id,{metadata:{note:'changed'}})
    await project(id)
    await send()
    assert.deepEqual((await deliveries(id,'cancelled')).map(d=>d.last_error),['UNKNOWN_OCCURRENCE','UNKNOWN_OCCURRENCE'])
    assert.deepEqual(both(id),[[],[]])
  })
})
