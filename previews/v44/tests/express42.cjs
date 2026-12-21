'use strict'
const assert=require('node:assert/strict')
const {boot}=require('./browser.cjs')
const {attr,button,control,text}=require('./session.cjs')
const bag='365d4u:preview-v44:bag'

function fixture(id,initial={}){
 let click
 const rates={},address={}
 const {query:q,nodes,context:c}=boot('#watch/'+id,({nodes:n,context})=>{
  const m=n.modal,listen=m.addEventListener
  context.localStorage.setItem(bag,JSON.stringify(initial))
  context.localStorage.setItem(bag+'-later',JSON.stringify({r9:1,'r1-0-1':1}))
  context.history.go=offset=>{assert.equal(offset,-1);context.history.back()}
  m.addEventListener=(type,fn)=>{if(type==='click')click=fn;else listen(type,fn)}
  m.dataset={}
  m.classList.contains=name=>m.className?.split(/\s+/).includes(name)
  m.querySelector=s=>s==='.ck8-choices'?rates:s==='.ck8-content'?{}:null
  n.sheetTitle.insertAdjacentHTML=()=>{}
  n['ck8-address']=address
  for(const k of ['ck9-zip','ck9-location','ck9-place','ck11-change','ck11-options','ck11-arrives','ck12-switch','ck8-costs','ck8-total','ck37-estimate','ck37-zip-note','ck43-extra'])n[k]={}
 })
 const m=nodes.modal
 const press=act=>q('action(...'+JSON.stringify(act)+'.split(":")),true')
 const tap=act=>press(attr(button(m.open?m.innerHTML:nodes.reel.innerHTML,act),'data-act'))
 const fire=(ck8,sku)=>click({target:{closest:s=>s==='[data-ck8]'?{dataset:{ck8,sku}}:null}})
 const checkout=key=>fire(key,attr(control(m.innerHTML,'data-ck8',key),'data-sku'))
 const choose=i=>rates.onchange({target:{value:String(i)}})
 const checkCart=expected=>{
  assert.deepEqual(q('cart'),expected)
  assert.deepEqual(JSON.parse(c.localStorage.getItem(bag)),expected)
 }
 return {q,c,nodes,m,address,press,tap,fire,checkout,choose,checkCart}
}

// The express line is immutable, even when the existing bag already holds
// that finish or the customer taps twice while switching to the bag.
for(const key of ['r9','h6','s7','s8-0-0','s8-0-1']){
 const [id,,finish]=key.split('-'),initial={'s8-0-1':2,h6:1}
 const {q,c,m,tap,press,checkout,fire,checkCart}=fixture(id,initial)
 tap('buy36:'+id)
 if(finish!==undefined){
  tap('add36:s8')
  assert.equal(q('page.panel'),'variants')
  checkCart(initial)
  tap('finish8:'+Number(!Number(finish)))
  tap('finish8:'+finish)
  tap('buy36:s8')
 }
 assert.equal(m.dataset.ck8Page,'address')
 assert(m.innerHTML.includes('src="'+q('esc(stockImg43(page.id,selectedKey6(page.id)))')+'"'),key+' express thumbnail')
 assert.equal(attr(control(m.innerHTML,'data-ck8','quickBag'),'data-sku'),key)
 fire('quickBag','r1-0-0')
 checkCart(initial)
 checkout('quickBag')
 fire('quickBag',key)
 const combined={...initial,[key]:(initial[key]||0)+1}
 checkCart(combined)
 assert.equal(m.dataset.ck8Page,'bag')
 assert.equal(c.history.state.ck9.express,undefined)
 assert.equal(c.history.state.ck9.base,1)
 assert(text(m.innerHTML).includes(q('skuFor('+JSON.stringify(key)+').option')))
 press('close');m.finishClose32()
 assert.equal(c.location.hash,'#watch/'+id+(finish==='1'?'?view=photo2':''))
 assert(!m.open)
 checkCart(combined)
}

// Both finishes in one bag must keep their own images through edit and review.
{
 const {q,m,c,nodes,fire,checkout,address}=fixture('s8',{'s8-0-1':1,'s8-0-0':1})
 const [white,gold]=q('[esc(A["s8-photo2"]),esc(A.s8)]')
 assert(white&&gold&&white!==gold,'Two distinct S8 photos expected')
 const check=()=>{
  const images=[...m.innerHTML.matchAll(/<img src="([^"]+)" data-fallback="s8"/g)]
  assert(images.length===2&&images[0][1]===white&&images[1][1]===gold,'S8 thumbnail order')
 }
 q('bag(),true')
 check()
 for(const k of ['ck8-current','ck8-merge','ck8-updated'])nodes[k]={}
 const form=nodes['ck8-options']={elements:{finish:{value:'1'}}}
 fire('edit','s8-0-1')
 assert(nodes['ck8-current'].innerHTML.includes(white))
 form.elements.finish.value='0'
 form.onchange()
 assert(nodes['ck8-current'].innerHTML.includes(gold))
 c.history.back()
 check()
 checkout('start')
 address.elements=[{name:'zip',value:'94105'},{name:'email',value:'buyer@example.com'}]
 address.onsubmit({preventDefault(){}})
 check()
 checkout('complete')
 check()
}

{
 const {tap,q,m,c,checkCart}=fixture('s8')
 tap('buy36:s8')
 assert.equal(text(button(m.innerHTML,'add36:s8')),'Add to Bag')
 tap('finish8:1')
 tap('add36:s8')
 checkCart({'s8-0-1':1})
 assert.equal(m.dataset.ck8Page,'bag')
 c.history.back()
 assert.equal(q('selectedKey6(page.id)'),'s8-0-1')
 assert.equal(c.location.hash,'#watch/s8?view=photo2')
}

{
 const {q,press,checkCart}=fixture('r1',{'r1-0-0':1,s7:2})
 assert.deepEqual(q('cart'),{s7:2})
 assert.deepEqual(q('laterRows9()'),[{key:'r9',n:1}])
 assert.equal(q('expressBagLink42(item("r1"))'),'')
 for(let metal=0;metal<2;metal++)for(let finish=0;finish<4;finish++){
  q('picked6.r1=['+metal+','+finish+']')
  assert.equal(q('expressCheckout36(selectedKey6("r1"))'),false)
  q('addSku(selectedKey6("r1")),true')
  press('add36:r1')
  press('buy36:r1')
 }
 q('saveCart8(),true')
 checkCart({s7:2})
}

{
 const {q,c,nodes,m,address,tap,choose,checkout,checkCart}=fixture('s7',{r9:1})
 tap('buy36:s7')
 const html=m.innerHTML
 assert(html.indexOf('ck9-quotes')<html.indexOf('id="ck8-address"'))
 for(const i of [0,1]){
  const rate=q('shippingRates8(399)['+i+']')
  for(const field of [rate.name,'$'+rate.fee,q('eta9(shippingRates8(399)['+i+'])')])assert(html.includes(field))
 }
 assert.match(text(html),/\$455\.92 USD/)
 assert.match(html,/class="faster43 smallDelta43">Faster<i id="ck43-extra"> · \+\$3</)
 const zip={name:'zip',value:'94105',setCustomValidity(){}}
 address.oninput({target:zip})
 choose(1)
 assert.equal(nodes['ck43-extra'].hidden,true)
 assert.match(text(nodes['ck37-estimate'].innerHTML),/\$28 shipping · \$31\.92 tax.*\$458\.92 USD/)
 assert.match(nodes['ck37-zip-note'].textContent,/94105.*\$458\.92/)
 address.elements=[zip,{name:'email',value:'buyer@example.com'}]
 address.onsubmit({preventDefault(){}})
 assert.equal(m.dataset.ck8Page,'review')
 assert.match(m.innerHTML,/value="1" checked/)
 assert.match(m.innerHTML,/id="ck43-extra" hidden/)
 assert.match(text(m.innerHTML),/\$458\.92 USD/)
 choose(0)
 assert.equal(nodes['ck43-extra'].hidden,false)
 assert.match(text(nodes['ck8-total'].innerHTML),/\$455\.92/)
 assert.doesNotMatch(JSON.stringify(c.history.state),/94105|buyer@example/)
 checkout('complete')
 assert.equal(m.dataset.ck8Page,'done')
 checkCart({r9:1})
}

{
 const {m,c,address,tap,choose,checkout,checkCart}=fixture('h6')
 tap('buy36:h6')
 choose(1)
 address.oninput({target:{name:'zip',value:'94105',setCustomValidity(){}}})
 checkout('quickBag')
 assert.match(text(m.innerHTML),/Sample shipping · DHL \$60\.00/)
 assert.doesNotMatch(m.innerHTML,/id="ck43-merged"/)
 checkout('start')
 assert.match(m.innerHTML,/name="zip"[^>]+value="94105"/)
 assert.doesNotMatch(c.localStorage.getItem(bag)+JSON.stringify(c.history.state),/94105/)
 c.history.back()
 assert.equal(m.dataset.ck8Page,'bag')
 checkCart({h6:1})
}

// The badge compares actual dates and fees, including the exact $300 boundary.
for(const [id,price,delta] of [['r9',299,25],['s7',399,3]]){
 const {q,m,tap}=fixture(id)
 tap('delivery:'+id)
 const html=m.innerHTML
 assert.equal(html.includes('faster43 smallDelta43'),delta===3)
 assert.equal((html.match(/id="ck43-extra"/g)||[]).length,1)
 assert(text(html).includes('Faster · +$'+delta))
 assert.doesNotMatch(text(html),/\bjust\b/i)
 for(const i of [0,1]){
  const rate='shippingRates8('+price+')['+i+']'
  assert(html.includes(q('eta9('+rate+')')))
  assert(html.includes('$'+q(rate+'.fee')))
 }
 assert.equal(q('fasterDelta43(shippingRates8(300))'),25)
 assert.equal(q('fasterDelta43([{fee:30,days:[6,8]},{fee:34,days:[2,5]}])'),4)
 for(const fast of [{fee:33,days:[2,9]},{fee:33,days:[6,8]},{fee:30,days:[2,4]}]){
  assert.equal(q('fasterBadge43([{fee:30,days:[6,8]},'+JSON.stringify(fast)+'])'),'')
 }
}
{
 // A previous delivery and ZIP should win over the separate Buy Now form.
 const {q,m,nodes,tap,press,choose,address,checkout,checkCart}=fixture('s7',{h6:1})
 q('bag(),true')
 choose(1)
 nodes['ck9-zip'].value='10001'
 nodes['ck9-zip'].oninput()
 press('close');m.finishClose32()
 tap('buy36:s7')
 address.oninput({target:{name:'zip',value:'94105',setCustomValidity(){}}})
 checkout('quickBag')
 const note=m.innerHTML.match(/<div id="ck43-merged"[^]*?<\/div>/)[0]
 assert.match(text(note),/Your bag uses DHL · \$28.*10001.*Review your address/)
 assert(note.includes(q('eta9(shippingRates8(689)[1])')))
 assert.doesNotMatch(m.innerHTML,/94105/)
 assert.match(m.innerHTML,/id="ck43-extra" hidden/)
 assert.match(text(m.innerHTML),/Sample shipping · DHL \$28\.00/)
 checkCart({h6:1,s7:1})
 let removed=false
 nodes['ck43-merged']={remove(){removed=true}}
 choose(0)
 assert(removed)
 assert.equal(nodes['ck43-extra'].hidden,false)
 assert.equal(nodes['ck12-switch'].textContent,'Faster with DHL · +$3')
 assert(nodes['ck11-arrives'].textContent.includes(q('eta9(shippingRates8(689)[0])')))
 assert.match(text(nodes['ck8-total'].innerHTML),/\$769\.12/)
 choose(1)
 assert.equal(nodes['ck43-extra'].hidden,true)
 assert.match(text(nodes['ck8-total'].innerHTML),/\$772\.12/)
}
{
 const {q,m,tap,choose,checkout}=fixture('s7',{h6:1})
 tap('buy36:s7')
 choose(1)
 checkout('quickBag')
 const note=m.innerHTML.match(/<div id="ck43-merged"[^]*?<\/div>/)[0]
 assert.match(text(note),/Your bag uses FedEx · \$25/)
 assert(note.includes(q('eta9(shippingRates8(689)[0])')))
 assert.doesNotMatch(text(note),/Review your address/)
}
console.log('V44: five orderable SKUs, variant and express Add to Bag, inquiry guards, conditional speed and fee differences, review, merged delivery and Back passed.')
