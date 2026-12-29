// Run after NEXT_PUBLIC_LIVE_CHAT_ENABLED=true npm run build. All API calls use local fixtures.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

test('notice states, explicit OTP, recheck, latest and distant message highlights', { timeout: 90000 }, async t => {
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','0'], {
    env: { ...process.env, MEDUSA_BACKEND_URL:'http://127.0.0.1:1', NEXT_TELEMETRY_DISABLED:'1' },
  })
  t.after(() => server.kill())
  const origin = await new Promise((resolve,reject) => {
    let log = ''
    server.once('exit', () => reject(Error(log)))
    server.stderr.on('data',chunk=>{ log+=chunk })
    server.stdout.on('data',chunk=>{
      log+=chunk
      if (log.includes('Ready in')) resolve(log.match(/http:\/\/127\.0\.0\.1:\d+/)[0])
    })
  })
  const browser = await chromium.launch()
  t.after(()=>browser.close())
  const page = await browser.newPage({viewport:{width:390,height:844}})
  page.setDefaultTimeout(15000)
  const token = 'A'.repeat(43)
  const notice = '/account/messages/notice/'+token
  const customer = {id:'alice',email:'alice@example.test',first_name:'Alice'}
  const chat = n=>({id:'msg_'+n,channel:'live_chat',direction:'outbound',senderRole:'support',senderDisplayName:'Support',
    kind:'text',text:'Message '+n,attachments:[],context:null,deliveryStatus:'sent',sequenceId:String(n),
    occurredAt:new Date(Date.UTC(2026,1,1,1,n)).toISOString()})
  let state = 'invalid'
  let target = 'msg_10'
  let codes = 0
  let checks = 0
  const around = []
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const request = route.request()
    const {pathname,searchParams,origin:source} = new URL(request.url())
    if (source!==origin) return route.abort()
    const ok = json=>route.fulfill({json})
    if (pathname==='/account/api/chat-notice/'+token) {
      checks++
      assert.equal(request.method(),'GET')
      return ok(state==='invalid'?{state}:state==='matched'?{state,message_id:target,automation_origin:'notice'}:
        {state,masked_email:'a***@example.test'})
    }
    if (pathname==='/account/api/auth/logout') {
      state = 'unauthenticated'
      return ok({ok:true,local_cleared:true})
    }
    if (pathname==='/account/api/chat-notice/otp/request') {
      assert.deepEqual(request.postDataJSON(),{token})
      codes++
      return ok({ok:true})
    }
    if (pathname==='/account/api/chat-notice/otp/verify') {
      assert.deepEqual(request.postDataJSON(),{token,code:'123456'})
      state = 'matched'
      return ok({authenticated:true,customer})
    }
    if (pathname==='/account/api/auth/session') return ok({authenticated:state==='matched',customer:state==='matched'?customer:null})
    if (pathname==='/account/api/chat-session') return ok({enabled:true,token:'fixture',chat_api_base_url:origin,
      expires_at:new Date(Date.now()+500000).toISOString()})
    if (pathname==='/v1/chat/bootstrap') return ok({channels:['live_chat'],unreadCount:0,realtime:true,
      uploads:{mimeTypes:['image/jpeg'],maxBytes:10000,maxAttachments:5}})
    if (pathname==='/v1/chat/messages') {
      if (searchParams.has('around_message_id')) {
        around.push(searchParams.get('around_message_id'))
        return ok({messages:Array.from({length:20},(_,i)=>chat(i+1)),hasMore:false,target_found:true,newer_than_seq:'20'})
      }
      return ok({messages:Array.from({length:30},(_,i)=>chat(i+101)),hasMore:true})
    }
    if (pathname==='/v1/chat/read') return ok({lastReadSequenceId:'0',unreadCount:0})
    if (pathname.startsWith('/v1/chat/') || pathname.includes('/api/')) return ok({})
    return route.continue()
  })
  const open = ()=>page.goto(origin+notice,{waitUntil:'domcontentloaded'})
  const button = name=>page.getByRole('button',{name,exact:true})
  const focus = async()=>{
    await page.waitForURL(origin+'/account/messages')
    const highlighted = page.locator('[data-message-id="'+target+'"][data-highlighted="true"]')
    await highlighted.waitFor()
    await page.waitForFunction(id=>{
      const row = document.querySelector('[data-message-id="'+id+'"]')?.getBoundingClientRect()
      const box = document.querySelector('[data-testid="live-chat-transcript"]')?.getBoundingClientRect()
      return row && box && row.top>=box.top && row.bottom<=box.bottom
    },target)
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('d4u.chat.focusMessageId')),null)
    await highlighted.waitFor({state:'detached'})
  }
  try {
    await open()
    await page.getByText('This link has expired').waitFor()
    state='wrong_account'
    await open()
    await button('Switch accounts').click()
    await button('Send code').waitFor()
    assert.equal(codes,0)
    const before = checks
    await button('Send code').click()
    await page.getByLabel('Six-digit code').fill('123456')
    await button('Read my message').click()
    await focus()
    assert.ok(checks>before)
    assert.equal(codes,1)
    assert.deepEqual(around,['msg_10'])
    target='msg_125'
    await open()
    await focus()
    assert.deepEqual(around,['msg_10'])
    assert.deepEqual(errors,[])
  } catch (error) {
    console.error({state,checks,codes,around,errors,body:(await page.locator('body').innerText()).slice(0,900)})
    throw error
  }
})
