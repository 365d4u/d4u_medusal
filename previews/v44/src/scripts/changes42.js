// Review-only styles can keep their pricing and swatches for inquiries.
function isInquiryOnly42(p){return (typeof p==='string'?p:p?.id)==='r1'}
function verifyPrompt42(p){
 const choice=selectedOption10(p.id).replace(/^Metal undecided(?: · )?/,'')
 const question='Hi! Which stones are used in this cross, and does it come with a chain? Could you confirm the size and price?'
 return [question,[p.name,choice].filter(Boolean).join(' · ')].join('\n')
}
function verifyBody42(p){return joinMessage6(verifyPrompt42(p),productCode35(p))}
function shipLine42(p){
 if(p.kind!=='ready'||isInquiryOnly42(p))return ''
 return `<button type="button" class="eta42" data-act="delivery:${p.id}" aria-haspopup="dialog" aria-label="U.S. shipping and estimated arrival for one item · ${shipping24(p.id)} (demo)">${I.Truck}<span>${shipping24(p.id).replace(' · ',' shipping · Est. delivery ')}</span>${I.ChevronRight}</button>`
}
function verifySheet42(p){
 const id=p.id
 openPanel(id,'variants','Confirm details',`<div class="scroll6 variants17 stock19 verify42">
 <div class="summarySku36">${identity6(p,'Cross pendant',true)}<strong data-total36="${id}" aria-live="polite">${needsMetal18(id)?'From ':''}${cash(skuFor(selectedKey6(id)).price)}</strong></div>
 <p class="verifyNotice42">Ask us to confirm stones, size and chain before ordering.</p>
 <p class="verifyCaption42">Choose a look <small>Optional</small></p>
 ${optionFields6(p)}
 </div><div class="fixed6"><div class="actions36 sheetBuy36"><button class="action36 main36" id="verifyAsk42" ${contactAttrs41(verifyBody42(p),'365D4U · '+p.name)}>${I.Headphones} Message Us</button></div></div>`)
}

function customContext42(p){
 const extra=p.family==='Photos'?'photo':p.id==='h43'?'logo':''
 return {header:'<p class="free42">Free quote <span>·</span> No deposit required</p>',
  note:extra?'Attach your '+extra+' in your app before sending.':'Review and send in your app.'}
}
function stockContext42(p){
 const review=isInquiryOnly42(p)
 const ref=reference34(p.id,currentKey21())
 const amount=(needsMetal18(p.id)?'From ':'')+cash(skuFor(selectedKey6(p.id)).price)
 return {header:referenceChip43(ref,{detail:stockDetail43(ref),amount}),
  preview:review?'Which stones are used, and is the chain included? Can you confirm the size and price?':'Hi! Can you confirm the fit and when this would arrive?',
  note:'Item details included. Review and send in your app.'}
}
function stockContact42(p,question=''){
 const content=stockContext42(p)
 const verify=isInquiryOnly42(p)
 const body=verify?verifyBody42(p):question?privateText20(p,question):inquiryText35([reference34(p.id,currentKey21())])
 if(question&&!verify)content.preview=question
 openContact41(body,'365D4U · '+p.name,content)
}
// The fallback reads the live SMS link so a changed choice or privacy switch
// is respected immediately. It never needs a second, potentially stale draft.
function rescue42(){
 return `<details class="rescue42"><summary>Can’t open your app? ${I.ChevronDown}</summary>
 <div class="copyRows42">${Object.entries(supportContact).map(([key,ch])=>
  `<button type="button" data-copy42="${key}" aria-label="Copy ${ch.name} contact, ${esc(ch.address)}"><span>${key==='text'?'SMS':ch.name}</span><b>${esc(ch.address)}</b>${I.Copy}</button>`
 ).join('')}
 <button type="button" data-copy42="body">${I.Copy} Copy message</button>
 <small aria-live="polite" role="status"></small></div></details>`
}
function fallbackValue42(key,url){
 if(key!=='body')return supportContact[key]?.address||''
 const raw=url.match(/[?&]body=([^&]*)/)
 return raw?decodeURIComponent(raw[1]):''
}
async function copyContact42(button){
 const rescue=button.closest('.rescue42')
 const url=rescue.previousElementSibling.querySelector('[data-channel="text"]').getAttribute('href')
 const key=button.dataset.copy42
 const value=fallbackValue42(key,url)
 if(!value)return
 const box=button.parentElement,note=box.querySelector('[role="status"]')
 box.querySelector('textarea')?.remove()
 let ok=false
 if(window.isSecureContext&&navigator.clipboard?.writeText){
  try{await navigator.clipboard.writeText(value);ok=true}catch{}
 }
 if(!ok&&rescue.isConnected){
  const input=document.createElement('textarea')
  input.value=value
  input.readOnly=true
  input.setAttribute('aria-label','Select and copy')
  input.rows=key==='body'?3:1
  box.insertBefore(input,note)
  input.focus({preventScroll:true})
  input.select()
  input.setSelectionRange(0,value.length)
  try{ok=document.execCommand('copy')}catch{}
  if(ok){input.remove();button.focus({preventScroll:true})}
 }
 note.textContent=ok?(key==='body'?'Message copied.':'Contact copied.'):'Select the text above and choose Copy.'
 note.scrollIntoView?.({block:'nearest'})
}
// Only keep the manual copy field while visible.
document.addEventListener('toggle',e=>{
 const d=e.target
 if(!d.classList?.contains('rescue42'))return
 if(d.open){d.scrollIntoView?.({block:'nearest'});return}
 d.querySelector('textarea')?.remove()
 d.querySelector('[role="status"]').textContent=''
},true)

function clearManualCopy42(host){
 const d=host?.querySelector?.('.rescue42')
 if(!d)return
 d.querySelector('textarea')?.remove()
 d.querySelector('[role="status"]').textContent=''
}
