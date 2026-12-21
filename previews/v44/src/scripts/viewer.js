const pad=n=>String(n).padStart(2,'0')
let viewer=null, swipe=null, ignoreUntil=0, wheelUntil=0
function scopeFor(id){
 if(page.route==='stories'&&clientOrders.some(o=>o.id===id))return channelScope27('daily')
 const rows=[...app.querySelectorAll('.pin[data-id],.pin[data-order],.pin[data-review]')].map(el=>el.dataset)
 const ids=rows.map(r=>r.id||r.order||r.review)
 const views=rows.map(r=>r.view||(r.review?'note1':'photo'))
 const label=page.route==='names'?'Names & Initials':page.route==='similar'||page.route==='story'?'Similar pieces':feedOptions[page.kind==='all'?page.type:page.kind]||'For You'
 if(page.route==='shop'&&['ready','custom'].includes(page.type)&&item(id)&&ids.includes(id)){
  const rows=ids.map((x,i)=>({x,view:views[i]})).filter(r=>item(r.x))
  return {channel27:'styles',filter28:page.type,label:'Styles',ids:rows.map(r=>r.x),views:rows.map(r=>r.view)}
 }
 if(page.route==='me'&&recently.includes(id))return {ids:recently.slice(),label:'Recent'}
 if(page.route==='saved')return savedScope22()
 if($('hits')){
  const hitIds=[...new Set([...$('hits').querySelectorAll('a')].map(a=>a.hash.split('?')[0].split('/')[1]).filter(item))]
  if(hitIds.includes(id))return {ids:hitIds,label:'Search'}
 }
 if(app.querySelector('.feed.editorial'))return homeScope21()
 return ids.includes(id)?{ids,views,label,discovery22:false}:homeScope21()
}
function startViewer(p,state){
 const id=p.id
 const scope=state.scope?.ids?.includes(id)?state.scope:entryScope27(id,state.hash)
 const frame=frame21(id,state.hash),key=viewKeys21(id)[frame]
 const wanted=id==='notes'&&new URLSearchParams((state.hash||'').split('?')[1]).get('view')===key+'b'?key+'b':key
 let exact=scope.ids.findIndex((x,i)=>x===id&&scope.views?.[i]===wanted)
 if(exact<0&&id==='notes')exact=scope.ids.findIndex((x,i)=>x===id&&scope.views?.[i]?.replace(/b$/,'')===key)
 const index=scope.ids[state.pos]===id?state.pos:exact>=0?exact:Math.max(0,scope.ids.indexOf(id))
 viewer={...scope,index,origin22:state.origin22||{},back22:state.back22||[],ahead22:state.ahead22||[]}
 activate21(viewer,id,frame)
 if(viewer.review)restoreReviewPart44(reviewNotes21[frame],new URLSearchParams((state.hash||'').split('?')[1]).get('part'))
 if(viewer.channel27==='styles')reelFilter28=viewer.filter28
 if(viewer.channel27||viewer.discovery22)rememberFilters31(active30())
 if(viewer.review&&reviewNotes21[frame].extraSrc&&new URLSearchParams((state.hash||'').split('?')[1]).get('view')===key+'b')viewer.extra21=true
 viewer.visited=state.visited||{}
 setOrigin22(viewer,id)
 state.origin22=viewer.origin22
 state.visited=viewer.visited
 state.scope=scope;state.frame=frame;state.pos=index
 if(state.hash)history.replaceState(state,'',state.hash)
 return '<main class="viewer" aria-label="Full screen jewelry viewer"><section class="reel" id="reel"></section></main>'
}
function updateView21(){
 const v=viewer
 routeState.frame=v.frame;routeState.pos=v.index
 delete routeState.clip27
 routeState.hash=entry=inViewer28(entryURL21(v.ids[v.index],v.frame,v.extra21,!!v.discovery22),v)
 v.visited[v.index]=currentKey21()+(v.extra21?'b':'')
 routeState.visited=v.visited
 routeState.scope=viewerScope27(v)
 routeState.origin22=v.origin22;routeState.back22=v.back22;routeState.ahead22=v.ahead22
 rememberMedia22()
 history.replaceState(routeState,'',entry)
 page=current()
 updateTitle()
}

let lastTap=null,filmToResume=null
function doubleFavorite(e){
 const now=performance.now()
 const prev=lastTap
 lastTap={id:page.id,x:e.clientX,y:e.clientY,time:now}
 if(!prev||prev.id!==page.id||now-prev.time>340||Math.hypot(e.clientX-prev.x,e.clientY-prev.y)>40)return
 lastTap=null
 const favorite=activeProof22()||page.id
 if(!saved.has(favorite))changeSave(favorite)
 const heartCue=document.createElement('div')
 heartCue.className='heartBurst';heartCue.setAttribute('aria-hidden','true')
 heartCue.innerHTML=I.Heart
 const stage=$('hero5'),r=stage.getBoundingClientRect()
 heartCue.style.left=Math.min(r.width-42,Math.max(42,e.clientX-r.left))+'px'
 heartCue.style.top=Math.min(r.height-42,Math.max(55,e.clientY-r.top))+'px'
 stage.appendChild(heartCue)
 setTimeout(()=>heartCue.remove(),740)
}
function suspendFilm(){
 const film=$('film5')
 if(film&&!film.paused){filmToResume=film;film.pause()}
}
function resumeFilm(){
 const el=filmToResume;filmToResume=null
 if(!document.hidden&&el&&el===$('film5')&&!noAuto())el.play().catch(()=>{})
}
function syncCommentCount(id){
 if(!viewer||page.id!==id)return
 const count=commentCount(id)
 for(const n of document.querySelectorAll('[data-replies]'))n.textContent=count?String(count):''
}
function primary6(p,cls){
 if(isInquiryOnly42(p))return `<button class="${cls}" ${contactAttrs41(verifyBody42(p),'365D4U · '+p.name)}>${I.Headphones} Message Us</button>`
 return p.kind==='ready'?`<button class="${cls}" data-act="buyNow:${p.id}" aria-live="polite">${purchaseLabel12(p.id)}</button>`:
 `<button class="${cls}" data-act="message:${p.id}">${I.Headphones} Get a Quote</button>`
}
function viewBar10(){
 const v=viewer,n=v.ids.length,unit=v.label==='Client orders'?'client order':v.label==='Reviews'?'review':'piece'
 return `<header class="viewBar bar27">
 <div class="tools8">${icon('return','X','Close full screen')}<button id="reelCart8" aria-label="Shopping bag" data-act="watchBag">${I.ShoppingBag}<b id="reelCount8" hidden></b></button></div>
 ${channelBar27()}
 <div class="context27">${relatedChannel27()}</div>
 ${n>1?`<div class="steps27">${icon('prevPiece','ChevronUp','Previous '+unit)}${icon('nextPiece','ChevronDown','Next '+unit)}</div>`:''}
 <div class="right30"><button class="help5" aria-label="${legacyHelp31}" title="${legacyHelp31}" data-act="instagram">${instaMark}<span>Get help</span></button>${filtersButton10(has30(v.filters30))}</div></header>`
}
// The image, price and contact action must always refer to the same view.
// Free-form details stay in the quote editor until explicitly shared there.
function viewerInfo36(p){
 const id=p.id,ready=p.kind==='ready',t=ready?null:chosenTier13(p)
 const price=ready?skuFor(selectedKey6(id)).price:t?.price??Math.min(...p.tiers.map(t=>t.price))
 const from=ready?needsMetal18(id):!t
 const labels=[]
 if(ready){
  const fixed={r9:'US 9 only · Brass · CZ',h6:'1.5″ pendant only · Brass · Moissanite',s7:'7″ · 5 mm · Silver · Pink CZ'}
  if(fixed[id])labels.push(fixed[id])
  else {
   const [m,f]=picked6[id]||[]
   const finish=f!=null?colorLabel17(options6[id].finish[f]):''
   if(id==='s8')labels.push('20″ · Silver · Moissanite'+(finish?' · '+finish:' · 3 mm'))
   if(id==='r1'){
    const metal=m==null?'':m===1?'925 Silver':'Brass'
    labels.push([metal,finish,'Confirm stones & chain'].filter(Boolean).join(' · '))
   }
  }
 }else{
  labels.push(t?t.metal:'Choose metal')
  if(p.basis?.includes('Pendant only'))labels.push('Pendant only')
 }
 return `<strong>${from?'From ':!ready&&quickOptions9(id).change.trim()?'Est. ':''}${cash(price)}</strong>${labels.map((l,i)=>'<i aria-hidden="true">·</i>'+(i===0&&!ready?'<span class="metalCue43">'+esc(l)+I.ChevronUp+'</span>':'<span>'+esc(l)+'</span>')).join('')}${ready?'':'<small>Demo</small>'}`
}
function floatingSummary(p){
 const id=p.id,ready=p.kind==='ready',deposit=depositAmount19(p)
 const contact=ready?'':`<button type="button" class="action36 main36" data-act="customContact41:${id}" aria-haspopup="dialog" aria-label="Message Us about ${esc(p.name)}">${I.Headphones} Message Us</button>`
 const second=deposit?`<button type="button" class="action36 alt36" data-act="deposit36:${id}" aria-haspopup="dialog"><span data-label36>${depositRecord20(p)?'View progress':cash(deposit)+' Deposit'}</span>${I.ChevronRight}</button>`:''
 return `<div class="floatInfo"><div class="heading37"><h1><button type="button" data-act="${ready?'variants':'message'}:${id}" aria-label="${esc(p.name)}, ${ready?'purchase options':'customize'}" aria-describedby="meta18" aria-haspopup="dialog"><span class="pieceName18">${esc(p.name)}</span>${ready?' <span class="detailsTag18">'+(id==='s8'?'<small>Finish</small>':'')+I.ChevronUp+'</span>':''}</button></h1>${isInquiryOnly42(p)?'<span class="pending42">Inquiry only</span>':ready?'<span class="stockLabel37">Ready to Ship</span>':'<span class="made43">Custom</span>'}</div>
 <button type="button" class="floatMeta priceLink43" id="meta18" data-act="configure43:${id}" aria-haspopup="dialog" aria-live="polite">${viewerInfo36(p)}</button>${shipLine42(p)}</div>
 <div class="actions36${!ready&&!deposit?' single36':''}">${ready?stockActions36(p):contact+second}</div>`
}
function refreshFloating(p){
 for(const area of document.querySelectorAll('.floatingSummary')){
  if(area.dataset.item!==p.id)continue
  // Preserve the original controls, so dismissing a sheet restores focus.
  const info=area.querySelector('.floatMeta')
  if(info)info.innerHTML=viewerInfo36(p)
  const label=area.querySelector('[data-label36]')
  if(label)label.textContent=depositRecord20(p)?'View progress':cash(depositAmount19(p))+' Deposit'
 }
}
function viewerBody(){
 if(viewer.review)return reviewBody21()
 if(viewer.orders)return orderBody21(clientOrders.find(o=>o.id===viewer.ids[viewer.index]))
 const p=item(page.id),c=commentCount(p.id)
 return `${viewBar10()}
 <div class="stage6 floatMedia">
 <div class="stage5" id="hero5"></div>
 <nav class="social6 floatRail" aria-label="Piece actions">
 ${heart(p.id,'socialSave')}
 <button data-act="comments:${p.id}" aria-label="Comments" aria-haspopup="dialog">${I.MessageCircle}<b data-replies>${c||''}</b></button>
 <button data-act="share:${p.id}" aria-label="Share" aria-haspopup="dialog">${I.Send}</button>
 </nav>
 <div class="pager10"><div id="pager5"></div></div>
 <div class="floatingSummary deck36" data-item="${p.id}">${floatingSummary(p)}</div>
 </div>`
}

function renderViewer(direction=0){
 clearTimeout(focusDelay22);lastTap=null;filmToResume=null
 closeContact41()
 const reel=$('reel')
 if(!reel)return
 reel.querySelector('video')?.pause()
 summarySize18.disconnect()
 reel.classList.remove('quiet22')
 rememberMedia22()
 reel.innerHTML=viewerBody()
 mountReviews44()
 const caption=reel.querySelector('.floatingSummary')
 if(caption){
  summarySize18.observe(caption)
  const title=caption.querySelector('.floatInfo button[data-act^="message:"]')
  if(title){
   bindLift38(title)
   const price=caption.querySelector('.priceLink43')
   if(price)bindLift38(price)
  }
 }
 if(!viewer.orders&&!viewer.review){seen(page.id);renderAngle()}
 badges()
 if(direction&&!noAuto())reel.querySelector('.stage6').animate([{transform:`translateY(${direction*28}%)`,opacity:.45},{transform:'none',opacity:1}],{duration:250,easing:'cubic-bezier(.16,.7,.27,1)'})
 $('status').textContent=(viewer.review?'Store review':viewer.orders?clientOrders.find(o=>o.id===viewer.ids[viewer.index]).title:item(page.id).name)+', piece '+(viewer.index+1)+' of '+viewer.ids.length
}
// Track the actual text height, including long names and larger system type.
const summarySize18=new ResizeObserver(changes=>{
 for(const {target,contentRect} of changes){
  const reel=target.closest('.reel')
  if(reel&&contentRect.height)reel.style.setProperty('--summary18',Math.ceil(contentRect.height)+'px')
 }
})
function turnPiece(dir){
 if(swipe){swipe.peek?.remove();swipe=null}
 if(!viewer||viewer.ids.length<2)return
 const index=jump21(viewer,dir)
 if(index===viewer.index){if(dir>0&&viewer.discovery22)endStream22();return}
 if(!item(viewer.ids[index])&&item(viewer.ids[viewer.index]))routeState.product29=productSnapshot29()
 savePath22(viewer,dir)
 viewer.visited[viewer.index]=currentKey21()+(viewer.extra21?'b':'')
 viewer.index=index
 const id=viewer.ids[index],key=viewer.visited[index]||viewer.views?.[index]||''
 activate21(viewer,id,frame21(id,'?view='+key))
 setOrigin22(viewer,id)
 if(viewer.review) viewer.extra21=key.endsWith('b')
 clearToast()
 updateView21()
 renderViewer(dir)
}
const shownTips10=new Set()
function teachGestures10(){
 if(page.panel||modal.open)return false
 const key='365d4u:preview-v44:hint:'+(viewer.orders?'orders':'watch')
 if(shownTips10.has(key))return false
 shownTips10.add(key)
 try{if(sessionStorage.getItem(key))return false;sessionStorage.setItem(key,'1')}catch{}
 return true
}
function renderAngle(direction=0){
 const stage=$('hero5'),id=page.id,keys=viewKeys21(id),index=viewer.frame
 clearTimeout(focusDelay22);lastTap=null
 if(direction){closeContact41();if(item(id)?.kind==='custom')refreshFloating(item(id))}
 const key=keys[index],isFilm=key==='video',pic=viewSrc21(id,key)
 stage.classList.toggle('ringFirst',id==='r9'&&key==='photo')
 const name=item(id).name
 stage.querySelector('video')?.pause()
 stage.style.backgroundImage=`url("${pic}")`
 const teach=(viewer.ids.length>1||keys.length>1)&&teachGestures10()
 const hint=teach&&viewer.ids.length>1?`<span>${I.ArrowUp} Next piece</span>`:''
 const hint2=teach&&keys.length>1?`<span>${I.MoveHorizontal} Same piece</span><span>Tap dots for all</span>`:''
 const free37=freeQuoteTip37(item(id))
 stage.innerHTML=`<div class="focused" id="focused">${isFilm?
  `<video id="film5" playsinline loop poster="${pic}" preload="none" muted disablepictureinpicture aria-label="${esc(name)} video"></video><button class="toggle5" data-act="playView" aria-label="Play video">${I.Play}</button>`:
  `<img src="${pic}" data-fallback="${id}" alt="${esc(name)} · ${esc(label21(id,key))}" draggable="false">`}
 </div>${!isFilm?icon('zoom:'+id,'Maximize2','Enlarge '+label21(id,key),'expand6'):''}${free37}${hint||hint2?`<div class="gestureHint${free37?' afterQuote37':''}">${hint}${hint2}</div>`:''}`
 const note=notice23(id,key)
 if(note)stage.insertAdjacentHTML('beforeend','<span class="demoMark22">'+esc(note)+'</span>')
 $('pager5').innerHTML=progress24(id,key)
 if(direction&&!noAuto())$('focused').animate([{transform:`translateX(${direction*46}%)`,opacity:.3},{transform:'none',opacity:1}],{duration:235,easing:'ease-out'})
 if(isFilm){
  const video=$('film5'),btn=stage.querySelector('.toggle5')
  const refresh=()=>{
   btn.setAttribute('aria-label',video.paused?'Play video':'Pause video')
   btn.classList.toggle('on',!video.paused)
   btn.innerHTML=video.paused?I.Play:I.Pause
  }
  video.addEventListener('playing',refresh);video.addEventListener('pause',refresh)
  video.addEventListener('error',()=>{if(!video.isConnected)return
   video.hidden=true;btn.hidden=true
   video.parentElement.insertAdjacentHTML('afterbegin',`<img src="${A[id]}" alt="${name}"><button class="retry5" data-act="retryView">${I.RotateCcw} Retry video</button>`)
  })
  if(!resumeClip27(video,id)&&!noAuto()&&!modal.open&&!page.panel&&!['h15','h20'].includes(id))playView()
 }
}
function playView(){
 const video=$('film5')
 if(!video)return
 if(!video.paused){video.pause();return}
 if(!video.src)video.src=media[page.id].video
 video.muted=true
 video.play().catch(()=>{})
}
function angle(dir,to){
 if(!viewer)return
 if(viewer.orders)return
 if(viewer.review){
  if(!reviewNotes21[viewer.frame].extraSrc)return
  const second=to==null?!viewer.extra21:to===1
  if(second===viewer.extra21)return
  viewer.extra21=second
  updateView21()
  renderViewer()
  return
 }
 const n=viewKeys21(page.id).length
 if(n<2)return
 const i=to??viewKeys21(page.id).indexOf(sideways22(viewer,page.id,dir))
 if(i===viewer.frame||!Number.isInteger(i)||i<0||i>=n)return
 const restoreFocus=document.activeElement?.closest?.('#pager5 button')?.dataset.act
 viewer.frame=i
 updateView21()
 renderAngle(dir)
 if(restoreFocus)document.querySelector('#pager5 [data-act="'+restoreFocus+'"]')?.focus({preventScroll:true})
 $('status').textContent=label21(page.id,currentKey21())+', view '+(gallery22(viewer,page.id).indexOf(currentKey21())+1)+' of '+n
}
function axisStep(vertical,delta){
 if(vertical)turnPiece(delta)
 else angle(delta)
}

// Only the custom title's hit area (including its price) can lift the sheet.
// The media stage and the two action buttons remain independent touch targets.
function bindLift38(title){
 const info=title.closest('.floatInfo')
 let press=null,blockClick=false
 const move=e=>{
  if(!press||e.pointerId!==press.id)return
  const dx=Math.abs(e.clientX-press.x),up=press.y-e.clientY
  if(Math.max(dx,Math.abs(up))>9)blockClick=true
  if(!press.reduced)info.style.transform=blockClick&&up>1.3*dx?'translateY(-'+Math.min(10,up*.2)+'px)':''
 }
 function finish(e){
  if(!press||e.pointerId!==press.id)return
  move(e)
  const start=press
  press=null
  document.removeEventListener('pointerdown',interrupt,true)
  info.style.transform=''
  if(e.type!=='pointerup'||start.interrupted||modal.open||!title.isConnected||swipe){blockClick=true;return}
  const up=start.y-e.clientY
  if(up>1.3*Math.abs(e.clientX-start.x)&&gestureDirection(-up,performance.now()-start.time,false)===1){
   e.preventDefault()
   title.click()
  }
 }
 function interrupt(){
  // A second pointer is a possible pinch, never an instruction to open the sheet.
  if(press){press.interrupted=true;blockClick=true}
 }
 title.onpointerdown=e=>{
  if(press||!e.isPrimary||e.button!==0||swipe||modal.open)return
  blockClick=false
  title.setPointerCapture(e.pointerId)
  press={id:e.pointerId,x:e.clientX,y:e.clientY,time:performance.now(),reduced:noAuto()}
  document.addEventListener('pointerdown',interrupt,{capture:true,once:true})
 }
 title.onpointermove=move
 title.onpointerup=title.onpointercancel=title.onlostpointercapture=finish
 // Suppress a compatibility click following any drag, even one that snapped
 // back. Keyboard activation and the single synthetic click above use detail 0.
 title.addEventListener('click',e=>{
  if(blockClick&&e.detail){e.preventDefault();e.stopPropagation()}
 })
}

function dragStart(x,y,touch){
 const el=$('focused')
 if(!el)return
 el.getAnimations?.().forEach(a=>a.finish())
 swipe={x,y,time:performance.now(),axis:null,touch,step:0,offset:0}
}
function dragMove(x,y){
 if(!swipe||!viewer)return
 const dx=x-swipe.x,dy=y-swipe.y
 if(!swipe.axis&&Math.max(Math.abs(dx),Math.abs(dy))>8)swipe.axis=Math.abs(dy)>Math.abs(dx)?'y':'x'
 if(!swipe.axis)return
 const vertical=swipe.axis==='y',el=$('focused'),delta=vertical?dy:dx,step=delta<0?1:-1
 const nextPiece=vertical
 if(vertical&&jump21(viewer,step)===viewer.index){swipe.peek?.remove();swipe.peek=null;el.style.transform='';return}
 const side=vertical?null:horizontal21(viewer,page.id,step)
 if(vertical?viewer.ids.length<2:!side)return
 if(!noAuto()&&(step!==swipe.step||!swipe.peek)){
  swipe.peek?.remove()
  swipe.step=step
  const target=nextPiece?jump21(viewer,step):viewer.index
  const id=viewer.ids[target]
  const key=nextPiece?viewer.visited?.[target]||viewer.views?.[target]||'photo':side
  const src=viewSrc21(id,key)
  const next=document.createElement('div')
  next.className='focused peek5'
  next.setAttribute('aria-hidden','true')
  next.innerHTML=`<img src="${src}" data-fallback="${id}" draggable="false" alt="">${key==='video'?I.Play:''}`
  $('hero5').append(next)
  swipe.peek=next
  swipe.size=vertical?el.clientHeight:el.clientWidth
 }
 if(!swipe.peek)return
 const displacement=Math.min(swipe.size-1,Math.abs(delta)*.97)
 swipe.offset=-step*displacement
 el.style.transform=`translate${swipe.axis.toUpperCase()}(${swipe.offset}px)`
 swipe.peek.style.transform=`translate${swipe.axis.toUpperCase()}(${step*swipe.size+swipe.offset}px)`
}
function gestureDirection(diff,ms,cancel){
 const distance=Math.abs(diff)
 if(cancel||distance<22||distance<46&&distance/Math.max(1,ms)<.34)return 0
 return diff<0?1:-1
}
function endDrag(x,y,cancel=false){
 if(!swipe||!viewer)return
 const start=swipe
 swipe=null
 if(!start.axis)return
 const vertical=start.axis==='y',diff=vertical?y-start.y:x-start.x
 const step=gestureDirection(diff,performance.now()-start.time,cancel)
 const el=$('focused'),peek=start.peek
 ignoreUntil=performance.now()+270
 if(!peek){if(step)axisStep(vertical,step);return}
 const dist=start.size,axis=start.axis.toUpperCase(),pos=n=>`translate${axis}(${n}px)`
 const opts={duration:195,easing:'cubic-bezier(.18,.75,.2,1)'}
 el.style.transform=''
 if(!step||step!==start.step){
  el.animate([{transform:pos(start.offset)},{transform:'none'}],opts)
  const after=peek.animate([{transform:peek.style.transform},{transform:pos(start.step*dist)}],opts)
  after.onfinish=()=>peek.remove()
  return
 }
 const previous=el.querySelector('img')?.src||A[page.id]
 const travel=start.offset+step*dist
 axisStep(vertical,step)
 const front=$('focused'),stage=$('hero5')
 if(!front||!stage)return
 $('reel').getAnimations().forEach(a=>a.cancel())
 front.getAnimations().forEach(a=>a.cancel())
 const leaving=document.createElement('div')
 leaving.className='focused peek5'
 leaving.setAttribute('aria-hidden','true')
 leaving.innerHTML=`<img alt="" draggable="false" src="${previous}">`
 stage.append(leaving)
 const motion=leaving.animate([{transform:pos(start.offset)},{transform:pos(-step*dist)}],opts)
 motion.onfinish=()=>leaving.remove()
 front.animate([{transform:pos(travel)},{transform:'none'}],opts)
}

document.addEventListener('touchstart',e=>{
 if(!viewer||modal.open||!e.target.closest('.stage5')||e.target.closest('button,a,select,input,textarea'))return
 if(e.touches.length!==1){endDrag(0,0,true);return}
 dragStart(e.touches[0].clientX,e.touches[0].clientY,true)
},{passive:true})
document.addEventListener('touchmove',e=>{
 if(swipe?.touch&&e.touches.length===1)dragMove(e.touches[0].clientX,e.touches[0].clientY)
},{passive:true})
document.addEventListener('touchend',e=>{
 if(swipe?.touch&&e.changedTouches.length)endDrag(e.changedTouches[0].clientX,e.changedTouches[0].clientY)
},{passive:true})
document.addEventListener('touchcancel',()=>endDrag(0,0,true))
document.addEventListener('pointerdown',e=>{
 if(!viewer||modal.open||e.pointerType==='touch'||e.button!==0||!e.target.closest('.stage5')||e.target.closest('button,a'))return
 dragStart(e.clientX,e.clientY,false)
})
addEventListener('pointermove',e=>{if(swipe&&!swipe.touch)dragMove(e.clientX,e.clientY)})
addEventListener('pointerup',e=>{if(swipe&&!swipe.touch)endDrag(e.clientX,e.clientY)})
addEventListener('pointercancel',e=>{if(swipe&&!swipe.touch)endDrag(0,0,true)})
document.addEventListener('keydown',e=>{
 if(!viewer||modal.open||e.target?.closest?.('select')||e.ctrlKey||e.altKey||e.metaKey)return
 if(e.key==='Escape'&&$('reel')?.classList.contains('quiet22')){$('reel').classList.remove('quiet22');return}
 const keyMap={ArrowLeft:()=>angle(-1),ArrowRight:()=>angle(1),ArrowUp:()=>turnPiece(-1),ArrowDown:()=>turnPiece(1),Escape:backToList}
 const fn=keyMap[e.key]
 if(typeof fn==='function'){e.preventDefault();fn()}
})
let wheelSum=0,wheelAt=0
document.addEventListener('wheel',e=>{
 if(!viewer||modal.open||e.target?.closest?.('a,select,.floatingSummary,.track24')||e.ctrlKey)return
 e.preventDefault()
 const time=performance.now(),v=Math.abs(e.deltaY)>Math.abs(e.deltaX)
 if(time-wheelAt>145)wheelSum=0
 wheelAt=time
 if(time<wheelUntil){wheelUntil=Math.max(wheelUntil,time+100);return}
 wheelSum+=(v?e.deltaY:e.deltaX)*(e.deltaMode?30:1)
 if(Math.abs(wheelSum)>35){
  axisStep(v,wheelSum>0?1:-1)
  wheelUntil=time+415;wheelSum=0
 }
},{passive:false})
