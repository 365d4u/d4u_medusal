'use strict'
const assert = require('node:assert/strict')
const {session, attr, control, button, text, cart} = require('./session.cjs')

function checkCustom(device,index){
 const {q,nodes,open,tap,close,expectCart}=session('#watch/h22',device)
 const pieces=q("products.filter(p=>p.kind==='custom')")
 assert.equal(pieces.length,32)
 const totals={0:0,50:0,100:0}
 let links=0,reviews=0
 for(const p of pieces){
  const amount=[50,100].includes(p.dep)?p.dep:0
  totals[amount]++
  const root='#watch/'+p.id,view=p.id==='h22'?'video':''
  const link=tier=>{
   const params=new URLSearchParams()
   if(tier)params.set('tier',tier)
   if(view)params.set('view',view)
   return root+(params.toString()?'?'+params:'')
  }
  function pair(tier){
   const html=nodes.reel.innerHTML
   const sms=control(html,'data-sms36',p.id)
   assert.match(sms,/^<a\b/)
   assert.equal(attr(sms,'target'),'_top')
   assert.equal(text(sms),'Message Us')
   assert(!attr(sms,'data-act'),'Direct SMS must not be intercepted')
   const href=attr(sms,'href')
   const prefix='sms:+12139299329'+(device==='iPhone'?'&':'?')+'body='
   assert(href.startsWith(prefix)&&!href.includes('#'),'Invalid recipient, delimiter or unescaped fragment')
   const body=decodeURIComponent(href.slice(prefix.length))
   assert(body.includes(p.name))
   assert.deepEqual(body.match(/#[A-Z0-9]+/g),['#'+p.id.toUpperCase()])
   assert.doesNotMatch(body,/\$|https?:\/\/|undefined|localhost|192\.168\.|@custom365d|blob:|data:image/)
   if(tier)assert(body.includes(tier.metal+' + moissanite'))
   else assert.doesNotMatch(body,/925 Silver|Brass \+/)
   if(view)assert.match(body,/video/i)
   links++
   assert.doesNotMatch(html,/data-act="(?:add36|buy36|simulate19):/)
   assert.doesNotMatch(text(html),/Get a Quote|Free quote by text|Applied to total/)
   if(amount){
    const deposit=button(html,'deposit36:'+p.id)
    assert.equal(text(deposit),'$'+amount+' Deposit')
    assert(html.indexOf(sms)<html.indexOf(deposit))
   }else assert.doesNotMatch(html,/data-act="deposit36:|\$\d+ Deposit/)
   return html
  }
  function review(tier){
   const markup=nodes.modal.innerHTML
   assert(nodes.modal.open&&q('page.panel')==='deposit')
   assert.equal(nodes.depositBtn20.dataset.act,'simulate19:'+p.id)
   assert(!nodes.startDeposit19.hidden)
   assert.match(markup,/id="amounts39"/)
   assert.match(markup,new RegExp('data-act="change39:'+p.id+'"'))
   assert.match(text(markup),/est(?:imated|\.)? balance/i)
   assert(text(markup).includes(tier.metal))
   assert(text(markup).includes('$'+tier.price))
   assert(text(markup).includes('$'+(tier.price-amount)))
   assert(text(button(markup,'simulate19:'+p.id)).includes('$'+amount))
   assert.equal(q('depositRecord20(item(page.id))'),null)
   expectCart()
   reviews++
  }
  open(link())
  const html=pair()
  assert(text(button(html,'message:'+p.id)).includes(p.name))
  tap(html,'message:'+p.id)
  assert.equal(q('page.panel'),'message')
  assert.match(nodes.modal.innerHTML,/data-quick-channel="text"/)
  assert.match(nodes.modal.innerHTML,/data-quick-channel="wa"/)
  assert.match(nodes.modal.innerHTML,/data-quick-channel="email"/)
  close()
  if(amount){
   tap(html,'deposit36:'+p.id)
   assert.equal(q('page.panel'),'deposit')
   assert.equal(q('location.hash'),root+'/deposit'+(view?'?view='+view:''))
   const choose=nodes.modal.innerHTML
   assert(nodes.startDeposit19.hidden)
   assert.doesNotMatch(choose,/data-act="simulate19:/)
   assert.match(text(choose),/Choose your metal/i)
   for(const i of [0,1]){
    const pick=button(choose,'tier13:'+i)
    assert(text(pick).includes(p.tiers[i].metal)&&text(pick).includes('$'+p.tiers[i].price))
    assert.doesNotMatch(text(pick),/deposit|balance/i)
    assert.equal(attr(pick,'aria-pressed'),'false')
   }
   tap(choose,'tier13:'+index)
   assert.equal(q('chosenTier13(item(page.id)).metal'),p.tiers[index].metal)
   // The string-only harness cannot dispatch DOM events. Materialize the current
   // sheet for the resulting deep link. check-deposit24 also checks live changes.
   q("displayPanel('deposit'),true")
   review(p.tiers[index])
   close()
  }
  for(const [i,name] of ['brass','silver'].entries()){
   open(link(name))
   const full=pair(p.tiers[i])
   if(amount){
    tap(full,'deposit36:'+p.id)
    review(p.tiers[i])
    close()
   }
  }
  expectCart()
 }
 assert.deepEqual(totals,{0:2,50:9,100:21})
 assert.equal(links,96)
 assert.equal(reviews,90)
 console.log(device+': '+links+' full-screen SMS links, 32 title sheets, '+reviews+' deposit reviews, two inquiry-only items and unchanged shopping bag verified.')
}
function scan(){
 // Simulate a fresh browser following the public QR with no selected tier.
 const url='#watch/h22/deposit?view=video'
 const {q,nodes,tap,press,close,expectCart}=session(url,'iPhone')
 assert.equal(q('location.hash'),url)
 assert.equal(q('currentKey21()'),'video')
 assert(nodes.startDeposit19.hidden)
 assert.match(text(nodes.modal.innerHTML),/Choose your metal/i)
 assert.doesNotMatch(nodes.modal.innerHTML,/data-act="simulate19:/)
 press('tier13:3')
 assert.equal(q('location.hash'),url)
 assert.equal(q('chosenTier13(item(page.id))'),null)
 tap(nodes.modal.innerHTML,'tier13:1')
 assert.equal(q('location.hash'),'#watch/h22/deposit?tier=silver&view=video')
 q("displayPanel('deposit'),true")
 assert.match(text(nodes.modal.innerHTML),/est(?:imated|\.)? balance/i)
 assert(!nodes.startDeposit19.hidden)
 assert.equal(text(button(nodes.modal.innerHTML,'change39:h22')),'Change')
 assert(text(button(nodes.modal.innerHTML,'simulate19:h22')).includes('$100'))
 assert.equal(q('depositRecord20(item(page.id))'),null)
 close()
 assert.equal(q('location.hash'),'#watch/h22?tier=silver&view=video')
 expectCart()
 console.log('Direct unselected deposit link: retained video, rejected invalid metal, chose silver, reviewed deposit and returned to the original video.')
}
function progress(){
 for(const id of ['h22','h14']){
  const suffix='view=video&channel=styles&filter=custom'
  const {q,nodes,tap,close,expectCart}=session('#watch/'+id+'?'+suffix,'iPhone')
  tap(nodes.reel.innerHTML,'deposit36:'+id)
  tap(nodes.modal.innerHTML,'tier13:0')
  q("displayPanel('deposit'),true")
  assert.equal(q('location.hash'),'#watch/'+id+'/deposit?tier=brass&'+suffix)
  tap(nodes.modal.innerHTML,'simulate19:'+id)
  const record=q('depositRecord20(item(page.id))')
  assert(record.ref.startsWith('DEMO-'))
  close()
  assert.equal(q('location.hash'),'#watch/'+id+'?tier=brass&'+suffix)
  const updated=q('floatingSummary(item(page.id))')
  assert.equal(text(button(updated,'deposit36:'+id)),'View progress')
  tap(updated,'deposit36:'+id)
  assert.doesNotMatch(nodes.modal.innerHTML,/data-act="simulate19:/)
  assert.deepEqual(q('depositRecord20(item(page.id))'),record)
  close()
  expectCart()
 }
 console.log('Both simulated deposit amounts restore progress instead of offering a second deposit. Video, channel and filter preserved.')
}
function stock(id,metal,finish,intent){
 const {q,context,nodes,tap,close,expectCart}=session('#watch/'+id,'Android')
 // The test closes the first screen of the checkout, a single popstate step.
 context.history.go=offset=>{assert.equal(offset,-1);context.history.back()}
 const base=context.location.hash,p=q('item(page.id)'),multi=finish!==undefined
 const sku=multi?id+'-'+metal+'-'+finish:id
 const html=nodes.reel.innerHTML
 const price=q('skuFor('+JSON.stringify(sku)+').price')
 assert.equal(text(button(html,'add36:'+id)),'Add to Bag')
 assert.equal(text(button(html,'buy36:'+id)),'Buy Now')
 assert(html.indexOf('data-act="add36:')<html.indexOf('data-act="buy36:'))
 assert.doesNotMatch(html,/data-sms36=|data-act="deposit36:/)
 assert(text(button(html,'variants:'+id)).includes(p.name))
 tap(html,'variants:'+id)
 assert(q("page.panel==='variants'"))
 const detail=nodes.modal.innerHTML
 for(const action of ['add36','buy36'])button(detail,action+':'+id)
 assert.match(detail,/Size &amp; shipping/)
 expectCart()
 close()
 assert.equal(context.location.hash,base)
 const key=intent+':'+id
 tap(html,key)
 if(multi){
  assert.equal(q('page.panel'),'variants')
  const options=nodes.modal.innerHTML
  assert(!options.includes('data-act="'+(intent==='buy36'?'add36':'buy36')+':'))
  tap(options,key)
  assert.equal(q('page.panel'),'variants','Incomplete SKU was accepted')
  if(id==='r1'){
   tap(options,'metal18:'+metal)
   tap(options,key)
   assert.equal(q('page.panel'),'variants','Must select a finish as well as metal')
  }
  expectCart()
  tap(options,'finish8:'+finish)
  assert.equal(q('selectedKey6(page.id)'),sku)
  assert.equal(q('needsOptions18(page.id)'),false)
  tap(options,key)
 }
 assert(nodes.modal.open)
 const next=nodes.modal.innerHTML
 if(intent==='buy36'){
  assert.equal(nodes.modal.dataset.ck8Page,'address')
  assert.equal(context.history.state.ck9.express,sku)
  assert(next.includes('id="ck8-address"')&&next.includes('1 piece'))
  assert(next.includes(p.name)&&next.includes('$'+price))
  assert(!next.includes('data-ck8="start"'))
  expectCart()
  close()
  assert.equal(context.location.hash,base,'Dismissing Buy Now should return to the piece')
  expectCart()
 }else{
  assert.equal(nodes.modal.dataset.ck8Page,'bag')
  assert.equal(context.history.state.ck9.express,undefined)
  assert(next.includes('data-ck8="start"'))
  const expected={...cart,[sku]:(cart[sku]||0)+1}
  expectCart(expected)
  close()
  assert.equal(context.location.hash,base,'Dismissing Add to Bag should return to the piece')
  expectCart(expected)
 }
}
function checkStock(){
 let tested=0
 for(const intent of ['add36','buy36']){
  for(const id of ['h6','r9','s7']){stock(id,undefined,undefined,intent);tested++}
  for(const [id,metals,finishes] of [['s8',1,2],['r1',2,4]]){
   for(let m=0;m<metals;m++)for(let f=0;f<finishes;f++){stock(id,m,f,intent);tested++}
  }
 }
 assert.equal(tested,26)
 console.log('V40: all 13 SKUs × Add to Bag and Buy Now, stock title sheets, option guards, pre-existing bag, Buy later and return to viewer passed.')
}

checkCustom('iPhone',0)
checkCustom('Android',1)
scan()
progress()
checkStock()
