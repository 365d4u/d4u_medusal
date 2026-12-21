// V44 shares a jewelry category across all four channels. Only shopping channels
// inherit the chosen fulfillment method and pendant style. Facets stay in the URL.
const groups30={all:'All jewelry',...jewelryCategories10}
const designs30={all:'All designs',names:'Names',initials:'Initials',photos:'Photos',numbers:'Numbers',crosses:'Crosses',symbols:'Symbols'}
const prices30={all:'Any price',b0:'Under $200',b1:'$200–299',b2:'$300–499',b3:'$500–999',b4:'$1,000+'}
const formats30={all:'All',photos:'Photos',videos:'Videos',extra:'Multiple photos'}
const sort30={featured:'Featured',new:'New In',low:'Price: low to high',high:'Price: high to low',az:'Name: A to Z',newest:'Newest first',oldest:'Oldest first'}
const limits30=[200,300,500,1000,Infinity]
const facets30=['category','design','availability','price','format','date','order']
const prefs30=new Map()
const isShop30=ch=>ch==='styles'||ch==='for-you'
function clean30(ch,input={}){
 const pick=(k,allowed,empty='all')=>allowed.includes(input[k])?input[k]:empty
 const category=pick('category',Object.keys(groups30)),shop=isShop30(ch)
 return {ch,category,
  design:shop&&category==='pendants'?pick('design',Object.keys(designs30)):'all',
  availability:shop?pick('availability',['custom','ready']):'all',
  price:ch==='styles'?pick('price',Object.keys(prices30)):'all',
  format:ch==='styles'?pick('format',['photos','videos']):ch==='reviews'?pick('format',['extra']):'all',
  date:ch==='daily'?pick('date',datesList25.map(g=>g.key)):'all',
  order:pick('order',ch==='styles'?['az','low','high','new']:shop?['az','low','high']:ch==='reviews'?['newest','oldest']:['oldest'],'featured')}
}
function parse30(hash,ch){
 const p=new URLSearchParams(hash.split('?')[1]||''),raw={}
 for(const k of facets30)raw[k]=p.get(k)
 if(ch==='styles'){
  if(p.get('filter')==='videos')raw.format='videos'
  else raw.availability=p.get('filter')
 }
 return clean30(ch,raw)
}
const has30=f=>!!f&&facets30.some(k=>f[k]!== (k==='order'?'featured':'all'))
const styleKey30=f=>f.ch!=='styles'?'all':f.availability!=='all'?f.availability:f.format==='videos'?'videos':'all'
function append30(hash,f){
 if(!has30(f))return hash
 const extra=[]
 for(const k of facets30){
  const value=f[k]
  if(!value||value==='all'||value==='featured'||f.ch==='styles'&&(k==='availability'||k==='format'&&styleKey30(f)==='videos'))continue
  if(!new URLSearchParams(hash.split('?')[1]||'').has(k))extra.push(k+'='+value)
 }
 return extra.length?hash+(hash.includes('?')?'&':'?')+extra.join('&'):hash
}
const listLink30=f=>append30(homeLink28(f.ch,styleKey30(f)),f)
function active30(){
 if(viewer)return viewer.filters30||parse30(entry,activeChannel27())
 if(page.route==='shop')return clean30('styles',{availability:page.type,category:page.facet?.toLowerCase()})
 return page.filters30||parse30(entry,page.channel28||'for-you')
}
let shopping31={availability:'all',design:'all',category:'all'}
function rememberFilters31(f){
 prefs30.set(f.ch,f)
 if(isShop30(f.ch)){
  shopping31={availability:f.availability,category:f.category,design:f.design}
 }else if(f.category!==shopping31.category)shopping31={...shopping31,category:f.category,design:'all'}
}
function other30(ch,filter,from=active30()){
 const previous=prefs30.get(ch)||{}
 const purchase=isShop30(from.ch)?from:shopping31
 if(ch==='styles'&&filter)return clean30(ch,{category:from.category,availability:filter,format:filter==='videos'?'videos':'all'})
 const next=clean30(ch,{...previous,category:from.category,availability:purchase.availability,
  design:from.category===purchase.category?purchase.design:'all'})
 if(previous.deferred33&&listLink30(previous)===listLink30(next))next.deferred33=previous.deferred33
 return next
}
const cost30=p=>p.kind==='ready'?p.price:startingTier17(p).price
function items30(f){
 const ordered=f.ch==='styles'?stylesRows28(styleKey30(f)):mixedFeed21(matches({type:'all',kind:'all',sort:'featured',facet:'All'}))
 const rows=ordered.filter(p=>p.id&&
  (f.category==='all'||p.cat===groups30[f.category])&&
  (f.design==='all'||p.family===designs30[f.design])&&
  (f.availability==='all'||p.kind===f.availability)&&
  (f.price==='all'||'b'+limits30.findIndex(n=>cost30(p)<n)===f.price)&&
  (f.format!=='videos'||hasClip(p.id)))
 if(f.order==='new'){
  const deferred=new Set(f.deferred33||[])
  rows.sort((a,b)=>Number(deferred.has(a.id))-Number(deferred.has(b.id))||newest32(a,b))
 }
 if(f.order==='az')rows.sort((a,b)=>a.name.localeCompare(b.name))
 if(['high','low'].includes(f.order))rows.sort((a,b)=>(cost30(a)-cost30(b))*(f.order==='low'?1:-1))
 return f.format==='videos'?rows.map(p=>({...p,view:'video'})):rows
}
const tagged30=(id,f)=>f.category==='all'||tags30[id]?.includes(f.category)
// The Reviews grid and full-screen viewer share this sequence. Leave the
// smaller For You selection in its editorial order.
const featuredReviews44={note5:1,note3:2,note4:3,note1:4,note6:5,note2:6,note7:7}
function groupsFor30(f,forYou=false){
 const reviews=f.ch==='reviews'
 const list=reviews?[group25('reviews')]:datesList25.filter(g=>f.date==='all'||f.date===g.key)
 const rows=list.map(g=>({...g,items:g.items.filter(t=>tagged30(t.id,f)&&(f.format!=='extra'||proofs22.get(t.id)?.note.extraSrc))})).filter(g=>g.items.length)
 if(reviews&&rows.length&&f.order==='featured'){
  const position=id=>forYou?0:(featuredReviews44[id]??Number.MAX_SAFE_INTEGER)
  rows[0].items.sort((a,b)=>rankReview31(a.id,f.category)-rankReview31(b.id,f.category)||position(a.id)-position(b.id))
 }
 if(reviews&&rows.length&&f.order!=='featured'){
  const date=t=>proofs22.get(t.id).note.date
  rows[0].items.sort((a,b)=>date(a).localeCompare(date(b))*(f.order==='newest'?-1:1))
 }
 if(!reviews&&f.order==='oldest')rows.reverse()
 if(has30(f)||(reviews&&!forYou))for(const g of rows){
  g.filters30=f
  g.source30=g.items.map(t=>group25(g.key).items.findIndex(s=>s.id===t.id))
 }
 return rows
}
const count30=f=>isShop30(f.ch)?items30(f).length:groupsFor30(f).reduce((n,g)=>n+g.items.length,0)
const mixed30=f=>f.ch==='for-you'&&f.availability!=='ready'&&f.order==='featured'&&f.design==='all'
function curated30(f,rows){
 // Never insert untagged editorial posts into a narrowed selection.
 const byDate=groupsFor30(clean30('daily',f))
 const orders=byDate.flatMap(g=>g.items.map((t,i)=>({g,i,o:clientOrders.find(o=>o.id===t.id)}))).slice(0,6)
 const group=groupsFor30(clean30('reviews',f),true)[0]
 const reviews=(group?.items||[]).slice(0,5).map((t,i)=>({g:group,i,n:proofs22.get(t.id).note,id:t.id}))
 const candidates=rows.filter(p=>['s8','s7','r1'].includes(p.id))
 const ready=candidates.length>=2&&rows.length-candidates.length>=16?candidates:[]
 const pins=rows.filter(p=>!ready.includes(p))
 return {pins,ready,orders,reviews}
}
function filteredFlow30(f,rows){
 if(!mixed30(f))return grid(rows)
 return spacedFlow33(curated30(f,rows))
}
function filteredScope30(f,pick){
 if(!has30(f))return channelScope27(f.ch,'all')
 let rows=[],discovery22=false
 if(isShop30(f.ch)){
  rows=items30(f)
  if(mixed30(f)){
   const {orders,reviews}=curated30(f,rows)
   const inserts=orders.flatMap(({o},i)=>[{id:o.id,view:'photo'},reviews[i]&&{id:'notes',view:reviews[i].id}]).filter(Boolean)
   for(const q of reviews.slice(orders.length))inserts.push({id:'notes',view:q.id})
   // At most one proof per four products. A tap on an extra shelf card is
   // explicit and should still open that card inside the same filtered feed.
   const selected=inserts.slice(0,Math.floor(rows.length/4))
   const match=r=>pick&&r.id===pick.id&&(r.id!=='notes'||r.view===pick.view?.replace(/b$/,''))
   const extra=inserts.find(match)
   if(extra&&!selected.some(match)){
    if(selected.length)selected[selected.length-1]=extra
    else selected.push(extra)
   }
   selected.forEach((ref,i)=>rows.splice(Math.min(4+i*5,rows.length),0,ref))
   discovery22=true
  }
 }else rows=groupsFor30(f).flatMap(g=>g.items.map(t=>f.ch==='daily'?{id:t.id,view:'photo'}:{id:'notes',view:t.id}))
 const scope={channel27:f.ch,label:f.ch==='daily'?'Client orders':channelLabels27[f.ch],ids:rows.map(p=>p.id),views:rows.map(p=>p.view||'photo'),filters30:f}
 if(f.ch==='styles')scope.filter28=styleKey30(f)
 if(discovery22)scope.discovery22=true
 return scope
}
function scopeIndex30(scope,id,view){
 return scope.ids.findIndex((x,i)=>x===id&&(id!=='notes'||scope.views[i]===view?.replace(/b$/,'')))
}
function first30(scope,index=0){
 const id=scope.ids[index],frame=frame21(id,'?view='+scope.views[index])
 return {scope,pos:index,frame,hash:inViewer28(entryURL21(id,frame,false,!!scope.discovery22),scope)}
}
function filterText30(f){
 return [f.category!=='all'&&groups30[f.category],f.design!=='all'&&designs30[f.design],
 f.availability!=='all'&&filters28[f.availability],f.format!=='all'&&formats30[f.format],f.price!=='all'&&prices30[f.price],
 f.date!=='all'&&group25(f.date)?.title,f.order!=='featured'&&sort30[f.order]].filter(Boolean)
}
function chip30(f,small=false){
 if(!has30(f))return ''
 const parts=filterText30(f),full=parts.join(' · ')
 // Leave the buying choice readable even when there are extra sort/content filters.
 const keys=[f.category!=='all'&&groups30[f.category],f.availability!=='all'&&filters28[f.availability]].filter(Boolean)
 const keep=keys.length?keys:parts.slice(0,1)
 const label=small?keep.join(' · ')+(parts.length>keep.length?' +'+(parts.length-keep.length):''):full
 return `<div class="chip30" role="group" aria-label="Applied filters">
  <button class="edit31" data-act="filters" aria-label="Edit filters, ${esc(full)}" aria-haspopup="dialog"><span>${esc(label)}</span>${I.ChevronDown}</button>
  <button class="clear31" data-act="reset30" aria-label="Clear filters, ${esc(full)}">${I.X}</button>
 </div>`
}
// Relax only the conditions blocking the next result. The selected category stays
// first, then buying intent, pendant style, price and media type, in that order.
function recovery31(f){
 const shop=isShop30(f.ch),daily=f.ch==='daily'
 const word={all:'jewelry',pendants:'pendant',chains:'chain',rings:'ring',bracelets:'bracelet',earrings:'earring'}[f.category]
 const plural=f.category==='all'?'jewelry':groups30[f.category].toLowerCase()
 const total=clean30(f.ch,{category:f.category,order:f.order})
 let next=total,title,label
 if(!shop){
  const kind=daily?'finished orders':'reviews'
  if(!count30(total)){
   title=daily?'No '+word+' photos yet':'No '+word+' reviews yet'
   label='See all '+kind
   next=clean30(f.ch)
  }else{
   title=daily?'No matches on this date':'No multi-photo reviews here'
   label=next.category==='all'?'See all '+kind:'See all '+word+' '+(daily?'photos':'reviews')
  }
 }else{
  const target={...f}
  for(const k of ['format','price','design','availability']){
   if(target[k]==='all')continue
   target[k]='all'
   if(count30(target)){next=target;break}
  }
  const alternate=next.availability==='all'&&f.availability!=='all'
  const ready=f.availability==='ready'
  title=alternate?'No '+(ready?'ready-to-ship ':'custom ')+plural:'No matching '+(f.category==='all'?'pieces':plural)
  const n=count30(next)
  const units=f.category==='earrings'?(n===1?'pair':'pairs'):f.category==='all'?(n===1?'piece':'pieces'):n===1?word:plural
  const intent=alternate?(ready?'custom ':'ready-to-ship '):next.availability==='ready'?'ready-to-ship ':next.availability==='custom'?'custom ':''
  label='See '+n+' '+intent+units
  if(alternate)next={...next,availability:ready?'custom':'ready'}
 }
 return {title,label,next}
}
function empty30(f){
 const {title,label}=recovery31(f)
 const canShop=f.category!=='all'&&!isShop30(f.ch)
 const alt=f.ch==='styles'&&f.availability==='ready'&&f.category!=='all'?
  `<button data-act="allStock32">See all ready-to-ship pieces ${I.ArrowRight}</button>`:canShop?`<button data-act="browse30">Shop ${groups30[f.category].toLowerCase()} ${I.ArrowRight}</button>`:
  '<button data-act="filters">Edit filters '+I.SlidersHorizontal+'</button>'
 return `<section class="no30">${I.SlidersHorizontal}<h2>${esc(title)}</h2><button class="cta" data-act="recover31">${esc(label)}</button>${alt}</section>`
}
let pending31
function emptyReel31(f){
 pending31=f
 const {title,label}=recovery31(f)
 const now=item(page.id)
 const shot=routeState.product29
 const back=now||(shot&&item(shot.scope.ids[shot.pos]))
 const text=back?'Back to '+back.name:viewer.review?'Back to review':'Back to current piece'
 show(esc(title),`<div class="none31">
  <button class="cta" data-act="${now||!back?'close':'resume31'}">${I.ArrowLeft} ${esc(text)}</button>
  <button data-act="recover31">${esc(label)} ${I.ArrowRight}</button>
 </div>`)
 modal.classList.add('fallback31')
}
function recover31(){
 const inside=viewer&&modal.open&&pending31
 const {next}=recovery31(inside?pending31:active30())
 pending31=null
 if(modal.open)modal.close()
 if(inside)openReel30(next,true)
 else setList30(next)
}

function open30(){
 pending31=null
 const initial=active30(),ch=initial.ch,shop=isShop30(ch)
 let f=initial
 show('Filter &amp; sort',`<form id="filters" class="facets30">
 <div class="choose30"></div><div class="actions30"><button type="button" data-reset30>Reset filters</button>
 <button class="apply30" type="submit"></button></div></form>`)
 modal.classList.add('sheet30')
 const form=$('filters'),root=form.querySelector('.choose30'),apply=form.querySelector('.apply30')
 function choices(k,dict,grid=false){
  const label=k==='category'?'By category':k==='date'?'Date':k
  return `<div role="group" aria-label="${label}" class="choices30 ${grid?'pairs30':''}">${Object.entries(dict).map(([key,title])=>{
   const selected=key===f[k]
   const test=clean30(ch,{...f,[k]:key,...(k==='category'&&key!==f.category?{design:'all'}:{})})
   const n=count30(test),blocked=k!=='order'&&!n&&!selected&&key!=='all'
   return `<button type="button" data-k30="${k}" data-val30="${key}" aria-pressed="${selected}" ${blocked?'disabled':''}><span>${esc(title)}</span>${k==='category'||k==='date'?'<small>'+n+'</small>':selected?I.Check:''}</button>`
  }).join('')}</div>`
 }
 function section(k,title,dict,opened,grid=false,caption=''){
  return `<details class="more30" data-sec30="${k}" ${opened===k?'open':''}>
  <summary><b>${title}</b><span>${esc(dict[f[k]])}</span>${I.ChevronDown}</summary>${choices(k,dict,grid)}
  ${caption?'<p>'+caption+'</p>':''}</details>`
 }
 function paint(opened='',focusKey='',focusVal=''){
  const n=count30(f),noun=shop?'piece':ch==='reviews'?'review':'finished order'
  const pos=root.scrollTop
  let html=`<div class="cats30"><h3>By category</h3>${choices('category',groups30,true)}</div>`
  if(shop){
   html+=`<div class="buy31"><h3>Shop by</h3>${choices('availability',{all:'All',custom:'Custom',ready:'Ready to Ship'})}</div>`
   if(f.category==='pendants')html+=section('design','Pendant style',designs30,opened,true)
   if(ch==='styles'){
    html+=section('price','Price range',prices30,opened,true,'Based on listed prices and custom starting estimates.')
    html+=section('format','Content',{all:'All',videos:'Videos',photos:'Photos'},opened)
   }
   html+=section('order','Sort by',{featured:ch==='styles'?'Featured':'Recommended',...(ch==='styles'?{new:sort30.new}:{}),low:sort30.low,high:sort30.high,az:sort30.az},opened)
  }else{
   if(ch==='daily')html+=section('date','Date',{all:'All dates',...Object.fromEntries(datesList25.map(g=>[g.key,g.title]))},opened,true)
   if(ch==='reviews')html+=section('format','Content',{all:'All photo reviews',extra:'Multiple photos'},opened)
   const sorts=ch==='daily'?{featured:'Newest first',oldest:'Oldest first'}:{featured:'Featured',newest:'Newest first',oldest:'Oldest first'}
   html+=section('order','Sort by',sorts,opened)
   if(ch==='daily')html+=`<a class="archive30" href="#daily">Browse date archive ${I.CalendarDays}</a>`
  }
  root.innerHTML=html
  root.scrollTop=pos
  apply.disabled=!n
  apply.textContent=n?'Show '+n+' '+noun+(n===1?'':'s'):'No matches'
  apply.setAttribute('aria-live','polite')
  if(focusKey)root.querySelector('[data-k30="'+focusKey+'"][data-val30="'+focusVal+'"]')?.focus({preventScroll:true})
  for(const node of root.querySelectorAll('details'))node.ontoggle=()=>{
   if(!node.open)return
   for(const other of root.querySelectorAll('details[open]'))if(other!==node)other.open=false
   requestAnimationFrame(()=>{
    if(!node.isConnected)return
    if(node.offsetTop+node.offsetHeight>root.scrollTop+root.clientHeight||node.offsetTop<root.scrollTop)
     root.scrollTop=Math.min(node.offsetTop,Math.max(0,node.offsetTop+node.offsetHeight-root.clientHeight+12))
   })
  }
 }
 form.onclick=e=>{
  const b=e.target.closest('button')
  if(!b)return
  if(b.hasAttribute('data-reset30')){return apply30(clean30(ch))}
  const k=b.dataset.k30,v=b.dataset.val30
  if(!k)return
  const next={...f,[k]:v}
  if(k==='category'&&v!==f.category)next.design='all'
  f=clean30(ch,next)
  paint(k==='category'?'':k,k,v)
 }
 form.onsubmit=e=>{e.preventDefault();if(count30(f)>0)apply30(f)}
 paint()
}
function setList30(f,fromViewer=false){
 const hash=listLink30(f)
 if(!fromViewer)remember()
 const state=fresh(hash,routeState.prev)
 history.replaceState(state,'',hash)
 showRoute(state)
}
function apply30(f){
 const same=listLink30(active30())===listLink30(f)
 if(modal.open)modal.close()
 if(same&&!viewer&&mainHome28())return
 if(same&&viewer)return
 if(!viewer)return setList30(f)
 openReel30(f,true)
}
function openReel30(f,changed=false){
 const scope=filteredScope30(f)
 if(!scope.ids.length)return emptyReel31(f)
 const memory=channelMemory27()
 const key=listKey33(f)
 let next=watchPositions28.get(key)
 if(!next&&changed&&activeChannel27()===f.ch){
  const id=viewer.ids[viewer.index],pos=scopeIndex30(scope,id,currentKey21())
  if(pos!==-1){
   next=first30(scope,pos)
   if(f.format===active30().format){
    const shot=captureChannel27()
    next={scope,pos,frame:shot.frame,clip27:shot.clip27,hash:inViewer28(entryURL21(id,shot.frame,viewer.extra21,!!scope.discovery22),scope)}
   }
  }
 }
 next=next||first30(scope)
 const state={v8:true,key:routeState.key,prev:routeState.prev,channels27:memory,...next,
  product29:changed&&f.category!==active30().category?undefined:productSnapshot29(),return30:(changed||routeState.return30)?f:undefined}
 history.replaceState(state,'',state.hash)
 wheelUntil=performance.now()+280
 showRoute(state)
}
function onRoute30(state){
 const query=new URLSearchParams(state.hash.split('?')[1]||'')
 if(!state.hash.startsWith('#home')||query.get('start')!=='1')return
 const f=parse30(state.hash,homeSelection28(state.hash).channel28),scope=filteredScope30(f)
 Object.assign(state,scope.ids.length?first30(scope):{hash:listLink30(f)})
 history.replaceState(state,'',state.hash)
}
function keepFilters30(){
 if(!mainHome28())return
 const f=page.filters30
 rememberFilters31(f)
 for(const a of app.querySelectorAll('.home28 a[href^="#"]')){
  if(/^#(?:watch|orders|reviews\/notes)\//.test(a.hash)||a.hash.startsWith('#reviews/notes'))a.setAttribute('href',append30(a.hash,f))
  if(a.classList.contains('seeAll29')){
   const [act,ch]=a.dataset.act.split(':')
   if(act==='shortcut32'||act==='continue33')continue
   a.setAttribute('href',listLink30(act==='filter28'?other30('styles',ch):other30(ch)))
  }
 }
}
