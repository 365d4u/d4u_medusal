// Four independent cursors share one browser history entry per visit to the viewer.
const channelLabels27={'for-you':'For You',styles:'Styles',daily:'Daily',reviews:'Reviews'}
function activeChannel27(v=viewer){return v?.channel27||'for-you'}
function channelScope27(channel,filter='all'){
 if(channel==='styles')return stylesScope28(filter)
 if(channel==='daily'){
  const ids=datesList25.flatMap(g=>g.items.map(f=>f.id))
  return {channel27:channel,label:'Client orders',ids,views:ids.map(()=>'photo')}
 }
 if(channel==='reviews'){
  const views=groupsFor30(clean30('reviews'))[0].items.map(f=>f.id)
  return {channel27:channel,label:'Reviews',ids:views.map(()=>'notes'),views}
 }
 return homeScope21()
}
// A tap on any For You recommendation stays in the mixed stream. An extra
// shelf pick joins the sequence for this visit.
function entryScope27(id,hash){
 const params=new URLSearchParams(hash.split('?')[1])
 const ch=params.get('channel')==='for-you'?'for-you':item(id)?(params.get('channel')==='styles'?'styles':'for-you'):id==='notes'?'reviews':'daily'
 const f=parse30(hash,ch)
 if(has30(f)){
  const target=filteredScope30(f,{id,view:params.get('view')||'note1'})
  if(scopeIndex30(target,id,params.get('view')||'note1')>=0)return target
 }
 if(item(id)){
  if(params.get('channel')==='styles'){
   const scope=stylesScope28(homeSelection28(hash).filter28)
   return scope.ids.includes(id)?scope:stylesScope28()
  }
  return homeScope21()
 }
 if(params.get('channel')!=='for-you')return channelScope27(id==='notes'?'reviews':'daily')
 const scope=homeScope21()
 const review=id==='notes',key=review?viewKeys21(id)[frame21(id,hash)]:'photo'
 if(!scope.ids.some((k,i)=>k===id&&scope.views[i]===key)){
  const i=scope.ids.findIndex(k=>review?k==='notes':k!=='notes'&&!item(k))
  scope.ids.splice(i-2,0,id)
  scope.views.splice(i-2,0,key)
 }
 return scope
}
function firstChannelState27(channel,filter='all'){
 const scope=channelScope27(channel,filter),id=scope.ids[0],frame=frame21(id,'?view='+scope.views[0])
 return {scope,pos:0,frame,hash:inViewer28(entryURL21(id,frame),scope)}
}
function viewerScope27(v){
 return {ids:v.ids,views:v.views,part44:v.part44,label:v.label,discovery22:v.discovery22,return22:v.return22,channel27:v.channel27,filter28:v.filter28,filters30:v.filters30}
}
function captureChannel27(){
 const v=viewer,id=v.ids[v.index]
 const shot={scope:viewerScope27(v),frame:v.frame,pos:v.index,
  hash:inViewer28(entryURL21(id,v.frame,v.extra21,!!v.discovery22),v),
  visited:v.visited,origin22:v.origin22,back22:v.back22,ahead22:v.ahead22}
 if(currentKey21()==='video'){
  const el=$('film5')
  if(el?.src&&!el.error){
   const seconds=el.readyState?el.currentTime:routeState.clip27?.seconds||0
   shot.clip27={id,seconds,playing:(!el.paused||filmToResume===el)&&!el.ended}
  }else shot.clip27={id,seconds:0,playing:false,unloaded:true}
 }
 return shot
}
function storeReel28(){
 rememberContext34()
 const channel=activeChannel27(),shot=captureChannel27()
 if(channel==='styles')reelFilter28=viewer.filter28
 watchPositions28.set(viewer.filters30?listKey33(viewer.filters30):homeLink28(channel,viewer.filter28),shot)
 return shot
}
function channelMemory27(){
 return {...routeState.channels27,[activeChannel27()]:storeReel28()}
}
// Retain the shopping context only inside the current full-screen visit.
// A review or a finished order is inspiration, never a claim that it is this SKU.
function productSnapshot29(){
 if(!viewer||!item(viewer.ids[viewer.index]))return routeState.product29
 const from=captureChannel27()
 return {...from,visited:{...from.visited},origin22:{...from.origin22},back22:[...(from.back22||[])],ahead22:[...(from.ahead22||[])]}
}
function resumePiece29(){
 const priorProduct=routeState.product29
 if(!priorProduct||!viewer||modal.open||page.panel||!(viewer.review||viewer.orders))return
 if(!item(priorProduct.scope.ids[priorProduct.pos]))return
 const state={v8:true,key:routeState.key,prev:routeState.prev,channels27:channelMemory27(),return30:routeState.return30?priorProduct.scope.filters30||clean30(priorProduct.scope.channel27||'for-you'):undefined,...priorProduct}
 history.replaceState(state,'',state.hash)
 wheelUntil=performance.now()+280
 showRoute(state)
}
function resumeButton29(){
 const shot=routeState.product29
 if(!shot)return ''
 const p=item(shot.scope.ids[shot.pos])
 if(!p)return ''
 return `<button class="resume29" data-act="resumePiece29" aria-label="Back to ${esc(p.name)}">${I.ArrowLeft}<img src="${A[p.id]}" alt=""><span>Back to ${esc(p.name)}</span></button>`
}
function switchChannel27(channel,filter){
 if(!viewer||modal.open||page.panel||!Object.hasOwn(channelLabels27,channel))return
 if(activeChannel27()===channel&&(!filter||viewer.filter28===filter))return
 const keyboard=document.activeElement?.matches?.('.channels27 button:focus-visible')
 openReel30(other30(channel,filter))
 if(keyboard)app.querySelector('.channels27 [aria-current]')?.focus({preventScroll:true})
}
function resumeClip27(video,id){
 const clip=routeState.clip27
 if(clip?.id!==id)return false
 if(clip.unloaded)return true
 video.muted=true
 video.preload='auto'
 if(clip.seconds>0){
  video.addEventListener('loadedmetadata',()=>{
   if(!video.isConnected||video!==$('film5'))return
   video.currentTime=Number.isFinite(video.duration)?Math.min(clip.seconds,Math.max(0,video.duration-.05)):clip.seconds
  },{once:true})
 }
 video.src=media[id].video
 if(clip.playing&&!document.hidden&&!modal.open&&!page.panel)video.play().catch(()=>{})
 return true
}
function channelBar27(){
 const v=viewer,current=activeChannel27()
 const tabs=Object.entries(channelLabels27).map(([key,label])=>`<button data-act="channel27:${key}" ${current===key?'aria-current="page"':''}>${label}</button>`).join('')
 return `<nav class="channels27" aria-label="Viewing channels">${tabs}</nav>`
}
function relatedChannel27(){
 const v=viewer,back=(v.orders||v.review)&&resumeButton29()
 if(!v.review&&!v.orders&&routeState.prev?.startsWith('#reviews/notes'))return `<button class="return44" data-act="return">${I.ChevronLeft} Back to review</button>`
 return (back||'')+chip30(v.filters30,true)
}
