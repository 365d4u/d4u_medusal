import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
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
import { guardedPayPalRefund } from '../src/modules/payment-shared/refund-guard'
import { recordOceanNotice } from '../src/modules/payment-shared/native-receipts'
import { listAdminOrders, orderReportCTE } from '../src/lib/admin-order-report'
import { createInvoice, invoiceRecord } from '../src/lib/invoices'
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
    await act(id,record(105000))
    for (const stage of [1,2,3]) await addCustomArtifact(runtime,{actor:admin,id:o.id,body:{stage,kind:'other',
      url:'https://example.test/local',review:{decision:'approved',evidence_note:'test'}}})
    assert.equal((await detail(id)).fulfillment_status,'ready_to_ship')
    await act(id,{action:'propose_quote',product_minor:230000,shipping_minor:5000,reason:'extra'})
    await act(id,{action:'confirm_quote',revision:2,evidence:'accepted'})
    assert.equal((await detail(id)).custom_stage,4)
    await act(id,record(10000))
    assert.equal((await detail(id)).amounts.net_minor,235000)
    assert.equal((await db.query("SELECT * FROM d4u_order_task WHERE order_id=$1 AND kind='production'",[id])).rows.length,1)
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
    const version=(await detail(id)).version
    const refund={action:'refund',allocation_id:first.tranche_id,amount_minor:1,currency_code:'usd',reason:'Return',
      offline_reference:randomUUID()}
    const race=await Promise.allSettled([ship,refund].map(cmd=>apply(id,{...cmd,version,idempotency_key:randomUUID()})))
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
    const after=await detail(id)
    if (race[0].status==='fulfilled') {
      assert.equal(after.amounts.net_minor,235000)
      assert.equal(after.fulfillment_status,'shipped')
      await act(id,{action:'complete'})
    } else assert.equal(after.amounts.net_minor,234999)
    await assert.rejects(act(id,ship),{httpStatus:409})
  })
  await t.test('$399 paid order uses native reservations, two packages, two shipments and two deliveries',async()=>{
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
    router.use((req:any,_res,next)=>{req.scope=container.createScope();next()})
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
})
