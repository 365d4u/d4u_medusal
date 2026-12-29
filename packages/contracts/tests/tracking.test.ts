import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CrmInquiryWebhookSchema, parseTrackingPublicConfig, type TrackingChannelKey, freshMetaFbc, isMetaClickId, isMetaFbc, META_FBC_MAX_AGE_MS, metaFbc, metaProductContentId, purchaseSignals,
  parseAttributionV1, parseAttributionSnapshot, parseStoreTrackingAttribution, parseStoreTrackingEvent, SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS, TRACKING_EVENTS, TrackingInputError, trackingIsoTime, trackingUnixSeconds } from '../src'

const base = {source:'app',event_id:'client_42',event_name:'add_to_cart'}
test('Meta commerce IDs prefer the variant and retain product ID privacy checks',()=>{
  assert.equal(metaProductContentId('variant_42','WP-47'),'variant_42')
  assert.equal(metaProductContentId('variant_42'),'variant_42')
  assert.equal(metaProductContentId('prod_custom'),'prod_custom')
  assert.equal(metaProductContentId(undefined,'RING-1'),'RING-1')
  for (const id of ['buyer@example.test','secret_abc','123456789','a'.repeat(43),'ab/c'])
    assert.equal(metaProductContentId(id,id),undefined)
})
test('GA touch IDs accept only parsed client and positive numeric session strings',()=>{
  const touch = {ga_client_id:'123456789.1767225600',ga_session_id:'1767225700'}
  assert.deepEqual(parseStoreTrackingAttribution({cart_id:'cart',last_touch:touch}).last_touch,touch)
  for (const ga_client_id of ['GA1.1.123.456','123','123.456 ','.456','192.0.2.1','x@example.org','1'.repeat(21)+'.2',123])
    assert.throws(()=>parseAttributionSnapshot({last_touch:{ga_client_id}}),TrackingInputError)
  for (const ga_session_id of ['0','-1','1.2','GS1.1.123','9007199254740992',123])
    assert.throws(()=>parseAttributionSnapshot({first_touch:{ga_session_id}}),TrackingInputError)
})
test('payment submissions accept only a canonical UUIDv4 and discard device attribution',()=>{
  const id = '56724c70-2873-41da-9636-1cf4bb8004a7'
  for (const page_type of ['payment_card_invoice','payment_card_custom']) {
    const parse = (attribution:unknown)=>parseStoreTrackingEvent({...base,event_name:'add_payment_info',
      metadata:{page_type},attribution}).attribution
    assert.deepEqual(parse(undefined),{})
    assert.deepEqual(parse({anonymous_id:id,first_touch:{fbp:'prior'},last_touch:{fbclid:'prior'},
      zernio_visitor_id:'prior'}),{anonymous_id:id})
    for (const anonymous_id of [' '+id,id+' ',id.replace('-4','-1'),id.replace('-9','-7'),id.replaceAll('-','_'),
      'web_'+id,'visitor',null,'a'.repeat(43),'inv_1.'+'a'.repeat(24),'buyer@example.test'])
      assert.throws(()=>parse({anonymous_id}),TrackingInputError)
    assert.throws(()=>parse({anonymous_id:id,phone:'123'}),TrackingInputError)
  }
})

test('card views accept public numbers and invoice IDs but never private checkout credentials',()=>{
  const parse = (metadata:unknown)=>parseStoreTrackingEvent({...base,event_name:'payment_card_viewed',metadata})
  for (const metadata of [{payment_card_no:'PC-20261215-ABCD'},{payment_card_id:'CC_723da321-dbab-4abb-afff-12816cc2a813'},
    {payment_card_id:'order_01ABC'}]) assert.deepEqual(parse(metadata).metadata,metadata)
  const token = 'aB9-_'.repeat(8)+'abc'
  for (const metadata of [{card_token:token},{access_token:token},{payment_card_id:token},{payment_card_no:token},
    {payment_card_no:'/pay/'+token},{payment_card_id:'inv_12.'+'a'.repeat(24)},{payment_card_no:'x'.repeat(129)}])
    assert.throws(()=>parse(metadata),TrackingInputError)
})

test('Store events cannot claim server identities, revenue or reserved keys',()=>{
  assert.equal(new Set(TRACKING_EVENTS).size,17)
  for (const event_name of STORE_TRACKING_EVENTS) {
    if (event_name==='open_contact_widget') continue // Web only, exercised separately below.
    const event = parseStoreTrackingEvent({...base,event_name,...(event_name==='contact' && {metadata:{channel:'email',placement:'faq'}}),items:[{item_id:'sku',quantity:1}]})
    assert.equal(event.event_name,event_name)
    assert.equal(event.value_cents,null)
  }
  for (const patch of [...SERVER_TRACKING_EVENTS.map(event_name=>({event_name})),{event_name:'Purchase'},
    {source:'server'},{event_id:'std_pay_123'},{event_id:'cust_reg_123'},{event_id:'crm_lead_1'},{event_id:'crm_contact_1'},{value_cents:1},{metadata:{api_key:'x'}},
    {items:[{item_id:'sku',quantity:0}]},{metadata:{search_term:'4111 1111 1111 1111'}},{event_id:'a'.repeat(201)}])
    assert.throws(()=>parseStoreTrackingEvent({...base,...patch}),TrackingInputError)
})

test('CRM inquiries accept only camelCase fields, decimal CRM IDs and UTC timestamps',()=>{
  const body = {eventId:'evt',eventType:'inquiry.qualified',dedupKey:'crm_lead_9007199254740993',
    occurredAt:'2026-12-22T10:45:12.123Z',workspaceId:'1',crmCustomerId:'9007199254740993',
    conversationId:'012',messageId:null,channel:'live_chat',medusaCustomerId:null,
    valueCents:0,currency:null,qualificationReason:'lifecycle:Price',qualificationSource:'ai',
    attribution:{utmSource:'meta',anonymousId:'visitor'},firstTouchAttribution:{adId:'22'}}
  assert.deepEqual(CrmInquiryWebhookSchema.parse(body),body)
  for (const patch of [{eventId:''},{dedupKey:'x'.repeat(129)},{eventType:'inquiry.opened'},
    {workspaceId:1},{crmCustomerId:'1e7'},{conversationId:'-1'},{channel:'x'.repeat(65)},
    {occurredAt:'2026-12-22T09:00:00+01:00'},{qualificationSource:'other'},
    {qualificationReason:'x'.repeat(129)},{valueCents:1.2},{valueCents:-1},{email:'a@example.org'},
    {attribution:{utm_source:'ads'}},{firstTouchAttribution:{phone:'123'}},{attribution:{utmSource:'a@example.org'}}])
    assert.equal(CrmInquiryWebhookSchema.safeParse({...body,...patch}).success,false)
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

test('structured advertising IDs and cookie timestamps can pass Luhn without being card data',()=>{
  const meta = '120123456789012343'
  const timestamp = '1765800000009'
  const touch = {ad_id:meta,adset_id:meta,campaign_id:meta,fbp:'fb.1.'+timestamp+'.123',fbc:'fb.1.'+timestamp+'.click',
    fbclid:'test_click-1',gclid:'Cj0KCQabc',gbraid:'g~1',wbraid:'w_1',ttclid:'t-1',ttp:'t.1'}
  assert.deepEqual(parseStoreTrackingAttribution({anonymous_id:'visitor',first_touch:touch}).first_touch,touch)
  // Even an identifier beginning with a common issuer prefix uses identifier validation.
  const ad_id = '420123456789012347'
  assert.equal(parseAttributionSnapshot({last_touch:{ad_id}}).last_touch?.ad_id,ad_id)
  for (const id of ['','x'.repeat(129),'a\nb','a@b.com','token=abcd','a b',123])
    assert.throws(()=>parseAttributionSnapshot({first_touch:{ad_id:id}}),TrackingInputError)
})

test('public pages strip parameters before validating length and allow only complete social handle segments',()=>{
  const referrer = 'https://www.tiktok.com/@custom365d'
  const landing_page = 'https://shop.test/ring'
  assert.deepEqual(parseAttributionSnapshot({last_touch:{
    referrer:referrer+'?token=secret',landing_page:landing_page+'?email=a@b.com&ad_id=120123456789012343#'+'x'.repeat(1024),
  }}).last_touch,{referrer,landing_page})
  assert.equal(parseAttributionSnapshot({first_touch:{referrer:'/@custom.365_d-4/videos'}}).first_touch?.referrer,
    '/@custom.365_d-4/videos')
  for (const page of ['https://buyer@shop.test/','mailto:a@b.com','/local@example.com','/local%40example.com',
    '/@a@b.com','/pay/secret?ref=1','/path%0a','/path\nmore','/'+ 'a'.repeat(1024),'//example.test/path'])
    assert.throws(()=>parseAttributionSnapshot({first_touch:{referrer:page}}),TrackingInputError)
})

test('jewelry phrases and ordinary numeric references pass while credentials and PANs remain blocked',()=>{
  const search = (search_term:string)=>parseStoreTrackingEvent({...base,event_name:'search',metadata:{search_term}})
  for (const term of ['secret message necklace','token of love ring','120123456789012343'])
    assert.equal(search(term).metadata.search_term,term)
  for (const term of ['token = value','api-key: secret','password=value','secret:abcd','Bearer A234567890abcdef',
    '4111 1111 1111 1111','5555-5555-5555-4444','378282246310005','6011111111111117','2221000000000009'])
    assert.throws(()=>search(term),TrackingInputError)
})

test('Store event time accepts both window edges and rejects older or future timestamps',t=>{
  const now = Date.parse('2026-12-15T10:00:00.456Z')
  t.mock.method(Date,'now',()=>now)
  const unix = Math.floor(now/1000)
  const iso = (offset:number)=>new Date(now+offset).toISOString()
  for (const event_time of [unix-604800,unix+300,iso(-604800000),iso(300000)])
    assert.equal(parseStoreTrackingEvent({...base,event_time}).event_time,trackingIsoTime(event_time))
  for (const event_time of [unix-604801,unix+301,iso(-604800001),iso(300001),0,now,'9999-01-01T00:00:00Z'])
    assert.throws(()=>parseStoreTrackingEvent({...base,event_time}),TrackingInputError)
  assert.equal(parseStoreTrackingEvent(base).event_time,iso(0))
})

test('contact metadata admits public slugs and controlled channels only',()=>{
  const metadata = {channel:'whatsapp',placement:'pdp_custom_quote',page_type:'pdp_custom',
    product_id:'prod_123',product_handle:'gold-chain'}
  const parse = (patch:object)=>parseStoreTrackingEvent({...base,event_name:'contact',metadata:{...metadata,...patch}})
  assert.deepEqual(parse({}).metadata,metadata)
  for (const patch of [{channel:'chat'},{placement:'x'.repeat(65)},{lead_type:'send this'},
    {page_type:'a@b.com'},{product_id:'212-555-1212'},{product_handle:'x?email=abc'},
    {product_handle:'a'.repeat(43)},{product_id:'inv_12.'+'a'.repeat(24)}])
    assert.throws(()=>parse(patch),TrackingInputError)
})

test('only commerce events accept indicative amounts, including zero',()=>{
  for (const event_name of ['view_item','add_to_cart','begin_checkout','add_payment_info']) {
    const event = parseStoreTrackingEvent({...base,event_name,currency:'usd',value_cents:0})
    assert.equal(event.value_cents,0)
    assert.equal(event.currency,'USD')
  }
  for (const patch of [{event_name:'lead'},{currency:'US'},{value_cents:-1},{value_cents:1.5},{value_cents:'10'}])
    assert.throws(()=>parseStoreTrackingEvent({...base,currency:'USD',value_cents:10,...patch}),TrackingInputError)
})

test('Meta clicks round-trip as opaque case-sensitive IDs and require a complete millisecond cookie',()=>{
  const fbclid = 'IwY2xjawAbCdEf123-_XYZ'.padEnd(512,'a')
  for (const index of [0,1,2]) {
    const fbc = 'fb.' + index + '.1767225600123.' + fbclid
    assert.deepEqual(parseAttributionSnapshot({last_touch:{fbclid,fbc}}).last_touch,{fbclid,fbc})
  }
  for (const last_touch of [{fbclid:fbclid+'x'},{fbclid:'abc '},{fbc:'fb.1.1767225600123.'+fbclid+'x'},
    {fbc:'fb.3.1767225600123.click'},{fbc:'fb.1.1767225600.click'},{fbc:'fb.1.1767225600123.'}])
    assert.throws(()=>parseAttributionSnapshot({last_touch}),TrackingInputError)
})

test('Meta click freshness uses both clocks, original milliseconds and the strict 90 day boundary',()=>{
  const ms = Date.parse('2026-01-01T00:00:00.123Z')
  const fbclid = 'AbCd_1-9'
  const fbc = 'fb.1.'+ms+'.'+fbclid
  const captured_at = new Date(ms).toISOString()
  assert.equal(META_FBC_MAX_AGE_MS,7776000000)
  for (const last_touch of [{fbclid,captured_at},{fbc},{fbclid,fbc}]) {
    for (const age of [-300001,-300000,0,META_FBC_MAX_AGE_MS-1,META_FBC_MAX_AGE_MS,META_FBC_MAX_AGE_MS+1]) {
      const expected: string | undefined = age>=-300000 && age<META_FBC_MAX_AGE_MS ? fbc : undefined
      assert.equal(freshMetaFbc({last_touch},ms+age,ms),expected)
      assert.equal(freshMetaFbc({last_touch},ms,ms+age),expected)
    }
    assert.equal(freshMetaFbc({last_touch},NaN),undefined)
  }
  const first_touch = {fbclid,captured_at}
  assert.equal(freshMetaFbc({first_touch,last_touch:{utm_source:'other',captured_at:new Date(ms+10000).toISOString()}},ms+10000),fbc)
  assert.equal(freshMetaFbc({first_touch,last_touch:{fbclid,captured_at:new Date(ms+META_FBC_MAX_AGE_MS).toISOString()}},
    ms+META_FBC_MAX_AGE_MS),undefined)
})

test('Meta IDs stay byte-exact and an invalid candidate cannot fall back or borrow a timestamp',()=>{
  const captured_at = '2026-03-01T00:00:00.123Z'
  const now = Date.parse(captured_at)
  const fbclid = 'IwY2xjawAbCd.Ef123-_XYZ'.padEnd(512,'A')
  const first_touch = {fbclid:'oldClick',captured_at}
  for (const index of [0,1,2]) {
    const fbc = 'fb.'+index+'.'+now+'.'+fbclid
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbc}},now),fbc)
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbclid,fbc}},now),fbc)
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbclid:fbclid.toLowerCase(),fbc,captured_at}},now),undefined)
    assert.equal(metaFbc(first_touch,fbc),undefined)
  }
  for (const id of ['uNdEfInEd','NULL','None','NaN','true','FALSE','not_set','placeholder','-------_','abc1234','bad+click','invalid%2Bid',fbclid+'X']) {
    const fbc = 'fb.1.'+now+'.'+id
    assert.equal(isMetaClickId(id),false)
    assert.equal(isMetaFbc(fbc),false)
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbclid:id,captured_at}},now),undefined)
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbc}},now),undefined)
  }
  for (const time of [undefined,'invalid','2026-02-30T12:00:00Z','2026-03-01','1767225600','1960-01-01T00:00:00Z'])
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbclid,captured_at:time}},now),undefined)
  for (const timestamp of ['1767225600','-1767225600000','0000000000000','123abc','17672256000000',String(now-META_FBC_MAX_AGE_MS)])
    assert.equal(freshMetaFbc({first_touch,last_touch:{fbclid,captured_at,fbc:'fb.1.'+timestamp+'.'+fbclid}},now),undefined)
})

test('purchase signals validate optional capture timestamps and retain the legacy wire shape',()=>{
  const signal = {event_id:'cst_pay_tr_abc',value_cents:100,currency:'USD',content_ids:['SKU']}
  const dated = {...signal,captured_at:'2026-01-02T03:04:05.123Z'}
  assert.deepEqual(purchaseSignals([signal,dated,{...signal,captured_at:'invalid'},{...signal,captured_at:123}]),[signal,dated])
})

test('widget accepts only a Web action on the floating placement, with its own event ID',()=>{
  const metadata = {placement:'floating_contact_widget',action:'widget_open'}
  const input = {...base,source:'web',event_name:'open_contact_widget',metadata}
  for (const action of ['widget_open','more_options'])
    assert.deepEqual(parseStoreTrackingEvent({...input,metadata:{...metadata,action}}).metadata,{...metadata,action})
  for (const patch of [{metadata:{}},{metadata:{placement:metadata.placement}},{metadata:{action:metadata.action}},
    {metadata:{...metadata,placement:'pdp'}},{metadata:{...metadata,action:'close'}},{metadata:{...metadata,channel:'sms'}},
    {source:'app'},{event_id:'std_pay_1'},{items:[{item_id:'sku',quantity:1}]},{currency:'USD'},
    {event_name:'contact',metadata:{...metadata,channel:'email'}},{event_name:'lead'}])
    assert.throws(()=>parseStoreTrackingEvent({...input,...patch}),TrackingInputError)
})

test('legacy V1 preserves long mixed-case Meta IDs without increasing any other cap',()=>{
  for (const length of [256,257,512]) {
    const fbclid = 'AaB.7-Z_'.repeat(64).slice(0,length)
    const value = {first_touch:{fbclid},last_touch:{fbclid}}
    assert.deepEqual(parseAttributionV1(value),value)
  }
  for (const touch of [{fbclid:'A'.repeat(513)},{fbclid:'+'},{gclid:'x'.repeat(257)}])
    assert.throws(()=>parseAttributionV1({first_touch:touch}))
})

test('public tracking config accepts only channel-specific safe browser identifiers and verification tags',()=>{
  for (const [key,value] of Object.entries({meta:{pixel_id:'12345678'},ga4:{measurement_id:'G-ABCD12'},
    google_ads:{conversion_id:'AW-123456',labels:{purchase:'safe-label'}},pinterest:{tag_id:'987654'},
    tiktok:{pixel_id:'ABCDEFGH'},clarity:{project_id:'abcdef'},gtm_restricted:{container_id:'GTM-ABC123'}})) {
    const channel = key as Exclude<TrackingChannelKey,'site_verifications'>
    assert.equal(parseTrackingPublicConfig(channel,{enabled:true,...value}).enabled,true)
    assert.throws(()=>parseTrackingPublicConfig(channel,{...value,access_token:'forbidden'}))
    assert.throws(()=>parseTrackingPublicConfig(channel,{...value,[Object.keys(value)[0]]:'<script>'}))
    assert.throws(()=>parseTrackingPublicConfig(channel,{enabled:true}))
  }
  assert.throws(()=>parseTrackingPublicConfig('google_ads',{labels:{unknown:'x'}}))
  assert.throws(()=>parseTrackingPublicConfig('google_ads',{labels:{lead:'<img>'}}))
  const tag = {name:'p:domain_verify',content:'Safe-token+123='}
  assert.deepEqual(parseTrackingPublicConfig('site_verifications',[tag]),[tag])
  for (const bad of [[tag,tag],[{...tag,name:'script'}],[{...tag,content:'" onload="alert(1)'}]])
    assert.throws(()=>parseTrackingPublicConfig('site_verifications',bad))
})

test('attribution normalizes flat dimensions and falls back only to numeric UTM content',()=>{
  const fields = {epik:'ABC-xyz',platform:'pinterest',ad_account_id:'12345'}
  const {attribution} = parseStoreTrackingEvent({...base,attribution:{...fields,last_touch:{utm_content:'123456789123456'}}})
  assert.deepEqual(attribution.last_touch,{...fields,utm_content:'123456789123456',ad_id:'123456789123456'})
  assert.equal(parseAttributionSnapshot({last_touch:{utm_content:'123abc'}}).last_touch?.ad_id,undefined)
  assert.equal(parseAttributionSnapshot({first_touch:{ad_id:'explicit',utm_content:'123'}}).first_touch?.ad_id,'explicit')
  assert.throws(()=>parseAttributionSnapshot({epik:'<script>'}))
})
