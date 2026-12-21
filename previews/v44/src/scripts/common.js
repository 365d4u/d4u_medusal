// Each photo is referenced by its URL so that changing a filter never re-parses a base64 album.
function assetURL22(src){
 const [prefix,encoded]=src.split(',')
 const binary=atob(encoded),buf=new Uint8Array(binary.length)
 for(let n=0;n<buf.length;n++)buf[n]=binary.charCodeAt(n)
 return URL.createObjectURL(new Blob([buf],{type:prefix.slice(5,prefix.indexOf(';'))}))
}
for(const id in A)A[id]=assetURL22(A[id])
const item=id=>products.find(p=>p.id===id)
const $=id=>document.getElementById(id), app=$('app'), modal=$('modal')
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const cash=n=>'$'+n.toLocaleString('en-US')
const count=()=>Object.values(cart).reduce((a,b)=>a+b,0)
const pInfo=p=>{
 if(p.kind==='ready')return (p.from?'From ':'')+cash(p.price)
 if(!p.tiers?.length)return 'Get a Quote'
 const start=startingTier17(p)
 return 'From '+cash(start.price)+(start.demo?' · Demo':'')
}
function startingTier17(p){
 return p.tiers.reduce((low,t)=>t.price<low.price?t:low)
}
const sub=p=>isInquiryOnly42(p)?'Inquiry only':p.kind==='ready'?'Ready to ship':'Made to order'
const categories={pendants:'Pendants',chains:'Chains',rings:'Rings',custom:'Custom',ready:'Ready to ship',earrings:'Earrings',bracelets:'Bracelets'}
const icon=(act,svg,label,extra='')=>`<button class="icon ${extra}" data-act="${act}" aria-label="${esc(label)}">${I[svg]}</button>`
const logo=`<a class="brand" href="#home" aria-label="365D4U home"><img alt="365D4U" src="${A.h0}" width="51" height="47"></a>`
const heart=(id,c='savePiece')=>icon('like:'+id,'Heart',(saved.has(id)?'Unsave ':'Save ')+heartName22(id),c+(saved.has(id)?' liked':''))
let cart={}
const saved=new Set()
let refURL='',previous=location.hash||'#home',page,results=[]
const saveKey='365d4u:preview-v44:hearts'
function loadSaved(){
 try{
  const ids=JSON.parse(localStorage.getItem(saveKey)||'[]')
  if(!Array.isArray(ids))return
  saved.clear()
  for(const id of ids)if(item(id)||proofs22.has(id))saved.add(id)
 }catch{}
}
function header(){
 return `<button class="igAlert" data-act="instagram" aria-haspopup="dialog">${instaMark}<span class="igQuestion31">Past orders &amp; chats · <strong>${legacyIG31}</strong></span><span>Get help ${I.ArrowRight}</span></button>
 <header class="mast">
 <div class="toolsL">${icon('menu','Menu','Open menu')}${icon('search','Search','Search jewelry','smSearch')}${igQuick}</div>
 ${logo}
 <div class="bigNav"><a href="#explore">Explore</a><a href="#names">Collections</a><a href="#story">Studio</a></div>
 <button class="bigSearch" data-act="search">${I.Search}Search jewelry</button>
 <div class="toolsR"><button class="designBtn" data-act="create">${I.Plus} Start a design</button><button class="icon" data-act="saved" aria-label="Saved pieces">${I.Heart}<span id="likes"></span></button><button class="icon" data-act="bag" aria-label="Shopping bag">${I.ShoppingBag}<span id="badge"></span></button></div></header>`
}
function badges(){
 const b=count(),n=saved.size+(typeof laterRows9==='function'?laterRows9().length:0)
 if($('reelCart8')){
  $('reelCart8').setAttribute('aria-label','Shopping bag, '+b+(b===1?' item':' items'))
  $('reelCount8').textContent=b>99?'99+':b||''
  $('reelCount8').hidden=!b
 }
 if($('dockCount')){$('dockCount').hidden=!n;$('dockCount').textContent=n||''}
 if($('badge')){
 $('badge').className=b?'num':'';$('badge').textContent=b||''
 $('likes').className=n?'num':'';$('likes').textContent=n||''
 $('badge').parentNode.setAttribute('aria-label','Shopping bag, '+b+(b===1?' item':' items'))
 $('likes').parentNode.setAttribute('aria-label',n?'Saved pieces, '+n:'Saved pieces')
 }
 for(const el of document.querySelectorAll('[data-act^="like:"]')){
  const id=el.dataset.act.split(':')[1], val=saved.has(id)
  el.classList.toggle('liked',val);el.setAttribute('aria-pressed',val)
  el.setAttribute('aria-label',(val?'Unsave ':'Save ')+heartName22(id))
 }
}
function current(){
 const [path,query]=(location.hash.slice(1)||'home').split('?')
 const [route,id,facet]=path.split('/'),params=new URLSearchParams(query)
 const type=route==='shop'&&Object.hasOwn(categories,id)?id:'all'
 const facetList=options(type)
 return {...homeSelection28(location.hash),path,route,id,type,panel:route==='watch'?facet:'',facet:facetList.includes(facet)?facet:'All',
  kind:['ready','custom'].includes(params.get('kind'))?params.get('kind'):'all',
  sort:['low','high','az'].includes(params.get('sort'))?params.get('sort'):'featured'}
}
function group(type){
 if(['custom','ready'].includes(type))return products.filter(p=>p.kind===type)
 return type==='all'?products:products.filter(p=>p.cat===categories[type])
}
const attribute=type=>['custom','ready'].includes(type)?'cat':'family'
function options(type){
 if(type==='all')return []
 const names=[...new Set(group(type).map(p=>p[attribute(type)]))]
 return names.length<2?[]:['All',...names]
}
// The category front rows introduce different designs from the home feed.
const edits={
 pendants:['h46','h6','h24','h42','h25','h14','h17','h45','h39','h48','h15','h22'],
 chains:['h19','h5','s8','s7','s13','h12','s14'],
 custom:['h15','h24','h43','h46','h14','h19'],
 ready:['r9','h6','s8','s7','r1']
}
function matches(state){
 const a=group(state.type).filter(p=>(state.facet==='All'||p[attribute(state.type)]===state.facet)&&
 (state.kind==='all'||p.kind===state.kind))
 // Let the first two mobile columns show both buying paths, even on short screens.
 const edit=state.type==='all'&&state.kind==='all'?['h23','r9']:edits[state.type]
 if(edit&&state.sort==='featured'){
  const rank=p=>edit.includes(p.id)?edit.indexOf(p.id):edit.length
  a.sort((a,b)=>rank(a)-rank(b))
 }
 if(state.sort==='az')a.sort((a,b)=>a.name.localeCompare(b.name))
 else if(state.sort!=='featured'){
  const key=p=>p.price||p.tiers?.[0]?.price||0
  a.sort((a,b)=>Number(!key(a))-Number(!key(b))||(state.sort==='high'?-1:1)*(key(a)-key(b)))
 }
 return a
}
function toHash({type,facet='All',kind='all',sort='featured'}){
 const q=new URLSearchParams()
 if(kind!=='all'&&!['custom','ready'].includes(type))q.set('kind',kind)
 if(sort!=='featured')q.set('sort',sort)
 return (type==='all'?'#home':'#shop/'+type+(facet==='All'?'':'/'+facet))+(q.size?'?'+q:'')
}
function rail(){
 const {type,facet,sort,kind}=page
 if(['all','ready','custom'].includes(type))return frontRail()
 const names=options(type).filter(v=>v==='All'||kind==='all'||matches({...page,facet:v}).length)
 const ordered=['All','Initials','Names','Crosses','Photos','Numbers','Symbols']
 if(type==='pendants')names.sort((a,b)=>ordered.indexOf(a)-ordered.indexOf(b))
 const chips=names.map(name=>`<a class="pill${name===facet?' active':''}" ${name===facet?'aria-current="page"':''} href="${toHash({...page,facet:name})}">${name}</a>`).join('')
 const filtered=sort!=='featured'||kind!=='all'
 const back=prior[entry]==='#explore'?'#explore':'#home'
 return `<div class="catTitle"><a href="${back}" aria-label="Back to ${back==='#explore'?'Explore':'Home'}">${I.ArrowLeft}</a><h1>${categories[type]}</h1><small>${results.length} ${results.length===1?'piece':'pieces'}</small>${filtersButton10(filtered)}</div>
 ${chips?`<nav class="rail" aria-label="Filter ${categories[type]}"><div class="railInner">${chips}</div></nav>`:''}
 ${filtered?filterSummary10(type,kind,sort):''}`
}
function grid(arr,start=0){
 if(!arr.length)return `<div class="empty">No pieces match these filters.<br><a class="under" href="${toHash({type:page.type})}">Clear filters</a></div>`
 return `<section class="pins" aria-label="Jewelry" data-count="${arr.length}">${arr.map((p,i)=>card(p,start+i)).join('')}</section>`
}
const endCTA=()=>`<div class="tail"><button class="cta" data-act="quote:">${I.Plus} Start a custom design</button><button class="under" data-act="top">Back to top ${I.ArrowUp}</button></div>`
// Preserve left-to-right reading order in the DOM, place each pin in the shortest column.
function arrange(grid){
 if(!grid||!grid.isConnected||!grid.clientWidth)return
 const style=getComputedStyle(grid), gap=parseFloat(style.columnGap),row=parseFloat(style.rowGap)
 const columns=parseInt(style.getPropertyValue('--columns')),w=(grid.clientWidth-gap*(columns-1))/columns
 const els=Array.from(grid.children), heights=Array(columns).fill(0)
 for(const el of els)el.style.width=w+'px'
 grid.classList.add('packed')
 const boxes=els.map(el=>el.getBoundingClientRect().height)
 els.forEach((el,i)=>{
  const col=heights.indexOf(Math.min(...heights))
  el.style.left=(w+gap)*col+'px'
  el.style.top=heights[col]+'px'
  heights[col]+=boxes[i]+row
 })
 grid.style.height=Math.max(...heights)-row+'px'
}
function repack(){for(const grid of document.querySelectorAll('.pins'))arrange(grid)}
let lastWidth=-1
const observer=new ResizeObserver(([entry])=>{
 if(entry.contentRect.width!==lastWidth){lastWidth=entry.contentRect.width;repack()}
})
observer.observe(app)
document.fonts.ready.then(repack)
function syncRail(){
 const active=document.querySelector('.railInner .active')
 if(!active)return
 const rail=active.parentNode
 if(rail.closest('.mainTabs')&&active.offsetLeft+active.offsetWidth<rail.clientWidth-5){rail.scrollLeft=0;return}
 rail.scrollLeft=active.offsetLeft-(rail.clientWidth-active.offsetWidth)/2
}
// Keep the current design family when sorting, if the selected availability supports it.
function filterState10(source,category,kind,sort){
 if(category!=='all'&&category===source.type&&source.facet!=='All'){
  const byFamily={type:category,facet:source.facet,kind,sort}
  if(matches(byFamily).length)return byFamily
 }
 if(kind!=='all')return {type:kind,facet:category==='all'?'All':categories[category],kind:'all',sort}
 return {type:category,facet:'All',kind:'all',sort}
}
const sorting11={featured:'Featured',low:'Price, low to high',high:'Price, high to low',az:'Name, A to Z'}
const availability11={all:'All',custom:'Custom',ready:'Ready to ship'}
function counts11(kind){
 const list=group(kind)
 return Object.entries({all:'All jewelry',...jewelryCategories10}).map(([key,label])=>{
  const n=key==='all'?list.length:list.filter(p=>p.cat===label).length
  return {key,label,n}
 }).filter(c=>c.n)
}
function showFilters(){
 if(viewer||mainHome28()||page.route==='shop'&&['ready','custom'].includes(page.type))return open30()
 const inTab=['custom','ready'].includes(page.type)
 let category=inTab?page.facet.toLowerCase():page.type
 const styles=mainHome28()&&page.channel28==='styles'
 const initial={kind:styles&&['custom','ready'].includes(page.filter28)?page.filter28:inTab?page.type:page.kind,sort:page.sort}
 const field=(name,title,opts)=>`<fieldset><legend>${title}</legend><div class="choices10 ${name}">${Object.entries(opts).map(([v,t])=>`<label><input type="radio" name="${name}" value="${v}" ${v===initial[name]?'checked':''}><span>${t}</span></label>`).join('')}</div></fieldset>`
 show('Filter & sort',`<form id="filters">
 <fieldset><legend>Shop by category</legend><div id="cats11"></div></fieldset>
 <details class="sort11"><summary><span>Availability &amp; sort</span><small id="modes11"></small>${I.ChevronDown}</summary>
 ${field('kind','Availability',availability11)}${field('sort','Sort by',sorting11)}
 <p class="filterHelp" hidden>Sorted by original stock price or custom brass demo estimate.</p>
 <p role="status" class="swap11"></p>
 <button type="submit" class="cta" id="matchCount" aria-live="polite"></button></details>
 <button type="button" class="resetFilters under">Reset filters</button></form>`)
 const f=$('filters'),cats=$('cats11')
 let draft
 function browse(state){
  if(styles&&state.facet==='All'&&state.sort==='featured'&&['all','ready','custom'].includes(state.type)){
   modal.close()
   return changeHome28('styles',state.type)
  }
  go(toHash(state))
 }
 function refresh(){
  const {kind,sort}=Object.fromEntries(new FormData(f))
  const groups=counts11(kind)
  const noStock=!groups.some(c=>c.key===category)
  f.querySelector('.swap11').textContent=noStock?`No ${availability11[kind].toLowerCase()} ${categories[category].toLowerCase()} available. Showing all categories.`:''
  if(noStock)category='all'
  cats.innerHTML=groups.map(c=>`<button type="button" data-category="${c.key}" aria-label="${c.label}" aria-pressed="${category===c.key}" aria-describedby="catCount11-${c.key}">${c.label}<span id="catCount11-${c.key}">${c.n}</span></button>`).join('')
  $('modes11').textContent=availability11[kind]+' · '+sorting11[sort]
  draft=filterState10(page,category,kind,sort)
  const n=matches(draft).length
  f.querySelector('.filterHelp').hidden=!['low','high'].includes(sort)
  $('matchCount').textContent=`Show ${n} ${n===1?'piece':'pieces'}`
 }
 cats.onclick=e=>{
  const target=e.target.closest('button[data-category]')
  if(!target)return
  browse(filterState10({type:'all',facet:'All'},target.dataset.category,f.elements.kind.value,f.elements.sort.value))
 }
 f.addEventListener('change',refresh)
 f.querySelector('.resetFilters').onclick=()=>styles?browse({type:'all',facet:'All',sort:'featured'}):go('#home')
 f.onsubmit=e=>{e.preventDefault();browse(draft)}
 refresh()
}
function toggleSaved(id){
 const ref=savedReference22(id)
 if(!ref)return
 const name=heartName22(id)
 if(saved.has(id))saved.delete(id)
 else{
  if(ref.note)pickReview44(ref.note,activeReviewPart44(ref.note))
  saved.add(id)
 }
 try{localStorage.setItem(saveKey,JSON.stringify([...saved]))}catch{}
 badges()
 $('status').textContent=name+(saved.has(id)?' saved':' removed from saved pieces')
}
function openMenu(){
 show('Explore',igInMenu+menuLink('#home','All jewelry')+menuLink('#daily','Daily · Finished pieces')+menuLink('#names','Names &amp; Initials')+menuLink('#story','From Sketch to Reality')+menuLink('#saved','Saved pieces')+Object.entries(categories).map(([k,label])=>menuLink('#shop/'+k,label)).join('')+`<button class="menuitem" data-act="process">Our process ${I.ChevronRight}</button><button class="menuitem" data-act="help">Client care ${I.ChevronRight}</button>${addQuote('')}`)
}

const instaMark=`<svg class="insta" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" aria-hidden="true"><rect x="2.7" y="2.7" width="18.6" height="18.6" rx="5.5"/><circle cx="12" cy="12" r="4.35"/><circle cx="17.45" cy="6.7" r="1.22" fill="currentColor" stroke="none"/></svg>`;

const igPhoneIcon=`<svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M4.1 17.1A9.25 9.25 0 1 1 7.4 20L2 21.6Z"/><path d="M8.3 6.7c-.8 0-1.6 1.1-1.6 2.2 0 3.6 4.9 8.5 8.5 8.5 1.1 0 2.2-.8 2.2-1.7v-1.2l-3.2-1.5-1.2 1.2a9.2 9.2 0 0 1-3.1-3.1l1.1-1.2-1.4-3.2Z" fill="currentColor" stroke-width=".55"/></svg>`;
const supportContact={
 text:{name:'Text',address:'+1 (213) 929-9329',mark:I.MessageCircle},
 wa:{name:'WhatsApp',address:'+1 (617) 309-7363',mark:igPhoneIcon},
 email:{name:'Email',address:'support@custom365d.com',mark:I.Mail}
};
const currentIG44='@365d4u'
const currentProfile44='https://www.instagram.com/'+currentIG44.slice(1)+'/'
const legacyIG31='@custom365d'
const legacyHelp31='Our new Instagram is '+currentIG44+'. Get help with orders or chats from our previous account, '+legacyIG31
const igQuick=`<button data-act="instagram" class="igQuick" aria-haspopup="dialog" aria-label="${legacyHelp31}" title="${legacyHelp31}"><span>${instaMark} Get help</span></button>`;
const igInMenu=`<button data-act="instagram" class="igMenu">${instaMark}<span>Past orders &amp; chats · ${legacyIG31}</span>${I.ChevronRight}</button>`;
const igGreeting=`Hi! I was chatting with ${legacyIG31} on Instagram. Can we pick up where we left off?`;
function igAppleMobile(nav){
 return /iPhone|iPod|iPad/i.test(nav.userAgent)||(/Macintosh|MacIntel/i.test(nav.userAgent+' '+nav.platform)&&nav.maxTouchPoints>1);
}
function igEncode(text){
 const clean=typeof text.toWellFormed==='function'?text.toWellFormed():Array.from(text,x=>x.length===1&&/[\ud800-\udfff]/.test(x)?'\ufffd':x).join('');
 return encodeURIComponent(clean).replace(/[!'()*]/g,x=>'%'+x.charCodeAt(0).toString(16).toUpperCase());
}
function igURL(key,message,ios,subject='Instagram follow-up with '+legacyIG31){
 const {address}=supportContact[key];
 if(key==='email')return 'mailto:'+address+'?subject='+igEncode(subject)+'&body='+igEncode(message.replace(/\r\n?|\n/g,'\r\n'));
 const digits=address.replace(/\D/g,'');
 if(key==='wa')return 'https://wa.me/'+digits+'?text='+igEncode(message);
 return 'sms:+'+digits+(ios?'&':'?')+'body='+igEncode(message);
}
function generalCareLink(){
 return `<button class="igEmail" ${contactAttrs41('Hi! I have a question about your jewelry.','365D4U - Customer support')}>${I.Headphones} Message Us ${I.ChevronRight}</button>`
}
let igOrigin=null;
function igHome(){
 if(!igOrigin)igOrigin={hash:location.hash,y:scrollY};
 show(`<a class="igCurrent44" href="${currentProfile44}" target="_blank" rel="noopener noreferrer" aria-label="Our new Instagram, ${currentIG44}. Open Instagram">
  <span class="igBrand44"><img src="${A.h0}" alt=""></span>
  <span class="igIdentity"><span class="igStatus">${instaMark} Our new Instagram</span><span class="igGreeting">${currentIG44} ${I.ArrowUpRight}</span></span>
 </a>`,`
 <div class="igPast44">
  <span class="igAvatar" role="img" aria-label="Former profile photo for ${legacyIG31}"></span>
  <div><strong>${legacyIG31}</strong> <span>Previous account</span>
   <p>We can’t read DMs sent to this account.</p></div>
 </div>
 <p class="igIntro31">Need help with a past order or chat?</p>
 ${channels41(igGreeting,'Instagram follow-up with '+legacyIG31)}
 <p class="igNote" id="igNote" aria-live="polite">Review and send in your app.</p>`);
 modal.classList.add('igPanel');
 $('sheetTitle').tabIndex=-1;
 $('sheetTitle').focus({preventScroll:true});modal.scrollTop=0;
 for(const a of modal.querySelectorAll('a[data-channel]'))a.addEventListener('click',()=>{
  const {name,address}=supportContact[a.dataset.channel];
  $('igNote').textContent=name+' · '+address;
 });
}

// Pin the tabs alone after a deliberate downward scroll. Transforming the sticky
// layers keeps every pin in the same place while the header travels offscreen.
let compactHeader11=null,scrollTrack11={anchor:0,fold:false}
function followScroll11(state,y){
 if(y<88)return {anchor:y,fold:false}
 if(state.fold){
  if(state.anchor-y>13)return {anchor:y,fold:false}
  return {anchor:Math.max(state.anchor,y),fold:true}
 }
 if(y>112&&y-state.anchor>34)return {anchor:y,fold:true}
 return {anchor:Math.min(state.anchor,y),fold:false}
}
function igCompact(){
 const alertBar=document.querySelector('.igAlert'),quick=document.querySelector('.igQuick')
 if(!alertBar||!quick)return
 const mast=quick.closest('header'),crossed=alertBar.getBoundingClientRect().bottom<=14
 quick.classList.toggle('compact',crossed)
 mast.classList.toggle('mini',crossed)
 const y=Math.max(0,Math.min(scrollY,document.documentElement.scrollHeight-innerHeight))
 if(compactHeader11!==mast||innerWidth>720||!app.querySelector('.mainTabs')){
  compactHeader11=mast;scrollTrack11={anchor:y,fold:false}
 }else if(!modal.open)scrollTrack11=followScroll11(scrollTrack11,y)
 mast.classList.toggle('fold11',scrollTrack11.fold)
 mast.inert=scrollTrack11.fold
 const shortcuts=app.querySelector('.shopping32')
 if(shortcuts)shortcuts.inert=scrollTrack11.fold
}
addEventListener('scroll',igCompact,{passive:true});
addEventListener('resize',igCompact);
modal.addEventListener('close',()=>{
  if(!modal.open){
  if(igOrigin&&igOrigin.hash===location.hash)scrollTo({top:igOrigin.y,behavior:'instant'});
  igOrigin=null;
  if(isMessage34(entry)&&entry===location.hash){
   if(routeState.prev&&history.length>1)history.back()
   else replacePage(page.route==='saved'?'#saved':listLink30(page.filters30)+sectionSuffix34(page.filters30))
   return
  }
  if(isCustom32(entry)&&entry===location.hash){
   if(routeState.prev?.startsWith('#home')&&history.length>1)history.back()
   else replacePage(listLink30(page.filters30))
   return
  }
  const [route,product]=location.hash.split('/');
  if(['#instagram','#order-help','#chat-help'].includes(route)){
   previous=product&&item(product)?'#ad/'+product:'#home';
   replacePage(previous)
  }
  }
});



const footer=()=>`<footer class="foot"><div class="apart">${logo}<nav><a href="#orders">Client orders</a><button data-act="instagram" class="igFooter">${instaMark} Help with past ${legacyIG31} orders</button><button data-act="process">How custom works</button><button data-act="shipping">Shipping &amp; returns</button><button data-act="care">Warranty &amp; care</button><button data-act="quote:">Start a design</button><button data-act="help">Contact &amp; order help</button><button data-act="saved">Saved pieces</button></nav></div><div class="copy apart"><span>© 365D4U · Custom365D &nbsp;·&nbsp; United States &nbsp;/&nbsp; USD</span><span>Preview · No orders placed. Contact links open your apps.</span></div></footer>`;
const steps=`<div class="steps"><div><b>01</b><p><strong>Show us your idea.</strong>Start with a name, a photo or a sketch. We’ll quote your piece before you commit.</p></div><div><b>02</b><p><strong>Review the design.</strong>See your design and 3D mock-up before production. Your deposit goes toward the total.</p></div><div><b>03</b><p><strong>See the finished piece.</strong>Review the final video before we ship it to you.</p></div></div>`;
const care='Our 1.5-year limited warranty covers eligible manufacturing defects. Send your order number and a photo for review.';
const shipping='U.S. orders need a street address. Delivery depends on the carrier and destination. Eligible returns and exchanges have a 14-day window after signature. Check eligibility with the team before sending a piece back.';
const acc=(t,c)=>`<details class="accord"><summary>${t}${I.Plus}</summary><p>${c}</p></details>`;
const addQuote=id=>`<button class="cta" data-act="quote:${id}">Request a quote ${I.ArrowUpRight}</button>`;
function show(title,html,zoom=false){if(!modal.open)dialogStart={hash:location.hash,y:scrollY};modal.className=zoom?'zoom':'';modal.innerHTML=`<div class="sheetHead apart"><h2 id="sheetTitle">${title}</h2>${icon('close','X','Close')}</div>`+(zoom?html:'<div class="body">'+html+'</div>');if(!modal.open)modal.showModal();modal.scrollTop=0}
function listRow(p,info){
 const custom=p.kind==='custom',base='#watch/'+p.id
 const key=info||(custom?'':pInfo(p)+' · '+sub(p))
 const main=`<a href="${base}${custom?'':'?tier=original'}" class="searchTitle14 pinText"><b>${esc(p.name)}</b>${key?'<small>'+esc(key)+'</small>':''}</a>`
 const prices=custom?startingPrice15(p):`<a href="${base}/options">Material options ${I.ChevronRight}</a>`
 return `<div class="summaryrow search14"><a class="openPhoto" href="${base}"><img alt="${esc(p.name)}" src="${A[p.id]}"></a><div>${main}${custom?'':`<small class="stockSearch13">${esc(stockFacts12[p.id])}</small>`}<div class="searchRates13">${prices}</div></div></div>`
}
const menuLink=(to,text)=>`<a class="menuitem row" href="${to}">${text}${I.ArrowUpRight}</a>`;
function search(q=''){const res=searchCatalog8(q);$('hits').innerHTML=`<div class="kicker">${q?res.length+' matching pieces':'Explore the collection'}</div>${res.length?res.map(p=>listRow(p)).join(''):'<p style="margin-top:18px">Try “chain”, “ring” or “cross”.</p>'+addQuote('')}`}
function thank(title,line){show('Preview complete',`<div class="success">${I.CheckCircle2}<h2>${title}</h2><p>${line}</p></div><a href="#home" class="cta center">Back to the store</a>`)}
function action(act,id){
 switch(act){
 case 'like':changeSave(id);break;
 case 'menu':openMenu();break;
 case 'filters':showFilters();break;
 case 'recover31':recover31();break;
 case 'resume31':modal.close();resumePiece29();break;
 case 'reset30':apply30(clean30(active30().ch));break;
 case 'browse30':setList30(clean30('styles',{category:active30().category}));break;
 case 'top':window.scrollTo({top:0,behavior:'instant'});break;
 case 'saved':go(id==='favorites'?'#saved/favorites':'#saved');break;
 case 'instagram':igHome();break;
 case 'close':modal.close();break;
case 'search':show('Find a piece','<input id="query" type="search" class="field" placeholder="Name, style, metal or stone…" aria-label="Search jewelry" autocomplete="off"><div class="result" id="hits"></div>');search();$('query').focus();break;
case 'bag':bag();break;


case 'process':go('#studio');break;
case 'care':show('Care & repairs','<p>'+care+'</p><br><button class="under" data-act="help">Contact support '+I.ArrowRight+'</button>');break;
case 'shipping':show('Shipping & returns','<p>'+shipping+'</p><br>'+acc('Warranty & repairs',care)+'<button class="ghost" data-act="help">Order help</button>');break;
case 'help':show('Client care',`${igInMenu}${generalCareLink()}${acc('Shipping & returns',shipping)}${acc('Warranty & repairs',care)}${addQuote(item(location.hash.split('/')[1])?.dep?location.hash.split('/')[1]:'')}`);break;
case 'zoom':zoom(id);break;
 case 'quote':startDesign(id?[id]:[]);break;
 case 'return':backToList();break;default: handleFeature(act,id);
 }
}
