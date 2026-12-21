// Both the New In list and the home selection use the catalog's millisecond timestamps.
const newest32=(a,b)=>b.createdAt32-a.createdAt32
const isCustom32=hash=>hash.split('?')[0]==='#custom'
function shortcutLink32(key,f){
 const category=f?.category||'all'
 if(key==='custom')return '#custom'+(category!=='all'?'?category='+category:'')
 // Latest is an ordering, not a new fulfillment type.
 const stock=key==='ready'||f?.availability==='ready'
 const latest=key==='new'||f?.order==='new'
 return listLink30(clean30('styles',{category,availability:stock?'ready':'all',order:latest?'new':'featured'}))
}
function shoppingShortcuts32(f){
 const links=[['ready','Ready to Ship',I.Truck],['new','New In',I.Sparkles],['custom','Get a Quote',I.PencilRuler]]
 return `<nav class="shopping32" aria-label="Shopping shortcuts">${links.map(([key,name,icon])=>{
  const hash=shortcutLink32(key,f),selected=key==='ready'?f.availability==='ready':key==='new'&&f.order==='new'
  return `<a class="quick32-${key}" href="${esc(hash)}" data-act="shortcut32:${key}"${selected?' aria-current="true"':''}${key==='custom'?' aria-haspopup="dialog"':''}>${icon}${name}</a>`
 }).join('')}</nav>`
}
function openShortcut32(key){
 const hash=shortcutLink32(key,active30())
 if(key==='new'&&hash===entry&&page.filters30?.deferred33){
  homePositions28.delete(hash)
  replacePage(hash)
  return
 }
 if(hash===entry){
  scrollTo({top:0,behavior:'instant'});igCompact();return
 }
 // Explicit shopping actions open at the first result. History keeps the previous
 // feed position, including a horizontal drag within the New In shelf.
 if(key!=='custom')homePositions28.delete(hash)
 go(hash)
}
function customSheet32(category){
 const piece={all:'a custom piece',pendants:'a custom pendant',chains:'a custom chain',rings:'a custom ring',bracelets:'a custom bracelet',earrings:'custom earrings'}[category]
 const label=category==='all'?'pieces':groups30[category].toLowerCase()
 const message=category==='all'?"Hi! I'm interested in a custom piece. Can I get a quote and turnaround time?":`Hi! I'd like ${piece}. Can I get a quote and turnaround time?`
 const url=key=>esc(igURL(key,message,igAppleMobile(navigator),'365D4U - Custom jewelry inquiry'))
 const target=clean30('styles',{category,availability:'custom'})
 const matching=items30(target).length>0
 const browse=listLink30(matching?target:clean30('styles',{availability:'custom'}))
 show('Get a Quote',`<div class="quickCustom32">
  <p>Have a design in mind? Send ${category==='all'?'a name, photo or sketch':'your idea for '+piece} for a free quote and timeline.</p>
  <a class="text32" data-channel="text" href="${url('text')}" target="_top">${I.MessageCircleMore} Message Us ${I.ArrowUpRight}</a>
  <small class="draftNote35">Opens a text draft. Add a photo in your app.</small>
  <div class="apps32"><a data-channel="wa" href="${url('wa')}" target="_blank" rel="noopener noreferrer nofollow">${supportContact.wa.mark} WhatsApp</a>
  <a data-channel="email" href="${url('email')}" target="_top">${I.Mail} Email</a></div>
  <a class="more32" href="${esc(browse)}">${matching?'Browse custom '+label:'Browse all custom pieces'} ${I.ArrowRight}</a>
 </div>`)
 modal.classList.add('contact32')
 $('sheetTitle').tabIndex=-1
 $('sheetTitle').focus({preventScroll:true})
}
function newTeaser32(p){
 const name=esc(p.name),price=esc(pInfo(p)),kind=p.kind==='ready'?'Ready to Ship':'Custom'
 const play=p.view==='video'?`<span class="play26">${I.Play}</span>`:''
 return `<article data-media26="${p.id}" data-view="${p.view}">
  <a class="stockTeaser29 arrival32" draggable="false" href="${pinHref21(p)}" aria-label="View ${name}, ${kind}, ${price}">
   <img src="${viewSrc21(p.id,p.view)}" draggable="false" loading="lazy" decoding="async" alt="${name}">${play}
   <span class="stockInfo29"><b>${name}</b><small>${kind}</small><strong>${price}${I.ChevronRight}</strong></span>
  </a>
 </article>`
}
