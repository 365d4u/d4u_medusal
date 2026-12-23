import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertIssuePaymentCardInput, assertPaymentCardItem, paymentTargetId, type FlowMilestoneDisplay } from '../src'

test('a locked Flow milestone is payable by its progress item ID and cannot be issued via the draft planner',()=>{
  const item:FlowMilestoneDisplay = {
    item_type:'flow_order_milestone',kind:'flow_order_milestone',item_kind:'flow_order_milestone',target_type:'flow_order_milestone',
    progress_link_item_id:'opi_1',staging_id:'FS_1',flow_product_no:'CD1234',label:'Ring · Final Balance',
    focus_stage:'casting',milestone_label:'Final Balance',thumbnail_url:'https://img.3654u.top/a.jpg',
    amount_cents:30000,suggested_amount_cents:30000,allow_customer_deselect:false,allow_amount_edit:false,
  }
  assert.equal(paymentTargetId(assertPaymentCardItem(item)),'opi_1')
  assert.throws(()=>assertIssuePaymentCardInput({items:[item]}))
  for (const change of [{amount_cents:1},{allow_customer_deselect:true},{allow_amount_edit:true},{custom_order_id:'co_1'},
    {focus_stage:'private'},{milestone_label:'private'},{thumbnail_url:'https://untrusted.invalid/a.jpg'}])
    assert.throws(()=>assertPaymentCardItem({...item,...change}))
})
