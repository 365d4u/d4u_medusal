// Only SKU quantities are kept across visits. Demo delivery fields stay in the active document.
function shippingRates8(subtotalUSD){
 return [
  {name:'FedEx',fee:subtotalUSD>300?25:35,days:[7,9],window:'7–9 business days'},
  {name:'DHL',fee:subtotalUSD>300?28:60,days:[3,5],window:'3–5 business days'}
 ]
}
// Compare the same basket and only promote a genuinely earlier delivery window.
function fasterDelta43([standard,fast]){
 const extra=fast?.fee-standard?.fee
 return Number.isFinite(extra)&&extra>0&&fast.days[0]<standard.days[0]&&fast.days[1]<standard.days[1]?extra:0
}
function fasterBadge43(rates,selected=false){
 const extra=fasterDelta43(rates)
 if(!extra)return ''
 return `<em class="faster43${extra<=5?' smallDelta43':''}">Faster<i id="ck43-extra"${selected?' hidden':''}> · +${cash(extra)}</i></em>`
}
// Examples include 1–2 business days before dispatch and weekday transit. No live carrier data.
function eta9(rate,now=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'numeric',day:'numeric'}).formatToParts(now).map(x=>[x.type,x.value]))
 const advance=n=>{
  const d=new Date(Date.UTC(parts.year,parts.month-1,parts.day))
  while(n>0){
   d.setUTCDate(d.getUTCDate()+1)
   const weekday=d.getUTCDay()
   if(weekday>0&&weekday<6)n--
  }
  return d
 }
 const [a,b]=rate.days||[7,9],start=advance(a+1),end=advance(b+2)
 const fmt=d=>d.toLocaleDateString('en-US',{timeZone:'UTC',month:'short',day:'numeric'})
 return fmt(start)+'–'+(start.getUTCMonth()===end.getUTCMonth()?end.getUTCDate():fmt(end))
}
// The Buy Now chooser uses the same option guards as the full product sheet.
function expressBagLink42(p){
 if(p?.kind!=='ready'||isInquiryOnly42(p))return ''
 return `<button type="button" class="expressBag42" data-act="add36:${p.id}">${I.ShoppingBag} Add to Bag</button>`
}
const checkout8=(()=>{
 const storageKey='365d4u:preview-v44:bag'
 const example={email:'taylor@example.com',name:'Taylor Lee',street:'123 Example St',apt:'',city:'San Francisco',state:'CA',zip:'94105'}
 const states='AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ')
 const laterKey=storageKey+'-later'
 // Buy Now is a single immutable line with its own in-memory delivery choices.
 // It never swaps or temporarily rewrites the bag, even for the same SKU.
 const freshOrder=key=>({key,guest:{},addressReady:false,method:0})
 const bagOrder=freshOrder()
 let order=bagOrder,quick=null,available=true,later=null,held={},heldAvailable=true
 const orderLines=()=>order.key?[[order.key,1]]:Object.entries(cart)
 const clearGuest=()=>{order.guest={};order.addressReady=false;order.method=0}
 function orderable42(key){
  const sku=skuFor(key)
  return sku&&!sku.demo&&!isInquiryOnly42(sku.p)?sku:null
 }
 function restore(raw){
  const next={}
  try{
   for(const [key,n] of Object.entries(JSON.parse(raw||'{}'))){
    if(Number.isSafeInteger(n)&&n>0&&orderable42(key))next[key]=n
   }
  }catch{}
  return next
 }
 try{cart=restore(localStorage.getItem(storageKey))}catch{available=false}
 function save(){
  try{
   if(count())localStorage.setItem(storageKey,JSON.stringify(cart))
   else localStorage.removeItem(storageKey)
   available=true
  }catch{available=false}
 }
 try{held=restore(localStorage.getItem(laterKey))}catch{heldAvailable=false}
 const laterRows=()=>Object.entries(held).map(([key,n])=>({key,n}))
 function refreshLater(){
  badges()
  if(typeof page!=='undefined'&&page?.route==='saved')refreshSaved()
 }
 function storeLater(){
  try{
   if(Object.keys(held).length)localStorage.setItem(laterKey,JSON.stringify(held))
   else localStorage.removeItem(laterKey)
   heldAvailable=true
  }catch{heldAvailable=false}
  refreshLater()
 }
 function forgetLater(key){
  if(!held[key]||!skuFor(key))return false
  delete held[key];later=null;storeLater()
  return true
 }
 function moveBack(key,n=held[key]){
  const sku=orderable42(key)
  if(!sku||!held[key]||!Number.isSafeInteger(n)||n<=0||n>held[key])return false
  cart[key]=(cart[key]||0)+n
  held[key]-=n
  if(!held[key])delete held[key]
  later=null
  if(options6[sku.p.id]){
   picked6[sku.p.id]=key.split('-').slice(1).map(Number)
   if(viewer&&page.id===sku.p.id)syncSku8(sku.p.id)
  }
  save();storeLater();showBag()
  return true
 }
 const usd=cents=>'$'+(cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
 function costs(){
  const subtotal=orderLines().reduce((sum,[key,n])=>sum+skuFor(key).price*100*n,0)
  const rates=shippingRates8(subtotal/100)
  const shipping=rates[order.method].fee*100,tax=Math.round(subtotal*8/100)
  return {rates,subtotal,shipping,tax,total:subtotal+shipping+tax}
 }
 const act=(name,label,cls='ck8-link',key='',aria='')=>`<button type="button" class="${cls}" data-ck8="${name}" data-sku="${key}"${aria?` aria-label="${esc(aria)}"`:''}>${label}</button>`
 // Each line owns its finish. A different choice in the viewer must not
 // change an existing bag thumbnail or a previously rendered receipt.
 const photo=(sku,key)=>`<img src="${esc(stockImg43(sku.p.id,key))}" data-fallback="${sku.p.id}" alt="">`
 const bagSpecs22=sku=>{
  const info=stockNotes22[sku.p.id]?.bag
  return info?`<small class="ck8-color">${esc(info)}</small>`:''
 }
 const line=(name,amount,cls='')=>`<div class="ck8-line ${cls}"><span>${name}</span><strong>${amount}</strong></div>`
 const rows=review=>orderLines().map(([key,n])=>{
  const sku=skuFor(key),name=esc(sku.p.name)
  const view=html=>review?html:`<a data-ck8-view="${key}" href="#watch/${sku.p.id}" aria-label="View ${name}">${html}</a>`
  return `<div class="ck8-row${review?' ck8-mini':''}">
  ${view(photo(sku,key))}<div class="ck8-item"><div class="ck8-line"><b>${view(name)}</b><strong>${cash(sku.price*n)}</strong></div>
  <p>${esc(sku.option)}</p>${bagSpecs22(sku)}
  ${review?`<p>${n} × ${cash(sku.price)}</p>`:`<div class="ck8-tools">
   <div class="ck8-qty">${act('minus',I.Minus,'',key,'Remove one '+sku.p.name)}<span>${n}</span>${act('plus',I.Plus,'',key,'Add one '+sku.p.name)}</div>
   ${options6[sku.p.id]?act('edit','Edit','ck8-link',key,'Edit '+sku.p.name+' options'):''}
   ${act('remove',I.Trash2,'ck8-trash',key,'Remove '+sku.p.name+' from bag')}
  </div>${act('later',I.Heart+' Save for later','ck8-later',key,'Save '+name+' for later')}`}</div></div>`
 }).join('')
 const wizard=(step)=>`<ol class="ck8-steps" aria-label="Guest checkout steps">${['Address','Review order'].map((s,i)=>`<li ${i===step?'aria-current="step"':''} class="${i<=step?'on':''}"><span>${i<step?I.Check:i+1}</span>${s}</li>`).join('')}</ol>`
 // Preserve the host route. Store steps and public SKU keys only, never address details.
 // This also works from a header bag where there is no dedicated #watch/.../bag route.
 const token=Date.now().toString(36)
 let replay=false,exiting=false
 const navEnabled=()=>typeof history!=='undefined'&&typeof routeState!=='undefined'&&history.state?.key===routeState.key
 const state=()=>navEnabled()&&history.state?.ck9?.token===token?history.state.ck9:null
 const level={bag:0,empty:0,edit:1,address:1,review:2,done:2}
 function record(part){
  if(replay||!navEnabled())return
  const prev=state(),depth=level[part]
  const onPiece=!order.key&&page.panel==='bag'
  const push=prev?depth>prev.depth:!onPiece
  // A direct link to a bag has no previous product layer.
  // A direct order pushes address first. Its depth already includes that step.
  // Adding from express replaces the address entry. Back must skip the old
  // address and return to the piece (or its still-selected options).
  const base=order.key?0:prev?.express?1:(prev?.base??(onPiece?Number(!!routeState.layer):1))
  const ck9={token,part,depth,base}
  if(order.key)ck9.express=order.key
  if(part==='edit')ck9.key=editing
  history[push?'pushState':'replaceState']({...history.state,ck9},'')
 }
 function pop(){
  const step=state()
  if(!step){
   const fromQuick=!!order.key,closing=exiting
   order=bagOrder
   exiting=false
   if(navEnabled()&&page.panel&&(fromQuick||['variants','details'].includes(page.panel))){
    // Back resumes the actual option sheet. Dismissing the whole checkout
    // also dismisses that sheet and keeps the original product and frame.
    if(closing)leavePanel()
    else if(modal.open&&modal.classList.contains('panel-cart8'))displayPanel(page.panel)
    return true
   }
   if(navEnabled()&&modal.open&&modal.classList.contains('panel-cart8')){modal.close();return true}
   return false
  }
  if(exiting){
   exiting=false
   if(page.panel==='bag'&&!routeState.layer)leavePanel()
   return true
  }
  if(step.express){
   if(!orderable42(step.express))return false
   if(quick?.key!==step.express)quick=freshOrder(step.express)
   order=quick
  }else order=bagOrder
  replay=true
  try{
   if(order.receipt){
    // Skip the submitted address on Back. Forward can show the receipt
    // but never restores a live payment button for a completed order.
    if(step.part==='address'&&modal.open&&modal.classList.contains('panel-cart8')&&modal.dataset.ck8Page==='done')history.go(-1)
    else confirmation(order.receipt)
   }
   else if(step.part==='edit'&&cart[step.key])edit(step.key)
   else if(step.part==='address')address()
   else if(step.part==='review')review()
   else showBag()
  }finally{replay=false}
  return true
 }
 function closed(){
  const step=state()
  if(!step||!modal.classList.contains('panel-cart8')){order=bagOrder;return false}
  // Jump past this checkout, rather than reopening the previous form after pressing ×.
  const jump=step.depth+step.base
  if(!jump){history.replaceState(routeState,'');return false}
  exiting=true
  history.go(-jump)
  return true
 }
 function backTo(part){
  const step=state(),jump=(step?.depth||0)-level[part]
  if(step&&jump>0){history.go(-jump);return}
  if(part==='bag')showBag()
  else if(part==='address')address()
 }
 let editing=''
 const panel=(title,part,body,foot,back='')=>{
  openPanel(null,'cart8',title,`<div class="scroll6 ck8-content">${body}</div><div class="ck8-foot">${foot}</div>`)
  modal.dataset.ck8Page=part
  record(part)
  if(back){
   $('sheetTitle').insertAdjacentHTML('beforebegin',act(back,I.ChevronLeft,'ck8-back','','Back'))
  }
 }
 const shopMore='<button class="ck8-continue" data-act="close">Keep shopping</button>'
 function laterNotice(){
  if(!later)return Object.keys(held).length?'<a class="ck9-held" href="#saved/later">View saved items '+I.ChevronRight+'</a>':''
  const p=skuFor(later.key)?.p
  if(!p)return ''
  return `<div role="status" class="ck8-laterNote"><span>${esc(p.name)} moved to <a href="#saved/later">Saved</a>.${heldAvailable?'':' Available in this tab only.'}</span>${act('undoLater','Undo','ck8-link')}</div>`
 }
 const isZIP=value=>/^\d{5}(-\d{4})?$/.test(value||'')
 function carriers(){
  const {rates}=costs()
  return `<div class="ck8-choices ck9-quotes" role="radiogroup" aria-label="Sample delivery options">${rates.map((r,i)=>`
   <label><input type="radio" name="ck8-ship" value="${i}" ${i===order.method?'checked':''}>
    <span><b>${r.name}</b><small>${eta9(r)}</small>${i===1?fasterBadge43(rates,order.method===i):''}</span><strong>${cash(r.fee)}</strong></label>`).join('')}</div>`
 }
 function wireRates(inBag=false){
  modal.querySelector('.ck8-choices').onchange=e=>{
   const method=+e.target.value
   if(!Number.isInteger(method)||!costs().rates[method])return
   order.method=method
   const extra=$('ck43-extra')
   if(extra)extra.hidden=method===1
   if(order.key&&modal.dataset.ck8Page==='address')return updateEstimate37()
   $('ck8-costs').innerHTML=amounts(inBag)
   $('ck8-total').innerHTML=totalLine()
   if(inBag){
    $('ck43-merged')?.remove()
    $('ck11-arrives').textContent=arrival11()
    $('ck12-switch').textContent=deliverySwitch12()
   }
  }
 }
 function arrival11(){
  return 'Est. '+eta9(costs().rates[order.method])+(isZIP(order.guest.zip)?' to '+order.guest.zip:'')
 }
 // Quote the alternative for the entire bag, without changing the selected service.
 function deliverySwitch12(){
  const {rates}=costs(),extra=fasterDelta43(rates)
  if(!extra)return 'Compare delivery options'
  return order.method===0?`Faster with ${rates[1].name} · +${cash(extra)}`:`Save ${cash(extra)} with ${rates[0].name}`
 }
 function shippingPrompt(){
  const zip=isZIP(order.guest.zip)?order.guest.zip:''
  return `<div class="ck11-delivery">
   <button id="ck11-change" type="button" aria-expanded="false" aria-controls="ck11-options" aria-label="Change delivery" aria-describedby="ck11-arrives ck12-switch">
    ${I.Truck}<span class="ck12-summary"><span id="ck11-arrives">${arrival11()}</span><span id="ck12-switch">${deliverySwitch12()}</span></span>
    <span class="ck11-title" id="ck11-title">Estimated arrival</span>
    <b id="ck11-toggle">Change</b>${I.ChevronDown}
   </button>
   <div id="ck11-options" hidden>
   ${carriers()}
   <div class="ck9-loc"><label for="ck9-zip">ZIP for checkout <small>(optional)</small></label><form id="ck9-location" autocomplete="off">
    <input id="ck9-zip" name="zip" type="text" placeholder="ZIP code" value="${zip}" aria-label="ZIP code (optional)" inputmode="numeric" maxlength="10" pattern="[0-9]{5}(-[0-9]{4})?" title="Use a five-digit ZIP or ZIP+4" autocomplete="off">
    <button aria-label="Apply ZIP code" type="submit">${I.ArrowRight}</button>
   </form></div>
   <p class="ck8-note" id="ck9-place" role="status">${zip?'Shipping to '+zip+' · ':''}Sample U.S. rates</p>
   </div>
  </div>`
 }
 function wireZip(){
  const field=$('ck9-zip'),form=$('ck9-location')
  const button=$('ck11-change'),options=$('ck11-options')
  const valid=()=>!field.value||isZIP(field.value)
  button.onclick=()=>{
   if(!options.hidden&&!valid()){field.reportValidity();return}
   const open=options.hidden
   options.hidden=!open
   button.setAttribute('aria-expanded',String(open))
   button.setAttribute('aria-label',open?'Done changing delivery':'Change delivery')
   button.setAttribute('aria-describedby',open?'ck11-title':'ck11-arrives ck12-switch')
   $('ck11-toggle').textContent=open?'Done':'Change'
   if(open)options.scrollIntoView({block:'nearest'})
  }
  const apply=()=>{
   const zip=field.value.trim()
   if(zip&&!isZIP(zip))return false
   if(zip!==order.guest.zip){
    order.guest.zip=zip;order.addressReady=false
    $('ck43-merged')?.remove()
   }
   $('ck11-arrives').textContent=arrival11()
   $('ck9-place').textContent=zip?'Shipping to '+zip+' · Sample U.S. rates':'Sample U.S. rates'
   return true
  }
  field.oninput=()=>{if(!apply())$('ck9-place').textContent='Enter 5 digits or ZIP+4 to use at checkout.'}
  form.onsubmit=e=>{e.preventDefault();if(apply())field.blur()}
 }
 function express(key){
  const sku=orderable42(key)
  if(!sku||sku.p.id!==page.id||needsOptions18(page.id)||selectedKey6(page.id)!==key)return false
  if(modal.open&&modal.classList.contains('panel-cart8'))return false
  order=quick=freshOrder(key)
  address()
  return true
 }
 function quickBag42(key){
  if(!modal.open||modal.dataset.ck8Page!=='address'||!order.key||key!==order.key||order.receipt)return
  if(orderable42(key)?.p.id!==page.id||needsOptions18(page.id)||selectedKey6(page.id)!==key)return
  // Keep an existing bag's delivery choices. A new bag can reuse the details
  // from this checkout without saving any address fields to disk or history.
  let merge=null
  if(!count()){
   bagOrder.guest={...order.guest}
   bagOrder.method=order.method
   bagOrder.addressReady=false
  }else{
   merge={method:order.method,shipping:costs().shipping,
    address:['street','apt','city','state','zip'].some(k=>(order.guest[k]||'')!==(bagOrder.guest[k]||''))}
  }
  cart[key]=(cart[key]||0)+1
  save()
  showBag(false,0,merge)
 }
 // A one-time notice near the top remains visible even with many bag lines.
 function mergeNotice43(merge){
  if(!merge)return ''
  const {rates,shipping}=costs(),rate=rates[order.method]
  const methodChanged=merge.method!==order.method
  if(!methodChanged&&!merge.address&&merge.shipping===shipping)return ''
  const label=methodChanged?'Your bag uses '+rate.name:'Bag delivery · '+rate.name
  return `<div id="ck43-merged" role="status"><strong>${label} · ${cash(rate.fee)}</strong>
   <span>${arrival11()}${merge.address?' · Review your address at checkout.':''}</span></div>`
 }
 function showBag(review=false,offset=0,merge=null){
  order=bagOrder
  if(!count()){
   clearGuest()
   panel('Shopping bag','empty',`${laterNotice()}<div class="ck8-empty">${I.ShoppingBag}<h3>Your bag is empty.</h3><p>Explore pieces you can buy right away.</p></div>`,`<a class="cta" href="#shop/ready">Shop ready to ship ${I.ArrowRight}</a>${shopMore}`)
   return
  }
  if(review){showBag(false,offset);return address()}
  panel('Shopping bag','bag',`${mergeNotice43(merge)}${laterNotice()}<div class="ck8-eyebrow"><span></span> Ready to ship · ${count()} ${count()===1?'piece':'pieces'}</div><small class="bagShip22">${dispatch22}</small>${rows(false)}
   <div id="ck8-costs">${amounts(true)}</div>
   ${shippingPrompt()}
   ${available?'':'<p class="ck8-note">Your bag is available in this tab until you refresh.</p>'}`,
  `<div aria-live="polite" id="ck8-total">${totalLine()}</div>
   ${act('start','Guest checkout '+I.ArrowRight,'cta')}${shopMore}`)
  wireZip();wireRates(true)
  modal.querySelector('.ck8-content').scrollTop=offset
 }
 function qty(name,key){
  if(!cart[key])return
  const offset=modal.querySelector('.ck8-content').scrollTop
  if(name==='remove'||(name==='minus'&&cart[key]===1))delete cart[key]
  else cart[key]+=name==='plus'?1:-1
  save();showBag(false,offset)
 }
 function edit(key){
  editing=key
  const n=cart[key],sku=skuFor(key)
  if(!n||!sku)return showBag()
  const p=sku.p,opt=options6[p.id]
  if(!opt)return showBag()
  const [id,metal='0',finish='0']=key.split('-')
  const select=(name,title,values,index)=>`<label>${title}<select name="${name}">${values.map((s,i)=>`<option value="${i}" ${i===+index?'selected':''}>${esc(s)}</option>`).join('')}</select></label>`
  panel('Edit options','edit',`<div id="ck8-current"></div>
   <form class="ck8-fields" id="ck8-options">${opt.metal.length>1?select('metal','Base metal',opt.metal,metal):''}${select('finish','Finish color',opt.finish,finish)}</form>
   <p class="ck8-note" id="ck8-merge"></p>`,
   `<div id="ck8-updated" aria-live="polite"></div><button class="cta" type="submit" form="ck8-options">Update bag ${I.Check}</button>`,'bag')
  const f=$('ck8-options')
  const selection=()=>skuKey13(id,f.elements.metal?.value||metal,f.elements.finish.value)
  const refresh=()=>{
   const k=selection(),next=orderable42(k)
   if(!next)return showBag()
   $('ck8-current').innerHTML=`<div class="ck8-row">${photo(next,k)}<div class="ck8-item"><b>${esc(p.name)}</b><p>${n} × ${cash(next.price)}</p><p>${esc(next.option)}</p>${bagSpecs22(next)}</div></div>`
   $('ck8-merge').textContent=k!==key&&cart[k]?'Matching pieces will be combined into one line.':''
   $('ck8-updated').innerHTML=line('Updated subtotal',cash(costs().subtotal/100+(next.price-sku.price)*n)+' USD','ck8-total')
  }
  refresh()
  f.onchange=refresh
  f.onsubmit=e=>{
   e.preventDefault()
   const k=selection()
   if(!orderable42(k)||!cart[key])return showBag()
   // Replace this SKU in its original position. If the new SKU exists, preserve both quantities.
   const next={}
   for(const [old,num] of Object.entries(cart)){
    const newKey=key===old?k:old
    next[newKey]=(next[newKey]||0)+num
   }
   cart=next;save()
   picked6[id]=k.split('-').slice(1).map(Number)
   if(viewer&&page.id===id&&typeof syncSku8==='function')syncSku8(id)
   backTo('bag')
  }
 }
 function expressSummary(){
  const sku=skuFor(order.key)
  return `<div class="ck8-row ck8-mini quick36">
    ${photo(sku,order.key)}<div class="ck8-item">
    <div class="ck8-line"><b>${esc(sku.p.name)}</b><strong>${cash(sku.price)}</strong></div>
    <p>${esc(sku.option)}</p>${bagSpecs22(sku)}
    <div class="quickTools42"><small>1 piece${count()?' · Bag separate':''}</small>
    ${act('quickBag',I.ShoppingBag+' Add to Bag','expressBag42',order.key)}</div></div>
   </div>
   <div class="quickRates42"><b>U.S. delivery</b><small>Sample dates &amp; rates</small></div>
   ${carriers()}
   <div class="expressEstimate37" id="ck37-estimate" aria-live="polite">${expressEstimate37()}</div>`
 }
 // Use the review's sample rates, dates and tax. ZIP identifies the destination,
 // and does not imply that we have obtained a live carrier or tax quote.
 function expressEstimate37(){
  const {shipping,tax,total}=costs()
  return `<div><span>${cash(shipping/100)} shipping · ${usd(tax)} tax</span></div>
   <div><span>Est. total</span><strong>${usd(total)} USD</strong></div>`
 }
 function zipNote37(){
  if(!isZIP(order.guest.zip))return ''
  const {rates,total}=costs()
  return `Est. to ${order.guest.zip} · ${eta9(rates[order.method])} · ${usd(total)} total`
 }
 function updateEstimate37(){
  if(!order.key)return
  $('ck37-estimate').innerHTML=expressEstimate37()
  // The summary can be off-screen while typing on a phone.
  $('ck37-zip-note').textContent=zipNote37()
 }
 function address(){
  if(!order.key&&!count())return showBag()
  const input=(name,title,type='text',optional=false)=>`<label>${title}<input name="${name}" autocomplete="off" type="${type}" value="${esc(order.guest[name]||'')}" ${optional?'':'required'} ${name==='zip'?'inputmode="numeric" maxlength="10" pattern="[0-9]{5}(-[0-9]{4})?" title="Use a five-digit ZIP or ZIP+4"':'maxlength="120"'}></label>`
  panel(order.key?'Buy Now':'Guest checkout','address',`${wizard(0)}
   ${order.key?expressSummary():''}
   <div class="ck8-banner"><span>Preview only. Use fictional details.</span>${act('sample','Use sample address')}</div>
   <form class="ck8-fields" id="ck8-address" autocomplete="off">
    ${input('email','Email','email')}${input('name','Full name')}
    ${input('street','Street address')}${input('apt','Apt, suite, etc. (optional)','text',true)}
    ${input('city','City')}<div class="ck8-pair">
     <label>State<select name="state" autocomplete="off" required><option value="">Select</option>${states.map(s=>`<option ${s===order.guest.state?'selected':''}>${s}</option>`).join('')}</select></label>
     ${input('zip','ZIP code')}
    </div>
    <p class="ck8-note">${I.Truck} US street addresses only. No PO boxes, APO or FPO.</p>
   </form>`,
   `${order.key?'<div id="ck37-zip-note" role="status">'+zipNote37()+'</div>':''}<button type="submit" class="cta" form="ck8-address">Review order ${I.ArrowRight}</button>`,order.key?'piece':'bag')
  if(order.key)wireRates()
  const f=$('ck8-address')
  f.oninput=e=>{
   e.target.setCustomValidity('')
   if(e.target.name){order.guest[e.target.name]=e.target.value;order.addressReady=false}
   if(e.target.name==='zip')updateEstimate37()
  }
  f.onchange=f.oninput
  f.onsubmit=e=>{
   e.preventDefault()
   const next={}
   for(const field of f.elements){
    if(!field.name)continue
    const value=field.value.trim()
    if(field.required&&!value){
     field.value='';field.reportValidity();return
    }
    if(['street','apt','city'].includes(field.name)&&/\b(?:p(?:ost)?[\s.]*o(?:ffice)?[\s.]*box|[af]po|[af]\.p\.o)\b/i.test(value)){
     field.setCustomValidity('Use a US street address. PO boxes, APO and FPO are not supported.')
     field.reportValidity()
     return
    }
    next[field.name]=value
   }
   order.guest=next;order.addressReady=true
   review()
  }
 }
 function destination(){
  return `<div class="ck8-destination">
    <div class="ck8-line"><b>Ship to</b>${act('address','Edit','ck8-link','','Edit address')}</div>
    <p>${esc(order.guest.name)} · ${esc(order.guest.email)}<br>${esc([order.guest.street,order.guest.apt,order.guest.city].filter(Boolean).join(', '))}, ${esc(order.guest.state)} ${esc(order.guest.zip)}</p>
   </div>`
 }
 const amounts=(inBag=false)=>{
  const {subtotal,shipping,tax,rates}=costs()
  const label=inBag?'Sample shipping · '+rates[order.method].name:'Sample shipping'
  return `<div class="ck8-amounts">${line('Subtotal',usd(subtotal))}${line(label,usd(shipping))}${line('Sample tax (8%)',usd(tax))}</div>`
 }
 const totalLine=()=>line('Est. total',usd(costs().total)+' USD','ck8-total')
 function review(){
  if(!order.key&&!count())return showBag()
  if(!order.addressReady)return address()
  panel('Guest checkout','review',`${wizard(1)}
   <div class="ck8-line ck10-heading">${order.key?'<b>Buy Now · 1 piece</b>':`<b>Your bag (${count()})</b>${act('bag','Edit','ck8-link','','Edit bag')}`}</div>
   ${rows(true)}${destination()}
   <div class="ck10-carriers"><h3>Estimated arrival</h3>${carriers()}</div>
   <p class="ck8-note">Sample dates include 1–2 business days to ship.</p>
   <div id="ck8-costs">${amounts()}</div>`,
   `<div id="ck8-total" aria-live="polite">${totalLine()}</div><p class="ck8-note">No order will be placed or payment taken.</p>${act('complete','Simulate payment '+I.Check,'cta')}`,'address')
  wireRates()
 }
 function complete(){
  if(!order.addressReady||(!order.key&&!count())||modal.dataset.ck8Page!=='review'||!modal.open)return
  const receipt=`${rows(true)}${amounts()}${totalLine()}`
  if(order.key)order.receipt=receipt
  else{cart={};save()}
  clearGuest()
  confirmation(receipt)
 }
 function confirmation(receipt){
  panel('Preview complete','done',`<div class="ck8-empty">${I.CircleCheck}<h3>Checkout demo complete</h3><p>No order was placed, no payment was taken and no email was sent.</p></div>${receipt}`,
  order.key?'<button type="button" class="cta" data-act="close">Back to the piece</button>':`<a class="cta" href="#home">Back to the store ${I.ArrowRight}</a>`)
 }
 modal.addEventListener('click',e=>{
  const view=e.target.closest('[data-ck8-view]')?.dataset.ck8View
  if(view&&cart[view]&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
   const [id,metal='0',finish='0']=view.split('-')
   if(options6[id]){
    picked6[id]=[+metal,+finish]
    if(viewer&&page.id===id&&typeof syncSku8==='function')syncSku8(id)
   }
   return
  }
  const b=e.target.closest('[data-ck8]')
  if(!b)return
  const {ck8,sku}=b.dataset
  if(order.key&&!['piece','address','sample','complete','quickBag'].includes(ck8))return
  switch(ck8){
   case 'quickBag':quickBag42(sku);break
   case 'piece':
    if(state()?.express)history.go(-1)
    else modal.close()
    break
   case 'later':{
    if(!cart[sku])return
    later={key:sku,n:cart[sku]}
    held[sku]=(held[sku]||0)+cart[sku]
    delete cart[sku];save();storeLater();showBag()
    break
   }
   case 'undoLater':{
    if(later)moveBack(later.key,later.n)
    break
   }
   case 'plus':case 'minus':case 'remove':qty(ck8,sku);break
   case 'edit':edit(sku);break
   case 'bag':backTo('bag');break
   case 'start':{
    const zip=$('ck9-zip')
    if(zip&&zip.value&&!isZIP(zip.value)){zip.reportValidity();break}
    later=null;address();break
   }
   case 'address':backTo('address');break
   case 'sample':
    for(const [k,v] of Object.entries(example)){
      const input=$('ck8-address').elements.namedItem(k)
      input.value=v
      input.setCustomValidity('')
    }
    order.guest={...example};order.addressReady=false
    updateEstimate37()
    b.textContent='Sample filled ✓'
    break
   case 'complete':complete();break
  }
 })
 modal.addEventListener('close',()=>{if(!modal.open)later=null})
 addEventListener('storage',e=>{
  if(e.key===laterKey){
   held=restore(e.newValue);later=null;refreshLater()
   if(modal.open&&modal.classList.contains('panel-cart8')&&['bag','empty'].includes(modal.dataset.ck8Page))showBag()
   return
  }
  if(e.key!==storageKey)return
  const next=restore(e.newValue)
  if(JSON.stringify(next)===JSON.stringify(cart))return
  cart=next;later=null;badges()
  if(!order.key&&modal.open&&modal.classList.contains('panel-cart8'))backTo('bag')
 })
 return {save,showBag,pop,closed,laterRows,moveBack,forgetLater,express}
})()
function expressCheckout36(key){return checkout8.express(key)}
function saveCart8(){checkout8.save()}
function bag(review=false){checkout8.showBag(review)}

function checkoutPop9(){return checkout8.pop()}
function checkoutClosed9(){return checkout8.closed()}
function laterRows9(){return checkout8.laterRows()}
function moveBack9(key){return checkout8.moveBack(key)}
function forgetLater9(key){return checkout8.forgetLater(key)}
