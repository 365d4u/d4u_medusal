import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { MedusaContainer } from '@medusajs/framework/types'
import { executeOrderCommand } from '../src/workflows/order-center'
import { capturePaymentIntent, createPaymentIntent, confirmCustomWebhook } from '../src/workflows/customization/intents'
import { addCustomArtifact } from '../src/workflows/customization/orders'
import { refundOrder } from '../src/workflows/customization/refunds'
import { internalAccess, checkCustomOrder } from '../src/modules/customization/order-authority'
import { readOrderCenter } from '../src/modules/customization/order-center'
import type { Actor, Row } from '../src/modules/customization/store'
import { protocolFixture } from './custom-gateway-fixture'
import { clerk, finance, fixture } from './customization-fixture'
import { linkPromotions, nativeReadFixture } from './order-center-fixture'

const customer:Actor={type:'customer',id:'cus_a'}
const scope={} as MedusaContainer
test('server actions reconcile approved differences, allocations, authority and gateway facts',async t=>{
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
  const {rt,pg,draft,pay,card,settle}=await fixture()
  t.after(()=>pg.close())
  await nativeReadFixture(pg)
  const transaction=rt.transaction
  rt.transaction=run=>transaction(tx=>run({...tx,checkOrder:(o,a,n,i)=>checkCustomOrder(tx,o,a,n,i)}))
  const access=(actor:Actor)=>({...internalAccess,customerId:actor.type==='customer'?actor.id:null,
    manage:actor.type==='staff',finance:actor===finance,nativeAdmin:false})
  const detail=async(id:string,actor=finance)=>{
    const result=await readOrderCenter(pg,access(actor),{limit:1,offset:0},id)
    assert.ok('order' in result)
    return result.order as Row
  }
  const execute=(id:string,cmd:Row,actor=finance)=>executeOrderCommand(rt,scope,actor,access(actor),id,cmd,'192.0.2.1')
  const input=async(id:string,fields:Row)=>({...fields,idempotency_key:randomUUID(),version:(await detail(id)).version})
  const act=async(id:string,fields:Row,actor=finance)=>execute(id,await input(id,fields),actor)
  const quote=(id:string,product_minor:number)=>act(id,{action:'propose_quote',product_minor,shipping_minor:0,reason:'change'},clerk)
  const confirm=(id:string,revision:number)=>act(id,{action:'confirm_quote',revision},customer)
  const refund=(allocation_id:string,amount_minor:number)=>({action:'refund',currency_code:'usd',allocation_id,
    amount_minor,reason:'Adjustment',offline_reference:randomUUID()})
  await t.test('only approved history unlocks 300 of 1000 after reduction to 600 and increase to 700',async()=>{
    const o=await draft({product_total_cents:100000,shipping_fee_cents:0})
    const first=await pay(o.id,100000,'first')
    await linkPromotions(pg)
    const id=first.medusa_order_id!
    await quote(id,200000)
    assert.equal((await detail(id)).amounts.total_minor,100000)
    await act(id,{action:'void_quote',revision:1,reason:'wrong'},clerk)
    await assert.rejects(confirm(id,1),{httpStatus:409})
    await quote(id,60000)
    await confirm(id,2)
    assert.equal((await detail(id)).finance.approved_difference_minor,40000)
    await quote(id,70000)
    const pending=await detail(id)
    assert.equal(pending.amounts.total_minor,60000)
    assert.equal(pending.finance.approved_difference_minor,0)
    assert.ok(!pending.allowed_actions.includes('refund'))
    await confirm(id,3)
    const before=await detail(id)
    assert.equal(before.finance.refundable_minor,100000)
    assert.equal(before.finance.approved_difference_minor,30000)
    await pg.query('UPDATE d4u_custom_quote_revision SET prev_product_total_cents=200000 WHERE custom_order_id=$1 AND revision_no=1',[o.id])
    assert.equal((await detail(id)).finance.approved_difference_minor,0)
    assert.ok(!(await detail(id)).allowed_actions.includes('refund'))
    await pg.query('UPDATE d4u_custom_quote_revision SET prev_product_total_cents=100000 WHERE custom_order_id=$1 AND revision_no=1',[o.id])
    const valid=refund(first.tranche_id,30000)
    await assert.rejects(act(id,valid,clerk),{httpStatus:403})
    await assert.rejects(act(id,{...valid,amount_minor:30001}),{httpStatus:409})
    await assert.rejects(act(id,{...valid,currency_code:'eur'}),{httpStatus:409})
    await assert.rejects(refundOrder(rt,{actor:finance,id:o.id,body:{tranche_id:first.tranche_id,amount_cents:30001,
      reason:'too much',offline_reference:'too-much',idempotency_key:'too-much'}}),{httpStatus:409})
    const cmd=await input(id,valid)
    const receipt=await execute(id,cmd)
    assert.deepEqual(await execute(id,cmd),receipt)
    await assert.rejects(execute(id,cmd,clerk),{httpStatus:403})
    assert.equal((await detail(id)).finance.approved_difference_minor,0)
    assert.equal((await detail(id)).amounts.net_minor,70000)
    await assert.rejects(act(id,valid),{httpStatus:409})
    await assert.rejects(act(id,refund(first.tranche_id,30000)),{httpStatus:409})
    assert.equal((await detail(id)).amounts.net_minor,70000)
    assert.ok(!(await detail(id)).allowed_actions.includes('refund'))
    const body={amount_cents:1,tranche_id:first.tranche_id,reason:'Adjustment',offline_reference:randomUUID(),idempotency_key:randomUUID()}
    await assert.rejects(refundOrder(rt,{actor:finance,id:o.id,body}),{httpStatus:409})
    const separate={...body,after_sales_reference:'case-1001'}
    assert.equal((await refundOrder(rt,{actor:finance,id:o.id,body:separate})).status,'succeeded')
    await assert.rejects(refundOrder(rt,{actor:finance,id:o.id,body:{...separate,
      offline_reference:randomUUID(),idempotency_key:randomUUID()}}),{httpStatus:409})
    await assert.rejects(quote(id,80000),{httpStatus:409})
    assert.ok((await detail(id)).review_reasons.includes('BALANCE_REVIEW'))
  })
  for (const [amounts,next,due] of [[[10000],110000,20000],[[10000,20000],80000,10000],[[30000],80000,10000]] as const)
    await t.test('reprice and collect after verified reductions '+amounts.join('+'),async()=>{
      const o=await draft({product_total_cents:100000,shipping_fee_cents:0})
      const paid=await pay(o.id,100000,randomUUID())
      await linkPromotions(pg)
      const id=paid.medusa_order_id!
      for (const [i,price] of [60000,70000].entries()) {
        await quote(id,price)
        await confirm(id,i+1)
      }
      let approved=30000
      for(const amount of amounts) {
        const fields=refund(paid.tranche_id,amount)
        await act(id,fields)
        approved-=amount
        assert.equal((await detail(id)).finance.approved_difference_minor,approved)
        await assert.rejects(act(id,fields),{httpStatus:409})
        await assert.rejects(act(id,refund(paid.tranche_id,approved+1)),{httpStatus:409})
      }
      await quote(id,next)
      await confirm(id,3)
      const snapshot=await detail(id)
      assert.equal(snapshot.amounts.due_minor,due)
      assert.ok(!snapshot.review_reasons.includes('BALANCE_REVIEW'))
      assert.ok((await detail(id,customer)).allowed_actions.includes('pay'))
      const command={action:'record_payment',currency_code:'usd',reference:randomUUID(),amount_minor:due,reason:'Upgraded'}
      await assert.rejects(act(id,{...command,amount_minor:due+1}),{httpStatus:409})
      await act(id,command)
      assert.equal((await detail(id)).amounts.net_minor,next)
    })

  await t.test('unverified refunds block new debt and keep withdrawal of a valid proposal available',async()=>{
    const o=await draft({product_total_cents:100000,shipping_fee_cents:0})
    const paid=await pay(o.id,100000,randomUUID())
    await linkPromotions(pg)
    const id=paid.medusa_order_id!
    await quote(id,70000)
    await confirm(id,1)
    await act(id,refund(paid.tranche_id,30000))
    await quote(id,80000)
    await pg.query("UPDATE d4u_custom_refund SET metadata_json=metadata_json-'authorization' WHERE custom_order_id=$1",[o.id])
    await assert.rejects(confirm(id,2),{httpStatus:409})
    await act(id,{action:'void_quote',revision:2,reason:'Review'},clerk)
    await assert.rejects(quote(id,80000),{httpStatus:409})
  })
  await t.test('two card legs, wrong allocation and one 40 adjustment leave net 760',async()=>{
    const a=await draft({product_total_cents:70000,shipping_fee_cents:0})
    const b=await draft({product_total_cents:10000,shipping_fee_cents:0})
    const c=await card([{custom_order_id:a.id,amount_cents:70000},{custom_order_id:b.id,amount_cents:10000}])
    const paid=await settle(c.access_token,'combined')
    assert.deepEqual(await settle(c.access_token,'combined'),paid)
    await linkPromotions(pg)
    const id='order_'+b.id
    const other=await detail('order_'+a.id)
    await quote(id,6000)
    await confirm(id,1)
    await assert.rejects(act(id,refund(other.finance.allocations[0].allocation_id,4000)),{httpStatus:409})
    const allocation=(await detail(id)).finance.allocations[0].allocation_id
    const cmd=await input(id,refund(allocation,4000))
    assert.deepEqual(await execute(id,cmd),await execute(id,cmd))
    assert.equal((await detail(id)).amounts.net_minor+other.amounts.net_minor,76000)
    assert.equal((await detail(id,customer)).finance,undefined)
  })
  await t.test('a verified late receipt with a conflicting native owner remains unallocated',async()=>{
    const o=await draft({product_total_cents:100000,shipping_fee_cents:0})
    const id=(await pay(o.id,10000,'initial')).medusa_order_id!
    await linkPromotions(pg)
    const psp=protocolFixture()
    delete rt.gateway
    rt.intentGateway=psp.gateway
    const receipt=await act(id,{action:'pay',payment_provider:'paypal_ppcp',currency_code:'usd',amount_minor:10000},customer)
    const checkout=receipt.checkout as Row
    await pg.query('UPDATE "order" SET customer_id=$2 WHERE id=$1',[id,'conflicting-owner'])
    await assert.rejects(confirmCustomWebhook(rt,'paypal',checkout.intent_no,psp.paypalNotice(checkout.session.order_id)),
      {code:'UNALLOCATED_NEEDS_REFUND'})
    const evidence=await pg.query<Row>('SELECT status,provider_payment_id FROM d4u_custom_payment_intent WHERE id=$1',[checkout.id])
    assert.ok(evidence.rows[0].provider_payment_id)
    assert.equal(evidence.rows[0].status,'unallocated_needs_refund')
    const ledger=await pg.query<Row>('SELECT paid_total_cents FROM d4u_custom_order WHERE id=$1',[o.id])
    assert.equal(ledger.rows[0].paid_total_cents,10000)
  })
  await t.test('session replay, approved review, verified callback and unknown refund retain original evidence',async()=>{
    const o=await draft({product_total_cents:100000,shipping_fee_cents:0})
    const first=await pay(o.id,10000,'deposit')
    const id=first.medusa_order_id!
    await linkPromotions(pg)
    const artifact=await addCustomArtifact(rt,{actor:clerk,id:o.id,body:{stage:1,kind:'other',url:'https://example.test/art'}})
    await act(id,{action:'review_artifact',artifact_id:artifact.id,decision:'approved'},customer)
    const psp=protocolFixture()
    delete rt.gateway
    rt.intentGateway=psp.gateway
    const cmd=await input(id,{action:'pay',payment_provider:'paypal_ppcp',currency_code:'usd',amount_minor:90000})
    const receipt=await execute(id,cmd,customer)
    assert.deepEqual(await execute(id,cmd,customer),receipt)
    await assert.rejects(act(id,cmd,{type:'card',id:'payer'}),{httpStatus:403})
    const snapshot=await pg.query<Row>('SELECT * FROM d4u_order_action WHERE id=$1',[receipt.action_id])
    const checkout=receipt.checkout as Row
    assert.ok(checkout.return_ref && checkout.session)
    assert.ok(!JSON.stringify(snapshot.rows).includes(checkout.return_ref))
    const notice=psp.paypalNotice(checkout.session.order_id)
    await confirmCustomWebhook(rt,'paypal',checkout.intent_no,notice)
    await confirmCustomWebhook(rt,'paypal',checkout.intent_no,notice)
    const paid=await capturePaymentIntent(rt,{actor:customer,id:checkout.id,body:{}})
    assert.equal((await detail(id)).amounts.net_minor,100000)
    await quote(id,60000)
    await confirm(id,1)
    psp.calls.loseRefundResponse=true
    const request=await input(id,{action:'refund',allocation_id:paid.tranche_id,amount_minor:40000,currency_code:'usd',reason:'return'})
    const result=await execute(id,request)
    assert.equal(result.status,'pending')
    assert.deepEqual(await execute(id,request),result)
    const after=await detail(id)
    assert.equal(after.finance.reserved_minor,40000)
    assert.equal(after.finance.approved_difference_minor,0)
    assert.ok(!after.allowed_actions.includes('refund'))
    await assert.rejects(execute(id,{...request,version:after.version,idempotency_key:randomUUID()}),{httpStatus:409})
    assert.equal(psp.refunds.size,1)
    assert.equal((await pg.query<Row>('SELECT state FROM d4u_order_action WHERE id=$1',[result.action_id])).rows[0].state,'running')
    await assert.rejects(quote(id,110000),{httpStatus:409})
  })
  for (const status of ['succeeded','failed'] as const)
    await t.test('asynchronous card refund pending replays converge to '+status,async()=>{
      const a=await draft({product_total_cents:70000,shipping_fee_cents:0})
      const b=await draft({product_total_cents:10000,shipping_fee_cents:0})
      const c=await card([{custom_order_id:a.id,amount_cents:70000},{custom_order_id:b.id,amount_cents:10000}])
      const psp=protocolFixture()
      rt.intentGateway=psp.gateway
      const actor:Actor={type:'card',id:'token-holder'}
      const intent=await createPaymentIntent(rt,{actor,id:c.access_token,ip:'192.0.2.1',
        body:{payment_provider:'paypal_ppcp',idempotency_key:randomUUID()}})
      await capturePaymentIntent(rt,{actor,id:intent.id,cardToken:c.access_token,body:{}})
      await linkPromotions(pg)
      const id='order_'+b.id
      await quote(id,6000)
      await confirm(id,1)
      const allocation=(await detail(id)).finance.allocations[0].allocation_id
      const cmd=await input(id,{action:'refund',allocation_id:allocation,currency_code:'usd',amount_minor:4000,reason:'Credit'})
      psp.calls.pendingRefund=true
      const pending=await execute(id,cmd)
      assert.equal(pending.status,'pending')
      assert.deepEqual(await execute(id,cmd),pending)
      await assert.rejects(act(id,{...cmd,idempotency_key:randomUUID(),version:(await detail(id)).version}),{httpStatus:409})
      const gatewayRefund=[...psp.refunds.values()][0]
      gatewayRefund.status=status==='succeeded'?'COMPLETED':'FAILED'
      const completed=await refundOrder(rt,{actor:finance,id:b.id,body:{tranche_id:allocation,amount_cents:4000,
        reason:'Credit',idempotency_key:pending.action_id}})
      assert.equal(completed.status,status)
      for(let i=0;i<2;i++) {
        if (status==='failed') await assert.rejects(execute(id,cmd),{httpStatus:409})
        else assert.equal((await execute(id,cmd)).status,'applied')
      }
      assert.equal(psp.refunds.size,1)
      const record=await pg.query<Row>('SELECT state FROM d4u_order_action WHERE id=$1',[pending.action_id])
      assert.equal(record.rows[0].state,status==='failed'?'rejected':'applied')
      assert.equal((await detail(id)).finance.reserved_minor,0)
      assert.equal((await detail(id)).amounts.net_minor+(await detail('order_'+a.id)).amounts.net_minor,status==='succeeded'?76000:80000)
    })
})
