import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { registry, defaultTemplate, renderTemplate, validateTemplate } from '../src/lib/comms/registry'
import { preview } from '../src/lib/comms/preview'
import {
  DryRunSmsAdapter,
  CrmGatewaySmsAdapter,
  ZernioSmsAdapter,
  TelnyxSmsAdapter,
} from '../src/lib/comms/sms/adapters'
import { SmsChannelConfig } from '../src/shared/contracts/comms'
import { allowsStaffRequest } from '../src/lib/staff-access'

test('all ten business previews render, SMS templates are disabled and compliant', () => {
  assert.equal(registry.length, 14)
  for (const t of registry) {
    const result = preview(validateTemplate(t), {})
    if ('analysis' in result) {
      assert.equal(t.enabled, false)
      assert.deepEqual(result.analysis.errors, [])
      assert.deepEqual(result.analysis.warnings, [])
    } else {
      assert.ok(result.subject && result.html)
      assert.doesNotMatch(result.html, /\{\{\w+\}\}/)
    }
  }
})
test('reject undeclared substitutions and unsafe markup, preserve trusted system content only', () => {
  const base = defaultTemplate('email', 'invoice')
  const t = validateTemplate({ ...base, body_html: '<p>{{PRODUCT}}</p>{{CONTENT}}', use_brand_layout: true })
  const result = renderTemplate(t, { PRODUCT: '<script> & "' }, { subject: 'sample', html: '<b>trusted</b>' })
  assert.match(result.html, /<!doctype html>/i)
  assert.match(result.html, /&lt;script&gt; &amp; &quot;/)
  assert.match(result.html, /<b>trusted<\/b>/)
  for (const body_html of [
    '{{BAD}}',
    '{{bad}}',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert()">bad</a>',
    '<script>alert(1)</script>',
  ])
    assert.throws(() => validateTemplate({ ...base, body_html }))
  assert.throws(() => renderTemplate(t, { CONTENT: '<iframe>' }))
  assert.throws(() => renderTemplate(base, { PAY_URL: 'javascript:alert(1)' }))
  assert.throws(() => validateTemplate({ ...base, subject: '{{CONTENT}}' }))
})
test('email-log is read only, mutations including preview require management', () => {
  const grant = {
    enabled: true,
    super_admin: false,
    pages: ['email-log'],
    create_invoices: false,
    manage_payment_limit: false,
  }
  const path = '/admin/comms/templates/email/invoice'
  assert.equal(allowsStaffRequest(grant, 'GET', path), true)
  for (const verb of ['POST', 'DELETE', 'PUT']) {
    assert.equal(allowsStaffRequest(grant, verb, path), false)
    assert.equal(allowsStaffRequest({ ...grant, pages: ['email-manage'] }, verb, path), true)
  }
  assert.equal(allowsStaffRequest({ ...grant, pages: ['customers'] }, 'GET', path), false)
})
test('Telnyx authenticates exact bytes, detects stop variants and terminal delivery outcomes', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const webhook_secret = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64')
  const config = { ...SmsChannelConfig.parse({}), webhook_secret, api_key: 'fixture', from_number: '+12125550199' }
  const provider = new TelnyxSmsAdapter(config)
  const raw = Buffer.from('{"data":1}'),
    ts = String(Math.floor(Date.now() / 1000))
  const sig = sign(null, Buffer.from(ts + '|' + raw), privateKey).toString('base64')
  assert.equal(provider.verifyWebhook(raw, ts, sig), true)
  assert.equal(provider.verifyWebhook(Buffer.from(raw + ' '), ts, sig), false)
  assert.equal(provider.verifyWebhook(raw, '1000000000', sig), false)
  const event = (event_type: string, text: string, status?: string) =>
    provider.parseWebhook(
      Buffer.from(
        JSON.stringify({
          data: {
            event_type,
            payload: { id: 'm', text, from: { phone_number: '+12125550123' }, to: [{ status }] },
          },
        }),
      ),
    )
  for (const word of [' stop ', 'UNSUBSCRIBE', 'cancel', 'END', 'QUIT'])
    assert.equal(event('message.received', word).kind, 'stop')
  assert.equal(event('message.received', 'HELP').kind, 'help')
  assert.equal(event('message.received', 'stop later').kind, 'ignored')
  for (const [type, status] of [
    ['message.sent', 'sent'],
    ['message.finalized', 'delivered'],
    ['message.finalized', 'delivery_failed'],
  ])
    assert.deepEqual(event(type, '', status), {
      kind: 'delivery',
      id: 'm',
      status: status === 'delivery_failed' ? 'failed' : status,
    })
  const m = { to: '+12125550123', text: 'Example', id: 'one' }
  for (const status of [400, 429, 503]) {
    const sender = new TelnyxSmsAdapter(config, async () => new Response('{}', { status }))
    assert.deepEqual(await sender.send(m), {
      error: status === 503 ? 'provider_unavailable' : 'provider_http_' + status,
      retryable: status === 503,
    })
  }
  for (const adapter of [new ZernioSmsAdapter(), new CrmGatewaySmsAdapter()])
    assert.deepEqual(await adapter.send(m), { error: 'provider_not_configured', retryable: false })
  const dry = new DryRunSmsAdapter()
  assert.deepEqual(await dry.send(m), await dry.send(m))
})

import {stageEmail} from '../src/lib/comms/stage-email'
test('stage emails use storefront labels and hide versions in HTML and plain text',()=>{
  const origin=process.env.STOREFRONT_PUBLIC_ORIGIN||'https://www.365d4u.com'
  for(const [stage_bucket,label] of [
    ['sketch','Sketch'],['cad','3D Design'],['wax','Wax Mold'],['casting','Silver Mold'],
    ['finished','Finished Piece'],['production','Update'],['','Update'],
  ]){
    for(const version_no of [1,2,12]){
      const mail=stageEmail([{order_no:'CD1',stage_bucket,version_no,message_text:'',media_snapshot_json:[]}],
        origin+'/track/pt_'+'x'.repeat(43))
      assert.ok(mail.html.includes(`>${label}</span>`),stage_bucket)
      assert.ok(mail.text.split('\n').includes(`#CD1 · ${label}`),stage_bucket)
      assert.doesNotMatch(mail.html,/\bV\d+\b/)
      assert.doesNotMatch(mail.text,/\bV\d+\b/)
    }
  }
})
test('stage renderer restricts images, escapes copy and uses brand CTA and layout classes',()=>{
  const item={message_text:'<img onerror="bad">\nLine 2',order_no:'CD1',stage_bucket:'sketch',version_no:2,
    media_snapshot_json:[{kind:'image',url:'https://evil.example/test.jpg'},
      ...Array(6).fill({kind:'image',url:'https://img.3654u.top/c365/order-media/cad/image.webp'}),
      {kind:'video',url:'https://img.3654u.top/c365/order-media/cad/video.mp4'}]}
  const origin=process.env.STOREFRONT_PUBLIC_ORIGIN||'https://www.365d4u.com'
  const trackUrl=origin+'/track/pt_'+'x'.repeat(43)
  const mail=stageEmail([item,{...item,order_no:'CD2',stage_bucket:'cad',version_no:1}],trackUrl)
  assert.equal(mail.html.match(/<img /g)?.length,8)
  const hrefs=[...mail.html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(m=>m[1])
  assert.equal(hrefs.length,9)
  assert.ok(hrefs.every(href=>href===trackUrl))
  assert.equal(mail.html.match(/class="mail-button"/g)?.length,1)
  assert.doesNotMatch(mail.html,/<hr\b/i)
  assert.match(mail.html,/&lt;img onerror=&quot;bad&quot;&gt;<br>Line 2/)
  assert.match(mail.html,/>Sketch<\/span>/)
  assert.match(mail.html,/>3D Design<\/span>/)
  assert.match(mail.html,/View Order Progress/)
  assert.match(mail.html,/Video ready to watch on your order page/)
  assert.doesNotMatch(mail.html,/evil.example/)
  assert.match(mail.text,/Video ready to watch on your order page/)
  assert.match(mail.text,/View Order Progress/)

  const chatUrl=origin+'/account/messages/notice/'+'y'.repeat(43)
  const single=stageEmail([{...item,stage_bucket:'cad',media_snapshot_json:[{kind:'image',url:'https://img.3654u.top/c365/order-media/cad/single.webp'},{kind:'video',url:'https://img.3654u.top/c365/order-media/cad/v.mp4'}]}],chatUrl)
  assert.equal(single.subject,'Your order update #CD1')
  assert.match(single.html,/width="200" height="200"/)
  assert.match(single.html,/Open Live Chat &amp; Reply/)
  assert.match(single.html,/Video ready to watch in chat/)
  assert.match(single.text,/Open Live Chat & Reply/)
  assert.match(single.text,/Video ready to watch in chat/)

  assert.throws(()=>stageEmail([item],'https://evil.example/track/pt_'+'x'.repeat(43)))
  const t=defaultTemplate('email','order_progress_notice')
  assert.throws(()=>validateTemplate({...t,body_html:'<img src="https://evil.example">{{CONTENT}}'}))
})

test('stage short links use the configured base and explicit email mode', () => {
  const items = [{order_no:'CD1',stage_bucket:'cad',version_no:1,message_text:'',media_snapshot_json:[]}]
  const url = 'https://s.365d4u.com/p/Ab12Cd34'
  const previous = process.env.SHORTLINK_PUBLIC_BASE_URL
  try {
    delete process.env.SHORTLINK_PUBLIC_BASE_URL
    const chat = stageEmail(items, url, 'live_chat_notice')
    assert.match(chat.text, /Open Live Chat & Reply/)
    assert.match(chat.html, /no sign-in required for 72 hours/)
    const track = stageEmail(items, url, 'track')
    assert.match(track.text, /View Order Progress/)
    assert.doesNotMatch(track.html, /72 hours/)
    for (const invalid of [url+'?',url+'#x',url+'X',url.slice(0,-1),url.replace('https:', 'http:'),
      url.replace('s.', 'evil.'),url.replace('/p/', '/prefix/p/'),url.replace('/p/', '/pay/')])
      assert.throws(()=>stageEmail(items,invalid,'track'), /Invalid notice URL/)
    process.env.SHORTLINK_PUBLIC_BASE_URL = 'https://go.example.test/mount/'
    assert.throws(()=>stageEmail(items,url))
    assert.match(stageEmail(items,'https://go.example.test/mount/p/Ab12Cd34','track').html, /View Order Progress/)
  } finally {
    if (previous === undefined) delete process.env.SHORTLINK_PUBLIC_BASE_URL
    else process.env.SHORTLINK_PUBLIC_BASE_URL = previous
  }
})
