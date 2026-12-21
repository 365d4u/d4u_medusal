const choice=new Set(), ideas=['h22','h23','h24','h14','h19','h6']
let draft=null
function changeSave(id){
 toggleSaved(id)
 if(!saved.has(id))choice.delete(id)
 else if(page.route==='saved')choice.add(id)
 if(page.route==='saved')refreshSaved()
 else savedFeedback(id)
}
function saveTile(p){
 const chosen=choice.has(p.id)
 if(proofs22.has(p.id))return proofTile22(p,chosen)
 return `<article class="savedTile${chosen?' picked':''}"><button class="selectRef" data-act="select:${p.id}" aria-pressed="${chosen}" aria-label="Select ${p.name}"><img src="${A[p.id]}" alt="${p.name}"><span>${I.Check}</span></button>
 <div><a href="#watch/${p.id}">${p.name}</a>${icon('like:'+p.id,'Heart','Remove '+p.name+' from saved','tinyHeart')}</div></article>`
}
function savedPage(){
 const held=laterRows9().length
 const later=page.id==='later'||(!page.id&&!saved.size&&held>0)
 const tab=(id,name,n,on)=>`<a href="#saved/${id}" ${on?'aria-current="page"':''}>${name} <span>${n}</span></a>`
 const tabs=`<nav class="savedTabs10" aria-label="Saved lists">${tab('favorites','Favorites',saved.size,!later)}${tab('later','Buy later',held,later)}</nav>`
 const empty=`<div class="laterEmpty10">${I.ShoppingBag}<p>Save items from your bag to buy later.</p><a href="#shop/ready" class="under">Shop ready to ship ${I.ArrowRight}</a></div>`
 return `<main class="savedPage saved10"><div class="head10"><h1>Saved</h1>${bareBack()}</div>${tabs}
 ${later?(held?waitingBag9():empty):favorites10()}</main>`
}
function favorites10(){
 const more=ideas.filter(id=>!saved.has(id))
 const ids=[...saved].reverse(),chosen=ids.filter(id=>choice.has(id))
 const actions=ids.length?`<div class="boardActions"><span id="chosenCount" role="status">${chosen.length?chosen.length+' selected':'Select pieces to ask about'}</span>${ids.length>1?`<button class="under" data-act="selectAll">${chosen.length===ids.length?'Deselect all':'Select all'}</button>`:''}</div>
 <div class="board">${ids.map(id=>saveTile(savedReference22(id))).join('')}</div>`:''
 const inspiration=more.length?`<div class="pickTitle"><span>${saved.size?'More inspiration':'Tap + to save your favorites'}</span><a href="#explore">Explore ${I.ArrowRight}</a></div>
 <div class="picker">${more.map(id=>`<button data-act="like:${id}" aria-label="Save ${item(id).name}"><div><img alt="" src="${A[id]}"><span>${I.Plus}</span></div>${item(id).name}</button>`).join('')}</div>`:''
 return actions+inspiration+(chosen.length?proofDock22(chosen):'')
}
function refreshSaved(){
 const y=scrollY
 if(page.route!=='saved')return
 document.querySelector('.savedPage').outerHTML=savedPage();badges()
 scrollTo({top:y,behavior:'instant'})
}
function selectRef(id){
 if(id==='all'){
  if(choice.size===saved.size)choice.clear()
  else saved.forEach(id=>choice.add(id))
 }else if(choice.has(id))choice.delete(id);else if(saved.has(id))choice.add(id)
 refreshSaved()
}
// Per-design drafts are confined to this tab. A reference photo is a reminder only.
const choicesForRef=['Overall style','Lettering','Shape','Stone setting','Metal color','Chain style']
const disclaimer=`<p class="previewNotice">Review your ideas before you choose how to contact us.</p>`
const optionList=(values,val)=>values.map(v=>`<option ${v===val?'selected':''}>${esc(v)}</option>`).join('')
const briefKey9=(d)=>(d.mode||'piece')+'-'+d.ids.slice().sort().join('-')
function draftIndex9(){
 const keys=quoteCache9('index')
 return Array.isArray(keys)?keys.filter(k=>typeof k==='string'&&/^(piece|bundle|studio|name)-[0-9a-z-]*$/.test(k)):[]
}
function loadBrief9(key){
 const d=quoteCache9('design:'+key)
 if(!d||!Array.isArray(d.ids)||d.ids.some(id=>!savedReference22(id))||!d.focus||briefKey9(d)!==key)return
 const val=(n,len)=>typeof d[n]==='string'?d[n].slice(0,len):''
 // A note copied from the quick editor is not a separately authored brief.
 // Never restore a copied value after the customer excludes their details.
 const linked39=Array.isArray(d.linked39)?d.linked39.filter(k=>['change','budget','due'].includes(k)):[]
 const hide39=d.mode==='piece'&&d.ids.length===1&&quoteCache9('share39:'+d.ids[0])===false
 const allowed=k=>!hide39||!linked39.includes(k)
 return {ids:d.ids.slice(),mode:d.mode,text:val('text',30),side:val('side',50),notes:val('notes',700),change:allowed('change')?val('change',160):'',
  budget:allowed('budget')&&quickBudgets9.includes(d.budget)?d.budget:'',due:allowed('due')?usableDate9(d.due):'',reviewed:!!d.reviewed,
  linked39:hide39?[]:linked39,
  file:d.file?'reference':'',focus:Object.fromEntries(d.ids.map(id=>[id,choicesForRef.includes(d.focus[id])?d.focus[id]:choicesForRef[0]]))}
}
// One-piece questions and briefs share only the fields the customer put on
// the quick sheet. Do not copy personal notes or a whole bundle into a quick link.
function syncFromQuick10(id,q,fields){
 const key='piece-'+id,d=loadBrief9(key)
 if(!d)return
 if(quoteCache9('share39:'+id)===false)return
 for(const k of fields)d[k]=q[k]
 d.linked39=[...new Set([...d.linked39,...fields])]
 quoteCache9('design:'+key,d)
}
function saveBrief9(d,reviewed=false){
 const key=briefKey9(d)
 const clean={...snapshotBrief8(d),mode:d.mode||'piece',file:d.file?'reference':'',reviewed}
 if(clean.mode==='piece'&&clean.ids.length===1){
  const id=clean.ids[0],q=quickOptions9(id)
  if(shareChoice39(id,q)){
   for(const k of ['budget','due','change'])if(q[k])q[k]=clean[k]||''
   storeOptions9(id,q)
  }
 }
 quoteCache9('design:'+key,clean)
 quoteCache9('index',[key,...draftIndex9().filter(k=>k!==key)])
}
function forgetBrief9(d){
 const key=briefKey9(d)
 if(d.mode==='piece'&&d.ids.length===1)storeOptions9(d.ids[0],null)
 quoteCache9('design:'+key,null)
 quoteCache9('index',draftIndex9().filter(k=>k!==key))
}
function matchingBrief9(id){
 const exact=id&&loadBrief9('piece-'+id)
 if(exact)return exact
 for(const key of draftIndex9()){
  const d=loadBrief9(key)
  if(d&&(!id||d.ids.includes(id)))return d
 }
}
function resumeDesign9(){
 const d=matchingBrief9()
 if(!d)return ''
 const label=d.ids.length?d.ids.map(id=>savedReference22(id).name).join(' + '):d.mode==='name'?'Name or initials':'Your custom idea'
 return `<button class="designPath resumeDesign9" data-resume-last9="true"><i>${I.FileText}</i><span><b>Continue your design</b><small>${esc(label)}</small></span>${I.ChevronRight}</button>`
}
function blankDesign9(ids,mode){
 return {ids,mode,focus:{},notes:'',change:'',budget:'',text:'',side:'',file:'',due:''}
}
function releasePicture9(){
 if(refURL)URL.revokeObjectURL(refURL)
 refURL=''
}
function startDesign(ids=[],mode='piece'){
 releasePicture9()
 const empty=blankDesign9([...new Set(ids)].filter(savedReference22),mode)
 const previous=loadBrief9(briefKey9(empty))
 draft=previous||empty
 if(!previous&&draft.ids.length===1&&mode==='piece'){
  const q=quickOptions9(draft.ids[0])
  if(shareChoice39(draft.ids[0],q)){
   draft.budget=q.budget;draft.due=q.due;draft.change=q.change
   draft.linked39=['budget','due','change'].filter(k=>!!q[k])
  }
 }
 editDesign(!!previous)
}
function briefReference13(id){
 const proof=proofs22.get(id)
 if(proof)return `<p>${esc(proof.category)} · ${esc(proof.detail)}</p>`
 const quote=quoteReference13(item(id))
 return quote?`<p>${esc(quote)}</p>`:''
}
function editDesign(restored=true){
 const d=draft,personal=d.mode==='name'||d.mode==='studio'||d.ids.some(id=>isLetter(savedReference22(id)))
 const story=d.mode==='studio'||d.ids.includes('h23')
 const refs=d.ids.map((id,n)=>{
  const p=savedReference22(id)
  return `<div class="briefItem"><img alt="${esc(p.name)}" src="${A[id]}"><div><b>${n+1}. ${p.name}</b>${briefReference13(id)}<label><span>Use its</span><select name="match-${id}" aria-label="Detail to use from ${p.name}">${optionList(choicesForRef,d.focus[id])}</select></label></div></div>`
 }).join('')
 const heading=d.mode==='studio'?'Make it yours':d.mode==='bundle'&&d.ids.length>1?'Combine into one design':'Design your piece'
 show(heading,`<form id="brief" class="brief" autocomplete="off"><div class="briefStatus9"><span id="statusBrief9" role="status">${restored?'Draft restored in this tab':'Autosaves in this tab'}</span><button type="button" id="clearBrief9">Clear draft</button></div>
 ${refs?`<h3>What do you like about ${d.ids.length===1?'this piece':'each piece'}?</h3>${refs}`:''}
 ${personal?`<label>${story?'Your initial':'Name or initials'}<input class="field" name="personal" autocomplete="off" maxlength="30" placeholder="${story?'e.g. R':'e.g. Mia or AJ'}" value="${esc(d.text)}"></label>`:''}
 ${story?`<label>Side text <small>(optional)</small><input class="field" name="side" autocomplete="off" maxlength="50" placeholder="A name, date or word" value="${esc(d.side)}"></label>`:''}
 ${d.change?`<label>Design idea<input class="field" name="change" maxlength="160" value="${esc(d.change)}"></label>`:''}
 <label>Design notes <small>(optional)</small><textarea class="field" name="notes" placeholder="${d.ids.length>1?'E.g. Mix the script from #1 with the stone setting from #2.':'Tell us about the size, finish or details you have in mind.'}" maxlength="700">${esc(d.notes)}</textarea></label>
 <label>Budget in USD<select class="field" name="budget"><option value="">Any budget</option>${optionList(quickBudgets9,d.budget)}</select></label>
 <label>Need it by <small>(optional)</small><input class="field" type="date" name="due" min="${todayForQuote9()}" value="${usableDate9(d.due)}"></label>
 <p class="timing9">${I.Truck}Allow 3–4 weeks for production, plus shipping. We’ll check your date.</p>
 <label class="refPick">Reference image <small>(optional)</small><small class="attach9">Preview here, then attach the photo in your messaging app.</small><input id="extraImg" class="srText" type="file" accept="image/png,image/jpeg,image/webp"><span>${I.ImagePlus} Choose a photo</span></label>
 <div id="fileArea"></div><div class="briefSubmit8"><p id="briefMsg" role="alert"></p>
 <button type="submit" class="cta">Review design brief ${I.ArrowRight}</button></div></form>`)
 const form=$('brief'),reset=$('clearBrief9')
 reset.onclick=()=>{
  if(!reset.dataset.armed){reset.dataset.armed='1';reset.textContent='Tap again to clear';return}
  releasePicture9()
  forgetBrief9(d)
  draft=blankDesign9(d.ids,d.mode)
  editDesign(false)
  $('statusBrief9').textContent='Draft cleared'
 }
 function track(){
  const data=new FormData(form)
  d.ids.forEach(id=>d.focus[id]=data.get('match-'+id))
  d.text=data.get('personal')||''
  d.side=data.get('side')||''
  d.notes=data.get('notes')||''
  if(d.linked39)d.linked39=d.linked39.filter(k=>d[k]===(data.get(k)||''))
  d.change=data.get('change')||''
  d.budget=data.get('budget')||''
  d.due=usableDate9(data.get('due'))
  delete reset.dataset.armed
  reset.textContent='Clear draft'
  $('statusBrief9').textContent='Draft saved in this tab'
  $('briefMsg').textContent=''
  saveBrief9(d)
 }
 form.oninput=form.onchange=e=>{if(e.target.id!=='extraImg')track()}
 $('extraImg').onchange=e=>{
  const f=e.target.files[0];if(!f)return
  if(!['image/png','image/webp','image/jpeg'].includes(f.type)){$('briefMsg').textContent='Please use a PNG, JPEG or WebP photo.';return}
  releasePicture9();d.file='reference';refURL=URL.createObjectURL(f);renderImage();track()
 }
 renderImage()
 $('brief').onsubmit=e=>{
  e.preventDefault()
  track()
  d.text=d.text.trim();d.side=d.side.trim();d.notes=d.notes.trim()
  if(!d.text&&!d.ids.length&&!d.notes&&!d.file){$('briefMsg').textContent='Add a name, a photo or a short description first.';return}
  reviewDesign()
 }
}
function clearImage(){
 releasePicture9()
 draft.file='';$('fileArea').innerHTML='';$('extraImg').value=''
 saveBrief9(draft)
}
function renderImage(){
 if(draft.file)$('fileArea').innerHTML=`${refURL?`<img alt="Local reference" src="${refURL}">`:I.ImagePlus}<small>${refURL?'Attach separately in your app.':'Photo reminder saved. Reattach in your app.'}</small><button type="button" data-act="clearImage">${I.X} Remove</button>`
}
function briefFields8(d){
 return [['Name or initials',d.text],['Side text',d.side],['Design idea',d.change],['Design notes',d.notes],['Budget (USD)',d.budget],['Need it by',d.due?dueLabel9(d.due):'']].filter(([,val])=>val)
}
function briefRefs13(d){
 return d.ids.map((id,i)=>[
  `${i+1}. ${savedReference22(id).name} — ${d.focus[id]}`,
  proofs22.has(id)?proofs22.get(id).category+' · '+proofs22.get(id).detail:quoteReference13(item(id)),
  proofs22.has(id)?proofLink22(proofs22.get(id)):productCode35(item(id))
 ].filter(Boolean).join('\n'))
}
function briefMessage8(d){
 const refs=briefRefs13(d)
 return ['Hi! Could you quote this design and share the turnaround time?',
  briefFields8(d).map(([label,val])=>label+' — '+val).join('\n'),
  d.due?'Can it arrive by that date?':'',
  d.file?'I have a reference photo to share separately.':'',
  refs.join('\n\n')].filter(Boolean).join('\n\n')
}
function snapshotBrief8(d){return {...d,ids:[...d.ids],focus:{...d.focus}}}
function reviewDesign(){
 const d=draft,body=briefMessage8(d)
 saveBrief9(d,true)
 const heading=d.ids.length===1?savedReference22(d.ids[0]).name:'Custom jewelry'
 openPanel(d.ids[0],'brief8','Your design brief',`<div class="scroll6 brief briefReview8">
 <div class="briefActions8"><b>Ready for a quote?</b><button data-act="editBrief">${I.PencilLine} Edit brief</button></div>
 ${d.ids.map((id,i)=>`<div class="briefItem"><img alt="${esc(savedReference22(id).name)}" src="${A[id]}"><div><b>${i+1}. ${esc(savedReference22(id).name)}</b><p>Use its ${esc(d.focus[id].toLowerCase())}</p>${briefReference13(id)}</div></div>`).join('')}
 <dl class="fields8">${briefFields8(d).map(([label,val])=>`<dt>${label}</dt><dd>${esc(val)}</dd>`).join('')}</dl>
 ${d.file?`<div class="photo8">${refURL?`<img alt="Local reference" src="${refURL}">`:I.ImagePlus}<span>Your photo stays on this device. It won’t be sent automatically.</span></div>`:''}
 ${body.length>1000?'<p class="longBrief8">For long briefs, check that all references appear in your app. You can also attach the saved text file.</p>':''}
 <details class="previewText8"><summary>${I.MessageCircle} Preview message ${I.ChevronDown}</summary><p>${esc(body)}</p></details>
 <button type="button" class="line6" data-act="download">${I.Download} Save brief as text</button>
 <p class="downloadStatus" id="downloadStatus" role="status"></p>
 ${helpContacts8()}</div>
 <div class="consultDock8">${channels8(body,'365D4U · '+heading+' design brief',true,!!d.file)}</div>`)
}
// Continue only with explicit intent. Direct contact never inherits prior personal details.
document.addEventListener('click',event=>{
 const b=event.target.closest('[data-resume-brief8],[data-resume-last9]')
 if(!b)return
 const previous=matchingBrief9(b.dataset.resumeBrief8)
 if(!previous)return
 releasePicture9()
 draft=previous
 if(draft.reviewed)reviewDesign()
 else editDesign()
})
function downloadDesign(){
 const d=draft
 const file=['365D4U · Design brief','Local preview · no order or quote submitted','',...briefRefs13(d).map(ref=>ref+'\n'),
 ...[['Name or initial',d.text],['Side text',d.side],['Design idea',d.change],['Notes',d.notes],['Budget',d.budget],['Need it by',d.due],['Personal photo (attach separately)',d.file?'Yes':'']].filter(x=>x[1]).map(([k,v])=>k+' — '+v)]
 const url=URL.createObjectURL(new Blob([file.join('\n')],{type:'text/plain;charset=utf-8'}))
 const a=document.createElement('a');a.href=url;a.download='365D4U-design-brief.txt';document.body.append(a);a.click();a.remove()
 setTimeout(()=>URL.revokeObjectURL(url),2500)
 $('downloadStatus').textContent='The text file includes your choices and piece references. No request was sent.'
}
