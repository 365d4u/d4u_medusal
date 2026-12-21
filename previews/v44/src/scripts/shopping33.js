// A seen product is a card actually in view for part of a second, or one the
// shopper opened. Keep this local to the tab. It must never suppress reel clips.
const seenCards33=new Set()
let seenObserver33
const dwellTimers33=new Map()
function watchCards33(){
 seenObserver33?.disconnect()
 for(const timer of dwellTimers33.values())clearTimeout(timer)
 dwellTimers33.clear()
 if(!mainHome28()||!isShop30(page.channel28))return
 const observer=new IntersectionObserver(entries=>{
  if(observer!==seenObserver33)return
  for(const entry of entries){
   const el=entry.target
   clearTimeout(dwellTimers33.get(el))
   dwellTimers33.delete(el)
   const id=el.dataset.id||el.dataset.media26
   if(!entry.isIntersecting||entry.intersectionRatio<0.55||!item(id)||seenCards33.has(id))continue
   dwellTimers33.set(el,setTimeout(()=>{
    dwellTimers33.delete(el)
    if(observer!==seenObserver33||!el.isConnected||document.hidden||modal.open)return
    // A horizontal rail can be clipped by its scrollport and the pinned header.
    const box=el.getBoundingClientRect()
    const top=app.querySelector('.homeTabs28')?.getBoundingClientRect().bottom||0
    const bottom=app.querySelector('.bottomNav')?.getBoundingClientRect().top||innerHeight
    const visible=Math.max(0,Math.min(bottom,box.bottom)-Math.max(0,top,box.top))
    if(visible>=0.55*box.height)seenCards33.add(id)
   },400))
  }
 },{threshold:[0,.55,.8,1],rootMargin:'-54px 0px -55px 0px'})
 seenObserver33=observer
 for(const card of app.querySelectorAll('.home28 article[data-id],.home28 article[data-media26]'))observer.observe(card)
}
function continue33(){
 // Freeze the partition at the tap. Scrolling the results or opening a detail
 // must not shuffle the current list. Share links always have the canonical sort.
 const ids=products.filter(p=>seenCards33.has(p.id)||impressions22.has(p.id)).map(p=>p.id)
 const deferred=ids.length&&ids.length<products.length?ids:null
 const hash=shortcutLink32('new',active30())
 homePositions28.delete(hash+(deferred?'|continue':''))
 go(hash,false,false,deferred)
}
function restoreOrder33(p,state){
 if(p.route==='home'&&p.filters30?.order==='new'&&state.deferred33)p.filters30.deferred33=state.deferred33
 return p
}
const listKey33=f=>listLink30(f)+(f.deferred33?'|continue':'')
function shoppingInfo33(f){
 const chip=chip30(f)
 if(!results.length)return chip
 if(f.availability==='ready'){
  const long=filterText30(f).length>1
  return `<div class="fulfillment33${long?' combined33':''}">${chip}<small>${dispatch22}</small></div>`
 }
 if(f.deferred33)return `<div class="fulfillment33">${chip}<button class="unseen33" data-act="shortcut32:new" aria-label="Unseen first. Show newest first">Unseen first ${I.X}</button></div>`
 return chip
}
