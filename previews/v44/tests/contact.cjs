'use strict'
const assert = require('node:assert/strict')
const {session, attr, control, text} = require('./session.cjs')

function verify(html,device){
 const [sms,wa,mail]=['text','wa','email'].map(id=>attr(control(html,'data-channel',id),'href'))
 assert(sms.startsWith('sms:+12139299329'+(device==='iPhone'?'&':'?')+'body='))
 assert.equal(wa.split('?')[0],'https://wa.me/16173097363')
 assert.equal(mail.split('?')[0],'mailto:support@custom365d.com')
 const body=decodeURIComponent(sms.split('body=')[1])
 assert.equal(new URL(wa).searchParams.get('text'),body)
 assert.equal(new URL(mail).searchParams.get('body').replaceAll('\r',''),body)
 assert.equal((html.match(/data-channel=/g)||[]).length,3)
 assert.equal((html.match(/class="rescue42"/g)||[]).length,1)
 assert.deepEqual([...html.matchAll(/data-copy42="([^"]+)"/g)].map(m=>m[1]),['text','wa','email','body'])
 assert.match(html,/Text Us[^]*?WhatsApp[^]*?Email/)
 return body
}

for(const device of ['iPhone','Android']){
 const {q,nodes,open,press,close,expectCart}=session('#watch/h22?tier=brass&view=video',device)
 const run=code=>q(code+',true')
 assert.match(nodes.hero5.innerHTML,/Free quote\. No deposit needed/)
 assert.equal(q("freeQuoteTip37(item('h22'))"),'')
 const dots=q("progress24('h22',currentKey21())")
 assert.match(dots,/All views of Cursive Name, 1 of 3/)
 assert.equal((dots.match(/<button/g)||[]).length,1)
 assert.doesNotMatch(dots,/<svg|>\d\/\d</)
 press('customContact41:h22')
 assert(nodes.modal.open)
 const direct=verify(nodes.modal.innerHTML,device)
 assert.equal(direct,q("quoteBody37(item('h22'),false)"))
 assert.equal(direct,'Hey! How much would this cost, and how long would it take?\nCursive Name · Brass + moissanite · video #H22')
 assert.equal(q('privateText20(item(page.id))'),direct)
 close()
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
  press('customContact41:h22')
  assert(nodes.modal.open)
  const html=nodes.modal.innerHTML
  assert.match(html,/Include my details in messages/)
  assert.match(html,/Ava &amp; Elle/)
  assert.equal(nodes.include38.checked,!include)
  assert.match(html,/data-mode="draft"/)
  assert.match(html,/draftChannels41/)
  verify(html,device)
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
 open('#watch/r9')
 assert.match(nodes.reel.innerHTML,/Brass · CZ/)
 open('#watch/h22?view=photo')
 assert.doesNotMatch(nodes.hero5.innerHTML,/Free quote\. No deposit/)
 open('#watch/s7?availability=ready')
 press('message34')
 const stock=verify(nodes.modal.innerHTML,device)
 assert.match(stock,/Pink CZ Tennis/)
 assert.doesNotMatch(nodes.modal.innerHTML,/This piece|Reconnect|Use saved|toggle34:0/)
 assert.match(nodes.modal.innerHTML,/piece42/)
 assert.match(nodes.modal.innerHTML,/Item details included/)
 assert.match(stock,/5 mm × 7 in/)
 assert.match(stock,/Silver/)
 assert.match(stock,/#S7/)
 assert.doesNotMatch(stock,/PRIVATE|Ava|Elle|2099/)
 close()
 expectCart()
 open('#home')
 press('message34')
 assert.doesNotMatch(verify(nodes.modal.innerHTML,device),/PRIVATE|Ava|Elle|2099/)
 close()
 const payload='Hi & hello!\nPink CZ Tennis + "blue" #S7'
 const dataset={inquiry41:payload,subject41:'Fit & material'}
 const clicked=q('(()=>{let prevented=false; contactClick41({target:{closest:()=>({dataset:'+JSON.stringify(dataset)+'})},preventDefault:()=>prevented=true});return prevented})()')
 assert(clicked&&nodes.modal.open)
 assert.equal(verify(nodes.modal.innerHTML,device),payload)
 for(const key of ['text','wa','email'])assert.equal(q('fallbackValue42("'+key+'","")'),q('supportContact.'+key+'.address'))
 assert.equal(q('fallbackValue42("body",igURL("text",'+JSON.stringify(payload)+',igAppleMobile(navigator)))'),payload)
 close()

 // Read back each stock SKU after closing its option sheet. No product or
 // customer data from the previous item may bleed into a different inquiry.
 let stockCount=0
 for(const [id,metals,finishes] of [['r1',2,4],['s8',1,2],['s7',1,1],['r9',1,1],['h6',1,1]]){
  open('#watch/'+id)
  for(let m=0;m<metals;m++)for(let f=0;f<finishes;f++){
   if(finishes>1){
    press('variants:'+id)
    if(metals>1)press('metal18:'+m)
    press('finish8:'+f)
    close()
   }
   const expected=q('selectedOption10(page.id)')
   press('message34')
   const body=verify(nodes.modal.innerHTML,device)
   assert(body.includes(q('item(page.id).name')))
   assert(body.includes(expected))
   assert.equal(q('privateText20(item(page.id))'),body,'A general comment inquiry should match the product')
   if(id==='r1')assert.match(body,/Which stones[^]*chain[^]*price[^]*#R1/i)
   assert.doesNotMatch(body,/Ava|Elle|2099|PRIVATE/)
   close()
   expectCart()
   stockCount++
  }
 }
 assert.equal(stockCount,13)
 run("saved.add('r1'),saved.add('h22'),saved.add('s7'),choice.add('r1'),choice.add('h22')")
 open('#saved')
 press('message34')
 const bundle=verify(nodes.modal.innerHTML,device)
 assert(bundle.includes('#H22')&&bundle.includes('#R1'))
 assert.match(bundle,/price and delivery date for each piece/)
 assert.match(bundle,/#R1[^\n]*stones[^\n]*chain/i)
 assert.doesNotMatch(bundle,/#S7|Ava|Elle|2099|PRIVATE/)
 close()

 // A saved selection must ask for the service advertised on the button.
 run("saved.add('h6')")
 const savedInquiry=(ids,label)=>{
  const dock=q('proofDock22('+JSON.stringify(ids)+')')
  const button=control(dock,'class','cta')
  assert.equal(text(button),label)
  const message=attr(button,'data-inquiry41')
  assert.deepEqual(message.match(/#[A-Z0-9]+/g),ids.map(id=>'#'+id.toUpperCase()))
  assert.doesNotMatch(message,/Ava|Elle|2099|PRIVATE|undefined|Metal undecided/)
  const picker=q('inquiryContent41('+JSON.stringify(message)+',"Saved pieces")')
  assert.equal(verify(picker,device),message)
  return message
 }
 assert.match(savedInquiry(['s7'],'Message Us Fit & delivery'),/fit[^]*arrive/)
 assert.match(savedInquiry(['r1'],'Message Us Confirm details'),/stones[^]*chain[^]*price/i)
 assert.match(savedInquiry(['h22'],'Get a Quote Free quote'),/How much[^]*Cursive Name/)
 const both=savedInquiry(['s7','h6'],'Get a Quote (2) Separate prices')
 assert.match(both,/price and delivery date for each piece/)
 assert.doesNotMatch(both,/Which stones|chain included/i)
 const cross=savedInquiry(['s7','r1'],'Get a Quote (2) Separate prices')
 assert.match(cross,/price and delivery date for each piece/)
 assert.match(cross,/Iced 360° Cross[^\n]*S925 silver[^\n]*White & rose two-tone[^\n]*stones[^\n]*chain/i)

 // Returning customers must be able to reconnect from the filtered stock feed.
 open('#home?availability=ready')
 assert.match(nodes.app.innerHTML,/data-act="instagram"[^]*?@custom365d/)
 press('instagram')
 assert(nodes.modal.open)
 const help=nodes.modal.innerHTML
 assert.match(help,/Our new Instagram[^]*?@365d4u/)
 assert.match(help,/href="https:\/\/www\.instagram\.com\/365d4u\/" target="_blank" rel="noopener noreferrer"/)
 assert.match(help,/igPast44[^]*?igAvatar[^]*?@custom365d[^]*?Previous account[^]*?DMs/)
 assert.doesNotMatch(help,/instagram\.com\/custom365d/)
 assert.match(q('igGreeting'),/@custom365d/)
 assert.doesNotMatch(q('igGreeting'),/@365d4u/)
 assert.equal(verify(help,device),q('igGreeting'))
}
console.log('V44: first-time quote help, compact gallery, three-channel picker, optional details, 13 stock combinations, saved quotes with individual prices and delivery dates, item isolation and @custom365d reconnect passed on iPhone and Android fixtures.')
