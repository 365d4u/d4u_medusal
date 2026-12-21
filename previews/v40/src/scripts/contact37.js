// A first visit gets a short reassurance without a persistent row over the film.
function freeQuoteTip37(p){
 if(p?.kind!=='custom'||page.panel||modal.open||depositRecord20(p))return ''
 const key='365d4u:preview-v40:hint:freeQuote'
 if(shownTips10.has(key))return ''
 shownTips10.add(key)
 try{
  if(sessionStorage.getItem(key))return ''
  sessionStorage.setItem(key,'1')
 }catch{}
 return `<div class="gestureHint free37" role="status">${I.MessageCircleMore}<span>Free quote by text. No deposit needed.</span></div>`
}
// The shortcut never borrows another item's draft, a public comment, or a bundle.
// Only the optional fields from this item's quote sheet can be offered here.
function quoteBody37(p,details=false){
 const plain=details?quickText9(p,null,quickOptions9(p.id)):compactAsk29(p)
 return joinMessage6(plain,productCode35(p))
}
// Only a customer-initiated attempt can arm a return prompt. No message is
// sent here. Keep the chosen text in memory and off URLs, history and QR data.
let smsAttempt37=null
function clearContact37(){
 const a=smsAttempt37
 if(!a)return
 clearTimeout(a.delayed);clearTimeout(a.expiry)
 a.element?.remove()
 smsAttempt37=null
}
function attemptMatches37(a){
 return a===smsAttempt37&&viewer&&!viewer.review&&!viewer.orders&&page.route==='watch'&&!page.panel&&
  page.id===a.id&&currentKey21()===a.frame&&chosenTier13(item(a.id))===a.tier&&
  a.node===$('hero5')&&Date.now()-a.time<900000
}
function alternatives37(p,body){
 const url=key=>esc(igURL(key,body,igAppleMobile(navigator),'365D4U · '+p.name))
 return `<a target="_blank" href="${url('wa')}" rel="noopener noreferrer nofollow">${supportContact.wa.mark} WhatsApp</a>
  <span></span>
  <a target="_top" href="${url('email')}" rel="noopener noreferrer">${I.Mail} Email</a>
  <button type="button" data-act="dismiss37" aria-label="Dismiss other contact options">${I.X}</button>`
}
function showAlternatives37(a=smsAttempt37){
 if(!a||a!==smsAttempt37||document.hidden)return
 if(!attemptMatches37(a)||modal.open)return clearContact37()
 clearTimeout(a.delayed)
 if(a.element)return
 const host=$('reel')
 if(!host)return clearContact37()
 host.classList.remove('quiet22')
 host.querySelectorAll('.gestureHint').forEach(h=>h.remove())
 const bar=document.createElement('aside')
 bar.className='fallback37'
 bar.setAttribute('aria-label','Other ways to ask about '+item(a.id).name)
 bar.innerHTML=alternatives37(item(a.id),a.body)
 a.element=bar
 host.appendChild(bar)
 $('status').textContent='You can also use WhatsApp or email.'
 a.expiry=setTimeout(()=>{
  if(a===smsAttempt37&&!bar.matches(':focus-within, :hover'))clearContact37()
 },15000)
}
function trackText37(p,include,preview=false){
 clearContact37()
 const a=smsAttempt37={id:p.id,frame:currentKey21(),node:$('hero5'),tier:chosenTier13(p),body:quoteBody37(p,include),time:Date.now()}
 if(preview)return showAlternatives37(a)
 // Some embedded browsers leave the page visible even if no SMS app opens.
 a.delayed=setTimeout(()=>showAlternatives37(a),1400)
}
function contactClick37(e){
 const link=e.target.closest('[data-sms36]')
 if(!link||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return
 const p=item(page.id)
 if(!viewer||page.route!=='watch'||page.panel||p?.kind!=='custom')return
 if(link.dataset.sms36===p.id&&!modal.open){
  const q=quickOptions9(p.id)
  if(q.change.trim()||q.due||q.budget){
   e.preventDefault()
   clearContact37()
   visitPanel('message','draft39')
   return
  }
  trackText37(p,false)
 }
}
function onTextReturn37(){
 const a=smsAttempt37
 if(a&&!a.element&&!document.hidden&&Date.now()-a.time>150)showAlternatives37(a)
}
function previewReturn37(){
 if(page.route!=='watch'||page.panel||modal.open||item(page.id)?.kind!=='custom')return
 trackText37(item(page.id),false,true)
}
