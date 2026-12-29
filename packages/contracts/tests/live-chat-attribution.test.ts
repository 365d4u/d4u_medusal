import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatSend, liveChatAttribution, sanitizeChatTracking } from '../src/live-chat'
import { crmChatContext } from '../src/live-chat-crm'

const limits = [
  [128,['anonymous_id','ad_id','adset_id','campaign_id','ad_account_id']],
  [255,['utm_source','utm_medium','utm_campaign','utm_content','utm_term']],
  [64,['platform']],
  [512,['fbclid','gclid','gbraid','wbraid','ttclid','epik','fbp','fbc','ttp']],
  [2048,['landing_page','referrer']],
] as const

test('exact CRM allowlists, nullable fields and length boundaries',()=>{
  const expected:Record<string,string> = {captured_at:'2026-12-25T02:03:00.000Z'}
  for (const [limit,keys] of limits) for (const key of keys) {
    const prefix = limit===2048 ? 'https://shop.test/' : ''
    expected[key] = prefix.padEnd(limit,'x')
    assert.deepEqual(sanitizeChatTracking({[key]:expected[key]+'x'}),{})
  }
  assert.deepEqual(Object.keys(liveChatAttribution.shape).sort(),Object.keys(expected).sort())
  assert.deepEqual(Object.keys(crmChatContext.shape).sort(),
    ['attribution','client_origin','client_platform','page_url','product_id','product_title'])
  const extra = {...expected,ga_client_id:'forbidden',utm_adset:'no',email:'no',orderId:'no'}
  const clean = sanitizeChatTracking(extra)
  assert.deepEqual(clean,{attribution:expected})
  assert.deepEqual(crmChatContext.parse(clean),clean)
  assert.throws(()=>crmChatContext.parse({attribution:extra}))
  assert.throws(()=>crmChatContext.parse({productId:'p'}))
  assert.throws(()=>crmChatContext.parse({attribution:{}}))
  assert.throws(()=>crmChatContext.parse({client_origin:''}))
  assert.throws(()=>crmChatContext.parse({client_platform:'unknown'}))
  for (const [key,max] of Object.entries({page_url:4096,product_id:200,product_title:300,client_origin:200})) {
    crmChatContext.parse({[key]:'x'.repeat(max)})
    assert.throws(()=>crmChatContext.parse({[key]:'x'.repeat(max+1)}))
  }
  crmChatContext.parse({client_platform:null,product_id:null,attribution:{anonymous_id:null,platform:'Meta-1.v_2'}})
})

test('invalid times, URLs, non-JSONB strings and malformed hints cannot poison an otherwise valid send',()=>{
  for (const platform of ['',' ', ' meta','ab/c','a\n','广告']) assert.deepEqual(sanitizeChatTracking({platform}),{})
  for (const captured_at of ['', '2026-02-29T01:00:00Z','2026-01-01T00:00:00','2026-01-01T00:00:00+0800',
    '2026-01-01T00:00:00+25:00','today',4]) assert.deepEqual(sanitizeChatTracking({captured_at}),{})
  for (const referrer of ['not a URL','/relative','ftp://x','https://a%zz','https://user:pw@a/',
    'https://shop.test/me%40example.com']) assert.deepEqual(sanitizeChatTracking({referrer}),{})
  assert.deepEqual(sanitizeChatTracking({
    utm_source:'meta',utm_content:'bad\0text',gclid:'\ud800',platform:'fb ads',fbclid:4,
    captured_at:'2026-12-25T10:03:00+08:00',landing_page:'https://shop.test/p?email=private#secret',
    referrer:'https://ads.test/x#token',
  },'https://shop.test/chat?password=123'),{
    page_url:'https://shop.test/chat',attribution:{utm_source:'meta',captured_at:'2026-12-25T02:03:00.000Z',
      landing_page:'https://shop.test/p',referrer:'https://ads.test/x'},
  })
  for (const attribution of [null,[],false,'bad',{bad:1},{anonymous_id:null},{get platform(){throw Error()}}]) {
    const parsed = chatSend.parse({text:'ok',client_message_id:'key',context:{productId:'p',attribution}})
    assert.deepEqual(parsed.context,{productId:'p'})
  }
})

test('restricted paths suppress the entire snapshot before URL validation',()=>{
  for (const path of ['/sms-consent','/SMS-Consent/','//SMS-consent/','/sMs-consent/child?x=1','/%73ms-consent%2Fsub',
    '/pay/secret','/payit/secret','/checkout']) {
    const raw = {anonymous_id:'abc'}
    assert.deepEqual(sanitizeChatTracking(raw,'https://shop.test'+path),{})
    assert.deepEqual(sanitizeChatTracking({...raw,landing_page:path}),{})
    assert.deepEqual(sanitizeChatTracking({...raw,referrer:'https://shop.test'+path}),{})
  }
})
