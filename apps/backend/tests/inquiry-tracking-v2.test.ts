import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freezeEvent, inquirySettings } from '../src/lib/tracking/behavior'
import { POST } from '../src/api/store/tracking/behavior/route'
import { GET } from '../src/api/admin/tracking/inquiry-summary/route'
import { GET as cli } from '../src/api/admin/catalog-cli/tracking/inquiry-summary/route'
import { allowsStaffRequest } from '../src/lib/staff-access'
import { redactWooUrl } from '../src/lib/woocommerce-logging'
import type { SiteBehaviorEvent } from '../src/shared/contracts/inquiry-tracking'

const e:SiteBehaviorEvent = {environment:'test',event_key:'test',event_name:'inquiry_click',page_path:'/custom365d',
  occurred_at:'2026-12-21T00:00:00Z',channel:'sms',target_type:'direct_chat',action:'click'}
test('only explicit direct chat clicks across five channels count',()=>{
  for (const channel of ['sms','whatsapp','instagram','messenger','live_chat','phone','email','social','unknown',null] as const)
    for (const action of ['click','open_panel','copy','view','navigate',null] as const)
      for (const target_type of ['direct_chat','social_profile','video','live_stream','unknown',null] as const)
        assert.equal(freezeEvent({...e,channel,action,target_type},[]).is_valid_inquiry_click,
          !!channel && ['sms','whatsapp','instagram','messenger','live_chat'].includes(channel) && action==='click' && target_type==='direct_chat')
})
test('unique UTM bindings are server-owned and ambiguous or inconsistent tags conflict',()=>{
  const tags = {utm_source:'ig',utm_medium:'paid',utm_campaign:'rings'}
  const ad = {...tags,ad_account_id:'10001',ad_id:'20001'}
  const {bindings} = inquirySettings.parse({bindings:[ad]})
  assert.equal(freezeEvent(e,bindings).attribution_match_type,'missing')
  assert.equal(freezeEvent({...e,...ad},bindings).attribution_match_type,'exact_ad')
  assert.equal(freezeEvent({...e,...tags},bindings).attribution_match_type,'utm_unique')
  assert.equal(freezeEvent({...e,...tags},[ad,ad]).attribution_match_type,'conflict')
  assert.equal(freezeEvent({...e,...ad,ad_id:'20002'},bindings).attribution_match_type,'conflict')
  assert.equal(freezeEvent({...e,visit_kind:'organic'},bindings).attribution_match_type,'organic')
})
test('tracking IAM is read-only and private query strings never reach HTTP logs',()=>{
  assert.equal(GET,cli)
  const path = '/admin/tracking/inquiry-summary'
  const grant = {enabled:true,super_admin:false,pages:['tracking'],create_invoices:false,manage_payment_limit:false}
  assert.equal(allowsStaffRequest(grant,'GET',path),true)
  assert.equal(allowsStaffRequest({...grant,pages:['products']},'GET',path),false)
  assert.equal(allowsStaffRequest(grant,'POST',path),false)
  for (const route of [path,'/admin/catalog-cli/tracking/inquiry-summary','/store/tracking/behavior'])
    assert.equal(redactWooUrl(route+'?secret=discard'),route)
})
test('blocked requests never reach the storage layer and exceptions do not echo payloads',async t=>{
  const saved = process.env
  process.env = {...saved,ANALYTICS_STOREFRONT_ORIGIN:'https://site.test',BUSINESS_ENVIRONMENT:'test',D4U_INQUIRY_DISABLED:'false'}
  t.after(()=>{process.env=saved})
  let resolved = false
  const req:any = {headers:{},body:e,scope:{resolve(){resolved=true;throw Error('private')}}}
  const res:any = {status(){return this},json(data:unknown){return data}}
  for (const headers of [{referer:'https://site.test/sms-consent'},{origin:'https://other.test'},{'sec-gpc':'1'},{dnt:'1'},{'x-d4u-preview-mode':'1'}])
    assert.deepEqual(await POST({...req,headers},res),{ignored:true})
  assert.deepEqual(await POST({...req,body:{...e,environment:'production'}},res),{code:'FORBIDDEN'})
  assert.deepEqual(await POST({...req,body:[e,{...e,page_path:'/sms-consent'}]},res),{code:'INVALID_BEHAVIOR'})
  assert.equal(resolved,false)
  assert.deepEqual(await POST(req,res),{code:'BEHAVIOR_UNAVAILABLE'})
})
