// A first visit gets a short reassurance without a persistent row over the film.
function freeQuoteTip37(p){
 if(p?.kind!=='custom'||page.panel||modal.open||depositRecord20(p))return ''
 const key='365d4u:preview-v44:hint:freeQuote'
 if(shownTips10.has(key))return ''
 shownTips10.add(key)
 try{
  if(sessionStorage.getItem(key))return ''
  sessionStorage.setItem(key,'1')
 }catch{}
 return `<div class="gestureHint free37" role="status">${I.Headphones}<span>Free quote. No deposit needed.</span></div>`
}
// The shortcut never borrows another item's draft, a public comment, or a bundle.
// Only the optional fields from this item's quote sheet can be offered here.
function quoteBody37(p,details=false){
 const plain=details?quickText9(p,null,quickOptions9(p.id)):compactAsk29(p)
 return joinMessage6(plain,productCode35(p))
}

// Every store inquiry uses the same three explicit destinations. The share
// menu uses recipient-free URLs and is intentionally separate.
function channels41(body,subject){
 const ios=igAppleMobile(navigator)
 const names={text:'Text Us',wa:'WhatsApp',email:'Email'}
 return `<div class="channels41" role="group" aria-label="Choose how to contact us">${Object.entries(supportContact).map(([key,ch])=>{
  const url=igURL(key,body,ios,subject)
  return `<a data-channel="${key}" data-quick-channel="${key}" href="${esc(url)}" target="${key==='wa'?'_blank':'_top'}" rel="noreferrer noopener nofollow" referrerpolicy="no-referrer" title="${esc(ch.address)}"><span>${ch.mark}</span>${names[key]}</a>`
 }).join('')}</div>${rescue42()}`
}
function contactAttrs41(body,subject='365D4U · Jewelry inquiry'){
 return `type="button" aria-haspopup="dialog" data-inquiry41="${esc(body)}" data-subject41="${esc(subject)}"`
}
function inquiryContent41(body,subject,context=null){
 const preview=context?.preview||body
 return `<div class="channelBody41">${context?.header||''}
 <p class="messagePreview41" dir="auto">${esc(preview)}</p>
 ${channels41(body,subject)}
 <small class="channelNote41">${context?.note||'Review and send in your app.'}</small></div>`
}
// One dialog, one visible page. The old controls stay mounted so Back restores
// the same metal, color, address or private draft without copying it to the URL.
let contactPage42=null
function closeContact41(){
 const prev=contactPage42
 if(!prev)return
 contactPage42=null
 prev.page.remove()
 modal.className=prev.style
 modal.setAttribute('aria-labelledby','sheetTitle')
 modal.scrollTop=prev.y
 if(modal.open){
  if(prev.scroll)prev.scroll.scrollTop=prev.offset
  prev.focus?.focus?.({preventScroll:true})
 }
}
function openContact41(body,subject,context){
 const content=inquiryContent41(body,subject,context)
 if(!modal.open){
  show('Message Us',content)
  modal.classList.add('contactPicker41')
  $('sheetTitle').tabIndex=-1
  $('sheetTitle').focus({preventScroll:true})
  return
 }
 if(contactPage42)return
 const sheet=document.createElement('section')
 const prev=modal.querySelector('.scroll6')
 contactPage42={page:sheet,style:modal.className,focus:document.activeElement,
  y:modal.scrollTop,scroll:prev,offset:prev?.scrollTop||0}
 sheet.className='contactPage42'
 sheet.innerHTML=`<div class="sheetHead apart">
  <button type="button" class="icon" aria-label="Back to previous panel">${I.ChevronLeft}</button>
  <h2 id="inquiryTitle41" tabindex="-1">Message Us</h2>${icon('close','X','Close')}</div>
  <div class="body">${content}</div>`
 sheet.querySelector('button').onclick=closeContact41
 modal.appendChild(sheet)
 modal.className='contactPicker41 inPlace42'
 modal.setAttribute('aria-labelledby','inquiryTitle41')
 modal.scrollTop=0
 sheet.querySelector('h2').focus({preventScroll:true})
}
modal.addEventListener('cancel',e=>{
 if(contactPage42){
  e.preventDefault()
  closeContact41()
 }
})
function customContact41(id){
 const p=item(id)
 if(p?.kind!=='custom'||page.id!==id||!viewer||modal.open)return
 if(hasChanges11(quickOptions9(id)))return visitPanel('message','draft39')
 openContact41(quoteBody37(p),'365D4U · '+p.name,customContext42(p))
}
function contactClick41(e){
 if(e.defaultPrevented)return
 const copy=e.target.closest('[data-copy42]')
 if(copy?.dataset.copy42){e.preventDefault();copyContact42(copy);return}
 const button=e.target.closest('[data-inquiry41]')
 if(button){
  e.preventDefault()
  const p=viewer&&item(page.id)
  const context=p&&button.id==='quoteContact41'?customContext42(p):
   p&&button.id==='verifyAsk42'?stockContext42(p):
   p&&button.dataset.fit24===p.id?{...stockContext42(p),preview:p.id==='r9'?'Could you quote another ring size and let me know how long it would take?':'Could you quote a different length and let me know how long it would take?'}:null
  openContact41(button.dataset.inquiry41,button.dataset.subject41,context)
 }
}
