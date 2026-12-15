import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAttributionSnapshot, parseStoreTrackingAttribution, parseStoreTrackingEvent, SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS, TRACKING_EVENTS, TrackingInputError, trackingIsoTime, trackingUnixSeconds } from '../src'

const base = {source:'app',event_id:'client_42',event_name:'add_to_cart'}
test('the eight Store events cannot claim server identities, money, or reserved keys',()=>{
  assert.equal(new Set(TRACKING_EVENTS).size,12)
  for (const event_name of STORE_TRACKING_EVENTS) {
    const event = parseStoreTrackingEvent({...base,event_name,items:[{item_id:'sku',quantity:1}]})
    assert.equal(event.event_name,event_name)
    assert.equal(event.value_cents,null)
  }
  for (const patch of [...SERVER_TRACKING_EVENTS.map(event_name=>({event_name})),{event_name:'Purchase'},
    {source:'server'},{event_id:'std_pay_123'},{event_id:'cust_reg_123'},{value_cents:1},{metadata:{api_key:'x'}},
    {items:[{item_id:'sku',quantity:0}]},{metadata:{search_term:'4111 1111 1111 1111'}},{event_id:'a'.repeat(201)}])
    assert.throws(()=>parseStoreTrackingEvent({...base,...patch}),TrackingInputError)
})

test('attribution drops query strings and fragments, trims, enforces limits, and reserves trusted fields',()=>{
  assert.deepEqual(parseStoreTrackingAttribution({cart_id:'cart_a',anonymous_id:'visitor',first_touch:{
    utm_medium:null,utm_source:' ad ',landing_page:'https://shop.test/ring?email=x#private'}}),
    {cart_id:'cart_a',anonymous_id:'visitor',first_touch:{utm_source:'ad',landing_page:'https://shop.test/ring'}})
  for (const value of [{order_id:'order'},{cart_id:'a',customer_id:'b'},{crm_contact_id:'crm'},
    {last_touch:{utm_campaign:'x'.repeat(257)}},{last_touch:{referrer:'/pay/secret'}},
    {first_touch:{gclid:'a\nb'}},{last_touch:{referrer:'javascript:alert(1)'}}])
    assert.throws(()=>parseStoreTrackingAttribution({anonymous_id:'visitor',...value}),TrackingInputError)
  assert.equal(parseAttributionSnapshot({crm_contact_id:'crm'},true).crm_contact_id,'crm')
})

test('tracking timestamps are UTC seconds on the wire, never millisecond epochs',()=>{
  assert.equal(trackingUnixSeconds('2026-01-01T08:00:00.555+08:00'),1767225600)
  assert.equal(trackingIsoTime(1767225600),'2026-01-01T00:00:00.000Z')
  for (const value of [1767225600000,1.1,-1,NaN,'not a date','2026-01-01T00:00:00'])
    assert.throws(()=>trackingUnixSeconds(value),TrackingInputError)
})
