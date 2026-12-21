const contactPrompt6=p=>'Hi! Could you quote the '+p.name+'?'
// Keep the displayed reference size and metal together. An unselected range
// never expresses a preference for either material.
function inquiry20(p,question='',modified=false){
 const t=chosenTier13(p)
 const prices=p.tiers.map(t=>t.price)
 const cost=t?t.metal+' with moissanite · '+cash(t.price)+(t.demo?' (demo estimate)':''):
  cash(Math.min(...prices))+'–'+cash(Math.max(...prices))+' (demo range)'
 const ask=question?'Hi! I’m looking at the '+p.name+'. '+question:
  modified?'Hi! Could you quote a variation of the '+p.name+'?':
  t?'Hi! Could you confirm the total and timing for the '+p.name+'?':contactPrompt6(p)
 return [ask,(modified?'Sample · ':'')+p.basis,cost].join('\n')
}
// Contact drafts carry a preview reference; share and source links stay separate.
function productCode35(p){return '#'+p.id.toUpperCase()}
function viewLabel35(key){
 if(!key||key==='photo')return ''
 if(/^photo[1-9]\d*$/.test(key))return 'photo '+key.slice(5)
 return ({video:'video',wear:'try-on (AI preview)',bench:'stone setting (AI preview)',sketch:'sketch (demo)',study:'3D illustration (demo)'})[key]||''
}
function askCustom35(p,key=''){
 const t=chosenTier13(p),view=viewLabel35(key)
 const material=t?' in '+t.metal+' + moissanite':''
 return 'Hi! Could you quote '+p.name+material+' and let me know how long it takes?'+(view?' ('+view+')':'')
}
function quoteView24(p){
 if(typeof viewer==='undefined'||!viewer?.ids||viewer.review||viewer.orders||
    viewer.ids[viewer.index]!==p.id||page?.id!==p.id)return ''
 return currentKey21()||''
}
function mediaRef24(p,key){
 if(!key||typeof media==='undefined')return ''
 const row=media[p.id]
 const n=key==='photo'?1:/^photo[1-9]\d*$/.test(key)?Number(key.slice(5)):0
 const src=key==='video'?row?.video:n?row?.images[n-1]:''
 return src?.startsWith('https://img.3654u.top/c365/')?src:''
}
function productRef24(p){return productCode35(p)}
function stockReference24(p){
 const size=({r1:'2 in',s8:'20″ × 3 mm'})[p.id]
 const option=selectedOption10(p.id)
 const material=({h6:'Brass · Moissanite',s8:'Moissanite',s7:'Silver'})[p.id]
 const selected=[size,option,material].filter(Boolean).join(' · ')
 const price=(needsMetal18(p.id)?'From ':'')+cash(skuFor(selectedKey6(p.id)).price)
 return {selected,price}
}
function stockPrompt24(p,question){
 const {selected,price}=stockReference24(p)
 const scope=p.id==='h6'?' · pendant only':''
 return `Hi! I’m looking at the ${p.name} (${selected}) · ${price}${scope}. ${question}`
}
// Direct link for someone who likes a stock piece but needs a different fit.
function readyReply24(p){
 const change=p.id==='r9'?'another ring size':'a different length'
 return privateText20(p,'Could you quote '+change+' and let me know how long it would take?')
}
// An SMS from a comment never carries an unsent public draft, budget or date.
function privateText20(p,question=''){
 const tier=chosenTier13(p)
 const plain=p.kind==='custom'?(question?'Hi! I’m looking at '+p.name+(tier?' in '+tier.metal+' + moissanite':'')+'. '+question:askCustom35(p)):stockPrompt24(p,question||'Can you confirm the fit and delivery date?')
 const text=typeof addContext21==='function'?addContext21(p,plain):plain
 return igURL('text',joinMessage6(text,productRef24(p)),igAppleMobile(navigator))
}
// Always read the active selection. A restored draft must not select a material.
function quoteReference13(p){
 if(p?.kind!=='custom'||typeof chosenTier13!=='function')return ''
 const tier=chosenTier13(p)
 if(!tier)return ''
 const estimate=tier.demo?'Demo estimate':'Estimate'
 return `${tier.metal} + moissanite · ${estimate} ${cash(tier.price)}`+(p.basis?` (${p.basis})`:'')
}
const joinMessage6=(prompt,ref)=>ref?prompt+(ref.startsWith('#')?' ':'\n\n')+ref:prompt
const quickBudgets9=['Open to suggestions','Under $500','$500–$999','$1,000–$2,499','$2,500 or more']
const todayForQuote9=()=>{
 const d=new Date()
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
const usableDate9=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&d>=todayForQuote9()&&!isNaN(Date.parse(d))?d:''
const dueLabel9=d=>new Date(d+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})
// Session only. Store neither files nor contact details. Keep a tab-local fallback for file previews.
const draftsCache9=new Map()
function quoteCache9(key,value){
 const name='365d4u:preview-v40:quotes:'+key
 if(arguments.length===1){
  if(draftsCache9.has(name))return draftsCache9.get(name)
  try{return JSON.parse(sessionStorage.getItem(name))}catch{return null}
 }
 draftsCache9.set(name,value)
 try{if(value===null)sessionStorage.removeItem(name);else sessionStorage.setItem(name,JSON.stringify(value))}catch{}
}
function quickOptions9(key,topic=''){
 const q=quoteCache9('quick:'+key)||{}
 const change=typeof q.change==='string'?q.change.slice(0,160):''
 const intent=['timing','custom options','budget'].includes(topic.toLowerCase())?topic.toLowerCase():'pricing'
 return {intent,change,budget:quickBudgets9.includes(q.budget)?q.budget:'',due:usableDate9(q.due)}
}
function storeOptions9(key,q){
 // Only customer inputs carry across entry points. The route supplies the prompt.
 quoteCache9('quick:'+key,q?{change:q.change,budget:q.budget,due:q.due}:null)
}
// The customer owns a single sharing choice per piece for this tab. A saved
// draft without a choice starts private. A fresh entry displays the checkbox.
function shareChoice39(key,q=quickOptions9(key)){
 const saved=quoteCache9('share39:'+key)
 return typeof saved==='boolean'?saved:!hasChanges11(q)
}
function setShare39(key,value){quoteCache9('share39:'+key,!!value)}
function compactAsk29(p){return askCustom35(p,quoteView24(p))}
function quickText9(p,order,q){
 const idea=q.change.trim()
 const ask=order?`Hi! How much would a piece like the ${order.title} cost?`:compactAsk29(p)
 const detail=idea?'My idea — '+idea+(/[.?!…]$/.test(idea)?'':'.'):q.intent==='custom options'?'What can I customize?':''
 const budget=q.budget==='Open to suggestions'?'I’m open to budget suggestions.'
  :q.budget?`My budget is ${q.budget==='Under $500'?'under $500':q.budget}.`
  :q.intent==='budget'?'Could you suggest a few price points?':''
 const timing=q.due?`Could it arrive by ${dueLabel9(q.due)}?`
  :order&&q.intent==='timing'?'How long would it take?':''
 return [ask,[detail,budget,timing].filter(Boolean).join(' ')].filter(Boolean).join('\n')
}
function hasChanges11(q){
 return !!(q.change.trim()||q.budget||q.due)
}
function budgetChoices12(q){
 const choices=[...quickBudgets9.slice(1),quickBudgets9[0]]
 return `<div class="budget12" id="budget12" role="group" aria-labelledby="budgetTitle12">
 <div id="budgetTitle12">Budget <small>(optional)</small></div>
 ${choices.map(b=>`<button type="button" data-budget12="${esc(b)}" aria-pressed="${q.budget===b}">${esc(b)}</button>`).join('')}
 </div>`
}
// Keep one free-text request per piece, even when the design calls for a number.
function personalization18(p,order){
 if(order){
  const examples={CD26JUL1393:'My initials in rose gold color',CD26JUL0111:'Swap the plane for my initials',CD25JAN657:'A star instead of the bear',CD26JUL1308:'Letter J with the same wings'}
  return ['Add details','What would you change?',examples[order.id]||'A different size or color']
 }
 if(p?.family==='Names'){
  const example=p.cat==='Chains'?'JAYDEN · 20″':p.id==='h22'?'Sofia in cursive, 2 inches wide':'MIA in script'
  return ['Add your name','Name and style',example]
 }
 if(p?.family==='Initials')return ['h23','h44'].includes(p.id)
  ?['Add your initial','Letter and style','M · 2″ · rose gold tone']
  :['Add your initials','Initials and style',p.id==='h48'?'MK with the same snake':'AJ in Old English']
 if(p?.family==='Numbers')return ['Choose your number','Number and style',p.id==='h45'?'7 with the same flowers':'23 in red and blue']
 if(p?.family==='Photos')return ['Use your photo','Photo details',p.id==='h10'?'A portrait with the name Mia':'A portrait with a floral border','photo']
 if(p?.id==='h43')return ['Describe your logo','Logo details','My team logo on a 2″ pendant','logo']
 const example=({Rings:'US size 7 in silver',Chains:'20″ long with wider links',Bracelets:'7″ long in a rose gold tone',Earrings:'A smaller pair of studs'})[p?.cat]
 return ['Add your idea','Design idea',example||'A different size, color or motif']
}
function editorTitle18(q,order,action){
 return (q.intent!=='budget'&&q.budget)||q.due||(!order&&q.change.trim())?'Edit details':action
}
function quickEditor11(q,key,order,message,more,folded=false,personal=personalization18(null,order)){
 const [action,label,example,art]=personal
 const idea=`<label class="idea10">${label} <small>(optional)</small><input type="text" class="field" id="idea10" maxlength="160" placeholder="e.g. ${esc(example)}" autocomplete="off" value="${esc(q.change)}"></label>`
 const direct=q.intent==='budget'
 const note=order?'Budget or date':direct?'Optional · Date':folded?'(optional)':'Optional · Budget or date'
 const hint=art?`Attach your ${art} in the app before sending.`:''
 const select=`<label><span id="budgetVisible9">${esc(q.budget||'Budget')}</span>${I.ChevronDown}
 <select id="quickBudget9" aria-label="Budget in USD (optional)"><option value="">Any budget</option>${quickBudgets9.map(b=>`<option${b===q.budget?' selected':''}>${esc(b)}</option>`).join('')}</select></label>`
 return `<div class="quickOptions9" id="quickOptions9">
 ${direct?budgetChoices12(q):''}
 ${order?idea:''}
 ${folded?'':`<div class="prompt11">${I.MessageCircle}<p id="quickPrompt9" aria-live="polite">${esc(message)}</p></div>`}
 <details class="options10" id="options10"${['timing','custom options'].includes(q.intent)?' open':''}>
 <summary><span id="addTitle10">${editorTitle18(q,order,action)}</span>${folded?`<small id="note20">${esc(noteSummary20(q))}</small>`:`<small>${note}</small>`}${I.ChevronDown}</summary>
 ${order?'':idea}
 ${hint&&!folded?`<p class="fileNote18">${hint}</p>`:''}
 ${order?'':`<p class="changeNote18" id="changeNote18" role="status"${q.change.trim()?'':' hidden'}>Changes may affect the price. We’ll confirm your quote.</p>`}
 <div class="quickRow9">
 ${direct?'':select}
 <label><span id="dueVisible9">${q.due?dueLabel9(q.due):'Need it by'}</span>${I.ChevronDown}
 <input type="date" aria-label="Need it by (optional)" id="quickDue9" min="${todayForQuote9()}" value="${q.due}"></label>
 </div>
 <div class="quickMeta9"><p id="quickHint9" role="status"></p><button type="button" id="quickClear9"${!hasChanges11(q)?' hidden':''}>Reset</button></div>
 ${folded?`<details class="preflightFloat"><summary>Preview message ${I.ChevronDown}</summary>
 <div class="prompt11">${I.MessageCircle}<p id="quickPrompt9" aria-live="polite">${esc(message)}</p></div>
 </details>`:''}
 ${more}</details></div>`
}
function channels8(body,subject,brief=false,photo=false,reference=''){
 const ios=igAppleMobile(navigator)
 const links=Object.entries(supportContact).map(([key,ch])=>{
  const url=igURL(key,body,ios,subject), label=key==='text'?'Message Us':ch.name
  return `<a data-quick-channel="${key}" href="${esc(url)}" class="via6 ${key}" aria-label="${label}" title="${esc(ch.address)}" target="${key==='wa'?'_blank':'_top'}" rel="noreferrer noopener nofollow" referrerpolicy="no-referrer"><span>${ch.mark}</span>${label}</a>`
 }).join('')
 if(reference)return `<div class="channels6" role="group" aria-label="Contact options">${links}</div>
 <p class="local6">${reference} included · Review and send in your app.</p>`
 return `<div class="reply9">Sample reply time · within 1 business day</div><div class="team8">365D4U · Custom365D</div>
 <div class="channels6" role="group" aria-label="${brief?'Contact us with this brief':'Contact options'}">${links}</div>
 <p class="local6">${photo?'Attach your photo in the app before sending.':brief?'Brief included. Review and send in your app.':'Review and send in your app.'}</p>`
}
function helpContacts8(){
 return `<details class="contactFallback8"><summary>Can’t open your app? ${I.ChevronDown}</summary>
 <dl>${Object.values(supportContact).map(ch=>`<div><dt>${ch.name}</dt><dd>${esc(ch.address)}</dd></div>`).join('')}</dl></details>`
}
// A deposit in this prototype only previews a confirmation. No checkout,
// order, gateway, network request or persistent payment state is involved.
function depositAmount19(p){
 return p?.kind==='custom'&&[50,100].includes(p.dep)?p.dep:0
}
function noteSummary20(q){
 return [q.change.trim(),q.budget,q.due?dueLabel9(q.due):''].filter(Boolean).join(' · ')||'Optional'
}
function consult8(p,custom,prompt,caption,topic='',order=null,restore=null){
 const key=order?'order-'+order.id:p.id,who=order?order.title:p.name,url=order?orderRef24(order):productRef24(p)
 const q=custom?quickOptions9(key,topic):null
 const altKey=topic==='alternative'?'fit:'+p.id+':'+selectedOption10(p.id):''
 const alt=altKey&&quoteCache9(altKey)
 let change=typeof alt==='string'?alt.slice(0,100):''
 const fitExample={r9:'e.g. US size 7 in white gold color',r1:'e.g. 1.5 inches in rose gold color',h6:'e.g. 2 inches in white gold color',s7:'e.g. 6.5 inches, clear stones',s8:'e.g. 18 inches in rose gold color'}
 const showPrices=custom&&!order
 let share38=!showPrices||shareChoice39(key,q)
 const focusBudget39=showPrices&&q.intent==='budget'
 if(focusBudget39)q.intent='pricing'
 const resume=!order&&typeof matchingBrief9==='function'?matchingBrief9(p.id):null
 const subject='365D4U · '+who
 const leadTime='3–4 weeks to make, plus shipping'
 const subtitle=custom?(!p?.tiers?.length&&p?.estimate?.length?pInfo(p)+' · ':'')+leadTime:caption
 const identity=order?`<div class="identity6">${order.photo?`<img alt="" src="${esc(order.photo)}">`:''}<div><strong>${esc(who)}</strong><small>${leadTime}</small></div></div>`:identity6(p,subtitle)
 const getText=()=>{
  const base=custom?(share38?quickText9(p,order,q):compactAsk29(p)):change.trim()?prompt+' I’d like '+change.trim().replace(/[.?!]+$/,'')+'.':prompt
  return !custom&&typeof addContext21==='function'?addContext21(p,base):base
 }
 const body=()=>joinMessage6(getText(),url)
 const personal=personalization18(p,order)
 const links=()=>showPrices?quoteActions35(p,body(),subject,personal[3]):channels8(body(),subject,false,personal[3],order?'Order reference':'Piece reference')
 const briefAction=resume?.mode==='bundle'?'Continue combined design':resume?.reviewed?'Review &amp; include my design brief':'Continue my design brief'
 const brief=resume?`<button type="button" data-resume-brief8="${p.id}" class="resume8">${I.FileText} ${briefAction} ${I.ChevronRight}</button>`:''
 const more=`
 ${custom&&!order&&!(resume?.ids.length===1&&resume.mode==='piece')?`<button class="line6" data-act="quote:${p.id}">${I.PencilLine} Start a design brief ${I.ArrowUpRight}</button>`:''}
 <button class="line6" data-act="instagram">${instaMark} Order or chat with ${legacyIG31}? ${I.ArrowUpRight}</button>`
 if(showPrices)quoteSheet19(p,quickEditor11(q,key,order,body(),'',true,personal),links(),brief,q,more,restore,share38,topic,body())
 else openPanel(key,custom?'message':'ask',order||custom?'Get a Quote':'Message Us',`<div class="scroll6 consult8 quickSheet9 quickSheet10 quickSheet11 quickSheet12">
 ${identity}
 ${custom&&!order&&!showPrices?'<p class="terms14">No payment needed for a quote.</p>':''}
 ${altKey?`<label class="askFit9">Size or color you’d like <small>(optional)</small><input id="fitChoice9" class="field" autocomplete="off" maxlength="100" type="text" value="${esc(change)}" placeholder="${fitExample[p.id]||'Describe your preferred size or finish'}"></label>`:''}
 ${custom?quickEditor11(q,key,order,getText(),more,showPrices,personal):`<div class="prompt11">${I.MessageCircle}<p id="quickPrompt9" aria-live="polite">${esc(getText())}</p></div>${more}`}
 ${brief}
 </div>
 <div class="consultDock8 contactDock10 contactDock12" id="quickDock9">${links()}${helpContacts8()}</div>`)
 if(typeof $!=='function')return
 // Keep the anchors mounted, even when a tap triggers a field's change event.
 const targets=$('quickDock9').querySelectorAll('[data-quick-channel]')
 const refreshMessage=()=>{
  const text=getText(),message=joinMessage6(text,url)
  $('quickPrompt9').textContent=showPrices?message:text
  if(showPrices){
   const preview=$('outgoing39')
   if(preview)preview.textContent=message
   refreshSheet38(p,q,share38)
  }
  for(const link of targets)link.href=igURL(link.dataset.quickChannel,message,igAppleMobile(navigator),subject)
 }
 if(showPrices){
  $('quoteChoices16').onchange=refreshMessage
  const include=$('include38')
  if(include)include.onchange=()=>{share38=include.checked;setShare39(key,share38);refreshMessage()}
  refreshSheet38(p,q,share38)
  if(focusBudget39)editOptions39(p,true)
 }
 if(altKey){
  const fit=$('fitChoice9')
  fit.oninput=()=>{
   change=fit.value
   quoteCache9(altKey,change.trim()?change:null)
   refreshMessage()
  }
 }
 if(!q)return
 const direct=q.intent==='budget',budget=direct?null:$('quickBudget9'),due=$('quickDue9'),clear=$('quickClear9')
 const choices=direct?$('budget12').querySelectorAll('[data-budget12]'):[]
 const idea=$('idea10')
 function update(fields=[]){
  if(showPrices)setShare39(key,share38)
  for(const b of choices)b.setAttribute('aria-pressed',b.dataset.budget12===q.budget)
  refreshMessage()
  if(budget)$('budgetVisible9').textContent=q.budget||'Budget'
  $('dueVisible9').textContent=q.due?dueLabel9(q.due):'Need it by'
  $('addTitle10').textContent=editorTitle18(q,order,personal[0])
  if(!order)$('changeNote18').hidden=!q.change.trim()
  clear.hidden=!hasChanges11(q)
  if(showPrices)$('note20').textContent=noteSummary20(q)
  $('quickHint9').textContent=(due.validity.rangeUnderflow||due.validity.badInput)?'Choose today or later to include a date.':''
  storeOptions9(key,clear.hidden?null:q)
  if(!order&&fields.length&&share38)syncFromQuick10(key,q,fields)
  if(showPrices)refreshFloating(p)
 }
 for(const b of choices)b.onclick=()=>{
  q.budget=q.budget===b.dataset.budget12?'':b.dataset.budget12
  update(['budget'])
 }
 if(budget)budget.onchange=()=>{q.budget=budget.value;update(['budget'])}
 due.oninput=due.onchange=()=>{q.due=usableDate9(due.value);update(['due'])}
 idea.oninput=()=>{q.change=idea.value;update(['change'])}
 clear.onclick=()=>{
  const fields=['budget','due','change'].filter(k=>q[k])
  if(budget)budget.value=''
  q.budget='';due.value=q.due='';idea.value=q.change=''
  update(fields)
 }
}
function message6(p,topic=''){
 if(p.kind!=='custom')return
 consult8(p,true,'','',topic)
}
function orderContact9(o){
 if(!o?.id||!o.title||!o.url)return
 consult8(null,true,'','','',o)
}
function askPiece8(p,topic=''){
 if(p.kind!=='ready')return
 const sku=skuFor(selectedKey6(p.id))
 if(!sku)return
 const question={
  'alternative':'Can you make this in a different size or color? Could you quote it and share the turnaround time?',
  'sizing':'Could you confirm its dimensions and help me check the fit?',
  'shipping':'When could it arrive, and what would shipping cost?',
  'materials':p.id==='r1'?'Which stones are set in this pendant? Does it come with a chain?':p.id==='h6'?'Could you confirm the metal, finish and stones? Is a chain included?':'Could you confirm the metal, finish and stones used in this piece?',
  'returns':'What are the return and exchange options for this piece?'
 }[String(topic).toLowerCase()]||'Could you confirm the size and estimated delivery date?'
 const {selected,price}=stockReference24(p)
 consult8(p,false,stockPrompt24(p,question),`${price} · ${selected}`,String(topic).toLowerCase())
}
function previewAddress6(id){
 const base=typeof location!=='undefined'&&/^https?:$/.test(location.protocol)
  ?location.origin+location.pathname:'./365D4U.html'
 return base+'#watch/'+id
}
function share6(p){
 const preview=inViewer28(withView21(previewAddress6(p.id)+tierSuffix14(p,''))),product=productURL[p.id]
 const line='Take a look at '+p.name+' by 365D4U.'
 const native=typeof navigator.share==='function'&&isSecureContext
 const typeURL=key=>key==='product'?product:preview
 let selected='preview'
 const shortLink=()=>typeURL(selected)
 openPanel(p.id,'share','Share this piece',`<div class="scroll6">${identity6(p)}
 <div class="shareTabs6" aria-label="Choose which link to share">
 <button data-share-to="preview" aria-pressed="true">Preview link</button><button data-share-to="product" aria-pressed="false">Product link</button></div>
 <p class="scopeNote6" id="scope6"></p>
 <div class="linkBox6"><input type="text" readonly id="shareURL6" aria-label="Share link"><button id="copy6">${I.Copy} Copy</button></div>
 <div id="copyStatus6" role="status" aria-live="polite"></div>
 <div class="channels6" id="shareChannels6"></div>
 ${native?`<button class="line6" id="native6">${I.Share} More sharing options ${I.ChevronRight}</button>`:''}</div>`)
 const urlEl=$('shareURL6'),stat=$('copyStatus6')
 const showLinks=()=>{
  urlEl.value=shortLink()
  stat.textContent=''
  $('scope6').textContent=selected==='preview'?'Opens this exact view on the same Wi-Fi.':'Opens the product on the Medusa development site.'
  $('copy6').innerHTML=I.Copy+' Copy'
  for(const btn of modal.querySelectorAll('[data-share-to]'))btn.setAttribute('aria-pressed',btn.dataset.shareTo===selected)
  const q=igEncode(joinMessage6(line,shortLink()))
  const links={text:'sms:'+(igAppleMobile(navigator)?'&':'?')+'body='+q,wa:'https://wa.me/?text='+q,email:'mailto:?subject='+igEncode('365D4U · '+p.name)+'&body='+q}
  $('shareChannels6').innerHTML=Object.entries(supportContact).map(([key,ch])=>`<a class="via6 ${key}" aria-label="Share via ${ch.name}" rel="noreferrer noopener nofollow" target="${key==='wa'?'_blank':'_top'}" href="${esc(links[key])}"><span>${ch.mark}</span>${ch.name}</a>`).join('')
 }
 for(const btn of modal.querySelectorAll('[data-share-to]'))btn.onclick=()=>{selected=btn.dataset.shareTo;showLinks()}
 showLinks()
 urlEl.onclick=()=>urlEl.select()
 $('copy6').onclick=async()=>{
  const value=shortLink()
  let copied=false
  if(navigator.clipboard?.writeText&&isSecureContext){
   try{await navigator.clipboard.writeText(value);copied=true}catch{}
  }
  if(!urlEl.isConnected||value!==shortLink())return
  if(!copied){
   urlEl.focus();urlEl.select();urlEl.setSelectionRange(0,value.length)
   try{copied=document.execCommand('copy')}catch{}
  }
  if(copied){$('copy6').innerHTML=I.Check+' Copied';urlEl.blur()}
  stat.textContent=copied?'Link copied.':'Select Copy from the highlighted link.'
 }
 if(native)$('native6').onclick=async()=>{
  try{await navigator.share({title:p.name+' | 365D4U',text:line,url:shortLink()})}
  catch(err){if(err.name!=='AbortError')stat.textContent='Please copy the link to share this piece.'}
 }
}
