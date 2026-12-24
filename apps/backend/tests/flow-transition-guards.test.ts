import assert from 'node:assert/strict'
import test from 'node:test'
import { flowTransitionCapabilities } from '../src/lib/flow-transition-guards'
import { GET as me } from '../src/api/admin/staff-access/me/route'

test('only explicit true enables a write, overriding the inverse master independently', () => {
  const both = { order_progress_payment_enabled:true, custom_order_admin_mutations_enabled:true }
  const neither = { order_progress_payment_enabled:false, custom_order_admin_mutations_enabled:false }
  const open = { FLOW_TRANSITION_READONLY_CUSTOM_ORDERS:'false' }
  assert.deepEqual(flowTransitionCapabilities({}),neither)
  assert.deepEqual(flowTransitionCapabilities({FLOW_TRANSITION_READONLY_CUSTOM_ORDERS:'FALSE'}),neither)
  assert.deepEqual(flowTransitionCapabilities(open),both)
  assert.deepEqual(flowTransitionCapabilities({...open,ORDER_PROGRESS_PAYMENT_ENABLED:'false'}),
    {...both,order_progress_payment_enabled:false})
  assert.deepEqual(flowTransitionCapabilities({...open,CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED:'1'}),
    {...both,custom_order_admin_mutations_enabled:false})
  assert.deepEqual(flowTransitionCapabilities({FLOW_TRANSITION_READONLY_CUSTOM_ORDERS:'true',
    CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED:'true'}),{...neither,custom_order_admin_mutations_enabled:true})
})

test('staff-access/me returns live capabilities separately from the grant with private no-store',async t=>{
  const saved={...process.env}
  t.after(()=>{process.env=saved})
  delete process.env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS
  delete process.env.ORDER_PROGRESS_PAYMENT_ENABLED
  delete process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED
  const grant={enabled:true,pages:['orders']}
  const check=async(enabled:boolean)=>{
    let sent=false
    await me({staff_grant:grant,auth_context:{actor_id:'staff'}},{
      setHeader(name:string,value:string){assert.deepEqual([name,value],['Cache-Control','private, no-store'])},
      json(body:Record<string,unknown>){
        assert.deepEqual(body.grant,grant)
        assert.deepEqual(body.transition_capabilities,{
          order_progress_payment_enabled:enabled,custom_order_admin_mutations_enabled:enabled,
        })
        sent=true
      },
    })
    assert.ok(sent)
  }
  await check(false)
  process.env.ORDER_PROGRESS_PAYMENT_ENABLED='true'
  process.env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED='true'
  await check(true)
})
