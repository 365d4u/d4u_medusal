const storedOffsets=new Map()
let prior={},entry=location.hash||'#home',drag,routeIndex=0
function fresh(hash,prev=null){return {v8:true,key:++routeIndex,hash,prev}}
function validPurchasePanel(id,panel){
 if(panel==='variants')return item(id)?.kind==='ready'
 if(panel==='options'||panel==='ask'||panel==='alternative'||panel==='delivery'||panel==='bag')return item(id)?.kind==='ready'
 if(panel==='message'||panel==='deposit'||panel==='prices'||panel==='budget')return item(id)?.kind==='custom'
 return true
}
function normalize(hash){
 const [key,id,panel]=hash.split('?')[0].split('/')
 if(key==='#stories'&&id==='reviews'){
  const photo=group25('reviews').items[Number(panel)-1]||group25('reviews').items[0]
  return append30('#reviews/notes?view='+photo.id,parse30(hash,'reviews'))
 }
 if(key==='#daily'||key==='#stories')return cleanDaily25(hash)
 if(key==='#reviews'&&id==='all')return listLink30(parse30(hash,'reviews'))
 if(key==='#reviews'&&id!=='notes')return '#reviews/notes'
 if(key==='#orders'&&id&&!clientOrders.some(o=>o.id===id))return '#orders'
 if(key==='#watch'&&!item(id))return '#home'
 if(key==='#watch'&&!validPurchasePanel(id,panel))return item(id)?'#watch/'+id:'#home'
 if(key==='#watch'&&panel==='deposit'){
  const tier=new URLSearchParams(hash.split('?')[1]||'').get('tier')
  if((tier!==null&&!metals14.includes(tier))||!depositAmount19(item(id))){
   const params=new URLSearchParams(hash.split('?')[1]||'')
   if(!metals14.includes(tier))params.delete('tier')
   return '#watch/'+id+'/message'+(params.toString()?'?'+params:'')
  }
 }
 const legacy=hash.match(/^#(?:ad|piece)\/([\w-]+)/)
 if(legacy&&item(legacy[1]))return '#watch/'+legacy[1]+'/details'
 return hash
}
entry=normalize(entry)
let routeState=fresh(entry)
onRoute30(routeState)
entry=routeState.hash
history.scrollRestoration='manual'
history.replaceState(routeState,'',location.hash?entry:location.href)
function remember(){
 const record={y:scrollY,stage:stageIndex,rail:app.querySelector('.railInner')?.scrollLeft,shelves:shelfPositions26()}
 storedOffsets.set(routeState.key,record)
 rememberList28(record)
 if(viewer&&!page.panel)storeReel28()
}
function updateTitle(){
 const p=item(page.id)
 document.title=(isMessage34(entry)?'Message Us':isCustom32(entry)?'Custom jewelry':({daily:'Daily',stories:'Stories',reviews:'Customer reviews',orders:'Client orders',studio:'Inside 365D4U',names:'Names & Initials',story:'From sketch to reality',saved:'Saved pieces',me:'My pieces',explore:'Explore',home:channelLabels27[page.channel28]})[page.route]||p?.name||categories[page.type]||'Explore')+' | 365D4U'
 if(window.parent!==window)parent.postMessage({app:'365d-v44',route:entry},'*')
}
function go(hash,external28=false,batch29=false,deferred33=null){
 if(!hash||hash[0]!=='#')return
 hash=normalize(hash)
 const [key,piece,panel]=hash.split('?')[0].split('/')
 if(key==='#daily'&&(page.route==='stories'||page.route==='daily'&&page.id)){
  if(modal.open)modal.close()
  if(history.length>1&&(hash===routeState.prev||hash==='#daily'&&routeState.prev?.startsWith('#daily/')))return history.back()
  return replacePage(hash)
 }
 if(!external28&&viewer&&key==='#watch'&&piece===page.id&&!hash.includes('?')&&(panel||page.panel||modal.open||currentKey21()==='photo')){

   if(allowedPanel(panel))return visitPanel(panel)
   if(modal.open)modal.close()
   else if(page.panel)leavePanel()
   return
 }
 if(modal.open)modal.close()
 if(key==='#watch'&&item(piece)?.kind==='custom'&&!new URLSearchParams(hash.split('?')[1]).has('tier')){
  const suffix=tierSuffix14(item(piece),panel)
  if(suffix)hash=hash.split('?')[0]+suffix+(hash.includes('?')?'&'+hash.split('?')[1]:'')
 }
 const sameTheme=page.route==='names'&&hash.startsWith('#names')
 const viewingTarget=['#watch','#reviews','#orders'].includes(key)&&piece
 const keepScope=viewer&&!page.panel&&viewingTarget&&!(viewer.review&&key==='#watch')
 const replace=hash===entry||isCustom32(entry)||isMessage34(entry)||page.route==='stories'&&key==='#stories'||sameTheme||keepScope||page.route==='saved'&&hash.startsWith('#saved')||page.route==='orders'&&hash.startsWith('#orders')
 remember()
 const target=fresh(hash,replace?routeState.prev:entry)
 if(deferred33)target.deferred33=deferred33
 if((key==='#custom'||key==='#message-us')&&mainHome28()||key==='#message-us'&&page.route==='saved'){
  target.underlay32=storedOffsets.get(routeState.key)
  target.deferred33=page.filters30.deferred33
 }
 if(batch29)target.batch29=true
 if(key==='#stories'&&!external28&&piece!=='making'){
  if(page.route==='stories'&&routeState.playlist30){
   target.playlist30=routeState.playlist30
   target.batch29=routeState.batch29
  }else if(mainHome28()&&has30(page.filters30)){
   const f=page.filters30
   const type=piece==='reviews'?'reviews':'daily'
   const groups=groupsFor30(type===f.ch?f:clean30(type,{category:f.category}))
   if(groups[0]?.source30){
    target.playlist30=groups
    const g=groups.find(g=>batch29&&g.key===piece)||groups[0]
    target.hash=hash=slide25(g)
   }
  }
 }
 if(viewingTarget){
  if(keepScope){
   target.channels27=channelMemory27()
   if(routeState.return30)target.return30=routeState.return30
   if(!item(piece))target.product29=productSnapshot29()
  }
  if(!external28&&mainHome28()&&page.filters30.deferred33&&key==='#watch'&&!$('hits'))target.scope=filteredScope30(page.filters30)
  else if(external28||hash.includes('channel=')||mainHome28()&&has30(page.filters30)&&!$('hits')||key!=='#watch'&&page.route!=='saved'&&page.route!=='shop')target.scope=entryScope27(piece,hash)
  else target.scope=keepScope&&viewer.ids.includes(piece)?viewerScope27(viewer):scopeFor(piece)
  if(target.scope?.channel27==='styles'&&!hash.includes('channel='))target.hash=hash=inViewer28(hash,target.scope)
 }
 history[replace?'replaceState':'pushState'](target,'',hash)
 showRoute(target)
}
function replacePage(hash){
 hash=normalize(hash)
 const state=fresh(hash,routeState.prev)
 history.replaceState(state,'',hash)
 showRoute(state)
}
function backToList(){
 if(viewer&&routeState.prev?.startsWith('#reviews/notes')&&history.length>1)return history.back()
 if(viewer&&routeState.return30&&!routeState.prev?.startsWith('#home'))return replacePage(listLink30(routeState.return30))
 if(routeState.prev&&history.length>1)history.back()
 else if(viewer){
  remember()
  replacePage(viewer.filters30?listLink30(viewer.filters30):homeLink28(activeChannel27(),viewer.filter28))
 }else replacePage('#home')
}
function showRoute(state){
 returnToFinish43(state)
 onRoute30(state)
 const next=restoreOrder33(current(),state)
 const keep=viewer&&next.route==='watch'&&page.id===next.id&&viewer.frame===frame21(next.id,state.hash)&&
  (page.panel||next.panel)&&viewer.channel27===state.scope?.channel27&&viewer.filter28===state.scope?.filter28
 routeState=state
 entry=state.hash
 prior[entry]=state.prev
 if(keep){
  const p=item(next.id),returning=!!page.panel&&!next.panel
  if(!returning&&p)readChoice14(p,entry)
  if(!next.panel&&routeState.frame!==viewer.frame){
   routeState.frame=viewer.frame
   history.replaceState(routeState,'',entry)
  }
  page=next
  if(p?.kind==='custom'){
   syncTier13(p)
   if(returning)reflectChoice14(p)
  }else if(p?.kind==='ready'&&entry.includes('?tier=original'))syncSku8(p.id)
  if(allowedPanel(page.panel))displayPanel(page.panel)
  else if(modal.open)modal.close()
  updateTitle()
  return
 }
 if(modal.open)modal.close()
 const record=storedOffsets.get(state.key)||state.underlay32||(mainHome28(next)&&!state.hash.includes('section=')?homePositions28.get(homeKey28(next)):null)
 draw()
 if(record&&page.route==='story'&&record.stage!==stageIndex)stage(record.stage)
 const rail=app.querySelector('.railInner')
 if(record&&rail&&typeof record.rail==='number')rail.scrollLeft=record.rail
 scrollTo({top:record?.y||0,behavior:'instant'});igCompact()
 restoreShelves26(record)
}
function draw(){
 closeContact41()
 stopStory25()
 clearToast();swipe=null;viewer=null;drag=null;lastTap=null
 $('status').textContent=''
 for(const v of app.querySelectorAll('video'))v.pause()
 page=current()
 const custom=page.route==='custom',contact=page.route==='message-us'
 if(contact){
  const board=new URLSearchParams(entry.split('?')[1]).get('from')==='saved'
  const tab=board&&routeState.prev?.startsWith('#saved/')?routeState.prev.split('/')[1]:undefined
  page={...page,route:board?'saved':'home',id:tab}
 }
 if(custom){
  const behind=routeState.prev?.startsWith('#home')?routeState.prev:'#home'+entry.slice(7)
  page={...page,route:'home',...homeSelection28(behind)}
 }
 restoreOrder33(page,routeState)
 if(page.route==='stories'){
  watchCards33()
  document.documentElement.classList.add('immersed')
  document.querySelector('meta[name="theme-color"]').content='#0b0b0c'
  app.innerHTML='<main id="story25" aria-label="Stories"></main>'
  watchMedia()
  startStory25()
  return
 }
 const showCare=['instagram','order-help','chat-help'].includes(page.route)
 const p=item(page.id)
 if(page.route==='watch')readChoice14(p,entry)
 const orders=page.route==='orders',reviews=page.route==='reviews'&&page.id!=='all'
 if(orders&&!page.id){
  routeState.scope=channelScope27('daily')
  page.id=routeState.scope.ids[0]
 }
 const isViewing=orders||reviews||!!p&&(page.route==='watch'||showCare)
 const shopContent=()=>{
  if(page.route==='daily')return dailyPage25()
  if(page.route==='studio')return trustPage8(p)
  if(page.route==='names')return namesPage()
  if(page.route==='story')return studio()
  if(page.route==='explore')return explorePage()
  if(page.route==='me')return mePage()
  if(page.route==='saved')return savedPage()
  if(page.route==='similar'&&p)return relatedPage(p)
  return listing()
 }
 document.documentElement.classList.toggle('immersed',isViewing)
 document.querySelector('meta[name="theme-color"]').content=isViewing?'#100f0e':'#ffffff'
 app.innerHTML=isViewing?startViewer(p||{id:page.id},routeState):header()+shopContent()+footer()+(page.route==='story'?'':dock())
 if(isViewing){renderViewer();if(allowedPanel(page.panel))displayPanel(page.panel)}
 keepFilters30();badges();repack();syncRail();igCompact();watchMedia();mountShelves26();watchCards33()
 if(showCare)igHome()
 if(custom)customSheet32(parse30(entry,'styles').category)
 if(contact)messageSheet34()
 updateTitle()
}

function handleFeature(act,id){
 if(viewer?.review&&act.endsWith('44'))return reviewAction44(act,id)
 switch(act){
 case 'resumePiece29':resumePiece29();break
 case 'playBatch29':if(group25(id))go(slide25(group25(id)),false,true);break
 case 'message34':openMessage34();break
 case 'customContact41':customContact41(id);break
 case 'toggle34':toggle34(Number(id));break
 case 'saved34':useSaved34();break
 case 'shortcut32':openShortcut32(id);break
 case 'continue33':continue33();break
 case 'allStock32':setList30(clean30('styles',{availability:'ready',order:active30().order}));break
 case 'home28':changeHome28(id);break
 case 'filter28':changeFilter28(id);break
 case 'styleMenu28':styleMenu28();break
 case 'channel27':switchChannel27(id);break
 case 'dates25':dates25();break
 case 'onlyReady22':toggleStock22();break
 case 'restart22':resetStream22();break
 case 'caseDetails':orderDetails10(id);break
 case 'prevPiece':turnPiece(-1);break
 case 'nextPiece':turnPiece(1);break
 case 'prevView':angle(-1);break
 case 'nextView':angle(1);break
 case 'allViews24':allViews24();break
 case 'angle':angle(Number(id)>viewer.frame?1:-1,Number(id));break
 case 'playView':playView();break
 case 'retryView':renderAngle();if($('film5')&&!$('film5').src)playView();break
 case 'create':launchDesign();break
 case 'orderQuote':{const o=clientOrders.find(x=>x.id===id);if(o)orderContact9({...o,photo:A[o.id]});break}
 case 'orderZoom':{if(performance.now()<ignoreUntil)return;const o=clientOrders.find(x=>x.id===id);if(o)show(esc(o.title),'<img src="'+A[o.id]+'" alt="'+esc(o.title)+'">',true);break}
 case 'alternative':visitPanel('alternative');break
 case 'stones9':stockContact42(item(page.id),'Can you confirm the metal, finish and stones? Is a chain included?');break
 case 'askNext9':stockContact42(item(page.id),'When could it arrive, and what would shipping cost?');break
 case 'guide9':visitPanel('prices');break
 case 'laterBack':moveBack9(id);break
 case 'laterDelete':forgetLater9(id);break
 case 'photoIdea':startDesign();$('extraImg').click();break
 case 'both':clearToast();startDesign([...saved].reverse().slice(0,2),'bundle');break
 case 'dismiss':clearToast();break
 case 'film':playFilm(id);break
 case 'ask':case 'delivery':case 'details':case 'comments':case 'share':visitPanel(act);break
 case 'budget':{
  if(page.id!==id)break
  if($('unified38')&&modal.open)editOptions39(item(id),true)
  else visitPanel('budget')
  break
 }
 case 'edit39':if(page.id===id)editOptions39(item(id));break
 case 'change39':if(page.id===id&&page.panel==='deposit')changeMetal39(item(id));break
 case 'zoom43':if(viewer&&page.id===id&&modal.open)zoomFinish43(id);break
 case 'configure43':if(viewer&&page.id===id)visitPanel(item(id).kind==='ready'?'variants':'message');break
 case 'message':visitPanel(act);break
 case 'watchBag':if(viewer&&item(page.id)?.kind==='ready')visitPanel('bag');else bag();break
 case 'talk8':askByTopic8(id);break
 case 'variants':case 'premium':case 'options':case 'metals':visitPanel(act);break
 case 'offer14':offer14(Number(id));break
 case 'deposit':{
  const p=item(page.id)
  if(p?.id===id&&depositAmount19(p))expand38(p,true)
  break
 }
 case 'fold38':if(page.panel==='deposit'&&page.id===id)expand38(item(id),false);break
 case 'progress38':if(page.id===id)resumeDeposit20(item(id));break
 case 'simulate19':if(page.panel==='deposit'&&page.id===id&&chosenTier13(item(id))&&modal.open&&modal.className.split(' ').includes('panel-custom38')&&$('depositBtn20')?.dataset.act==='simulate19:'+id&&$('unified38')?.dataset.picking!=='1'){showDeposit19(item(id),true);refreshFloating(item(id))}break
 case 'clearTier20':clearTier20(item(page.id));break
 case 'tier13':{
  const p=item(page.id),index=Number(id)
  if(!p?.tiers?.[index])break
  const root=$('unified38'),same=chosenTier13(p)===p.tiers[index]
  if(root)root.dataset.picking='0'
  pickTier13(p,index)
  if(root&&same)$('quoteChoices16').onchange()
  if(root&&page.panel==='deposit'){
   root.scrollTop=0
   $('amounts39')?.querySelector?.('button')?.focus({preventScroll:true})
  }
  break
 }
 case 'metal18':setSku8(page.id,0,id);break
 case 'finish8':setSku8(page.id,1,id);break
 case 'buyNow':buyNow(id);break
 case 'buy36':case 'add36':purchase36(id,act);break
 case 'deposit36':if(page.id===id&&depositAmount19(item(id))){
  visitPanel('deposit')
 }break
 case 'galleryView':
  if(viewer){
   const order=orderedViews23(viewer,page.id)
   angle(order.indexOf(viewKeys21(page.id)[+id])>order.indexOf(currentKey21())?1:-1,+id)
   modal.close()
   if($('film5')?.paused){filmToResume=null;playView()}
  }
  break
 case 'stage':stage(+id);break
 case 'select':selectRef(id);break
 case 'selectAll':selectRef('all');break
 case 'bundle':if(choice.size)startDesign([...saved].reverse().filter(id=>choice.has(id)),'bundle');break
 case 'personal':startDesign([],'name');break
 case 'similar':startDesign(['h23'],'studio');break
 case 'clearImage':clearImage();break
 case 'download':downloadDesign();break
 case 'editBrief':editDesign();break
 }
}
function addressChanged(){
 if(checkoutPop9())return
 let hash=normalize(location.hash||'#home')
 if(routeState.return30&&!page.panel&&hash.startsWith('#home')&&hash===routeState.prev){
  const goal=listLink30(routeState.return30)
  if(hash!==goal){
   hash=goal
   history.replaceState(fresh(hash,history.state?.prev),'',hash)
  }
 }
 if(hash!==location.hash&&location.hash){history.replaceState(fresh(hash,entry),'',hash)}
 if(hash===entry&&history.state?.key===routeState.key)return
 remember()
 const state=history.state?.v8&&history.state.hash===hash?history.state:fresh(hash,entry)
 if(!history.state?.v8)history.replaceState(state,'',location.href)
 showRoute(state)
}
addEventListener('popstate',addressChanged)
addEventListener('hashchange',addressChanged)

document.addEventListener('click',e=>{
 contactClick41(e)
 if(viewer&&!modal.open&&e.detail&&performance.now()<ignoreUntil&&e.target.closest('.stage5')&&!e.target.closest('button,a')){e.preventDefault();return}
 if(viewer&&!modal.open&&e.target.closest('.stage5')&&!e.target.closest('button,a'))stageTap22(e)
 const b=e.target.closest('[data-act]'),link=e.target.closest('a[href^="#"]')
 if(b){e.preventDefault();action(...b.dataset.act.split(':'))}
 else if(link&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey){
  e.preventDefault()
  // Alternative views keep the current piece's material and finish choices.
  go(link.hash)
  if(link.dataset.play44==='1'&&viewer?.review)playReviews44(true)
 }
 else if(e.target===modal){const r=modal.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)modal.close()}
 if(modal.open){clearToast();suspendFilm();pausePins();app.querySelectorAll('video.movie').forEach(v=>v.pause())}
})
document.addEventListener('input',e=>{
 if(e.target.id==='query')search(e.target.value)
 if(e.target.id==='turn'){storyAngle=Number(e.target.value);setStudyAngle(storyAngle);$('angle').textContent=storyAngle+'°'}
})
modal.addEventListener('close',()=>{
 if(modal.open)return
 closeContact41()
 modal.innerHTML=''
 if(!checkoutClosed9()&&viewer&&page.panel)leavePanel()
 resumeFilm()
 if(dialogStart&&dialogStart.hash===location.hash)scrollTo({top:dialogStart.y,behavior:'instant'})
 dialogStart=null
 if(refURL){URL.revokeObjectURL(refURL);refURL=''}
 runVisible()
})
document.addEventListener('visibilitychange',()=>{if(document.hidden)$('film5')?.pause();runVisible()})
addEventListener('storage',e=>{
 if(e.key!==saveKey)return
 loadSaved();for(const id of choice)if(!saved.has(id))choice.delete(id)
 badges();if(page.route==='saved')refreshSaved()
 if(modal.open&&modal.classList.contains('contact34'))messageSheet34()
})
document.addEventListener('touchstart',e=>{
 drag=e.touches.length===1&&e.target.closest('.swipeBox')&&!e.target.closest('input,video')?e.touches[0]:null
},{passive:true})
document.addEventListener('touchend',e=>{
 if(!drag||!e.changedTouches.length)return
 const t=e.changedTouches[0],dx=t.clientX-drag.clientX,dy=t.clientY-drag.clientY
 drag=null
 if(Math.abs(dx)<45||Math.abs(dx)<1.6*Math.abs(dy))return
 const dir=dx<0?1:-1
 if(page.route==='story')stage(stageIndex+dir)


},{passive:true})
document.addEventListener('error',e=>{
 const x=e.target
 if(x.tagName==='IMG'&&x.dataset.fallback){
  const id=x.dataset.fallback;delete x.dataset.fallback;x.src=A[id]
  const button=x.closest('.thumbnails button')
  if(button)button.hidden=true
 }
 if(x.tagName==='VIDEO'&&x.classList.contains('movie')){
  x.hidden=true
  const note=x.parentElement.querySelector('.filmUnavailable')
  if(note){note.hidden=false;note.style.backgroundImage='linear-gradient(#0006,#0009),url("'+x.poster+'")'}
 }
},true)
draw()
restoreShelves26()

addEventListener('message',e=>{
 if(e.source!==parent||window===parent||e.data?.app!=='365d-review')return
 const target=e.data.route
 if(viewer&&target==='#watch/'+page.id&&page.panel){go(target+'?view=photo');return}
 if(typeof target==='string'&&/^#(?:home|custom|message-us|explore|names|studio|orders|reviews|story|stories|daily|watch|piece|ad|saved|me|instagram|shop|similar)(?:\/[a-zA-Z0-9%_.+-]+)*(?:\?[a-zA-Z0-9%_.+&=-]*)?$/.test(target))go(target,true)
})
