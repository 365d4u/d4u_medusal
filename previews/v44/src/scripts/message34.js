// Only the public list filters travel in a QR code. The pieces and message
// are assembled on the device that opens the sheet, never in its address.
const isMessage34=hash=>hash.split('?')[0]==='#message-us'
function sectionSuffix34(f,hash=entry){
 const key=new URLSearchParams(hash.split('?')[1]).get('section')
 return f.ch==='for-you'&&!has30(f)&&['orders','reviews','ready','new'].includes(key)?'?section='+key:''
}
function openMessage34(){
 if(viewer&&item(page.id)?.kind==='ready')return stockContact42(item(page.id))
 if(mainHome28())return go(listLink30(page.filters30).replace('#home','#message-us')+sectionSuffix34(page.filters30))
 if(page.route==='saved')return go('#message-us?from=saved')
 messageSheet34()
}
function filters34(){
 if(page.route==='shop'&&Object.hasOwn(jewelryCategories10,page.type))return clean30('styles',{
  category:page.type,design:page.facet?.toLowerCase(),availability:page.kind})
 if(page.route==='home'&&page.kind!=='all')return clean30('for-you',{availability:page.kind})
 return active30()
}
function general34(){
 const f=filters34(),section=page.route==='home'?sectionSuffix34(f).slice(9):''
 const category=f.category==='all'?'pieces':groups30[f.category].toLowerCase()
 const name=f.design==='all'?category:({names:'name',initials:'initial',photos:'photo',numbers:'number',crosses:'cross',symbols:'symbol'})[f.design]+' pendants'
 const type=(f.category==='all'&&f.design==='all')?'jewelry':name
 const date=group25(page.route==='daily'?page.id:f.date)?.title
 if(f.ch==='daily'||page.route==='daily'||section==='orders')return 'Hi! Can you quote something like the '+name+' in your '+(date?date+' ':'')+'finished orders?'
 if(f.ch==='reviews'||page.route==='reviews'||section==='reviews')return 'Hi! I saw the '+name+' in your customer reviews. Could you help me find a similar style?'
 const newest=f.order==='new'||section==='new'?'new ':''
 const budget=f.price==='all'?'':f.price==='b0'?' under $200':f.price==='b4'?' at $1,000 or more':' in the '+prices30[f.price]+' range'
 if(f.availability==='ready'||section==='ready')return 'Hi! Which '+newest+name+budget+' are ready to ship? When could they arrive?'
 if(f.availability==='custom'||page.route==='studio'||page.route==='names')return 'Hi! Could I get a quote and turnaround time for custom '+(page.route==='names'?'name jewelry':type)+budget+'?'
 if(newest)return 'Hi! I’m interested in your new '+name+budget+'. Which styles are available?'
 if(page.route==='me')return 'Hi! Could you help me with an order?'
 return 'Hi! I have a question about your '+type+budget+'.'
}
// Never include a design draft, private uploads, typed searches or comments.
function reference34(id,view='',row=null,category='all'){
 const p=savedReference22(id)
 if(!p)return null
 if(p.note)return reviewReference44(p,reviewCategory44(p.note,category))
 if(proofs22.has(id)){
  return {id,title:p.name,detail:p.detail,photo:A[id],kind:'photo',link:proofLink22(p),
   ask:reference21(clientOrders.find(o=>o.id===p.viewerID))}
 }
 const tier=chosenTier13(p)
 const detail=row?[row.n+' × '+row.sku.option,stockNotes22[id]?.bag].filter(Boolean).join(' · '):
  p.kind==='ready'?[selectedOption10(id),stockNotes22[id]?.bag].filter(Boolean).join(' · '):
  [tier?tier.metal+' + moissanite':'',p.basis].filter(Boolean).join(' · ')
 // A manually browsed alternate angle cannot override the chosen color.
 const byFinish=id==='s8'&&(row?.key||!needsFinish12(id))
 const label=byFinish?'':viewLabel35(view)
 const spec=p.kind==='custom'?(tier?tier.metal+' + moissanite':''):detail.replace(/Metal undecided(?: · )?/,'').replace(' (demo)','')
 const ask=isInquiryOnly42(p)?verifyPrompt42(p):p.kind==='custom'?askCustom35(p,view):
  'Hi! Can you confirm the fit and when this would arrive?\n'+p.name+(spec?' · '+spec:'')+(label?' ('+label+')':'')
 return {id,title:p.name,detail,photo:byFinish||id==='r1'?stockImg43(id,row?.key):view?viewSrc21(id,view):A[id],kind:p.kind,link:productCode35(p),spec,ask}
}
function favorite35(id){
 const ref=proofs22.get(id)
 return ref?.note?reviewReference44(ref,savedReviewCategory44(ref.note)):reference34(id)
}
function savedMessage41(ids){
 const selected=ids.filter(id=>saved.has(id)).map(favorite35).filter(Boolean)
 return inquiryText35(selected)
}
// Tab-local IDs and explicit focus stay scoped to the exact feed. Never
// attach the most recently viewed piece from a different channel or filter.
const inquiryViews34=new Map()
function rememberContext34(){
 const prev=routeState.prev||''
 const id=activeProof22()||viewer.ids[viewer.index]
 const ref={id,view:currentKey21()}
 if(viewer.review)ref.category=activeReviewPart44(reviewNotes21[viewer.frame])
 if(/^#(?:shop|daily|reviews\/all|names)(?:[/?]|$)/.test(prev))inquiryViews34.set(prev,ref)
 if(!viewer.channel27&&!viewer.discovery22)return
 const f=active30()
 const origin=sectionSuffix34(f,prev)
 inquiryViews34.set(listKey33(f)+origin,ref)
}
function viewed34(){
 if(viewer)return reference34(activeProof22()||page.id,currentKey21(),null,active30().category)
 if(page.route==='similar')return reference34(page.id)
 const f=filters34()
 const key=mainHome28()?homeKey28()+sectionSuffix34(f):entry
 const ref=inquiryViews34.get(key)
 return ref?reference34(ref.id,ref.view,null,ref.category||f.category):null
}
function savedRows34(later){
 if(later)return laterRows9().reverse().flatMap(({key,n})=>{
  const sku=skuFor(key)
  return sku?[reference34(sku.p.id,'',{sku,n,key})]:[]
 }).map((row,i)=>({...row,on:i===0}))
 const ids=[...saved].reverse().filter(id=>savedReference22(id))
 const picked=ids.some(id=>choice.has(id))
 return ids.map((id,index)=>({...favorite35(id),on:picked?choice.has(id):index===0}))
}
let inquiry34
function messageSheet34(){
 const board=page.route==='saved'
 const later=board&&(page.id==='later'||(!page.id&&!saved.size&&laterRows9().length>0))
 const current=board?null:viewed34()
 inquiry34={board,later,current,usingSaved:board,
  rows:board?savedRows34(later):current?[{...current,on:true}]:[]}
 show('Message Us',`<div class="thread34" id="context34">${context34()}</div>`)
 modal.classList.add('contactPicker41','contact34')
 $('sheetTitle').tabIndex=-1
 $('sheetTitle').focus({preventScroll:true})
}
function useSaved34(){
 const current=inquiry34
 if(current.usingSaved){
  current.savedDraft=current.rows
  current.rows=current.pieceDraft
 }else{
  current.pieceDraft=current.rows
  current.rows=current.savedDraft||savedRows34(false)
 }
 current.usingSaved=!current.usingSaved
 refresh34()
}
function toggle34(i){
 const row=inquiry34?.rows[i]
 if(!row)return
 row.on=!row.on
 refresh34(i)
}
function refresh34(i){
 const wrap=$('context34')
 if(!wrap)return
 const left=wrap.querySelector('.picks34')?.scrollLeft||0
 wrap.innerHTML=context34()
 const strip=wrap.querySelector('.picks34')
 if(strip)strip.scrollLeft=left
 wrap.querySelector(i==null?'[data-act="saved34"]':'[data-act="toggle34:'+i+'"]')?.focus({preventScroll:true})
}
function context34(){
 const {board,usingSaved,later,rows}=inquiry34
 const picked=rows.filter(row=>row.on),n=picked.length
 const message=inquiryText35(picked)
 if(!usingSaved||rows.length<=1)return shortContact43(picked[0],message,rows[0],usingSaved&&!board)
 const other=!board?`<button class="switch34" data-act="saved34">${I.ChevronLeft} Back</button>`:''
 const label=(later?'Buy later':'Saved')+' · '+n+' of '+rows.length+' included'
 const head=`<div class="source34"><b aria-live="polite">${label}</b>${other}</div>`
 const ref=(row,i)=>`<button type="button" data-act="toggle34:${i}" aria-pressed="${row.on}" aria-label="Include ${esc(row.title+' '+row.detail)}"><img alt="" src="${esc(row.photo)}"><i>${row.on?I.Check:I.Plus}</i></button>`
 const strip=`<div class="picks34">${rows.map(ref).join('')}</div>`
 const hint=usingSaved&&rows.length>1?'<div class="toggleHint35">Tap a photo to include or remove it.</div>':''
 return `${head}${strip}${hint}<div class="channelBody41"><p class="messagePreview41" dir="auto" aria-live="polite">${esc(message)}</p>
  ${channels41(message,'365D4U - Jewelry inquiry')}
  <small class="note34">${message.length>800?'Long draft. Check that all '+n+' pieces are included before sending.':'Review and send in your app.'}</small></div>`
}
