import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatNoticeGuestInfo, noticeGuestClaims, noticeGuestPageQuery, noticeGuestSend,
  medusaOutboundRequest, chatNoticeResponse, crmOperatorMessageMirrored } from '../src/live-chat-outbound'
import { chatPageQuery, liveChatClaims } from '../src/live-chat'

const file = {kind:'image',url:'https://img.3654u.top/c365/order-media/stage/a.jpg',mime_type:'image/jpeg',file_name:'a.jpg',size_bytes:0}
const data = {medusa_customer_id:'cus_01',automation_origin:'order_progress_notice',idempotency_key:'test:1'}

test('Medusa outbound limits, strictly controlled media and no arbitrary metadata',()=>{
  const parse = (extra:object)=>medusaOutboundRequest.safeParse({...data,...extra}).success
  assert.ok(parse({text:'Hi',customer_hints:{crm_id:'55'}}))
  assert.ok(parse({text:'Hi',customer_hints:{display_name:'Alice'}}))
  assert.ok(!parse({text:'Hi',customer_hints:{display_name:'x'.repeat(201)}}))
  assert.ok(parse({attachments:Array(20).fill(file)}))
  assert.ok(parse({text:'a'.repeat(16000)}))
  for (const extra of [{},{text:' '},{text:'a'.repeat(16001)},{attachments:Array(21).fill(file)},
    {attachments:[{...file,mime_type:'video/mp4'}]},{attachments:[{...file,size_bytes:33554433}]},
    {text:'hello',automation_origin:'Bad Value'},{text:'hi',metadata:{email:'private'}},
    {text:'hi',medusa_customer_id:'',customer_hints:{crm_id:'1'}}]) assert.equal(parse(extra),false)
  for (const url of ['http://img.3654u.top/c365/order-media/a.jpg','https://img.3654u.top.evil/c365/order-media/a.jpg',
    'https://img.3654u.top/c365/order-media-poc/a.jpg',file.url+'?token=1',file.url+'#x',
    ...['../a','./a','a..b','a@b','%2e%2e/a','a%252fb','a\\b','a//b'].map(key=>'https://img.3654u.top/c365/order-media/'+key)]) {
    assert.equal(parse({attachments:[{...file,url}]}),false,url)
  }
})

test('outbound attachments require an integer byte count and exact kind, MIME and extension',()=>{
  const accept = (extra:object)=>medusaOutboundRequest.safeParse({...data,attachments:[{...file,...extra}]}).success
  const video = {kind:'video',mime_type:'video/mp4',url:file.url+'.mp4'}
  assert.ok(accept({...video,size_bytes:104857600}))
  assert.ok(accept({mime_type:'image/avif',url:file.url+'.avif'}))
  for (const size_bytes of [undefined,null,'1',-1,1.2,104857601]) assert.ok(!accept({...video,size_bytes}))
  for (const invalid of [{mime_type:'image/png'},{url:file.url+'.svg'},{...video,kind:'image'},{...video,url:file.url}])
    assert.ok(!accept(invalid))
  for (const cards of [[{}],[{title:'X'.repeat(201)}],[{title:'t',description:'X'.repeat(501)}],
    [{title:'t',subtitle:'first',description:'second'}],Array(11).fill({title:'t'})]) {
    assert.ok(!medusaOutboundRequest.safeParse({...data,text:'test',cards}).success)
  }
})

test('CRM 81bd27c3c accepts only the flat envelope and strict profile, file, card and action fields',()=>{
  const {kind,...rest} = file
  const item = {...rest,type:kind,expires_at:null}
  const action = {label:'Read',url:'https://www.365d4u.com/account/messages'}
  const card = {title:'Update',subtitle:'Ready',actions:[action]}
  const input = {schema_version:1,event_type:'operator.message.mirrored',external_event_id:'mirror:sys',
    external_message_id:'sys',account_id:'live_chat_testing',external_conversation_id:'conv',occurred_at:new Date().toISOString(),
    medusa_customer_id:'c',crm_id:null,cus_code:null,customer_profile:{display_name:'Customer',verified_email:null},
    automation_origin:'Ops.notice-v1',kind:'image',text:null,attachments:[item],cards:[card]}
  const valid = (extra:object)=>crmOperatorMessageMirrored.safeParse({...input,...extra}).success
  assert.deepEqual(crmOperatorMessageMirrored.parse(input),input)
  assert.ok(valid({text:'Hello',kind:'text',attachments:[],cards:null,customer_profile:null}))
  assert.ok(valid({attachments:Array(20).fill({...item,expires_at:input.occurred_at,sha256:'f'.repeat(64),width:null})}))
  assert.ok(valid({metadata:{ok:true,price:1,empty:null,'order.no':'x'},crm_id:'9223372036854775807'}))
  for (const extra of [{message:{}},{context:null},{kind:undefined},{kind:'video'},{kind:'text'},{automation_origin:'x'.repeat(65)},
    {external_event_id:'sys'},{medusa_customer_id:'x'.repeat(201)},{account_id:'x'.repeat(101)},{crm_id:1},{crm_id:'0'},
    {crm_id:'9223372036854775808'},{cus_code:'x'.repeat(65)},{customer_profile:{email:'z'}},
    {customer_profile:{login_email:'invalid'}},{customer_profile:{verified_email:'x'.repeat(255)}},
    {occurred_at:'2026-12-29T14:00:00'},{attachments:Array(21).fill(item)},{cards:Array(11).fill(card)},
    {metadata:{'bad key':1}},{metadata:{key:Infinity}},{metadata:{key:'x'.repeat(513)}},{metadata:{nested:{}}},
    {metadata:Object.fromEntries(Array.from({length:33},(_,i)=>[i,true]))},
    {metadata:{a:'字'.repeat(512),b:'字'.repeat(512),c:'字'.repeat(512)}}]) assert.ok(!valid(extra),JSON.stringify(extra))
  for (const bad of [{type:'order'},{image_url:'x'},{price:1},{description:'x'},{title:''},{subtitle:'x'.repeat(501)},
    {actions:Array(6).fill(action)},{actions:[{...action,extra:true}]},{actions:[{label:'x',url:'javascript:alert(1)'}]},
    {actions:[{label:'x'.repeat(81)}]}]) assert.ok(!valid({cards:[{...card,...bad}]}))
  for (const bad of [{size_bytes:undefined},{size_bytes:0.5},{size_bytes:104857601},{expires_at:undefined},{width:0},
    {sha256:'F'.repeat(64)},{uploadId:'secret'},{mime_type:'image/png'},{url:'https://evil.test/a.jpg'},
    {url:file.url+'?x=1'},{url:file.url+'/../b.jpg'}]) assert.ok(!valid({attachments:[{...item,...bad}]}))
})

test('account responses stay narrow',()=>{
  assert.ok(!chatNoticeResponse.safeParse({state:'invalid',message_id:'secret'}).success)
  assert.ok(!chatNoticeResponse.safeParse({state:'wrong_account',masked_email:'full@example.test'}).success)
  assert.ok(!chatPageQuery.safeParse({around_message_id:'abc',after_seq:'1'}).success)
})

test('notice JWT is mutually exclusive with full chat and cannot exceed either deadline',()=>{
  const guest = {purpose:'notice_guest_chat',aud:'d4u-live-chat-notice-guest',
    notice_link_id:'26464486-27d7-40a5-9fca-2c61c6e47c69',medusa_customer_id:'customer',
    anchor_message_id:'anchor',external_message_id:'wlc_sys_'+'a'.repeat(64),iat:100,exp:700,guest_expires_at:700}
  const full = {sub:'customer',flow_crm_id:null,cus_code:null,display_name:'Name',
    verified_email:null,allow_crm_history:false,iat:100,exp:700}
  assert.ok(noticeGuestClaims.safeParse(guest).success)
  assert.ok(liveChatClaims.safeParse(full).success)
  for (const patch of [{aud:undefined},{purpose:'full'},{guest_expires_at:699},{exp:701,guest_expires_at:800},
    {exp:100},{medusa_customer_id:''},{anchor_message_id:''},{...full}])
    assert.ok(!noticeGuestClaims.safeParse({...guest,...patch}).success)
  for (const patch of [{aud:'other'},{purpose:guest.purpose},guest])
    assert.ok(!liveChatClaims.safeParse({...full,...patch}).success)
  assert.ok(!noticeGuestClaims.safeParse(full).success)
})
test('guest info and requests exclude PII, arbitrary channels, reply references and context',()=>{
  const unavailable = {status:'revoked',guest_access_mode:'unavailable'}
  assert.ok(chatNoticeGuestInfo.safeParse(unavailable).success)
  for (const extra of [{masked_email:'a***@example.test'},{anchor_message_id:'secret'},{token:'secret'}])
    assert.ok(!chatNoticeGuestInfo.safeParse({...unavailable,...extra}).success)
  for (const query of [{channel:'all'},{around_message_id:'id'},{before_seq:'2',after_seq:'1'}])
    assert.ok(!noticeGuestPageQuery.safeParse(query).success)
  const send = {client_message_id:'m1',text:'test'}
  assert.ok(noticeGuestSend.safeParse(send).success)
  for (const extra of [{replyToMessageId:'secret'},{context:{orderId:'private'}},{notice_link_id:'x'}])
    assert.ok(!noticeGuestSend.safeParse({...send,...extra}).success)
})
