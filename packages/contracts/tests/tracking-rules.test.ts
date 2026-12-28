import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TRACKING_RESTRICTED_PATHS, TRACKING_COMPONENT_REGISTRY, TRACKING_TRIGGER_TYPES, SERVER_TRACKING_EVENTS,
  STORE_TRACKING_EVENTS, trackingRuleSchema, trackingRuleContext, trackingRuleMismatch, trackingRuleParams,
  validateTrackingRules, parsePublishedTrackingRules,
} from '../src'

const click = {id:'ad-1',name:'Ad action',enabled:true,trigger:{type:'click',track_id:'hero_cta'},
  emit:{event_name:'hero_click'}}
const accepts = (patch:object)=>trackingRuleSchema.safeParse({...click,...patch}).success

test('component IDs, defaults and all trigger boundaries',()=>{
  const rule = trackingRuleSchema.parse(click)
  assert.equal(STORE_TRACKING_EVENTS.length,11)
  assert.equal(new Set(TRACKING_COMPONENT_REGISTRY.map(c=>c.id)).size,18)
  assert.deepEqual(rule.scope.surfaces,['web','lp'])
  assert.deepEqual(rule.emit.targets,['ga4','meta'])
  const triggers = [click.trigger,{type:'view',track_id:'price_section',threshold:0.1,min_ms:60000},
    {type:'dwell',seconds:600},{type:'scroll',percent:10},{type:'product_depth',min_products:2},
    {type:'page_depth',min_pages:2},{type:'video_play',track_id:'lp_video_player',milestone_percent:0}]
  assert.deepEqual(triggers.map(t=>t.type),TRACKING_TRIGGER_TYPES)
  for (const trigger of triggers) assert(accepts({trigger}))
  for (const trigger of [{...click.trigger,track_id:'unknown'}, {...triggers[1],threshold:0.09},
    {...triggers[1],min_ms:60001},{type:'dwell',seconds:4},{type:'scroll',percent:101},
    {type:'product_depth',min_products:21},{type:'page_depth',min_pages:1},{type:'page_depth',min_pages:21},
    {type:'page_depth',min_pages:2.5},{...triggers[6],milestone_percent:-1}]) assert(!accepts({trigger}))
  assert(!accepts({trigger:{...click.trigger,script:'alert(1)'}}))
  assert(!accepts({scope:{path_patterns:[]}}))
  assert(!accepts({scope:{ad_match:{}}}))
  assert(!accepts({scope:{surfaces:[]}}))
  assert(!accepts({scope:{surfaces:['web','web']}}))
  assert(!accepts({emit:{...click.emit,targets:[]}}))
  assert(!accepts({emit:{...click.emit,currency:'EUR'}}))
  assert(!accepts({emit:{...click.emit,dedupe_window_sec:86401}}))
  assert(!accepts({match:{paths:['/pay']}}))
})

test('patterns cannot include private routes, encoded aliases, broad prefixes or traversal',()=>{
  const rule = trackingRuleSchema.parse(click)
  for (const path of TRACKING_RESTRICTED_PATHS) {
    for (const pattern of [path,path+'/*',path.toUpperCase()+'*','/en'+path+'/item',path.slice(0,-1)+'*'])
      assert(!accepts({scope:{path_patterns:[pattern]}}),pattern)
    assert.throws(()=>trackingRuleContext(path+'?ad_id=7'))
    assert.equal(trackingRuleMismatch(rule,{path,surface:'web',ads:{}}),'restricted_path')
  }
  for (const pattern of ['/*','/p*','/%70ay','/lp/../account','/lp//pay','/lp/*/auth','/lp?a=b','/lp\\pay','//store.test'])
    assert(!accepts({scope:{path_patterns:[pattern]}}),pattern)
  for (const path of ['/%73ms-consent','/%2570ay','/lp/%2e%2e/checkout','/lp/%2fpay','//evil.test'])
    assert.throws(()=>trackingRuleContext(path))
  assert(accepts({scope:{path_patterns:['/','/lp/custom-pendant*','/products/*']}}))
})

test('reserved names, scripts, arbitrary placeholders and PII are rejected',()=>{
  for (const event_name of [...SERVER_TRACKING_EVENTS,'Purchase','purchase!','a','snake Case','a'.repeat(49)])
    assert(!accepts({emit:{event_name}}))
  for (const meta_event_name of ['Purchase','CompleteRegistration','custom_payment_received','OrderRefunded'])
    assert(!accepts({emit:{...click.emit,meta_event_name}}))
  for (const key of ['e_mail','userPhone','password','token','myCard','CVV','address','ssn','api_key','constructor','__proto__'])
    assert(!accepts({emit:{...click.emit,params:{[key]:'bad'}}}),key)
  for (const value of ['{{customer}}','<script>','a@b.com','javascript:alert(1)','window.location=1','fetch(1)','+1 206-555-1234',{},null])
    assert(!accepts({emit:{...click.emit,params:{text:value}}}))
  const params = Object.fromEntries(Array.from({length:17},(_,i)=>['field'+i,i]))
  assert(!accepts({emit:{...click.emit,params}}))
  assert(!accepts({emit:{event_name:'lead',targets:['first_party']}}))
  const custom = {...click,trigger:{...click.trigger,track_id:'web_new'}}
  assert.equal(validateTrackingRules([custom]).warnings[0].code,'UNREGISTERED_TRACK_ID')
  assert.equal(validateTrackingRules([click,click]).errors[0].code,'DUPLICATE_ID')
})

test('campaign dimensions combine with AND and resolve only safe placeholders',()=>{
  const ads = {utm_source:'meta',utm_medium:'cpc',utm_campaign:'spring',ad_id:'ad7',
    adset_id:'group',campaign_id:'campaign',platform:'instagram'}
  const ad_match = Object.fromEntries(Object.entries(ads).map(([key,value])=>[key+'s',[value,'other']]))
  const rule = trackingRuleSchema.parse({...click,scope:{ad_match},emit:{...click.emit,
    params:{product:'{{product_handle}}',path:'{{page_path}}',campaign:'{{utm_campaign}}'}}})
  const url = '/products/pendant?secret=private'
  const context = trackingRuleContext(url,ads)
  assert.equal(trackingRuleMismatch(rule,context),undefined)
  assert.deepEqual(trackingRuleParams(rule,context),{product:'pendant',path:'/products/pendant',campaign:'spring'})
  assert.deepEqual(trackingRuleParams(rule,trackingRuleContext('/product/iced-pendant',ads)),
    {product:'iced-pendant',path:'/product/iced-pendant',campaign:'spring'})
  const parsedPub = parsePublishedTrackingRules([
    {id:'pub-1',enabled:true,scope:{surfaces:['web']},trigger:{type:'page_depth',min_pages:2,once_per_session:true},emit:{event_name:'next_page',targets:['ga4']}},
    {id:'bad-off',enabled:false,scope:{surfaces:['web']},trigger:{type:'dwell',seconds:30},emit:{event_name:'engaged_time',targets:['ga4']}},
    {id:'bad-path',enabled:true,scope:{surfaces:['web'],path_patterns:['/sms-consent']},trigger:{type:'dwell',seconds:30},emit:{event_name:'engaged_time',targets:['ga4']}},
  ])
  assert.deepEqual(parsedPub.map(r=>r.id),['pub-1'])
  for (const key of Object.keys(ads))
    assert.equal(trackingRuleMismatch(rule,trackingRuleContext(url,{...ads,[key]:'mismatch'})),key)
  assert(!accepts({scope:{ad_match:{ad_ids:['sk_live_test']}}}))
  assert.equal(trackingRuleContext('/?ad_id=ad7&ad_id=bad').ads.ad_id,undefined)
})
