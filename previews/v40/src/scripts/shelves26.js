// Keep the viewer's history intact. Give each reference a single position in the home feed.
function feedPlan26(mixed){
 const occupied=new Set()
 function unique(id,src){
  if(occupied.has(id)||src&&occupied.has(src))return false
  occupied.add(id)
  if(src)occupied.add(src)
  return true
 }
 const orders=[],reviews=[]
 for(const g of datesList25.slice(0,2)){
  g.items.forEach((f,i)=>{
   const o=clientOrders.find(x=>x.id===f.id)
   if(o&&unique(o.id,o.src))orders.push({g,i,o})
  })
 }
 const group=group25('reviews')
 group.items.forEach((f,i)=>{
  const n=proofs22.get(f.id)?.note
  if(n&&unique(pieceKey23('notes',f.id),n.origin))reviews.push({g:group,i,n,id:f.id})
 })
 const railReviews=reviews.slice(0,5)
 const notes=new Set(railReviews.map(x=>x.id))
 const rows=[]
 for(const p of mixed){
  if(p.review){
   if(!notes.has(p.view))rows.push(p)
   continue
  }
  if(p.order){
   if(unique(p.order,clientOrders.find(o=>o.id===p.order)?.src))rows.push(p)
   continue
  }
  if(!unique(p.id))continue
  rows.push(p)
 }
 // Keep the first screens shoppable. The reel maintains its independent sequence.
 const byId=new Map(rows.filter(p=>p.id).map(p=>[p.id,p]))
 const take=ids=>ids.map(id=>byId.get(id)).filter(Boolean)
 const opening=take(['h22','r9','h25','s8','h43','h14','r8','h39'])
 const stock=take(['h6','s7','r1']).filter(p=>p.kind==='ready')
 const ready=stock.length>=2&&byId.size>=20?stock:[]
 const reserved=new Set([...opening,...ready].map(p=>p.id))
 const pool=rows.filter(p=>p.id&&!reserved.has(p.id)&&Number.isFinite(p.createdAt32)).sort(newest32)
 const capacity=Math.min(5,byId.size-ready.length-25)
 const arrivals=capacity>=3&&pool.length>=3?pool.slice(0,capacity):[]
 for(const p of arrivals)reserved.add(p.id)
 const pins=[...opening,...rows.filter(p=>!reserved.has(p.id))]
 return {pins,orders,reviews:railReviews,ready,new:arrivals}
}
// Count only shopping cards. Short feeds and small collections get fewer shelves.
// A gap grows with the number of cards in the previous rail.
function spacedFlow33({pins,orders,reviews,ready,new:arrivals=[]}){
 let output='',start=0,end=0
 const rail=(key,rows,gap)=>{
  if(!rows.length)return
  let n=0,i=end
  while(i<pins.length&&n<gap){if(pins[i].id)n++;i++}
  if(n<gap)return
  end=i
  output+=grid(pins.slice(start,end),start)+shelf26(key,rows)
  start=end
 }
 rail('orders',orders,4)
 rail('reviews',reviews,orders.length?Math.min(6,4+Math.ceil(orders.length/3)):5)
 rail('ready',ready,reviews.length>=4?6:5)
 rail('new',arrivals,ready.length?7:5)
 return output+(start<pins.length?grid(pins.slice(start),start):'')
}
function homeFlow26(mixed){
 return spacedFlow33(feedPlan26(mixed))
}
function orderTeaser26({g,i,o}){
 const name=esc(o.title)
 return `<article data-media26="${o.id}">
  <a class="orderTeaser26" draggable="false" href="#orders/${o.id}?channel=for-you" aria-label="View ${name}, completed ${g.title}">
   <img loading="lazy" decoding="async" alt="${name}" draggable="false" src="${A[o.id]}">
   <span class="orderInfo26"><time datetime="${g.key}">${short25(g)}</time><b>${name}</b></span>
  </a>
 </article>`
}
function reviewTeaser26({g,i,n,id}){
 return `<article data-media26="${id}">
  <a class="reviewTeaser26" draggable="false" href="${esc(entryURL21('notes',Number(id.slice(4))-1,false,true))}" aria-label="View customer review. Five stars. ${esc(n.quote)}">
   <div><img loading="lazy" decoding="async" alt="${esc(n.alt)}" draggable="false" src="${n.src}"></div>
   ${stars21()}<blockquote>“${esc(n.quote)}”</blockquote>
  </a>
 </article>`
}
function stockTeaser29(p){
 const price=(p.from?'From ':'')+cash(p.price)
 const fit={h6:'1.5″ · Pendant only',s8:'20″ · Silver · Moissanite',s7:'7″ · Silver · Pink CZ',r1:'2″ · Select metal'}[p.id]
 return `<article data-media26="${p.id}" data-view="${p.view}">
  <a class="stockTeaser29" draggable="false" href="${pinHref21(p)}" aria-label="Shop ${esc(p.name)}, ${price}, ${fit}">
   <img src="${viewSrc21(p.id,p.view)}" draggable="false" loading="lazy" decoding="async" alt="${esc(p.name)}">
   <span class="stockInfo29"><b>${esc(p.name)}</b><small>${fit}</small><strong>${price}${I.ChevronRight}</strong></span>
  </a>
 </article>`
}
function shelf26(key,items){
 if(!items.length)return ''
 const reviews=key==='reviews',ready=key==='ready',fresh=key==='new',title=fresh?'New In':ready?'Ready to Ship':reviews?'Customer Reviews':'Latest Custom Orders'
 const label=fresh?'new arrivals':ready?'ready-to-ship pieces':reviews?'customer reviews':'completed orders in Daily'
 const channel=reviews?'reviews':'daily',dest=fresh?shortcutLink32('new',page.filters30):ready?homeLink28('styles','ready'):homeLink28(channel)
 const play=ready||fresh?'':`<a href="${slide25(items[0].g)}" class="playAll29" aria-label="Play all ${label}">${I.Play} Play all</a>`
 return `<section class="shelf26 row29" data-shelf="${key}" aria-labelledby="heading-${key}">
  <div class="shelfHead26">
   <h2 id="heading-${key}">${fresh?I.Sparkles:''}${title}</h2>${play}
   <a class="seeAll29" href="${esc(dest)}" data-act="${fresh?'continue33':ready?'filter28:ready':'home28:'+channel}" aria-label="See all ${label}">See all ${I.ChevronRight}</a>
   <div class="move26" hidden>
    <button data-move26="-1" aria-label="Previous ${key}">${I.ChevronLeft}</button>
    <button data-move26="1" aria-label="More ${key}">${I.ChevronRight}</button>
   </div>
  </div>
  <div class="track26" role="group" aria-label="${title}" tabindex="0">${items.map(fresh?newTeaser32:ready?stockTeaser29:reviews?reviewTeaser26:orderTeaser26).join('')}</div>
 </section>`
}
function allReviews26(){
 const g=group25('reviews')
 return `<main class="allReviews26">
  <div class="reviewTop26"><button data-act="return" aria-label="Back">${I.ChevronLeft}</button><h1>Customer Reviews</h1>
   <a href="${slide25(g)}">${I.Play} Play all</a></div>
  <div class="reviewList26">${g.items.map((f,i)=>{
   const n=proofs22.get(f.id).note,src=n.source||pages8.reviews+'#:~:text='+igEncode(n.quote)
   return `<article>
    <a class="reviewPicture26" href="${slide25(g,i)}" aria-label="Play review of ${esc(n.subject)}"><img alt="${esc(n.alt)}" src="${n.src}" loading="lazy"></a>
    <div class="reviewNote26">
     <div>${stars21()}<time datetime="${n.date}">${noteDate21(n)}</time></div>
     <blockquote><a href="${slide25(g,i)}">“${esc(n.quote)}”</a></blockquote>
     <a class="origin26" target="_blank" rel="noopener noreferrer" href="${esc(src)}">Original review ${I.ArrowUpRight}</a>
     <div class="reviewCtas26"><a href="${esc(reviewText22(n,false))}" aria-label="Message Us about the ${esc(n.subject)}" target="_top">${I.MessageCircle} Message Us</a>${heart(f.id,'reviewLike26')}</div>
    </div>
   </article>`
  }).join('')}</div>
 </main>`
}
// Native touch scrolling on phones. Mouse drags also work inside the desktop phone frame.
function mountShelves26(){
 for(const node of app.querySelectorAll('[data-shelf]')){
  const track=node.querySelector('.track26'),controls=node.querySelector('.move26')
  let drag=null,slid=false
  const update=()=>{
   const left=track.scrollLeft,max=track.scrollWidth-track.clientWidth
   controls.hidden=max<3
   controls.firstElementChild.disabled=left<2
   controls.lastElementChild.disabled=max-left<2
  }
  const move=dir=>{
   const distance=track.children[1]?.offsetLeft-track.children[0]?.offsetLeft||track.clientWidth
   track.scrollBy({left:dir*distance,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
  }
  controls.onclick=e=>{
   const btn=e.target.closest('button')
   if(btn)move(+btn.dataset.move26)
  }
  track.onkeydown=e=>{
   if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowLeft'?-1:1)}
  }
  track.onscroll=update
  if(typeof ResizeObserver!=='undefined'){
   const ro=new ResizeObserver(()=>{if(node.isConnected)update();else ro.disconnect()})
   ro.observe(track)
  }
  track.onpointerdown=e=>{
   slid=false
   if(e.pointerType==='mouse'&&e.button===0)drag={x:e.clientX,y:e.clientY,left:track.scrollLeft,id:e.pointerId}
  }
  track.onpointermove=e=>{
   if(!drag||e.pointerId!==drag.id||!(e.buttons&1))return
   const dx=e.clientX-drag.x
   if(!slid){
    if(Math.abs(dx)<6||Math.abs(dx)<Math.abs(e.clientY-drag.y))return
    slid=true;track.setPointerCapture(drag.id);track.classList.add('dragging26')
   }
   track.scrollLeft=drag.left-dx
  }
  const end=e=>{
   if(!drag||drag.id!==e.pointerId)return
   drag=null
   if(!slid)return
   track.classList.remove('dragging26')
  }
  track.onpointerup=end
  track.onpointercancel=end
  track.onlostpointercapture=end
  track.addEventListener('click',e=>{
   if(slid&&e.detail){e.preventDefault();e.stopPropagation();slid=false}
  },true)
  update()
 }
}
function shelfPositions26(){
 const positions={}
 for(const node of app.querySelectorAll('[data-shelf]'))positions[node.dataset.shelf]=node.querySelector('.track26').scrollLeft
 return positions
}
function restoreShelves26(record){
 if(record){
  for(const node of app.querySelectorAll('[data-shelf]')){
   const x=record.shelves?.[node.dataset.shelf]
   if(x!=null)node.querySelector('.track26').scrollLeft=x
  }
  return
 }
 if(page.route!=='home')return
 const key=new URLSearchParams(entry.split('?')[1]).get('section')
 if(!['orders','reviews','ready','new'].includes(key))return
 const section=app.querySelector('[data-shelf="'+key+'"]')
 if(!section)return
 // The mast folds on a downward scroll. Leave room for the sticky category tabs.
 const mast=app.querySelector('.mast'),tabs=app.querySelector('.mainTabs')
 const top=section.getBoundingClientRect().top+scrollY-(tabs?.offsetHeight||0)-(innerWidth>720?mast?.offsetHeight||0:0)-9
 scrollTo({top:Math.max(0,top),behavior:'instant'})
 igCompact()
}
