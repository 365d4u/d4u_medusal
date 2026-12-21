const jewelryCategories10={pendants:'Pendants',chains:'Chains',rings:'Rings',bracelets:'Bracelets',earrings:'Earrings'}
const homeTabs10={all:'For You',custom:'Custom',ready:'Ready to Ship'}
const feedOptions={...homeTabs10,...jewelryCategories10}
const isFeed=()=>['home','shop','instagram','order-help','chat-help'].includes(page.route)
const filtersButton10=active=>`<button class="filterBtn${active?' applied':''}" data-act="filters" aria-label="Filter and sort" aria-haspopup="dialog">${I.SlidersHorizontal}<span>Filters</span></button>`
function filterSummary10(type,kind,sort,facet='All'){
 const status=[facet!=='All'?facet:'',kind!=='all'?feedOptions[kind]:'',({low:'Price ↑',high:'Price ↓',az:'A–Z'})[sort]].filter(Boolean).join(' · ')
 return `<a class="activeFilter" href="${toHash({type})}" aria-label="Clear filters, ${status}">${results.length} ${results.length===1?'piece':'pieces'} · ${status} ${I.X}</a>`
}
function frontRail(){
 const {type,sort,kind,facet}=page
 const active=sort!=='featured'||kind!=='all'||facet!=='All'
 return topHome28(active)+(active?filterSummary10(type,kind,sort,facet):'')
}
const notes={h23:'Add a side message',h22:'Your name in script',h19:'Baguette links',h24:'Your two initials',h46:'Old English initials',h14:'Add a name',h25:'Interlock two letters',h42:'Frame your photo',h17:'Your name in brush script',h39:'Pavé wrap',h20:'Your name in crystal',h44:'Choose a letter',h16:'Choose a number',h5:'2 mm · Add a name',h43:'Use your logo',h48:'Coiled initials',h10:'Add a photo & name',h15:'Add a name',h21:'Two initials',h45:'Pick your number',h41:'Double-sided',h12:'2 mm · Add a name',h47:'Make it your initials',h11:'Add a photo',h4:'Custom round medallion',h9:'Your name in script',h40:'Stack two letters',s13:'5 mm tennis links',h13:'Mini lettering'}
// Card prices use the same product type as the viewer. Deposits are never retail prices.
// The cross starts at the brass price. Neither the stone nor a chain is confirmed.
const stockFacts12={
 r9:'US 9 only · Brass · CZ',
 s8:'20″ · Silver · Moissanite',
 s7:'7″ · Silver · Pink CZ',
 h6:'1.5″ · Brass · Moissanite · Pendant only',
 r1:'Confirm stones & chain'
}
// Size first, then gem or metal choices. Keep full facts for search and screen readers.
const stockLine40={
 r9:'US 9 · CZ',
 h6:'1.5″ · Moissanite',
 s8:'20″ · Moissanite',
 s7:'7″ · Pink CZ',
 r1:'Inquiry only'
}
// Opening a card never makes a material decision for the shopper.
function pinHref21(p,stock=false){
 const params=new URLSearchParams()
 if(stock)params.set('tier','original')
 if(p.view&&p.view!=='photo')params.set('view',p.view)
 const hash='#watch/'+p.id+(params.size?'?'+params:'')
 return esc(p.styleFilter28?styleLink28(hash,p.styleFilter28):hash)
}
function startingPrice15(p,scoped=false){
 const start=startingTier17(p)
 const kind=scoped?'':'<span>Custom</span><i aria-hidden="true">·</i>'
 const label=`View ${p.name}, from ${cash(start.price)}${start.demo?' (demo estimate)':''}`
 return `<a class="from15" href="${pinHref21(p)}" aria-label="${esc(label)}">
 ${kind}<strong>From ${cash(start.price)}</strong>${start.demo?'<small>Demo</small>':''}</a>`
}
function stockPrice14(p,scoped,simple){
 const fact=stockFacts12[p.id],price=(p.from?'From ':'')+cash(p.price)
 const stock=isInquiryOnly42(p)&&!scoped?'<span class="kind7 inquiryKind42">Inquiry only</span>':scoped?'':'<span class="kind7"><i aria-hidden="true"></i>Ready to Ship</span>'
 const size=simple&&p.id==='r9'?'<small class="only15">US 9<span class="cz22"> · CZ</span></small>':''
 const details=simple?'':`<small class="stockFact9">${esc(scoped?stockLine40[p.id]||fact:fact)}</small>`
 return `<a class="originalPrice14"${p.from?' data-from':''} href="${pinHref21(p,true)}" aria-label="${esc(`View ${p.name}, ${isInquiryOnly42(p)?'Inquiry only':'Ready to Ship'}, ${price}, ${fact}`)}">
 <span class="meta7 ready"><span class="money7">${price}</span>${stock}${size}</span>${details}</a>`
}
function pinCaption7(p){
 const stockList40=mainHome28()&&page.filters30?.availability==='ready'
 const ready=p.kind==='ready',scoped=stockList40||isFeed()&&(page.type===p.kind||page.kind===p.kind||p.styleFilter28===p.kind)
 const simple=!ready||(!stockList40&&isFeed()&&page.type==='all'&&page.kind==='all'&&p.styleFilter28!=='ready')
 const price=ready?stockPrice14(p,scoped,simple):startingPrice15(p,scoped)
 return `<div class="pinFoot7 compact14${simple?' simple15':''}">
 <a class="pinText" href="${pinHref21(p)}" aria-label="View ${esc(p.name)}, ${isInquiryOnly42(p)?'Inquiry only':ready?'Ready to Ship':'Custom'}">
 <h3>${esc(p.name)}</h3></a>
 ${price}${heart(p.id)}</div>`
}
// One canonical cover per design. Swiping through the gallery never changes the list.
const feedMovies=new Set(['h22','h6','h17','h25','h39','h16','h43','h10','r1','h45','h12','h9','h40','h13','h21','s7','s14'])
const covers23={h19:'photo2'}
function cover23(p){
 return covers23[p.id]||(feedMovies.has(p.id)&&hasClip(p.id)?'video':'photo')
}
// A discovery edit of real product films, alternate angles and independent orders.
// Each style appears once, including those featured in the in-stock row.
const motion29=new Set('h22 h25 h43 h6 h39 h45 h23 h17 s7 r1 h20 h5 h21 h12 h9 h40 s14 h13'.split(' '))
const angles29={r9:'photo2',h41:'photo5',h19:'photo3',h24:'photo4',h44:'photo5',h42:'photo5',h47:'photo4',h4:'photo4',r8:'photo3'}
const edit29='h22 r9 h25 h43 h14 h10 h6 h39 h41 h45 h23 h17 s8 s7 r1 h48 h19 h46 h44 h24 h11 h16 h20 s14 h47 h42 h9 h4 h18 h21 h15 h5 h40 s13 r8 h12 h13'.split(' ')
function mixedFeed21(results){
 const available=new Map(results.map(p=>[p.id,p])),cards=[]
 for(const id of [...edit29,...available.keys()]){
  const p=available.get(id)
  if(!p)continue
  const angle=angles29[id]
  const view=motion29.has(id)&&hasClip(id)?'video':angle&&media[id].images.length>=Number(angle.slice(5))?angle:'photo'
  cards.push({...p,view})
  available.delete(id)
 }
 const extra=[[17,{order:'CD26JUL1246'}],[21,{review:'notes',view:'note4'}],
  [26,{order:'CD26JUL0111'}],[31,{order:'CD26AUG0426'}],[36,{review:'notes',view:'note7'}],[40,{order:'CD25JAN657'}]]
 for(const [pos,post] of extra)cards.splice(pos,0,post)
 return cards
}
function mediaLabel21(p){
 return p.view==='video'?'Video':''
}
function clientPin21(id,i){
 const o=clientOrders.find(o=>o.id===id)
 const ratio={CD26JUL1393:.94,CD26JUL0111:.9,CD25JAN657:1.18,CD26JUL1308:1.15,CD26JUL1246:1.2,CD26AUG0426:1.3}
 return `<article class="pin clientPin21${o.feature?' ideaPin24':''}" data-content="story" data-order="${id}">
  <a href="#orders/${id}${mainHome28()?'?channel=for-you':''}" aria-label="View completed client order, ${esc(o.title)}">
   <div class="pinPhoto" style="aspect-ratio:1 / ${ratio[id]||1}"><img src="${A[id]}" loading="${i<8?'eager':'lazy'}" alt="${esc(o.description)}" decoding="async">
    <span class="mediaBadge21">${o.feature?'Design idea':'Client order'}</span></div>
   <div class="pinText"><h3>${esc(o.title)}</h3><span>${o.feature?'Explore this detail':'Make one like this'} ${I.ArrowUpRight}</span></div>
  </a>${proofHeart22(orderKey22(o),'pin')}</article>`
}
function card(p,i){
 if(p.order)return p.date?dailyPin28(p,i):clientPin21(p.order,i)
 if(p.review)return reviewPin21(Number(p.view.slice(4))-1,mainHome28()&&page.channel28==='for-you')
 if(!p.view){
  const play=hasClip(p.id)&&!['h15','h20'].includes(p.id)&&!['piece','ad','story'].includes(page.route)&&(isFeed()&&page.type==='all'?feedMovies.has(p.id):i%5===1)
  p={...p,view:isFeed()?cover23(p):covers23[p.id]||(play?'video':'photo')}
 }
 const clip=p.view==='video',label=mediaLabel21(p)
 const art=['sketch','study'].includes(p.view)
 const aspect=mock22(p.id,p.view)?1.25:art?1.08:p.view==='photo2'?1:p.aspect
 const source=viewSrc21(p.id,p.view)||A[p.id]
 const motion=clip?`<video class="swatch" muted playsinline loop disablepictureinpicture preload="none" data-movie="${p.id}" poster="${source}" aria-hidden="true"></video>`:''
 const play=clip?`<button class="playPin" aria-label="Play ${p.name} video" data-act="film:${p.id}">${I.Play}</button>`:''
 const badge=label&&!clip?`<span class="mediaBadge21">${label}</span>`:''
 return `<article class="pin" data-content="product" data-id="${p.id}" data-view="${p.view}"><a class="openPhoto" href="${pinHref21(p)}" aria-label="Browse ${esc(p.name)}${label?', '+label:''} full screen"><div class="pinPhoto" style="aspect-ratio:1 / ${aspect}"><img src="${source}" data-fallback="${p.id}" loading="${i<8?'eager':'lazy'}" decoding="async" alt="${art?label+' for ':''}${esc(p.desc)}">${motion}${badge}</div></a>
 ${pinCaption7(p)}${play}</article>`
}
function listing(){
 if(mainHome28())return home28()
 results=matches(page)
 const editorial=page.type==='all'&&page.kind==='all'&&page.sort==='featured'
 const mixed=editorial?mixedFeed21(results):results.slice()
 if(page.type==='custom'&&page.sort==='featured'&&page.facet==='All'&&results.length>4&&clientOrders[2]){
  mixed.splice(4,0,{order:clientOrders[2].id})
 }
 const customOnly=page.type==='custom'||page.kind==='custom'
 const intro=customOnly&&results.length?'<p class="customNote12"><strong>Demo estimates.</strong> Tap the name in full screen to compare metals.</p>':''
 return `<main class="discover feed home28 ${editorial?'editorial':''}">${rail()}${intro}${editorial?homeFlow26(mixed):grid(mixed)}<div class="tail"><button class="under" data-act="top">Back to top ${I.ArrowUp}</button></div></main>`
}
function relatedPage(p){
 return `<main class="discover similar"><div class="subTop">${bareBack()}<a href="#watch/${p.id}">View piece ${I.ArrowUpRight}</a></div><div class="seed"><img src="${A[p.id]}" alt=""><div><small class="overline">More like this</small><h1>${p.name}</h1></div></div>${grid(getSimilar(p))}${endCTA()}</main>`
}
const recentKey='365d4u:preview-v44:recent'
let recently=[]
try{recently=JSON.parse(localStorage.getItem(recentKey)||'[]').filter(item).slice(0,12)}catch{recently=[]}
function seen(id){
 if(!item(id))return
 recently=[id,...recently.filter(old=>old!==id)].slice(0,12)
 try{localStorage.setItem(recentKey,JSON.stringify(recently))}catch{}
}
function explorePage(){
 const sections={pendants:'h6',chains:'h19',rings:'r9',bracelets:'s7',earrings:'r8',ready:'s8'}
 const tiles=Object.entries(sections).map(([key,id])=>`<a href="#shop/${key}"><img alt="" src="${A[id]}"><span>${categories[key]}</span></a>`).join('')
 return `<main class="discover hub explore10">
 <div class="head10"><h1>Explore</h1><button data-act="create" class="start21">${I.Plus} Start a design</button></div>
 <a class="dailyLink25" href="#daily"><img src="${A.CD26JUL1393}" alt=""><b>Daily <small>Finished pieces by date</small></b>${I.ArrowUpRight}</a>
 <nav aria-label="Shop by category" class="cats10">${tiles}</nav>
 <nav class="collections21" aria-label="Custom jewelry">
 <a href="#names"><img alt="" src="${A.h22}"><span>Names &amp; initials</span>${I.ChevronRight}</a>
 <a href="#shop/custom"><img alt="" src="${A.h23}"><span>All custom</span>${I.ChevronRight}</a>
 </nav>
 <nav class="extra26" aria-label="Customer stories and making">
 <a href="#home?channel=reviews"><img src="${A.note4}" alt="">Reviews ${I.ChevronRight}</a>
 <a href="#stories/making/1"><img src="${viewSrc21('h23','sketch')}" alt="">Making ${I.Play}</a>
 </nav>
 <nav class="studioLinks21" aria-label="Studio archive">
 <a href="#orders">${I.Images}Client orders</a>
 <a href="#story">${I.DraftingCompass}Design process</a>
 <a href="#studio">${I.Gem}Inside 365D4U</a>
 </nav>
 </main>`
}
function myDesigns20(){
 const records=[]
 for(const p of products){
  if(p.kind!=='custom')continue
  p.tiers.forEach((tier,i)=>{
   const r=depositForTier20(p,tier)
   if(!r)return
   records.push(`<a class="summaryrow designRow20" href="#watch/${p.id}/deposit?tier=${metals14[i]}">
    <img alt="" src="${A[p.id]}"><div><b>${esc(p.name)} · ${esc(tier.metal)}</b>
    <small>${esc(r.ref)} · ${cash(r.amount)} simulated</small></div>${I.ChevronRight}</a>`)
  })
 }
 return records.length?`<section class="myDesigns20"><h2>Design progress</h2>${records.join('')}
 <small>Previews in this tab only. No orders or charges.</small></section>`:''
}
function mePage(){
 return `<main class="hub profile">
 <div class="head10"><h1>My pieces</h1><button data-act="create" class="start21">${I.Plus} Start a design</button></div>${myDesigns20()}
 <a class="summaryrow" href="#saved">${I.Heart}<div><b>Saved pieces</b><small>${saved.size+laterRows9().length?saved.size+laterRows9().length+' saved on this device':'Save ideas for a custom design'}</small></div>${I.ChevronRight}</a>
 <button class="summaryrow" data-act="bag">${I.ShoppingBag}<div><b>Shopping bag</b><small>${count()} ${count()===1?'piece':'pieces'}</small></div>${I.ChevronRight}</button>
 <h2>Recently viewed</h2>
 ${recently.length?`<div class="recent5">${recently.map(id=>`<a href="#watch/${id}"><img alt="" src="${A[id]}">${item(id).name}</a>`).join('')}</div>`:`<a class="under" href="#home">Find your first piece ${I.ArrowRight}</a>`}
 <h2>Client care</h2>${igInMenu}
 <button class="menuitem" data-act="process">How custom orders work ${I.ChevronRight}</button>
 <button class="menuitem" data-act="help">Contact &amp; order help ${I.ChevronRight}</button>
 <p>Preview · Saved pieces and recent views stay on this device.</p></main>`
}
function launchDesign(){
 const button=(act,ic,title,copy)=>`<button class="designPath" data-act="${act}"><i>${ic}</i><span><b>${title}</b><small>${copy}</small></span>${I.ChevronRight}</button>`
 show('Start a design',resumeDesign9()+button('saved:favorites',I.Heart,'Mix saved pieces',saved.size?`${saved.size} saved · Choose details to combine`:'Pick a few pieces for inspiration')+button('personal',I.PencilLine,'Use a name or initials','Choose lettering and add a message')+button('photoIdea',I.ImagePlus,'Use a reference photo','Preview here, then attach in your chat')+button('quote:',I.Sparkles,'Describe your idea','Start a blank design brief')+disclaimer)
}
function dock(){
 const tab=isFeed()?'home':page.route==='saved'?'saved':page.route==='me'?'me':'explore'
 const dest=(to,ic,label)=>`<a href="#${to}" ${tab===to?'aria-current="page"':''}><i>${ic}${to==='saved'?'<b id="dockCount" hidden></b>':''}</i>${label}</a>`
 return `<nav class="bottomNav dock21" aria-label="Main">${dest('home',I.House,'Home')}${dest('explore',I.Compass,'Explore')}<button type="button" class="message34" data-act="message34" aria-haspopup="dialog"><i>${I.Headphones}</i>Message Us</button>${dest('saved',I.Heart,'Saved')}${dest('me',I.UserRound,'Me')}</nav>`
}
let toastTimer
function clearToast(){clearTimeout(toastTimer);$('savedCue')?.remove()}
function savedFeedback(id){
 if(page.route==='stories')return
 clearToast()
 if(!saved.has(id)||modal.open)return
 const feedback=saved.size>1?saved.size+' pieces saved':'Saved'
 app.insertAdjacentHTML('beforeend',`<aside id="savedCue"><img alt="" src="${A[id]}"><span role="status">${feedback}</span><button data-act="saved:favorites">View saved ${I.ArrowUpRight}</button>${icon('dismiss','X','Dismiss')}</aside>`)
 toastTimer=setTimeout(clearToast,3000)
}
