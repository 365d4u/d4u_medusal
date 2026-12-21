'use strict'
const assert = require('node:assert/strict')
const {session, attr, control} = require('./session.cjs')

for(const device of ['iPhone','Android']){
 const {q,context,nodes,open,press}=session('#watch/h22?tier=brass&view=video',device)
 const bar=[]
 context.document.createElement=name=>{
  assert.equal(name,'aside')
  return {setAttribute(){},remove(){this.gone=true},matches(){return false}}
 }
 nodes.reel.appendChild=b=>bar.push(b)
 const click=dataset=>q('(()=>{let prevented=false;contactClick37({target:{closest:()=>({dataset:'+JSON.stringify(dataset)+'})},preventDefault:()=>prevented=true});return prevented})()')
 const run=code=>q(code+',true')
 assert.match(nodes.hero5.innerHTML,/Free quote by text\. No deposit needed/)
 assert.equal(q("freeQuoteTip37(item('h22'))"),'')
 const dots=q("progress24('h22',currentKey21())")
 assert.match(dots,/All views of Cursive Name, 1 of 3/)
 assert.equal((dots.match(/<button/g)||[]).length,1)
 assert.doesNotMatch(dots,/<svg|>\d\/\d</)
 assert.equal(click({sms36:'h22'}),false)
 assert(!nodes.modal.open)
 context.document.hidden=true
 run('showAlternatives37()')
 assert.equal(bar.length,0)
 context.document.hidden=false
 run('smsAttempt37.time-=500,onTextReturn37()')
 assert.match(bar.at(-1).innerHTML,/WhatsApp/)
 assert.match(bar.at(-1).innerHTML,/mailto:/)
 press('dismiss37')
 assert(bar.at(-1).gone)
 run("storeOptions9('h14',{change:'PRIVATE'})")
 run("storeOptions9('h22',{change:'Ava & Elle',budget:'Under $500',due:'2099-05-02'})")
 const base=q("quoteBody37(item('h22'),false)")
 const full=q("quoteBody37(item('h22'),true)")
 assert.match(full,/Ava & Elle/)
 assert.match(full,/under \$500/)
 assert.match(full,/May 2, 2099/)
 assert.doesNotMatch(full,/PRIVATE/)
 assert.doesNotMatch(base,/Ava|500|2099|PRIVATE/)
 const targets=['text','wa','email'].map(quickChannel=>({dataset:{quickChannel}}))
 nodes.quickDock9.querySelectorAll=()=>targets
 nodes.include38={}
 nodes.quickPrompt9={}
 for(const include of [true,false]){
  assert.equal(click({sms36:'h22'}),true)
  assert(nodes.modal.open)
  const html=nodes.modal.innerHTML
  assert.match(html,/Include my details in messages/)
  assert.match(html,/Ava &amp; Elle/)
  assert.equal(nodes.include38.checked,!include)
  assert.match(html,/data-mode="draft"/)
  assert.match(html,/Other ways to contact us/)
  assert.equal(q('page.panel'),'message')
  assert.match(html,/id="quoteChoices16"/)
  assert.doesNotMatch(html,/data-offer37|Include your details\?|data-act="simulate19:/)
  nodes.include38.checked=include
  nodes.include38.onchange()
  for(const link of targets){
   const txt=decodeURIComponent(link.href.split(/(?:body|text)=/)[1]).replaceAll('\r','')
   assert.equal(txt,include?full:base)
  }
  assert.doesNotMatch(q('location.hash'),/Ava|Elle|budget/)
  press('close')
  nodes.modal.finishClose32()
  assert(!nodes.modal.open)
 }
 run('previewReturn37()')
 assert.equal(q('smsAttempt37.body'),base)
 open('#watch/r9')
 assert(bar.at(-1).gone)
 assert.equal(q('smsAttempt37'),null)
 assert.match(nodes.reel.innerHTML,/Brass · CZ/)
 open('#watch/h22?view=photo')
 assert.doesNotMatch(nodes.hero5.innerHTML,/Free quote by text/)

 // Returning customers must be able to reconnect from the filtered stock feed.
 open('#home?availability=ready')
 assert.match(nodes.app.innerHTML,/data-act="instagram"[^]*?@custom365d/)
 press('instagram')
 assert(nodes.modal.open)
 const help=nodes.modal.innerHTML
 assert.match(help,/@custom365d/)
 const target=channel=>attr(control(help,'data-channel',channel),'href')
 const sms=target('text'), wa=new URL(target('wa')), mail=new URL(target('email'))
 assert(sms.startsWith('sms:+12139299329'+(device==='iPhone'?'&':'?')+'body='))
 assert.equal(wa.origin+wa.pathname,'https://wa.me/16173097363')
 assert.equal(mail.protocol+mail.pathname,'mailto:support@custom365d.com')
 const message=decodeURIComponent(sms.split('body=')[1])
 assert.match(message,/@custom365d/)
 assert.equal(wa.searchParams.get('text'),message)
 assert.equal(mail.searchParams.get('body'),message)
}
console.log('V40: first-time quote help, compact gallery, SMS opt-in, item isolation, mobile return and @custom365d reconnect passed on iPhone and Android fixtures.')
