'use strict'
const assert = require('node:assert/strict')
const {boot} = require('./browser.cjs')
const {attr,text} = require('./session.cjs')

const data={change:'K & J <preview> 20″',budget:'$500–$999',due:'2099-07-08'}
const encodedIdea='K &amp; J &lt;preview&gt; 20″'
const recordPrefix='365d4u:preview-v44:quotes:deposit:'
// In many designs the brass *price* equals the silver *balance*. Comparing
// all the numbers in the payment block avoids passing on the wrong amount.
const money=html=>[...text(html).matchAll(/\$([\d,]+)/g)].map(m=>Number(m[1].replaceAll(',','')))
function checkAmounts(ctx,p,i){
 const block=ctx.nodes.amounts39
 const tier=p.tiers[i]
 assert(!block.hidden,p.id+' expected a visible payment breakdown')
 assert(!ctx.nodes.startDeposit19.hidden,p.id+' must allow review when a metal is selected')
 assert(block.innerHTML.includes('data-act="change39:'+p.id+'"'))
 const copy=text(block.innerHTML)
 assert.match(copy,/est(?:imated|\.)? total/i)
 assert.match(copy,/deposit today/i)
 assert.match(copy,/est(?:imated|\.)? balance/i)
 assert.deepEqual(money(block.innerHTML),[tier.price,p.dep,tier.price-p.dep],p.id+' '+tier.metal+' breakdown')
}
function createSession(){
 const records=new Map()
 return {records,getItem:key=>records.get(key)||null,setItem:(key,v)=>records.set(key,v),removeItem:key=>records.delete(key)}
}
function fixture(device,storage=createSession()){
 const refs=new Map()
 let markup=''
 const {query:q,nodes}=boot('#watch/h22',({nodes:n,context:c})=>{
  c.sessionStorage=storage
  // In-place contact replaces the current page of the same mounted sheet.
  n.modal.setAttribute=(k,v)=>{n.modal[k]=v}
  n.modal.appendChild=page=>{n.modal.contact=page}
  c.document.createElement=name=>{
   assert.equal(name,'section')
   return {querySelector:()=>({focus(){}}),remove(){delete n.modal.contact}}
  }
  Object.assign(c.navigator,{userAgent:device,platform:device==='iPhone'?'iPhone':'Linux',maxTouchPoints:5})
  const m=n.modal
  m.dataset={}
  m.classList.contains=name=>m.className?.split(/\s+/).includes(name)
  n.sheetTitle.insertAdjacentHTML=()=>{}
  n.include38={}
  n.amounts39={innerHTML:''}
  n.startDeposit19={}
  n.estimate38={}
  n.quickPrompt9={}
  n.depositBtn20={dataset:{},focus(){}}
  n.unified38={dataset:{},querySelector:()=>null,focus(){}}
  n.terms38={}
  c.Event=Event
  const cards=[0,1].map(()=>({setAttribute(k,v){this[k]=v},focus(){this.focused=true}}))
  n.quoteChoices16={id:'quoteChoices16',querySelectorAll:()=>cards,querySelector:()=>cards[0],dispatchEvent(){this.onchange()}}
  c.document.querySelectorAll=selector=>selector.startsWith('[data-compare13=')&&markup.includes(selector.slice(1,-1))?[n.quoteChoices16]:[]
  n.sendNote38={}
  // Replace the mock nodes with each panel. Restoring a gallery must not
  // appear to work just because the old focus or scroll position survived.
  Object.defineProperty(m,'innerHTML',{set:value=>{
   markup=value
   refs.clear()
   n.amounts39.innerHTML=''
   n.amounts39.hidden=false
   n.startDeposit19.hidden=false
   n.unified38.dataset={}
   n.depositBtn20.dataset={}
  },get:()=>markup})
  m.querySelector=selector=>{
   if(!['.d20Review','.d20Policy','.d20Gallery','#after39','[data-back20]'].includes(selector)&&!selector.startsWith('[data-case20='))return null
   if(!refs.has(selector))refs.set(selector,{
    addEventListener(type,fn){this[type]=fn},querySelector:m.querySelector,scrollTop:0,focus(){this.focused=true}
   })
   return refs.get(selector)
  }
 })
 const run=expr=>q(expr+',location.hash')
 const press=act=>run('action(...'+JSON.stringify(act)+'.split(":"))')
 const open=(id,tier)=>{
  const route='#watch/'+id+'/deposit'+(tier?'?tier='+tier:'')
  return run('go('+JSON.stringify(route)+',true)')
 }
 const draft=change=>run('storeOptions9(page.id,'+JSON.stringify({...data,change})+')')
 const record=()=>q('depositRecord20(item(page.id))')
 return {q,nodes,run,press,open,draft,record,node:nodes.modal.querySelector,get html(){return markup}}
}
function contactBodies(ctx,p,device){
 const source=ctx.html,route=ctx.q('location.hash')
 assert.doesNotMatch(source,/href="(?:sms:|mailto:|https:\/\/wa\.me\/)/)
 const triggers=source.match(/<button\b[^>]*data-inquiry41="[^"]*"[^>]*>/g)
 assert.equal(triggers?.length,1)
 const trigger=triggers[0]
 assert.equal(attr(trigger,'aria-haspopup'),'dialog')
 const read=key=>attr(trigger,key).replaceAll('&quot;','"').replaceAll('&lt;','<').replaceAll('&gt;','>')
 const dataset={inquiry41:read('data-inquiry41'),subject41:read('data-subject41')}
 const html=ctx.q(`contactClick41({preventDefault(){},target:{closest:selector=>selector==='[data-inquiry41]'?{dataset:${JSON.stringify(dataset)}}:null}}),contactPage42.page.innerHTML`)
 assert(ctx.nodes.modal.classList.contains('inPlace42'))
 assert.match(html,/Back to previous panel/)
 assert.equal(ctx.nodes.modal.contact.innerHTML,html)
 ctx.run('closeContact41()')
 assert(!ctx.nodes.modal.contact)
 assert(!ctx.nodes.modal.classList.contains('inPlace42'))
 assert(ctx.nodes.modal.open&&ctx.html===source)
 assert.equal(ctx.q('location.hash'),route)
 const links=Array.from(html.matchAll(/href="((?:sms:|mailto:|https:\/\/wa.me\/)[^"]+)"/g),m=>decodeURIComponent(m[1].replaceAll('&amp;','&')).replaceAll('\r',''))
 assert.equal(links.length,3)
 assert(links[0].startsWith('sms:+12139299329'+(device==='iPhone'?'&':'?')+'body='))
 assert(links[1].startsWith('https://wa.me/16173097363?text='))
 assert(links[2].startsWith('mailto:support@custom365d.com?subject='))
 const bodies=links.map(link=>{
  const body=link.split(/(?:body|text)=/)[1]
  assert(body?.includes(p.name))
  assert.deepEqual(body.match(/#[A-Z][A-Z0-9]*/g),['#'+p.id.toUpperCase()])
  assert.doesNotMatch(body,/https?:\/\/|testmedusa\.|img\.3654u|192\.168\.|localhost|blob:|data:image|undefined|\[object Object\]/i)
  return body
 })
 assert.equal(new Set(bodies).size,1,'Keep the same design and reference across all three channels')
 assert.equal(bodies[0],dataset.inquiry41)
 return bodies[0]
}
function review(ctx,p,selected,device,edited=false,shared=false){
 const html=ctx.html
 assert(ctx.nodes.modal.open&&ctx.nodes.modal.classList.contains('panel-custom38'))
 assert.equal(ctx.q('page.panel'),'deposit')
 const copy=text(html)
 assert(copy.includes(p.name)&&copy.includes(p.basis),p.id+' needs the product and its dimensions')
 assert.match(copy,/Message Us/)
 assert.match(copy,/deposit/i)
 assert.match(copy,/full refund/i)
 assert.match(copy,/confirm.*design.*price/i)
 assert.match(html,/https:\/\/testmedusa\.365d4u\.com\/refund_returns#cancellations/)
 assert(copy.includes('$'+p.dep+' deposit goes toward your total'))
 assert(html.includes('data-mode="deposit"'))
 assert(html.includes('id="terms38">'))
 assert.doesNotMatch(html,/<form\b|<preview>|data-act="buyNow:|data-act="depositMetal36:/)
 assert.equal((html.match(/id="idea10"/g)||[]).length,1,'One optional editor')
 assert.equal((html.match(/id="quoteChoices16"/g)||[]).length,1,'One material selector')
 assert.equal((html.match(/id="amounts39"/g)||[]).length,1,'One payment breakdown')
 const rows=[...html.matchAll(/<button\b[^>]*data-act="tier13:(\d)"[^>]*>[^]*?<\/button>/g)]
 assert.equal(rows.length,2)
 for(const [i,[tag,id]] of rows.entries()){
  const t=p.tiers[i]
  assert.equal(id,String(i))
  assert.equal(tag.includes('aria-pressed="true"'),selected===i)
  const label=text(tag)
  assert(label.includes(t.metal))
  assert.deepEqual(money(tag),[t.price],p.id+' show just the price in the metal tile')
  assert.doesNotMatch(label,/balance|deposit/i)
 }
 const prompt=contactBodies(ctx,p,device)
 assert.equal(ctx.record(),null)
 if(selected==null){
  assert(!html.includes('data-act="simulate19:'))
  assert(ctx.nodes.startDeposit19.hidden)
  assert.doesNotMatch(prompt,/925 Silver|Brass \+/)
  assert.match(copy,/Choose your metal/i)
  assert.deepEqual(money(ctx.nodes.amounts39.innerHTML),[])
 }else{
  checkAmounts(ctx,p,selected)
  assert.equal(ctx.nodes.amounts39.innerHTML.includes('original design'),edited,'A changed design needs an original-design estimate notice')
  assert(prompt.includes(p.tiers[selected].metal))
  assert.equal((html.match(/data-act="simulate19:/g)||[]).length,1)
  assert(html.includes('data-act="simulate19:'+p.id+'"'))
  assert(copy.includes('Simulate $'+p.dep))
  assert.match(copy,/No charge/i)
 }
 assert.equal(ctx.nodes.estimate38.textContent,edited?'Demo · Final price may vary':'Demo estimates')
 assert.equal(ctx.nodes.sendNote38.hidden,!edited)
 if(edited){
  assert.equal(ctx.nodes.include38.checked,shared)
  if(shared)assert(prompt.includes(data.change)&&prompt.includes('Jul 8, 2099')&&prompt.includes(data.budget))
  else assert(!prompt.includes(data.change)&&!prompt.includes('Jul 8, 2099')&&!prompt.includes(data.budget))
  for(const s of [encodedIdea,data.budget,'Jul 8, 2099'])assert(html.includes(s),p.id+' missing '+s)
  assert.doesNotMatch(ctx.q('location.hash'),/preview|2099|budget|share39|include38/)
 }
}
// Use the same controls in place. Folding the terms can't change the chosen
// design, include the customer's draft or re-open the sheet from scratch.
function inline(ctx,p){
 const {nodes,press}=ctx
 const panel=ctx.node('.d20Review')
 const payment=nodes.depositBtn20
 assert.equal(nodes.unified38.dataset.mode,'deposit')
 assert.notEqual(payment.dataset.act,'simulate19:'+p.id)
 press('simulate19:'+p.id)
 assert.equal(ctx.record(),null)
 for(const [i,t] of p.tiers.entries()){
  if(i){
   press('change39:'+p.id)
   assert.equal(ctx.node('.d20Review'),panel)
   assert.equal(nodes.unified38.dataset.picking,'1')
   assert(nodes.startDeposit19.hidden)
   assert.deepEqual(money(nodes.amounts39.innerHTML),[])
   assert.notEqual(payment.dataset.act,'simulate19:'+p.id)
   press('simulate19:'+p.id)
   assert.equal(ctx.record(),null)
   // Choosing the same metal should leave selection mode and restore
   // confirmation. Invalid choices must keep the payment control hidden.
   press('tier13:99')
   assert.equal(nodes.unified38.dataset.picking,'1')
   assert(nodes.startDeposit19.hidden)
   press('tier13:0')
   assert.equal(nodes.unified38.dataset.picking,'0')
   checkAmounts(ctx,p,0)
   press('change39:'+p.id)
  }
  press('tier13:'+i)
  assert.equal(nodes.unified38.dataset.picking,'0')
  checkAmounts(ctx,p,i)
  const selected=nodes.quoteChoices16.querySelectorAll('.tier13').map(b=>b['aria-pressed'])
  assert.deepEqual(selected,i?['false','true']:['true','false'])
  assert.equal(payment.dataset.act,'simulate19:'+p.id)
  assert(text(payment.innerHTML).includes('Simulate $'+p.dep))
  assert(nodes.quickPrompt9.textContent.includes(t.metal))
  assert(!nodes.quickPrompt9.textContent.includes(data.change))
  press('fold38:'+p.id)
  assert.equal(nodes.terms38.hidden,true)
  assert.equal(nodes.unified38.dataset.mode,'quote')
  assert(!nodes.startDeposit19.hidden)
  assert.equal(payment.dataset.act,'deposit:'+p.id)
  assert.equal(ctx.q('page.panel'),'message')
  press('simulate19:'+p.id)
  assert.equal(ctx.record(),null)
  press(payment.dataset.act)
  assert.equal(nodes.terms38.hidden,false)
  assert.equal(ctx.q('page.panel'),'deposit')
  assert.equal(nodes.unified38.dataset.mode,'deposit')
  assert.equal(ctx.node('.d20Review'),panel)
  assert.equal(ctx.q('chosenTier13(item(page.id)).metal'),t.metal)
  checkAmounts(ctx,p,i)
 }
 press('clearTier20:'+p.id)
 assert.notEqual(payment.dataset.act,'simulate19:'+p.id)
 assert.equal(ctx.q('chosenTier13(item(page.id))'),null)
 assert(nodes.startDeposit19.hidden)
 assert.deepEqual(money(nodes.amounts39.innerHTML),[])
}
function examples(ctx,p,i,device){
 const photos=Array.from(ctx.html.matchAll(/data-case20="(CD\w+)"/g),m=>m[1])
 assert.equal(new Set(photos).size,p.cat==='Bracelets'?1:2)
 for(const id of photos){
  const o=ctx.q('clientOrders.find(o=>o.id==='+JSON.stringify(id)+')')
  const img=ctx.q('A['+JSON.stringify(id)+']')
  assert(o&&ctx.html.includes(img))
  const share=i===1
  ctx.nodes.include38.checked=share
  ctx.nodes.include38.onchange()
  assert.equal(ctx.nodes.quickPrompt9.textContent.includes(data.change),share)
  ctx.node('.d20Review').scrollTop=31
  ctx.node('.d20Policy').open=true
  ctx.node('#after39').open=true
  ctx.node('.d20Gallery').click({target:{closest:()=>({dataset:{case20:id}})}})
  assert.match(ctx.html,/Completed order/)
  assert(ctx.html.includes(o.url)&&ctx.html.includes(img))
  ctx.press('simulate19:'+p.id)
  assert.equal(ctx.record(),null,'A gallery is never a payment confirmation')
  ctx.node('[data-back20]').onclick()
  assert(ctx.html.includes('class="d20Policy" open'))
  assert(ctx.html.includes('id="after39" open'))
  assert.equal(ctx.node('.d20Review').scrollTop,31)
  assert(ctx.node('[data-case20="'+id+'"]').focused)
  review(ctx,p,i,device,true,share)
 }
 return photos.length
}
function done(ctx,p,t,device){
 const r=ctx.record()
 assert(r&&r.metal===t.metal&&r.amount===p.dep&&r.price===t.price)
 for(const [key,value] of Object.entries(data))assert.equal(r[key],value)
 assert.match(r.ref,/^DEMO-[A-Z0-9]{7,16}$/)
 const html=ctx.html
 assert.match(html,/Your design/)
 assert.match(html,/No payment was taken.*No order was created/)
 assert.match(html,/Next · Contact our team/)
 assert.match(html,/Confirm the design and price with our team before the first drawing/)
 assert(html.includes(encodedIdea))
 assert.doesNotMatch(html,/<form\b|<input\b|<preview>|data-act="(?:buyNow|simulate19|message):/)
 const body=contactBodies(ctx,p,device)
 for(const s of [r.ref,'No payment made',r.metal,p.name,'$'+p.dep])assert(body.includes(s),s)
 // The design stays in the tab regardless of the outbound share setting.
 // The brass check leaves sharing off. Only the silver check opts in.
 const shared=t.metal===p.tiers[1].metal
 assert.equal(r.share38,shared)
 for(const value of [data.change,data.budget,'Jul 8, 2099']){
  assert.equal(body.includes(value),shared,'Respect the customer’s choice in every contact link')
 }
 if(!shared)assert.doesNotMatch(html,/Your design notes are in the draft/)
 return r
}
// Consent belongs to a design in a tab, independent of material and view.
// Reopening the draft must honor an explicit choice in either direction.
function sharing(device){
 const store=createSession(),ctx=fixture(device,store)
 const choose=(tab,include)=>{
  tab.nodes.include38.checked=include
  tab.nodes.include38.onchange()
 }
 const check=(tab,id,expected)=>{
  assert.equal(tab.nodes.include38.checked,expected)
  const p=tab.q('item(page.id)')
  assert.equal(p.id,id)
  const body=contactBodies(tab,p,device)
  for(const value of [data.change,data.budget,'Jul 8, 2099'])assert.equal(body.includes(value),expected)
  assert.equal(tab.record(),null)
 }
 ctx.open('h22','brass')
 ctx.draft(data.change)
 ctx.open('h22','brass')
 choose(ctx,true)
 ctx.open('h22','silver')
 check(ctx,'h22',true)
 ctx.open('h14','brass')
 ctx.draft(data.change)
 ctx.open('h14','brass')
 choose(ctx,false)
 ctx.open('h14','silver')
 check(ctx,'h14',false)
 const restored=fixture(device,store)
 restored.open('h22','brass')
 check(restored,'h22',true)
 choose(restored,false)
 restored.open('h14','silver')
 check(restored,'h14',false)
 restored.open('h22','silver')
 check(restored,'h22',false)
 const independent=fixture(device)
 independent.open('h22','silver')
 assert(!independent.html.includes(encodedIdea))
 assert(independent.nodes.sendNote38.hidden)
}
const metals=['brass','silver']
for(const device of ['iPhone','Android']){
 sharing(device)
 const store=createSession(),ctx=fixture(device,store)
 const products=ctx.q('products')
 const eligible=products.filter(p=>p.kind==='custom'&&p.dep)
 assert.equal(eligible.filter(p=>p.dep===50).length,9)
 assert.equal(eligible.filter(p=>p.dep===100).length,21)
 assert.equal(products.filter(p=>p.kind==='custom'&&!p.dep).length,2)
 const refs=new Set()
 let galleries=0
 for(const p of products){
  const id=p.id
  const path=ctx.open(id)
  assert.equal(ctx.record(),null)
  if(p.kind==='ready'||!p.dep){
   assert.equal(path,'#watch/'+id+(p.kind==='ready'?'':'/message'))
   if(p.kind==='custom')assert.doesNotMatch(ctx.html,/data-act="(?:deposit|simulate19):/)
   for(const [i,tier] of metals.entries()){
    ctx.open(id,tier)
    ctx.press('simulate19:'+id)
    assert.equal(ctx.q('depositForTier20(item(page.id),item(page.id).tiers['+i+'])'),null)
   }
   continue
  }
  review(ctx,p,null,device)
  for(const [i,tier] of metals.entries()){
   ctx.open(id,tier)
   review(ctx,p,i,device)
  }
  ctx.press('clearTier20:'+id)
  ctx.draft(data.change)
  ctx.open(id)
  review(ctx,p,null,device,true)
  inline(ctx,p)
  for(const [i,t] of p.tiers.entries()){
   ctx.open(id,metals[i])
   review(ctx,p,i,device,true)
   const key=recordPrefix+id+':'+t.metal
   galleries+=examples(ctx,p,i,device)
   assert.equal(ctx.nodes.include38.checked,i===1)
   assert(!store.records.has(key),'Opening a panel must never create a deposit')
   ctx.press('simulate19:'+id)
   const record=done(ctx,p,t,device)
   assert.deepEqual(JSON.parse(store.records.get(key)),record)
   assert(!refs.has(record.ref))
   refs.add(record.ref)
   if(!i)assert.equal(ctx.q('depositForTier20(item(page.id),item(page.id).tiers[1])'),null)
   const snapshot=ctx.html
   ctx.draft('A different idea')
   for(const repeat of ['showDeposit19(item(page.id))','showDeposit19(item(page.id),true)']){
    ctx.run(repeat)
    assert.equal(ctx.html,snapshot,id+' repeat preview must be idempotent')
    assert.deepEqual(ctx.record(),record)
   }
   ctx.draft(data.change)
   assert.match(ctx.q('floatingSummary(item(page.id))'),/View progress/i)
   ctx.press('message:'+id)
   assert.equal(ctx.q('page.panel'),'message')
   ctx.run('resumeDeposit20(item(page.id))')
   assert.equal(ctx.q('page.panel'),'deposit')
   assert.equal(ctx.html,snapshot)
  }
 }
 assert.equal(refs.size,60)
 assert.equal([...store.records.keys()].filter(key=>key.startsWith(recordPrefix)).length,60)
 // A new VM with the same tab storage must recognize both metals independently.
 const reload=fixture(device,store)
 for(const p of eligible)for(const [i,t] of p.tiers.entries()){
  reload.open(p.id,metals[i])
  const saved=done(reload,p,t,device)
  assert(refs.delete(saved.ref),'Expected the same record after reload')
 }
 assert.equal(refs.size,0)
 // Browsers may deny session storage to a file preview. The fallback cache
 // must still protect a simulated payment in this tab and not leak to another.
 const example=eligible.find(p=>p.id==='h23')
 const blocked=fixture(device,{getItem(){throw Error()},setItem(){throw Error()}})
 blocked.open(example.id,'silver')
 review(blocked,example,1,device)
 assert(text(blocked.html).includes('$249'))
 blocked.press('simulate19:'+example.id)
 const local=blocked.record()
 assert.equal(local.amount,100)
 blocked.press('simulate19:'+example.id)
 assert.deepEqual(blocked.record(),local)
 const fresh=fixture(device)
 fresh.open(example.id,'silver')
 review(fresh,example,1,device)
 console.log(device,'30 two-metal panels, selected totals and balances, 60 simulated deposits,',galleries,'gallery returns, per-design sharing, SMS/WhatsApp/email, duplicate protection and session restore passed.')
}
