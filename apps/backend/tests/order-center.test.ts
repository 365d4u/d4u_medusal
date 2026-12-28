import { disabledRefund, historicalRefund } from './historical-refund-fixture'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readOrderCenter } from '../src/modules/customization/order-center'
import { accountOrderQuery, type OrderAccess } from '../src/adapters/order-center-query'
import { orderReportCTE } from '../src/lib/admin-order-report'
import { ORDER_FILTERS, parseOrderQuery } from '../src/shared/contracts'
import { addCustomArtifact, cancelCustomOrder, reviseCustomQuote } from '../src/workflows/customization/orders'
import { refundOrder } from '../src/workflows/customization/refunds'
import { createPaymentIntent } from '../src/workflows/customization/intents'
import { protocolFixture } from './custom-gateway-fixture'
import { clerk, finance, fixture } from './customization-fixture'
import { linkPromotions, nativeReadFixture } from './order-center-fixture'
import type { Row } from '../src/modules/customization/store'

const staff: OrderAccess = { customerId: null, kinds: [...ORDER_FILTERS.order_kind], finance: true, manage:true }
const buyer: OrderAccess = { ...staff, customerId: 'cus_a', finance: false }

test('order center reconciles workflows and native ledgers without duplicating orders or transactions', async t => {
  const { pg, rt, draft, pay, card, settle } = await fixture()
  t.after(() => pg.close())
  await nativeReadFixture(pg)
  const list = async (filters: Row = {}, actor = staff): Promise<Row> =>
    readOrderCenter(pg,actor,parseOrderQuery(filters))
  const detail = async (id: string, actor = staff) => {
    const result = await readOrderCenter(pg,actor,parseOrderQuery({}),id)
    assert.ok('order' in result)
    return result.order as Row
  }
  const report = async (env = 'test') => (await pg.query<Row>(orderReportCTE+' SELECT * FROM all_orders',[env])).rows

  await t.test('standard, authorization, guest, invoice and scoped aggregates', async () => {
    const standard = await detail('ordinary',buyer)
    assert.equal(standard.order_no,'#10001')
    assert.equal(standard.payment_status,'settled')
    assert.equal(standard.amounts.net_minor,39900)
    assert.equal(standard.risk_status,'clear')
    assert.equal(standard.custom,null)
    assert.equal((await detail('guest')).amounts.captured_minor,0)
    assert.equal((await detail('guest')).payment_status,'unpaid')
    const bill = await detail('bill')
    assert.equal(bill.order_no,'INV-17')
    const invoiceBuyer = {...buyer,customerId:'cus_b'}
    assert.equal((await detail('bill',invoiceBuyer)).order_no,'INV-17')
    assert.equal((await list({q:'INV-17'},invoiceBuyer)).count,1)
    for (const q of ['17','#17']) assert.equal((await list({q},invoiceBuyer)).count,0)
    assert.equal(bill.amounts.captured_minor,15000)
    assert.equal(bill.fulfillment_status,'manual')
    assert.equal(bill.payment_status,'settled')
    assert.equal(bill.risk_status,'clear')
    await pg.exec(`INSERT INTO d4u_content_record(id,key,payload) VALUES
      ('review','order:17','{"legacy_receipt_review":true,"medusa_invoice_id":"bill"}')`)
    assert.ok((await detail('bill')).review_reasons.includes('LEGACY_RECEIPT_REVIEW'))
    await pg.exec("DELETE FROM d4u_content_record WHERE id='review'")
    assert.deepEqual(bill.allowed_actions,[])
    assert.equal((await list({},buyer)).count,1)
    assert.deepEqual((await list({offset:'10'},buyer)).orders,[])
    assert.equal((await list({offset:'10'},buyer)).totals[0].total_minor,39900)
    for (const id of ['guest','bill','draft','10001','legacy:10001']) await assert.rejects(detail(id,buyer),{httpStatus:404})
    assert.doesNotMatch(JSON.stringify(standard),/PRIVATE|example.test|finance|alias|address_1|token/)
    assert.equal((await list({q:'82'},buyer)).count,0)
    assert.equal((await list({order_kind:'invoice'}, { ...staff,kinds:['standard'] })).count,0)
    await pg.exec(`INSERT INTO order_fulfillment VALUES ('ordinary','ff');
      INSERT INTO fulfillment(id,shipped_at) VALUES ('ff',now());
      INSERT INTO order_item VALUES ('ordinary',1,1,1,0,1,now(),NULL),('ordinary',1,0,0,0,2,now(),NULL),
        ('ordinary',1,0,0,0,1,now(),now())`)
    assert.equal((await detail('ordinary')).fulfillment_status,'shipped')
    await pg.exec(`INSERT INTO order_item VALUES ('ordinary',1)`)
    assert.equal((await detail('ordinary')).fulfillment_status,'partially_shipped')
    assert.equal((await detail('ordinary')).risk_status,'clear')
    await pg.exec(`UPDATE order_summary SET totals='{"current_order_total":400}' WHERE order_id='ordinary'`)
    assert.ok((await detail('ordinary')).review_reasons.includes('BALANCE_REVIEW'))
    await pg.exec(`UPDATE order_summary SET totals='{"current_order_total":399}' WHERE order_id='ordinary'`)
    assert.equal((await list({fulfillment_status:'shipped'})).count,0)
    assert.equal((await list({fulfillment_status:'partially_shipped'})).count,1)
    await pg.exec(`UPDATE order_item SET deleted_at=now() WHERE fulfilled_quantity=0`)
  })

  await t.test('per-collection finality, double debits, retired carts and Invoice bindings fail closed',async () => {
    await pg.exec('BEGIN')
    try {
      const isolate = async (id: string, reason: string) => {
        const order = await detail(id)
        assert.ok(order.review_reasons.includes(reason))
        assert.equal(order.amounts,null)
        assert.equal(order.finance,undefined)
        assert.equal(order.payment_status,'review')
        assert.deepEqual(order.allowed_actions,[])
        assert.equal((await list({q:id,payment_status:'settled'})).count,0)
        assert.equal((await list({q:id})).unpriced_count,1)
      }
      await pg.exec(`UPDATE payment_collection SET captured_amount=99 WHERE id='pc';
        INSERT INTO payment_collection(id,amount,captured_amount) VALUES ('other',300,300);
        INSERT INTO order_payment_collection VALUES ('ordinary','other')`)
      await isolate('ordinary','NATIVE_LEDGER')
      assert.equal((await report()).find(r=>r.id==='ordinary')!.status,'pending')
      await pg.exec(`UPDATE payment_collection SET captured_amount=399 WHERE id='pc';
        UPDATE payment_collection SET captured_amount=0 WHERE id='other';
        INSERT INTO order_cart VALUES ('ordinary','cart-1');
        INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
          session_id,amount_minor,currency_code,allocation_status) VALUES
          ('test','paypal','PRIVATE','storefront_checkout','cart-1','ps',39900,'usd','allocated')`)
      assert.equal((await detail('ordinary')).payment_status,'settled')
      await pg.exec(`INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,
        target_ref,session_id,amount_minor,currency_code,allocation_status) VALUES
        ('test','paypal','extra','storefront_checkout','cart-1','removed',39900,'usd','unallocated_extra_capture')`)
      await isolate('ordinary','UNRESOLVED_CAPTURE')
      await pg.exec(`UPDATE d4u_payment_gateway_evidence SET allocation_status='resolved' WHERE psp_transaction_id='extra';
        INSERT INTO d4u_storefront_checkout_attempt VALUES (NULL,'attempt-cart','auth');
        INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
          session_id,amount_minor,currency_code,allocation_status) VALUES
          ('test','ocean','retired','storefront_checkout','attempt-cart','gone',3000,'usd','allocated')`)
      assert.equal((await detail('ordinary')).risk_status,'clear')
      await isolate('guest','UNRESOLVED_CAPTURE')
      await pg.exec(`DELETE FROM d4u_storefront_checkout_attempt;
        INSERT INTO cart_payment_collection VALUES ('attempt-cart','auth')`)
      await isolate('guest','UNRESOLVED_CAPTURE')
      await pg.exec(`UPDATE d4u_content_record SET payload=payload||'{"payment_collection_id":"other"}' WHERE key='invoice:17'`)
      await isolate('bill','INVOICE_MISMATCH')
      assert.equal((await report()).find(r=>r.id==='bill')!.status,'pending')
      await pg.exec(`UPDATE d4u_content_record SET payload=payload||'{"payment_collection_id":"invoice"}' WHERE key='invoice:17';
        UPDATE order_summary SET totals=totals||'{"current_order_total":110,"credit_line_total":40}' WHERE order_id='bill'`)
      await isolate('bill','INVOICE_MISMATCH')
      assert.equal((await report()).find(r=>r.id==='bill')!.status,'pending')
    } finally { await pg.exec('ROLLBACK') }
  })

  const o = await draft({ product_total_cents: 200000, shipping_fee_cents: 5000 })
  const id = 'order_'+o.id
  const approve = (stage: number) => addCustomArtifact(rt,{ actor:clerk,id:o.id,body:{ stage,kind:'other',
    url:'https://example.test/PRIVATE',review:{ decision:'approved',evidence_note:'PRIVATE' } } })
  const revise = (price: number, agreed = true) => reviseCustomQuote(rt,{ actor:clerk,id:o.id,
    body:{ new_product_total_cents:price,customer_acknowledged:agreed,reason:'Design change' } })

  await t.test('one promoted identity survives confirmation, quote increases, repeat receipts and second settlement', async () => {
    assert.equal((await list({order_kind:'custom'})).count,0)
    await pay(o.id,10000,'deposit')
    await linkPromotions(pg)
    const deposit = await detail(id,buyer)
    assert.equal(deposit.amounts.due_minor,195000)
    assert.equal(deposit.custom_stage,1)
    assert.deepEqual(deposit.allowed_actions,['pay'])
    await approve(1)
    await pay(o.id,40000,'second')
    assert.equal((await detail(id)).custom_stage,2)
    await revise(220000)
    const raised = await detail(id)
    assert.equal(raised.amounts.due_minor,175000)
    assert.equal(raised.custom_stage,2)
    assert.equal(raised.custom.stages[1].threshold_minor,54000)
    assert.equal(raised.custom.stages[2].previous_approved,false)
    await approve(2)
    await pay(o.id,70000,'third')
    const production = await detail(id)
    assert.equal(production.custom_stage,3)
    assert.equal(production.amounts.due_minor,105000)
    const receipt = await pay(o.id,105000,'fourth')
    assert.deepEqual(await pay(o.id,105000,'fourth'),receipt)
    const paid = await detail(id)
    assert.equal(paid.amounts.total_minor,225000)
    assert.equal(paid.payment_status,'settled')
    assert.equal(paid.blocked_actions.ship,'FULFILLMENT_REQUIRED')
    await revise(230000)
    assert.equal((await detail(id)).amounts.due_minor,10000)
    await pay(o.id,10000,'fifth')
    const again = await detail(id)
    assert.equal(again.payment_status,'settled')
    assert.notEqual(again.version,paid.version)
    assert.equal(again.finance.allocations.length,5)
    assert.equal(again.custom.quote_revision,2)
    await approve(3)
    const ready = await detail(id)
    assert.equal(ready.blocked_actions.ship,'ADDRESS_UNVERIFIED')
    assert.equal(ready.fulfillment_status,'ready_to_ship')
    assert.doesNotMatch(JSON.stringify(await detail(id,buyer)),/PRIVATE|finance|aliases|review_reasons/)
    assert.equal((await list({order_kind:'custom'})).count,1)
    for (const q of [id,o.id,o.order_no]) assert.equal((await list({q})).orders[0].order_id,id)
    assert.equal((await list({q:'82'})).count,2)
    assert.equal((await list({q:'82'},buyer)).count,0)
    assert.equal((await list({q:o.id},buyer)).count,0)
    assert.equal((await list({q:o.order_no},buyer)).count,1)
    assert.equal((await list({limit:'1',offset:'1'})).orders.length,1)
    assert.equal((await list({limit:'1'})).totals[0].net_minor,289900)
  })

  await t.test('A12 excludes anchors and distinguishes old receipts, pending auth, failures and newer winners', async () => {
    assert.ok(!(await report()).some(r => r.id===id))
    const status = async () => (await report()).find(r=>r.id==='guest')!.status
    await pg.exec(`INSERT INTO d4u_content_record(key,payload) VALUES
      ('ocean-receipt:a','{"payment_status":"0","payment_authType":"1"}')`)
    assert.equal(await status(),'pending')
    await pg.exec(`UPDATE d4u_content_record SET payload='{"payment_status":"0","payment_authType":"0"}' WHERE key='ocean-receipt:a'`)
    assert.equal(await status(),'failed')
    await pg.exec(`INSERT INTO payment_session(id,payment_collection_id,created_at) VALUES ('new','auth',now()+interval '1 second')`)
    assert.equal(await status(),'pending')
    await pg.exec(`INSERT INTO d4u_content_record(key,payload) VALUES ('ocean-receipt:new','{"payment_status":"0"}');
      UPDATE d4u_content_record SET payload='{"payment_status":"1","payment_authType":"2"}' WHERE key='ocean-receipt:a'`)
    assert.equal(await status(),'pending')
    await pg.exec(`UPDATE d4u_content_record SET payload='{"payment_status":"0"}' WHERE key='ocean-receipt:a';
      INSERT INTO d4u_payment_gateway_evidence(business_env,gateway_family,psp_transaction_id,target_type,target_ref,
      session_id,amount_minor,currency_code,allocation_status) VALUES ('test','ocean','win','storefront_checkout','cart','a',3000,'usd','allocated')`)
    assert.equal(await status(),'pending')
    assert.equal((await detail('guest')).risk_status,'review')
    assert.equal((await report()).filter(r=>r.number==='10001').length,2)
  })

  await t.test('combined payment allocates 700/100 once and caps each original allocation after a 40 refund', async () => {
    const a = await draft({product_total_cents:70000,shipping_fee_cents:0})
    const b = await draft({product_total_cents:10000,shipping_fee_cents:0})
    const issued = await card([{custom_order_id:a.id,amount_cents:70000},{custom_order_id:b.id,amount_cents:10000}])
    const receipt = await settle(issued.access_token,'combined')
    assert.deepEqual(await settle(issued.access_token,'combined'),receipt)
    await linkPromotions(pg)
    const bId = 'order_'+b.id
    await reviseCustomQuote(rt,{ actor:clerk,id:b.id,body:{ new_product_total_cents:6000,customer_acknowledged:true,reason:'Credit' } })
    const over = await detail(bId)
    assert.equal(over.payment_status,'overpaid')
    assert.deepEqual(over.allowed_actions,['propose_quote'])
    assert.deepEqual((await detail(bId,{...staff,finance:false})).allowed_actions,['propose_quote'])
    assert.deepEqual((await detail(bId,buyer)).allowed_actions,[])
    const cmd = { id:b.id,actor:finance,body:{ amount_cents:4000,tranche_id:over.finance.allocations[0].allocation_id,
      idempotency_key:'return',reason:'Merchant adjustment',offline_reference:'portal' } }
    await assert.rejects(refundOrder(rt,cmd),disabledRefund)
    await historicalRefund(rt,4000,{order:b.id,tranche:cmd.body.tranche_id,key:'return'})
    const adjusted = await detail(bId)
    assert.equal(adjusted.refund_status,'partial')
    assert.equal(adjusted.amounts.net_minor,6000)
    assert.equal(adjusted.finance.refundable_minor,6000)
    assert.equal(adjusted.finance.allocations[0].refundable_minor,6000)
    assert.equal(adjusted.amounts.net_minor+(await detail('order_'+a.id)).amounts.net_minor,76000)
    assert.equal((await list({order_kind:'custom'})).totals[0].net_minor,311000)
    const bothBlocked = async () => {
      for (const member of ['order_'+a.id,bId]) {
        const order = await detail(member)
        assert.ok(order.review_reasons.includes('PAYMENT_MISMATCH'))
        assert.equal(order.payment_status,'review')
        assert.equal(order.amounts,null)
        assert.equal(order.finance,undefined)
        assert.deepEqual((await detail(member,buyer)).allowed_actions,[])
        assert.deepEqual((await list({q:member})).totals,[])
      }
      assert.equal((await detail(id)).payment_status,'settled')
      assert.equal((await detail('ordinary')).risk_status,'clear')
    }
    await pg.exec('BEGIN')
    try {
      await pg.query(`UPDATE d4u_custom_payment_tranche SET amount_cents=CASE WHEN custom_order_id=$1 THEN 65000 ELSE 15000 END
        WHERE payment_card_id=$2`,[a.id,issued.id])
      await pg.query(`UPDATE d4u_custom_order SET paid_total_cents=CASE WHEN id=$1 THEN 65000 ELSE 15000 END
        WHERE id IN ($1,$2)`,[a.id,b.id])
      await bothBlocked()
    } finally { await pg.exec('ROLLBACK') }
    for (const corruption of [
      "UPDATE d4u_custom_payment_tranche SET payment_card_id=NULL WHERE custom_order_id=$1",
      "UPDATE d4u_custom_payment_tranche SET deleted_at=now() WHERE custom_order_id=$1",
      "UPDATE d4u_custom_payment_card SET receipt_json=jsonb_set(receipt_json,'{card,settled_items}','{}') WHERE id=$1",
      "UPDATE d4u_custom_payment_card SET receipt_json=jsonb_set(receipt_json,'{receipts,0}',receipt_json->'receipts'->1) WHERE id=$1",
      "UPDATE d4u_custom_payment_card SET receipt_json=jsonb_set(receipt_json,'{card,deselected_order_ids}','[1]') WHERE id=$1",
    ]) {
      await pg.exec('BEGIN')
      try {
        await pg.query(corruption,[corruption.includes('tranche') ? a.id : issued.id])
        await bothBlocked()
      } finally { await pg.exec('ROLLBACK') }
    }
    assert.equal((await detail(bId)).amounts.net_minor,6000)
    await assert.rejects(refundOrder(rt,{ ...cmd,body:{...cmd.body,idempotency_key:'again',amount_cents:6001} }),disabledRefund)
    await pg.exec(`UPDATE d4u_custom_refund SET status='pending',failure_reason='Unknown' WHERE idempotency_key='return';
      UPDATE d4u_custom_order SET refunded_total_cents=0 WHERE refunded_total_cents=4000`)
    const unknown = await detail(bId)
    assert.equal(unknown.refund_status,'review')
    assert.equal(unknown.amounts.refunded_minor,0)
    assert.equal(unknown.finance.reserved_minor,4000)
    assert.equal(unknown.finance.refundable_minor,6000)
    assert.deepEqual(unknown.allowed_actions,[])
  })

  await t.test('draft and unapproved prices, missing links, ownership disagreement and stale totals fail closed', async () => {
    await reviseCustomQuote(rt,{ actor:clerk,id:o.id,body:{ new_product_total_cents:250000,customer_acknowledged:false,
      new_custom_stage_thresholds_cents:{stage_3_cents:135000,stage_4_cents:255000},reason:'Not yet accepted' } })
    const waiting = await detail(id)
    assert.equal(waiting.amounts.total_minor,235000)
    assert.equal(waiting.custom.quote_revision,2)
    assert.equal(waiting.custom.stages[2].threshold_minor,125000)
    assert.equal(waiting.custom.stages[3].threshold_minor,235000)
    assert.ok(waiting.review_reasons.includes('QUOTE_REVIEW'))
    assert.deepEqual(waiting.allowed_actions,['confirm_quote','void_quote'])
    await pg.query('UPDATE "order" SET customer_id=$2 WHERE id=$1',[id,'cus_b'])
    for (const customerId of ['cus_a','cus_b'])
      assert.equal((await list({q:o.order_no},{...buyer,customerId})).count,0)
    const conflict = await detail(id)
    assert.deepEqual(conflict.allowed_actions,[])
    assert.equal(conflict.custom,null)
    await pg.query("UPDATE \"order\" SET metadata='{}' WHERE id=$1",[id])
    assert.equal((await detail(id)).order_kind,'custom')
    assert.ok(!(await report()).some(r=>r.id===id))
    await pg.exec(`INSERT INTO "order"(id,display_id,metadata) VALUES ('orphan',204,'{"order_kind":"custom_bespoke"}');
      INSERT INTO order_summary(order_id,totals) VALUES ('orphan','{"current_order_total":99}')`)
    const orphan = await detail('orphan')
    assert.equal(orphan.amounts,null)
    assert.equal(orphan.payment_status,'review')
    await assert.rejects(detail('orphan',buyer),{httpStatus:404})
    assert.ok(!(await report()).some(r=>r.id==='orphan'))
    await pg.query("UPDATE d4u_custom_payment_tranche SET currency_code='eur' WHERE custom_order_id=$1",[o.id])
    const mixed = await detail(id)
    assert.equal(mixed.amounts,null)
    assert.ok(mixed.review_reasons.includes('CURRENCY_MISMATCH'))
    assert.equal((await list({order_kind:'custom',q:id})).unpriced_count,1)
  })

  await t.test('cancellation retains the approved principal and never reopens as an unpaid sale', async () => {
    const cancelled = await draft({ product_total_cents:50000, shipping_fee_cents:0 })
    const deposit = await pay(cancelled.id,20000,'start')
    await linkPromotions(pg)
    const nativeId = 'order_'+cancelled.id
    await cancelCustomOrder(rt,{ id:cancelled.id,actor:finance,body:{reason:'Stopped after concept'} })
    assert.ok((await detail(nativeId)).review_reasons.includes('NATIVE_CONFLICT'))
    await pg.query("UPDATE \"order\" SET status='canceled' WHERE id=$1",[nativeId])
    const before = await detail(nativeId)
    assert.equal(before.order_status,'cancelled')
    assert.equal(before.amounts.total_minor,10000)
    assert.equal(before.finance.refundable_minor,10000)
    assert.equal(before.finance.allocations[0].refundable_minor,10000)
    assert.deepEqual(before.allowed_actions,[])
    assert.deepEqual((await detail(nativeId,buyer)).allowed_actions,[])
    assert.deepEqual((await detail(nativeId,{...staff,finance:false})).allowed_actions,[])
    await historicalRefund(rt,10000,{order:cancelled.id,tranche:deposit.tranche_id,key:'cancelled'})
    const after = await detail(nativeId)
    assert.equal(after.amounts.due_minor,0)
    assert.equal(after.finance.refundable_minor,0)
    assert.deepEqual(after.allowed_actions,[])
    assert.equal((await list({order_status:'cancelled'})).count,1)
  })

  await t.test('native refund guards reserve unknowns once, then successful partial and full refunds reduce net', async () => {
    await pg.exec(`INSERT INTO refund(id,payment_id,amount,status,idempotency_key) VALUES
        ('r1','p',40,'pending','request'),('failed','p',90,'failed','failed');
      INSERT INTO d4u_payment_refund_guard(business_env,request_key,capture_id,session_id,amount_minor,currency_code,status)
      VALUES ('test',encode(sha256(convert_to('request','UTF8')),'hex'),'PRIVATE','ps',4000,'USD','pending_reconciliation')`)
    const pending = await detail('ordinary')
    assert.equal(pending.refund_status,'review')
    assert.equal(pending.finance.reserved_minor,4000)
    assert.equal(pending.finance.refundable_minor,35900)
    assert.equal(pending.amounts.refunded_minor,0)
    assert.deepEqual(pending.allowed_actions,[])
    await pg.exec(`UPDATE refund SET status='succeeded' WHERE id='r1';
      UPDATE d4u_payment_refund_guard SET status='succeeded';
      UPDATE payment_collection SET refunded_amount=40 WHERE id='pc'`)
    const partial = await detail('ordinary')
    assert.equal(partial.amounts.net_minor,35900)
    assert.equal(partial.refund_status,'partial')
    assert.equal(partial.finance.reserved_minor,0)
    assert.equal(partial.finance.allocations.length,1)
    assert.equal(partial.finance.allocations[0].basis,'payment')
    assert.equal(partial.finance.allocations[0].refundable_minor,35900)
    assert.equal(partial.finance.allocations[0].capture_refundable_minor,null)
    await pg.exec(`INSERT INTO refund(id,payment_id,amount,status) VALUES ('r2','p',359,'succeeded');
      UPDATE payment_collection SET refunded_amount=399 WHERE id='pc'`)
    const full = await detail('ordinary')
    assert.equal(full.amounts.net_minor,0)
    assert.equal(full.refund_status,'full')
    assert.equal(full.payment_status,'review')
    assert.deepEqual(full.allowed_actions,[])
    await pg.exec(`UPDATE "order" SET status='canceled' WHERE id='ordinary'`)
    const closed = await detail('ordinary')
    assert.equal(closed.order_status,'cancelled')
    assert.equal(closed.refund_status,'full')
    assert.equal(closed.amounts,null)
    assert.deepEqual(closed.allowed_actions,[])
  })

  await t.test('voided unconfirmed price never becomes collectible and native cancellation has no assumed retention',async () => {
    const custom = await draft({product_total_cents:50000,shipping_fee_cents:0})
    await pay(custom.id,50000,'once')
    await linkPromotions(pg)
    const orderId = 'order_'+custom.id
    await reviseCustomQuote(rt,{actor:clerk,id:custom.id,body:{
      new_product_total_cents:55000,customer_acknowledged:false,reason:'Proposed'}})
    await pg.query('UPDATE d4u_custom_quote_revision SET deleted_at=now() WHERE custom_order_id=$1',[custom.id])
    const voided = await detail(orderId)
    assert.equal(voided.amounts.total_minor,50000)
    assert.ok(voided.review_reasons.includes('QUOTE_REVIEW'))
    assert.deepEqual((await detail(orderId,buyer)).allowed_actions,[])
    const {sql,params} = accountOrderQuery('cus_a')
    assert.equal(Number((await pg.query<Row>(sql,params)).rows[0].amount_cents),0)
    const active = await draft({product_total_cents:50000,shipping_fee_cents:0})
    await pay(active.id,10000,'deposit')
    await linkPromotions(pg)
    const anchor = 'order_'+active.id
    await pg.query('UPDATE "order" SET status=\'canceled\' WHERE id=$1',[anchor])
    const cancelled = await detail(anchor)
    assert.equal(cancelled.order_status,'cancelled')
    assert.equal(cancelled.amounts,null)
    assert.ok(cancelled.review_reasons.includes('NATIVE_CONFLICT'))
    assert.deepEqual((await list({q:anchor})).totals,[])
    assert.deepEqual((await detail(anchor,buyer)).allowed_actions,[])
    await pg.query('UPDATE d4u_custom_order SET paid_total_cents=1 WHERE id=$1',[custom.id])
    const drift = await detail(orderId)
    assert.equal(drift.payment_status,'review')
    assert.equal(drift.finance,undefined)
    assert.ok(drift.review_reasons.includes('CUSTOM_LEDGER'))
    await pg.query('UPDATE d4u_custom_order SET paid_total_cents=50000 WHERE id=$1',[custom.id])
    await pg.query('INSERT INTO order_payment_collection VALUES ($1,\'dual\')',[orderId])
    await pg.exec("INSERT INTO payment_collection(id,amount,captured_amount) VALUES ('dual',500,500)")
    const duplicate = await detail(orderId)
    assert.equal(duplicate.payment_status,'review')
    assert.equal(duplicate.amounts,null)
    assert.ok(duplicate.review_reasons.includes('CUSTOM_LEDGER'))
    assert.equal((await list({q:orderId,payment_status:'settled'})).count,0)
  })

  await t.test('approved difference tracks all effective prices, never the full payment',async()=>{
    const custom=await draft({product_total_cents:100000,shipping_fee_cents:0})
    await pay(custom.id,100000,'full')
    await linkPromotions(pg)
    const key='order_'+custom.id
    for (const price of [60000,70000]) {
      await reviseCustomQuote(rt,{actor:clerk,id:custom.id,body:{
        new_product_total_cents:price,customer_acknowledged:true,reason:'Agreed'}})
      const row=await detail(key)
      assert.deepEqual(row.allowed_actions,['propose_quote'])
      assert.equal(row.finance.approved_difference_minor,100000-price)
      assert.equal(row.finance.refundable_minor,100000)
      assert.deepEqual((await detail(key,{...staff,finance:false})).allowed_actions,['propose_quote'])
    }
  })

  await t.test('unpriced amounts and currency groups survive pagination and exact filters', async () => {
    await pg.exec(`INSERT INTO "order"(id,display_id,currency_code,status) VALUES
      ('yen',403,'jpy','pending'),('fraction',404,'usd','pending'),('unknown',405,'usd',NULL);
      INSERT INTO order_summary(order_id,totals) VALUES ('yen','{"current_order_total":1000}'),
        ('fraction','{"current_order_total":"1.001"}'),('unknown','{"current_order_total":55}');
      INSERT INTO order_payment_collection VALUES ('yen','yen_pc');
      INSERT INTO payment_collection(id,currency_code,amount) VALUES ('yen_pc','jpy',1000)`)
    const yen = await list({currency_code:'JPY'})
    assert.equal(yen.totals[0].total_minor,1000)
    assert.equal(yen.totals[0].minor_digits,0)
    assert.equal((await detail('fraction')).amounts,null)
    assert.equal((await detail('unknown')).order_status,'review')
    const all = await list({ limit:'1', offset:'999', risk_status:'review' })
    assert.deepEqual(all.orders,[])
    assert.ok(all.unpriced_count>=3)
    assert.equal(all.count,all.totals.reduce((n,g)=>n+g.count,all.unpriced_count))
  })
})

test('card selection, fixed amounts and malformed intent JSON stay scoped to the right orders',async t=>{
  const {pg,rt,draft,pay,card,settle} = await fixture()
  t.after(() => pg.close())
  await nativeReadFixture(pg)
  const a = await draft(), b = await draft(), c = await draft(), unrelated = await draft()
  for (const order of [a,b,c,unrelated]) await pay(order.id,10000,'first-'+order.id)
  await linkPromotions(pg)
  const items = [a,b,c].map(order=>({custom_order_id:order.id,amount_cents:order===a?50:200}))
  const issued = await card(items)
  await settle(issued.access_token,'subset',{selected_order_ids:[a.id,b.id]})
  const detail = async (customId: string) => {
    const result = await readOrderCenter(pg,buyer,parseOrderQuery({}),'order_'+customId)
    assert.ok('order' in result)
    return result.order
  }
  assert.equal((await detail(a.id)).amounts?.captured_minor,10050)
  assert.equal((await detail(b.id)).amounts?.captured_minor,10200)
  assert.equal((await detail(c.id)).amounts?.captured_minor,10000)
  delete rt.gateway
  rt.intentGateway = protocolFixture().gateway
  const target = await card(items)
  const intent = await createPaymentIntent(rt,{id:target.access_token,actor:{type:'card',id:'token-holder'},
    body:{payment_provider:'paypal_ppcp',idempotency_key:'subset-intent',selected_order_ids:[a.id,b.id]},ip:'192.0.2.1'})
  assert.equal((await detail(a.id)).payment_status,'review')
  assert.equal((await detail(c.id)).risk_status,'clear')
  for (const malformed of ['{}','null','[42]']) {
    await pg.query(`UPDATE d4u_custom_payment_intent SET status='captured_pending_allocation',
      selected_order_ids_json=$1 WHERE id=$2`,[malformed,intent.id])
    for (const order of [a,b]) {
      const result = await detail(order.id)
      assert.equal(result.payment_status,'review')
      assert.deepEqual(result.allowed_actions,[])
      assert.equal(result.amounts,null)
    }
    assert.equal((await detail(unrelated.id)).risk_status,'clear')
    assert.equal((await detail(c.id)).risk_status,'clear')
    const other = {...buyer,customerId:'cus_b'}
    const list = await readOrderCenter(pg,other,parseOrderQuery({}))
    assert.ok('orders' in list)
    assert.equal(list.count,1)
    assert.equal(list.totals[0].net_minor,15000)
    const standard = await readOrderCenter(pg,{...staff,kinds:['standard']},parseOrderQuery({}),'ordinary')
    assert.ok('order' in standard)
    assert.equal(standard.order.payment_status,'settled')
  }
  await pg.query("UPDATE d4u_custom_payment_intent SET order_versions_json='{}',selected_order_ids_json='{}' WHERE id=$1",[intent.id])
  for (const member of [a,b,c]) assert.equal((await detail(member.id)).payment_status,'review')
  assert.equal((await detail(unrelated.id)).risk_status,'clear')
})
