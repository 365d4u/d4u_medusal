import { test } from 'node:test'
import assert from 'node:assert/strict'
import { legacyOrder } from '../src/lib/woocommerce-contract'
import { mobileOrderResponse } from '../src/compat/woo-mobile/order-response'

test('mobile search returns decodable old catalog lines, custom amounts, shipping and a missing payment URL',() => {
  const archive=legacyOrder({id:22,currency:'USD',items:[
    {id:1,name:'Ring',type:'line_item',metadata:{_qty:2,_line_total:'10.00'}},
    {id:2,name:'Custom amount',type:'fee',metadata:{_fee_amount:'2'}},
    {id:3,name:'Ground',type:'shipping',metadata:{cost:'1'}},
  ]})
  const order=mobileOrderResponse(archive)
  assert.equal(order.currency_symbol,'$')
  assert.equal(order.line_items[0].subtotal_tax,'0.00')
  assert.deepEqual(order.line_items[0].taxes,[])
  assert.deepEqual(order.fee_lines[0].taxes,[])
  assert.deepEqual(order.shipping_lines[0].taxes,[])
  assert.equal(order.payment_url,null)
  assert.equal(archive.currency_symbol,undefined)
  const stub={id:22,date_created_gmt:null,date_modified_gmt:null}
  assert.deepEqual(mobileOrderResponse(stub),stub)
})

test('iOS 26.1 order list, detail and cached modification timestamp request the appropriate fields',() => {
  // NetworkingCore/Remote/OrdersRemote.swift commonOrderFieldValues and listFieldValues.
  const detailFields = 'id,parent_id,number,status,currency,currency_symbol,customer_id,customer_note,date_created_gmt,date_modified_gmt,date_paid_gmt,discount_total,discount_tax,shipping_total,shipping_tax,total,total_tax,payment_method,payment_method_title,payment_url,line_items,shipping,billing,coupon_lines,shipping_lines,refunds,fee_lines,order_key,tax_lines,meta_data,is_editable,needs_payment,needs_processing,gift_cards,created_via'
  const listFields=detailFields.split(',').filter(field=>field!=='meta_data').join(',')
  const saved=legacyOrder({id:85,currency:'GBP',date_updated_gmt:'2026-12-01T17:10:00',items:[
    {id:8,name:'Bangle',type:'line_item',metadata:{_qty:2,_line_total:'24.55'}},
    {id:9,name:'Monogram',type:'fee',metadata:{_fee_amount:'3.50'}}]})
  const list=mobileOrderResponse(saved,listFields)
  assert.equal(list.currency_symbol,'£')
  assert.equal(list.meta_data,undefined)
  assert.equal(list.line_items[0].price,12.275)
  assert.equal(list.fee_lines[0].tax_status,'none')
  const detail=mobileOrderResponse({...saved,fee_lines:[{...saved.fee_lines[0],taxes:[{id:'2',total:'0.18'}]}]},detailFields)
  assert.deepEqual(detail.fee_lines[0].taxes,[{id:2,subtotal:'',total:'0.18'}])
  assert.deepEqual(detail.meta_data,[])
  assert.deepEqual(mobileOrderResponse(saved,'date_modified_gmt'),{date_modified_gmt:'2026-12-01T17:10:00'})
  assert.deepEqual(mobileOrderResponse(saved,'line_items.name,fee_lines.name'),{line_items:[{name:'Bangle'}],fee_lines:[{name:'Monogram'}]})
})
