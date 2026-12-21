// One product, one editor. The quote, SMS preview and deposit use the same
// selected material and contact links. The public URL never contains a draft.
function quoteChoices(p){
 const selected=chosenTier13(p)
 const cards=p.tiers.map((t,i)=>`<button type="button" class="tier13" data-act="tier13:${i}" aria-pressed="${t===selected}">
  <span class="swatch38 ${i?'silver38':'brass38'}" aria-hidden="true"></span><span>${esc(t.metal)}</span><strong>${cash(t.price)}</strong></button>`).join('')
 return `<section id="quoteChoices16" class="metals38" data-compare13="${p.id}" aria-label="Choose your metal">
 <div class="materialTitle38"><b>Choose your metal</b><small id="estimate38">Demo estimates</small></div>
 <div class="cards38" role="group" aria-label="Metal, both with moissanite">${cards}</div>
 <p class="facts39"><span>Both with moissanite</span><span>3–4 weeks to make</span></p>
 </section>`
}
function isDeposit38(p){return page.panel==='deposit'&&!!depositAmount19(p)}
function depositAction38(p,mode,picking){
 if(mode==='draft'||(mode==='deposit'&&picking))return ['','','']
 if(depositRecord20(p))return ['progress38:'+p.id,'View progress','Demo design']
 const amount=cash(depositAmount19(p))
 if(mode==='deposit')return ['simulate19:'+p.id,'Simulate '+amount+' deposit','No charge or order']
 return ['deposit:'+p.id,amount+' Deposit','Applied to total']
}
function buttonLabel39(label,caption){
 return `<span>${label}</span><small>${caption}</small>`
}
function quoteActions35(p,message,subject,photo){
 const amount=depositAmount19(p)
 const url=channel=>esc(igURL(channel,message,igAppleMobile(navigator),subject))
 const [action,label,caption]=depositAction38(p,isDeposit38(p)?'deposit':'quote',!chosenTier13(p))
 return `<div class="quotePair35${amount?'':' solo35'}">
  <a data-quick-channel="text" href="${url('text')}" class="sms35" target="_top" rel="noopener noreferrer" aria-label="Message Us, free quote by text">
    <span>${I.MessageCircleMore}<em class="ask39">Questions?</em> Message Us</span><small id="subtitle39">Free quote by text</small>
  </a>
  ${amount?`<div id="startDeposit19"${action?'':' hidden'}><button type="button" id="depositBtn20" data-act="${action}">${buttonLabel39(label,caption)}</button></div>`:''}
 </div>
 <details class="channels39" id="channels39"><summary><span>Other ways to contact us</span>${I.ChevronDown}</summary>
 <div class="alternates35">
  <a data-quick-channel="wa" href="${url('wa')}" target="_blank" rel="noopener noreferrer nofollow">${supportContact.wa.mark} WhatsApp</a>
  <a data-quick-channel="email" href="${url('email')}" target="_top" rel="noopener noreferrer">${I.Mail} Email</a>
 </div></details>
 ${photo?`<p class="attach35">Attach your ${photo} in your app before sending.</p>`:''}`
}
function amounts39(p,q){
 const t=chosenTier13(p),amount=depositAmount19(p)
 if(!t||!amount)return ''
 return `<div class="chosen39"><i class="swatch38 ${t===p.tiers[0]?'brass38':'silver38'}" aria-hidden="true"></i>
 <strong>${esc(t.metal)} + moissanite</strong>
 <button type="button" data-act="change39:${p.id}" aria-label="Change metal">Change</button></div>
 <dl class="receipt39">
  <div><dt>Est. total <small>Demo</small></dt><dd>${cash(t.price)}</dd></div>
  <div><dt>Deposit today</dt><dd>${cash(amount)}</dd></div>
  <div><dt>Est. balance</dt><dd>${cash(t.price-amount)}</dd></div>
 </dl>
 ${q.change.trim()?'<p class="changed39">Price shown for original design. Changes may cost more.</p>':''}`
}
function terms38(p,restore,q,gallery){
 const amount=depositAmount19(p)
 if(!amount)return ''
 return `<section class="terms38" id="terms38"${isDeposit38(p)?'':' hidden'}>
 <div class="steps39">
 <strong>Your ${cash(amount)} deposit goes toward your total.</strong>
 <p>Text us to confirm your design and price.</p>
 <details class="d20Policy"${restore?.policy?' open':''}>
  <summary><span>No full refund once design work starts.</span>${I.ChevronDown}</summary>
  <p>Partial refunds depend on your project. Once you approve the design and mold work begins, you can’t cancel or return it.</p>
  <a href="https://testmedusa.365d4u.com/refund_returns#cancellations" target="_blank" rel="noopener noreferrer">Read the cancellation policy ${I.ArrowUpRight}</a>
 </details>
 <details id="after39"${restore?.after?' open':''}><summary>What happens next? ${I.ChevronDown}</summary>
 <p>Once we confirm your price by text, we’ll send a drawing for approval before production. You can pay the balance in stages.</p>
 <p>Design changes can affect the price. If your budget is fixed, ask us to confirm your quote before you pay.</p>
 ${gallery}
 </details>
</div>
 </section>`
}
function refreshSheet38(p,q,share){
 const active=isDeposit38(p),tier=chosenTier13(p)
 const content=$('unified38')
 const mode=active?'deposit':content?.dataset.mode==='draft'?'draft':'quote'
 const picking=active&&(!tier||content?.dataset.picking==='1')
 if(content){
  content.dataset.mode=mode
  content.dataset.picking=picking?'1':'0'
 }
 const terms=$('terms38')
 if(terms)terms.hidden=!active
 const block=$('amounts39')
 if(block){
  block.hidden=!active||picking
  block.innerHTML=block.hidden?'':amounts39(p,q)
 }
 const row=$('sendNote38'),include=$('include38'),note=$('draftSummary39')
 if(row)row.hidden=!hasChanges11(q)
 if(include)include.checked=share
 if(note)note.textContent=hasChanges11(q)?noteSummary20(q):''
 const clear=$('clearTier20')
 if(clear)clear.hidden=!tier
 const estimate=$('estimate38')
 if(estimate)estimate.textContent=q.change.trim()?'Demo · Final price may vary':'Demo estimates'
 const subtitle=$('subtitle39')
 if(subtitle)subtitle.textContent=mode==='draft'?'Review and send in your app':!hasChanges11(q)?'Free quote by text':share?'Text with details':'Text item only'
 const btn=$('depositBtn20')
 if(depositAmount19(p)&&btn){
  const [action,label,caption]=depositAction38(p,mode,picking)
  const group=$('startDeposit19')
  if(group)group.hidden=!action
  if(btn.dataset.act!==action){
   btn.dataset.act=action
   btn.innerHTML=action?buttonLabel39(label,caption):''
  }
 }
}
function moveTo39(p,mode,keepBudget=false){
 const root=$('unified38')
 if(!root||page.id!==p.id)return
 page.panel=mode==='deposit'?'deposit':keepBudget?'budget':'message'
 routeState.askTopic=''
 reflectChoice14(p)
 root.dataset.mode=mode
 root.dataset.picking='0'
 for(const id of ['options10','piece38','channels39','after39']){
  const section=$(id)
  if(section)section.open=false
 }
 $('quoteChoices16').onchange()
 root.scrollTop=0
}
function expand38(p,active){
 if(!p||!depositAmount19(p)||!viewer||page.id!==p.id||!modal.open)return
 if(active&&depositRecord20(p))return resumeDeposit20(p)
 const root=$('unified38')
 if(!root)return visitPanel(active?'deposit':'message')
 moveTo39(p,active?'deposit':'quote')
 const target=active?root.querySelector('.back39'):$('depositBtn20')
 target?.focus({preventScroll:true})
}
function changeMetal39(p){
 const root=$('unified38')
 if(!root||page.id!==p.id||!chosenTier13(p))return
 root.dataset.picking='1'
 $('quoteChoices16').onchange()
 root.scrollTop=0
 root.querySelector('.tier13[aria-pressed="true"]')?.focus({preventScroll:true})
}
function editOptions39(p,budget=false){
 const opts=$('options10')
 if(!opts||!$('unified38')||page.id!==p.id)return
 moveTo39(p,'quote',budget&&page.panel==='budget')
 opts.open=true
 const field=$(budget?'quickBudget9':'idea10')
 field?.focus?.({preventScroll:true})
 field?.scrollIntoView?.({block:'nearest'})
 if(budget)$('status').textContent='Choose a budget. You can still ask for a free quote without one.'
}
function quoteSheet19(p,editor,contact,brief,q,more,restore,share,topic,message){
 const mode=isDeposit38(p)?'deposit':topic==='draft39'&&hasChanges11(q)?'draft':'quote'
 const title=`<img src="${esc(shot21(p))}" alt=""><span>${esc(p.name)}<small>${esc(p.basis)}</small></span>`
 const extra=`<details class="optional19" id="piece38"${restore?.info?' open':''}>
 <summary><b>More details</b><span>Materials &amp; care ${I.ChevronDown}</span></summary>
 <div class="extra19">
 <p class="description6" data-description13="${p.id}">${esc(detailText13(p))}</p>
 <div class="metalLinks19">${premiumLink14(p)}<button class="premium14" data-act="metals:${p.id}">Compare metals ${I.ChevronRight}</button></div>
 <button class="clear20" type="button" id="clearTier20" data-act="clearTier20:${p.id}"${chosenTier13(p)?'':' hidden'}>${I.X} Clear metal selection</button>
 <div class="details11"><div class="detailRows11">
 <div class="links11 links39"><button class="text11" data-act="budget:${p.id}">Ask about my budget ${I.ChevronRight}</button><button class="text11" data-act="guide9:${p.id}">Price guide ${I.ChevronRight}</button></div>
 ${customGroups12(p,true)}
 <a class="row11 next11 relatedFocus" href="#similar/${p.id}">${I.Search}<span>Similar pieces</span>${I.ArrowUpRight}</a></div></div>
 <details class="extraTools39"><summary>More help ${I.ChevronDown}</summary>${more}${brief}${helpContacts8()}</details>
 </div></details>`
 const photos=galleryOrders38(p)
 const gallery=photos.length?`<section class="d20Gallery" aria-label="Our completed orders"><div><b>Our completed orders</b><small>Other designs · Tap to view</small></div>${photos.map(o=>`<button type="button" data-case20="${o.id}" aria-label="View completed order, ${esc(o.title)}"><img alt="" src="${A[o.id]}"></button>`).join('')}</section>`:''
 const payment=depositAmount19(p)?`<button type="button" class="back39" data-act="fold38:${p.id}">${I.ChevronLeft} Back to options</button>
  <section id="amounts39" aria-live="polite"${mode==='deposit'&&chosenTier13(p)?'':' hidden'}>${mode==='deposit'?amounts39(p,q):''}</section>`:''
 const body=`<div class="scroll6 consult8 quickSheet9 quickSheet10 quickSheet11 quickSheet12 fast19 fast20 d20Review unified38" id="unified38" data-mode="${mode}" data-picking="${mode==='deposit'&&!chosenTier13(p)?'1':'0'}">
  ${payment}${quoteChoices(p)}
  <div class="draft39"><div class="draftHead39"><b>Your text</b><button type="button" data-act="edit39:${p.id}">${I.PencilLine} Edit details</button></div>
   <p id="outgoing39" aria-live="polite">${esc(message)}</p></div>
  ${editor}
  <label id="sendNote38"${hasChanges11(q)?'':' hidden'}><input type="checkbox" id="include38"${share?' checked':''}>
    <span>Include my details in messages<small id="draftSummary39">${hasChanges11(q)?esc(noteSummary20(q)):''}</small></span>
  </label>
  ${extra}${terms38(p,restore,q,gallery)}
 </div>
 <div class="consultDock8 dock19 dock20 dock35 dock38" id="quickDock9">${contact}</div>`
 openPanel(p.id,'custom38',title,body)
 const list=modal.querySelector?.('.d20Review')
 if(!list)return
 if(restore){
  list.scrollTop=restore.scrollTop
  list.querySelector('[data-case20="'+restore.id+'"]')?.focus({preventScroll:true})
 }
 // Opening an accordion must reveal its content above the fixed actions.
 // Only handle taps or keyboard activation, so a gallery can restore its scroll.
 list.addEventListener?.('click',event=>{
  const header=event.target.closest('summary')
  const section=header?.parentElement
  if(!section||section.open)return
  requestAnimationFrame(()=>{
   if(!section.isConnected||!section.open)return
   if(section.id==='piece38')$('options10').open=false
   if(section.id==='options10')$('piece38').open=false
   const box=list.getBoundingClientRect(),area=section.getBoundingClientRect()
   const delta=Math.min(area.top-box.top,Math.max(0,area.bottom-box.bottom+4))
   if(delta)list.scrollTop+=delta
  })
 })
 const galleryNode=list.querySelector('.d20Gallery')
 if(!galleryNode)return
 galleryNode.addEventListener('click',e=>{
  const id=e.target.closest('[data-case20]')?.dataset.case20
  const o=photos.find(order=>order.id===id)
  if(!o)return
  const state={id,scrollTop:list.scrollTop,after:list.querySelector('#after39')?.open,policy:list.querySelector('.d20Policy')?.open,info:list.querySelector('#piece38')?.open,share:$('include38')?.checked}
  openPanel(p.id,'deposit','Completed order',`<div class="scroll6 d20Panel">
  <figure class="d20Client"><img src="${A[o.id]}" alt="${esc(o.title)}">
  <figcaption><b>${esc(o.title)}</b><small>Completed ${esc(dueLabel9(o.completedOn))}</small></figcaption></figure>
  <a class="d20Source" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">View public order #${esc(o.id)} ${I.ArrowUpRight}</a></div>
  <div class="fixed6 d20Dock"><button type="button" class="cta" data-back20>${I.ChevronLeft} Back to ${isDeposit38(p)?'deposit':'design'}</button></div>`)
  modal.querySelector('[data-back20]').onclick=()=>consult8(p,true,'','','',null,state)
 })
}
function galleryOrders38(p){
 const ids=p.cat==='Chains'?['CD25JAN657','CD26JUL0111']:
  p.cat==='Bracelets'?['CD26JUL0111']:
  ['h23','h44'].includes(p.id)?['CD26JUL1308','CD26JUL1393']:['CD26JUL1393','CD26JUL1308']
 return ids.map(id=>clientOrders.find(o=>o.id===id)).filter(Boolean)
}
