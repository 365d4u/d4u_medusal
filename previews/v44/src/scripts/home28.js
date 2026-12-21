// A home list, a Styles facet and a full-screen reel have independent cursors.
const filters28={all:'All',custom:'Custom',ready:'Ready to Ship',videos:'Videos'}
const homePositions28=new Map()
const watchPositions28=new Map()
let listFilter28='all',reelFilter28=''
function homeSelection28(hash){
 const args=new URLSearchParams(hash.split('?')[1])
 const channel=args.get('channel'),filter=args.get('filter')
 return {channel28:Object.hasOwn(channelLabels27,channel)?channel:'for-you',
  filters30:parse30(hash,Object.hasOwn(channelLabels27,channel)?channel:'for-you'),
  filter28:channel==='styles'&&Object.hasOwn(filters28,filter)?filter:'all'}
}
function homeLink28(ch,filter='all'){
 if(ch==='for-you')return '#home'
 return '#home?channel='+ch+(ch==='styles'&&filter!=='all'?'&filter='+filter:'')
}
function styleLink28(hash,filter='all'){
 return hash+(hash.includes('?')?'&':'?')+'channel=styles'+(filter==='all'?'':'&filter='+filter)
}
function inViewer28(hash,v=viewer){
 const url=v?.channel27==='styles'&&!/[?&]channel=/.test(hash)?styleLink28(hash,v.filter28):hash
 const part=v?.review&&v.part44?.['note'+(v.frame+1)]
 const address=append30(url,v?.filters30)
 return part&&address.startsWith('#reviews/notes')?address+(address.includes('?')?'&':'?')+'part='+part:address
}
function mainHome28(p=page){
 return p?.route==='home'&&p.sort==='featured'&&p.kind==='all'
}
function homeKey28(p=page){
 return p.filters30?listKey33(p.filters30):homeLink28(p.channel28||'for-you',p.filter28||'all')
}
function stylesRows28(filter){
 const type=['custom','ready'].includes(filter)?filter:'all'
 const list=matches({type,kind:'all',sort:'featured',facet:'All'})
 const pieces=list.slice()
 // Styles groups recognizable shapes, with stills first. Videos retains a film-only feed.
 if(filter==='all'||filter==='videos'){
  const picks='h23 h19 h42 s7 h24 r9 h11 s8 h46 h47 h6 h18 h22 h44 h12 h16 h14 h25 h20 h4 h9 h13 r1 h45 h39 h40 s13 h17 h5 h43 h21 h41 r8 h10 h15 s14 h48'.split(' ')
  const weight=p=>picks.includes(p.id)?picks.indexOf(p.id):picks.length
  pieces.sort((a,b)=>weight(a)-weight(b))
 }
 const catalogCover={h19:'photo2',r1:'photo3',h39:'photo5'}
 return pieces.filter(p=>filter!=='videos'||hasClip(p.id)).map(p=>({...p,styleFilter28:filter,view:filter==='videos'?'video':catalogCover[p.id]||'photo'}))
}
function stylesScope28(filter='all'){
 const rows=stylesRows28(filter)
 return {channel27:'styles',filter28:filter,label:'Styles',ids:rows.map(p=>p.id),views:rows.map(p=>p.view)}
}
function rememberList28(record){
 if(!mainHome28())return
 homePositions28.set(homeKey28(),record)
}
function changeHome28(ch,filter){
 if(!Object.hasOwn(channelLabels27,ch))return
 const f=other30(ch,filter)
 const hash=listLink30(f)
 if(page.route!=='home'){go(hash);return}
 if(mainHome28()&&listKey33(f)===homeKey28())return
 remember()
 const state=fresh(hash,routeState.prev)
 if(f.deferred33)state.deferred33=f.deferred33
 history.replaceState(state,'',hash)
 showRoute(state)
}
function changeFilter28(filter){
 if(!Object.hasOwn(filters28,filter))return
 if(!viewer)return changeHome28('styles',filter)
 if(modal.open)modal.close()
 switchChannel27('styles',filter)
}
function styleMenu28(){open30()}
function topHome28(active=false){
 const shop=page.route==='shop'&&['ready','custom'].includes(page.type)
 const ch=shop?'styles':page.channel28,filter=shop?page.type:page.filter28
 const tabs=Object.entries(channelLabels27).map(([key,name])=>`<button data-act="home28:${key}" class="pill${ch===key?' active':''}" ${ch===key?'aria-current="page"':''}>${name}</button>`).join('')
 const tools=filtersButton10(active||has30(page.filters30)||shop)
 return `<h1 class="srText">${channelLabels27[ch]}</h1>
 <div class="rail mainTabs homeTabs28">
  <nav class="railInner" aria-label="Browse channels">${tabs}</nav>
  <button class="igTab11" data-act="instagram" aria-label="${legacyHelp31}" title="${legacyHelp31}" aria-haspopup="dialog"><span>${instaMark} Get help</span></button>
  ${tools}
 </div>${mainHome28()?shoppingInfo33(page.filters30):""}`
}
function album28(ch){
 const groups=groupsFor30(page.filters30),g=groups[0]
 if(!g)return empty30(page.filters30)
 if(ch==='daily')return `<section class="albumHead28 trustTitle29"><h2>Finished orders</h2>
   <a href="${slide25(g)}" aria-label="Play all finished orders">${I.Play} Play all</a></section>
   <div class="batches29">${groups.map(batch29).join('')}</div>`
 const frames=g.items.map(f=>Number(f.id.slice(4))-1)
 const first=append30(entryURL21('notes',frames[0]),page.filters30)
 const piece=picturedPiece31(reviewNotes21[frames[0]],page.filters30.category)
 const play=`<a data-play44="1" href="${esc(first)}" aria-label="Play all customer reviews">${I.Play} Play all</a>`
 const caption=piece?`<span>1 with a ${esc(piece)} pictured</span>`:''
 return `<section class="albumHead28 reviewHead44"><h2>Customer Photos</h2>${frames.length>1?play:caption}</section>
   <section class="pins" aria-label="Customer photo reviews" data-count="${frames.length}">${frames.map(i=>reviewPin21(i)).join('')}</section>`
}
// Split each day's real photos into two balanced columns. Keep the proportions
// of the source photos and the chronological DOM order, even on narrow phones.
function batch29(g,index){
 const entries=g.items.map(f=>clientOrders.find(o=>o.id===f.id))
 const columns=entries.length===1?1:2
 const ratios=entries.map(o=>o.photoRatio28||1),sums=[0,0]
 ratios.forEach((r,i)=>sums[i%columns]+=r)
 const h=columns===1?sums[0]:1/(1/sums[0]+1/sums[1])
 const y=[0,0]
 const tiles=entries.map((o,i)=>{
  const c=i%columns,w=h/sums[c],height=ratios[i]/sums[c]
  const box=`left:${c?(1-w)*100:0}%;width:${100*w}%;top:${100*y[c]}%;height:${100*height}%`
  y[c]+=height
  return dailyPin28({order:o.id,date:g.title,box},index===0?i:i+10)
 }).join('')
 return `<section class="batch29" aria-labelledby="date-${g.key}">
  <div class="batchHead29"><h3 id="date-${g.key}"><time datetime="${g.key}">${g.title}</time></h3>
   <span>${entries.length} piece${entries.length===1?"":"s"}</span>
   <a class="batchPlay29" data-act="playBatch29:${g.key}" href="${slide25(g)}" aria-label="Play ${entries.length} piece${entries.length===1?"":"s"} completed ${g.title}">${I.Play} Play</a>
  </div>
  <div class="mosaic29" style="aspect-ratio:1/${h}">${tiles}</div>
 </section>`
}
function dailyPin28(p,i){
 const id=p.order,o=clientOrders.find(x=>x.id===id)
 return `<article class="pin dailyPin28" data-content="story" data-order="${id}" style="${p.box}">
 <a href="#orders/${id}" aria-label="${esc(o.title)}, finished ${esc(caseDate9(o))}">
  <div class="pinPhoto"><img src="${A[id]}" loading="${i<8?'eager':'lazy'}" alt="${esc(o.description)}" decoding="async"></div>
  <h4>${esc(o.title)}</h4>
 </a>${proofHeart22(orderKey22(o),'pin')}</article>`
}
function home28(){
 const ch=page.channel28
 if(ch==='styles')listFilter28=page.filter28
 const f=page.filters30
 results=isShop30(ch)?items30(f):matches(page)
 const body=!isShop30(ch)?album28(ch):!results.length?empty30(f):ch==='styles'?grid(results):has30(f)?filteredFlow30(f,results):homeFlow26(mixedFeed21(results))
 return `<main class="discover feed home28 ${ch==='for-you'?'editorial':''}" data-home-channel="${ch}"${isShop30(ch)&&f.availability==='ready'?' data-stock-list':''}>${isShop30(ch)?shoppingShortcuts32(f):""}${topHome28()}${body}<div class="tail"><button class="under" data-act="top">Back to top ${I.ArrowUp}</button></div></main>`
}
