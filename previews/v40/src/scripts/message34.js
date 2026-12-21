// Only the public list filters travel in a QR code. The pieces and message
// are assembled on the device that opens the sheet, never in its address.
const isMessage34=hash=>hash.split('?')[0]==='#message-us'
function sectionSuffix34(f,hash=entry){
 const key=new URLSearchParams(hash.split('?')[1]).get('section')
 return f.ch==='for-you'&&!has30(f)&&['orders','reviews','ready','new'].includes(key)?'?section='+key:''
}
function openMessage34(){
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
const savedCategory35=new Map()
function reference34(id,view='',row=null,category='all'){
 const p=savedReference22(id)
 if(!p)return null
 if(proofs22.has(id)){
  const subject=p.note&&category!=='all'?picturedPiece31(p.note,category):''
  const title=subject||((p.note&&id.startsWith('note6'))?'Customer photo':p.name)
  const link=subject?proofLink22(p).replace(/B$/,''):proofLink22(p)
  return {id,title,detail:p.detail,photo:subject?p.note.src:A[id],kind:'photo',link,
   ask:p.note?'Hi! Could you quote a piece like the '+(subject||p.note.subject)+' in your '+noteDate21(p.note)+' review?'+(p.extra&&!subject?' ('+p.note.extraLabel.toLowerCase()+')':''):reference21(clientOrders.find(o=>o.id===p.viewerID))}
 }
 const tier=chosenTier13(p)
 const detail=row?[row.n+' × '+row.sku.option,stockNotes22[id]?.bag].filter(Boolean).join(' · '):
  p.kind==='ready'?[selectedOption10(id),stockNotes22[id]?.bag].filter(Boolean).join(' · '):
  [tier?tier.metal+' + moissanite':'',p.basis].filter(Boolean).join(' · ')
 const label=viewLabel35(view)
 const spec=p.kind==='custom'?(tier?tier.metal+' + moissanite':''):detail.replace(/Metal undecided(?: · )?/,'').replace(' (demo)','')
 const ask=p.kind==='custom'?askCustom35(p,view):
  'Hi! Can you confirm the fit and delivery date for '+p.name+'?'+(spec?' '+spec:'')+(label?' ('+label+')':'')
 return {id,title:p.name,detail,photo:view?viewSrc21(id,view):A[id],kind:p.kind,link:productCode35(p),spec,ask}
}
function inquiryText35(rows){
 if(!rows.length)return general34()
 if(rows.length===1)return rows[0].ask+' '+rows[0].link
 const ready=rows.every(row=>row.kind==='ready')
 const prompt=ready?'Hi! Could you confirm sizing and delivery for each piece?':'Hi! Could you send separate prices and timelines for these pieces?'
 return [prompt,...rows.map(row=>[row.title,row.spec,row.link].filter(Boolean).join(' '))].join('\n')
}
function favorite35(id){
 const ref=reference34(id,'',null,savedCategory35.get(id)||'all')
 const source=proofs22.get(id)
 if(source?.extra){
  ref.photo=A[id]
  ref.link=proofLink22(source)
 }
 return ref
}
function savedSms35(ids){
 const selected=ids.filter(id=>saved.has(id)).map(favorite35).filter(Boolean)
 return igURL('text',inquiryText35(selected),igAppleMobile(navigator))
}
// Keep just the ID and view key in tab memory. A shelf deep link, a filter
// and the unfiltered For You stream must not borrow one another's reference.
const inquiryViews34=new Map()
function rememberContext34(){
 const prev=routeState.prev||''
 const id=activeProof22()||viewer.ids[viewer.index]
 const ref={id,view:currentKey21()}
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
 return ref?reference34(ref.id,ref.view,null,f.category):null
}
function savedRows34(later){
 if(later)return laterRows9().reverse().flatMap(({key,n})=>{
  const sku=skuFor(key)
  return sku?[reference34(sku.p.id,'',{sku,n})]:[]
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
 show('Your message',`<div class="quickCustom32 thread34">
  <div id="context34">${context34()}</div>
  <button class="reconnect34" data-act="instagram">${instaMark}<span>Past order or chat with <strong>${legacyIG31}</strong>?</span><b>Reconnect ${I.ArrowRight}</b></button>
 </div>`)
 modal.classList.add('contact32','contact34')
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
 const href=key=>esc(igURL(key,message,igAppleMobile(navigator),'365D4U - Jewelry inquiry'))
 const other=!board&&saved.size?`<button class="switch34" data-act="saved34">${usingSaved?'Back':I.Heart+' Use saved ('+saved.size+')'}</button>`:''
 const implicit=usingSaved&&!later&&!rows.some(r=>choice.has(r.id))&&rows[0]?.on&&n===1
 const label=usingSaved?(later?'Buy later':implicit?'Latest saved':'Saved')+(rows.length?' · '+n+' of '+rows.length+' included':' · No pieces yet'):rows.length?(!n?'No piece included':viewer?'This piece':'Last viewed'):other?'Ask about a piece':''
 const head=other||label?`<div class="source34"><b aria-live="polite">${label}</b>${other}</div>`:''
 const ref=(row,i)=>`<button type="button" data-act="toggle34:${i}" aria-pressed="${row.on}" aria-label="Include ${esc(row.title+' '+row.detail)}"><img alt="" src="${esc(row.photo)}"><i>${row.on?I.Check:I.Plus}</i>${rows.length===1?`<span>${esc(row.title)}<small>${esc(row.detail)}</small></span>`:''}</button>`
 const strip=rows.length?`<div class="picks34${rows.length===1?' single34':''}">${rows.map(ref).join('')}</div>`:''
 const hint=usingSaved&&rows.length>1?'<div class="toggleHint35">Tap a photo to include or remove it.</div>':''
 return `${head}${strip}${hint}<p class="prompt34" aria-live="polite">${esc(message)}</p>
  <a class="text32" data-channel="text" href="${href('text')}" target="_top" rel="noopener noreferrer">${I.MessageCircleMore} Message Us ${I.ArrowUpRight}</a>
  <div class="apps32"><a data-channel="wa" href="${href('wa')}" target="_blank" rel="noopener noreferrer nofollow">${supportContact.wa.mark} WhatsApp</a>
  <a data-channel="email" href="${href('email')}" target="_top" rel="noopener noreferrer">${I.Mail} Email</a></div>
  <small class="note34">${message.length>800?'Long draft. Check that all '+n+' pieces are included before sending.':'Opens a text draft. Review before sending.'}</small>`
}
