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
   const key='customContact41:'+p.id,contact=button(html,key),route=q('location.hash')
   assert.equal(text(contact),'Message Us')
   assert.equal(attr(contact,'aria-haspopup'),'dialog')
   assert.doesNotMatch(html,/href="(?:sms:|mailto:|https:\/\/wa\.me\/)/)
   tap(html,key)
   assert(nodes.modal.open)
   const picker=nodes.modal.innerHTML
   const bodies=['text','wa','email'].map(channel=>{
    const link=control(picker,'data-channel',channel),href=attr(link,'href')
    assert(text(link).includes({text:'Text Us',wa:'WhatsApp',email:'Email'}[channel]))
    const prefix={text:'sms:+12139299329'+(device==='iPhone'?'&':'?')+'body=',wa:'https://wa.me/16173097363?text=',email:'mailto:support@custom365d.com?subject='}[channel]
    assert.equal(attr(link,'target'),channel==='wa'?'_blank':'_top')
    assert(href.startsWith(prefix)&&!href.includes('#'),'Invalid recipient, delimiter or unescaped fragment')
    return decodeURIComponent(href.split(/(?:body|text)=/)[1]).replaceAll('\r','')
   })
   assert.equal(new Set(bodies).size,1)
   const body=bodies[0]
   close()
   assert.equal(q('location.hash'),route)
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
    assert(html.indexOf(contact)<html.indexOf(deposit))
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
  const ask=control(nodes.modal.innerHTML,'id','quoteContact41')
  assert.equal(attr(ask,'aria-haspopup'),'dialog')
  assert(attr(ask,'data-inquiry41').includes(p.name))
  assert.doesNotMatch(nodes.modal.innerHTML,/data-quick-channel=/)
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
 console.log(device+': '+links+' full-screen contact pickers, 32 title sheets, '+reviews+' deposit reviews, two inquiry-only items and unchanged shopping bag verified.')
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
function stock(id,metal,finish,intent,viaBuy=false){
 const {q,context,nodes,tap,close,expectCart}=session('#watch/'+id,'Android')
 // The test closes the first screen of the checkout, a single popstate step.
 context.history.go=offset=>{assert.equal(offset,-1);context.history.back()}
 const base=context.location.hash,p=q('item(page.id)'),multi=finish!==undefined
 const sku=multi?id+'-'+metal+'-'+finish:id
 const html=nodes.reel.innerHTML
 const price=q('skuFor('+JSON.stringify(sku)+').price')
 const message=button(html,'message34')
 assert.equal(text(message),'Message Us')
 assert.equal(attr(message,'aria-haspopup'),'dialog')
 assert.equal(attr(message,'aria-label'),'Message Us about '+p.name)
 assert.doesNotMatch(html,/data-sms36=|data-act="(?:add36|deposit36):|Add to Bag/)
 assert.equal(q('isInquiryOnly42(item(page.id))'),false)
 const buy=button(html,'buy36:'+id)
 assert.equal(text(buy),'Buy Now')
 assert(html.indexOf(message)<html.indexOf(buy),'Message Us must be on the left')
 const eta=button(html,'delivery:'+id)
 assert.equal(attr(eta,'aria-haspopup'),'dialog')
 assert(text(eta).includes(q('eta9(shippingRates8(skuFor(selectedKey6(page.id)).price)[0])')))
 tap(html,'delivery:'+id)
 assert(nodes.modal.open&&q('page.panel')==='delivery')
 assert(text(nodes.modal.innerHTML).includes(p.name))
 assert.match(text(nodes.modal.innerHTML),/Delivery & returns/i)
 close()
 assert.equal(context.location.hash,base)
 expectCart()
 assert(text(button(html,'variants:'+id)).includes(p.name))
 tap(html,'variants:'+id)
 assert(q("page.panel==='variants'"))
 const detail=nodes.modal.innerHTML
 for(const action of ['add36','buy36'])button(detail,action+':'+id)
 assert.match(detail,/Size &amp; shipping/)
 expectCart()
 const key=intent+':'+id
 if(intent==='buy36'||viaBuy){
  close()
  assert.equal(context.location.hash,base)
  tap(html,'buy36:'+id)
 }else tap(detail,key)
 if(multi){
  assert.equal(q('page.panel'),'variants')
  const options=nodes.modal.innerHTML
  button(options,'buy36:'+id)
  assert.match(text(button(options,'add36:'+id)),/Add to Bag/)
  tap(options,key)
  assert.equal(q('page.panel'),'variants','Incomplete SKU was accepted')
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
  const toBag=control(next,'data-ck8','quickBag')
  assert.equal(text(toBag),'Add to Bag')
  assert.equal(attr(toBag,'data-sku'),sku)
  assert(!next.includes('data-ck8="start"'))
  expectCart()
  close()
  assert.equal(context.location.hash,base+(id==='s8'&&finish===1?'?view=photo2':''),'Dismissing Buy Now should return to the piece')
  expectCart()
 }else{
  assert.equal(nodes.modal.dataset.ck8Page,'bag')
  assert.equal(context.history.state.ck9.express,undefined)
  assert(next.includes('data-ck8="start"'))
  const expected={...cart,[sku]:(cart[sku]||0)+1}
  expectCart(expected)
  close()
  assert.equal(context.location.hash,base+(id==='s8'&&finish===1?'?view=photo2':''),'Dismissing Add to Bag should return to the piece')
  expectCart(expected)
 }
}
function inquiryOnlyStock(){
 const {q,context,nodes,press,tap,close,expectCart}=session('#watch/r1','Android')
 const base=context.location.hash
 assert.equal(q('isInquiryOnly42(item(page.id))'),true)
 const noPurchase=html=>assert.doesNotMatch(html,/data-act="(?:add36|buy36|buyNow):|Add to Bag|Buy Now/i)
 const reel=nodes.reel.innerHTML
 noPurchase(reel)
 const actions=reel.slice(reel.indexOf('<div class="actions36">'))
 assert.equal(text(button(actions,'variants:r1')),'View options')
 assert(actions.indexOf(button(actions,'message34'))<actions.indexOf(button(actions,'variants:r1')))
 const heading=reel.match(/<h1>[^]*?<\/h1>/)[0]
 assert(text(button(heading,'variants:r1')).includes(q("item('r1').name")))
 tap(heading,'variants:r1')
 assert.equal(q('page.panel'),'variants')
 const options=nodes.modal.innerHTML
 noPurchase(options)
 assert.doesNotMatch(text(options),/Ready to ship/i)
 const ask=control(options,'id','verifyAsk42')
 assert.match(attr(ask,'data-inquiry41'),/Which stones[^]*chain[^]*#R1/)
 assert.equal(text(ask),'Message Us')
 nodes.verifyAsk42={dataset:{}}
 for(let m=0;m<2;m++)for(let f=0;f<4;f++){
  tap(options,'metal18:'+m)
  tap(options,'finish8:'+f)
  const key='r1-'+m+'-'+f
  assert.equal(q('selectedKey6(page.id)'),key)
  assert.equal(q('needsOptions18(page.id)'),false)
  assert(nodes.verifyAsk42.dataset.inquiry41.includes(q('selectedOption10(page.id)')))
  // A valid combination can supply the inquiry and price, never a checkout.
  for(const act of ['add36','buy36','buyNow'])press(act+':r1')
  q('addSku("'+key+'"),expressCheckout36("'+key+'"),true')
  assert.equal(q('page.panel'),'variants')
  assert(!context.history.state.ck9)
  expectCart()
 }
 close()
 assert.equal(context.location.hash,base)
 tap(reel,'message34')
 const msg=nodes.modal.innerHTML
 const body=decodeURIComponent(attr(control(msg,'data-channel','text'),'href').split('body=')[1])
 assert(body.includes(q('selectedOption10(page.id)'))&&body.includes('#R1'))
 assert.match(body,/Which stones[^]*chain/i)
 for(const channel of ['wa','email'])control(msg,'data-channel',channel)
 close()
 expectCart()
}
function checkStock(){
 let tested=0
 for(const intent of ['add36','buy36']){
  for(const id of ['h6','r9','s7']){stock(id,undefined,undefined,intent);tested++}
  for(let f=0;f<2;f++){stock('s8',0,f,intent);tested++}
 }
 assert.equal(tested,10)
 for(let f=0;f<2;f++)stock('s8',0,f,'add36',true)
 inquiryOnlyStock()
 console.log('V44: 5 purchasable SKUs × Buy Now and title-sheet Add to Bag, option-sheet Add to Bag, 8 inquiry-only combinations, delivery, bag persistence and return to viewer passed.')
}

checkCustom('iPhone',0)
checkCustom('Android',1)
scan()
progress()
checkStock()
