// Each date is a playlist. Review and Making are separate editorial series.
const datesList25=stories25.filter(g=>/^\d{4}-/.test(g.key))
const group25=key=>stories25.find(g=>g.key===key)
const short25=g=>g.title.split(',')[0]
const photo25=f=>f.id==='h23'?viewSrc21(f.id,f.view):A[f.id]
function slide25(g,i=0,t=0){
 const time=frozenTime25(g,i,t)
 const hash='#stories/'+g.key+'/'+(g.source30?g.source30[i]+1:i+1)+(time?'?t='+time:'')
 return append30(hash,g.filters30)
}
function storySelection30(hash,key,index){
 if(key==='making'||!hash.includes('?'))return
 const f=parse30(hash,key==='reviews'?'reviews':'daily')
 if(!has30(f))return
 const list=groupsFor30(f)
 return list.some(g=>g.key===key&&g.source30.includes(index))?list:undefined
}
function frozenTime25(g,i,t){return g.items[i]?.video&&t>0&&Number.isFinite(+t)?Math.min(86400,Math.floor(+t*10)/10):0}
function cleanDaily25(hash){
 const [path,query]=hash.split('?'),[key,id,n]=path.split('/')
 if(key==='#daily')return datesList25.some(g=>g.key===id)?'#daily/'+id:'#daily'
 const g=group25(id)
 if(!g)return '#daily'
 if(n!==undefined&&(!/^[1-9][0-9]*$/.test(n)||!g.items[n-1]))return '#daily'
 const i=n?n-1:0
 const reel=storySelection30(hash,id,i)
 return append30(slide25(g,i,new URLSearchParams(query).get('t')),reel?.[0].filters30)
}
let player25=null
function mark25(s){
 // Keep a viewed review or completed order out of the next automatic discovery sequence.
 const id=s.g.key==='reviews'?pieceKey23('notes',s.f.id):s.f.id
 if(s.g.key==='making'||impressions22.has(id))return
 impressions22.add(id)
 try{sessionStorage.setItem(seenKey22,JSON.stringify([...impressions22]))}catch{}
}
function tiles25(g,all=false,current=-1){
 return `<div class="tiles25">${g.items.slice(0,all?undefined:3).map((f,i)=>{
  const extra=!all&&i===2&&g.items.length>3?g.items.length-3:0
  return `<a href="${extra?'#daily/'+g.key:slide25(g,i)}" ${i===current?'aria-current="true"':''} aria-label="${extra?'View all '+g.items.length+' pieces from '+g.title:esc(f.title)}"><img loading="lazy" src="${photo25(f)}" alt="">${g.key==='making'&&i<3?'<small>'+(f.view==='bench'?'AI preview':'Demo')+'</small>':''}${extra?'<b>+'+extra+'</b>':f.video?I.Play:''}</a>`
 }).join('')}</div>`
}
function dailyPage25(){
 const date=group25(page.id),g=date||datesList25[0]
 const cover=photo25(g.items[0])
 const dateRow=x=>`<section class="dateRow25"><div><a href="#daily/${x.key}">${x.title} ${I.ChevronRight}</a><a class="datePlay25" href="${slide25(x)}" aria-label="Play ${x.title}">${I.Play} ${x.items.length} pieces</a></div>${tiles25(x)}</section>`
 return `<main class="daily25">
  <div class="dayTop25"><div>${date?'<a href="#daily" aria-label="All days">'+I.ChevronLeft+'</a>':'<button data-act="return" aria-label="Back">'+I.ChevronLeft+'</button>'}<h1>Daily</h1></div><button data-act="dates25">${I.CalendarDays} Pick a date ${I.ChevronDown}</button></div>
  <a href="${slide25(g)}" class="cover25"><img alt="" src="${cover}"><div><small>${date?'Client orders':'Latest finishes'}</small><strong>${short25(g)}</strong><span>${g.title.split(', ')[1]} · ${g.items.length} pieces</span><b>${I.Play} Play ${date?'day':'latest'}</b></div></a>
  ${date?`<div class="dayCount25">Completed pieces</div>${tiles25(g,true)}<div class="otherDays25">${datesList25.filter(d=>d!==g).map(d=>`<a href="#daily/${d.key}">${short25(d)}</a>`).join('')}</div>`:`<div class="latestGrid25">${tiles25(g,true)}</div>${datesList25.slice(1).map(dateRow).join('')}`}
  <div class="bonus25">${['reviews','making'].map(key=>{const group=group25(key);return `<a href="${slide25(group)}"><img src="${photo25(group.items[0])}" alt="">${group.title}${I.ChevronRight}</a>`}).join('')}</div>
 </main>`
}
function dates25(){
 openPanel('daily','dates25','Daily archive',`<div class="scroll6 dates25">${datesList25.map(g=>`<a href="#daily/${g.key}"><img src="${photo25(g.items[0])}" alt=""><b>${g.title}</b>${g.items.length} pieces ${I.ChevronRight}</a>`).join('')}</div>`)
}
function text25(s){
 const {f,g}=s
 if(g.key==='reviews')return reviewText22(proofs22.get(f.id).note,false,g.filters30?.category)
 if(g.key!=='making')return clientText21(clientOrders.find(o=>o.id===f.id))
 const sec=Math.floor(s.video?.currentTime||0)
 const at=sec>0?' at '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'):''
 const desc=s.failed?'finished pendant':f.title+' ('+f.kind+')'+at
 return igURL('text','Hi! Could you quote a custom '+item(f.id).name+' like the one in your Making story? '+desc+' '+productCode35(item(f.id)),igAppleMobile(navigator))
}
function syncStory25(s,clock=false){
 const hash=slide25(s.g,s.i,clock?s.video?.currentTime||0:s.start)
 routeState.hash=entry=hash
 history.replaceState(routeState,'',hash)
 page=current()
 updateTitle()
}
function stopStory25(){
 const old=player25
 if(!old)return
 player25=null
 cancelAnimationFrame(old.raf)
 clearTimeout(old.hintTimer)
 if(old.video){old.video.pause();old.video.removeAttribute('src');old.video.load()}
}
function startStory25(){
 const index=Number(page.path.split('/')[2])-1
 if(!routeState.playlist30)routeState.playlist30=storySelection30(entry,page.id,index)
 const g=routeState.playlist30?.find(d=>d.key===page.id&&d.source30?.includes(index))||group25(page.id)
 renderStory25(g,g.source30?g.source30.indexOf(index):index,Number(new URLSearchParams(entry.split('?')[1]).get('t'))||0)
}
function storyQueue25(g){
 if(routeState.batch29)return [g]
 if(g.source30&&routeState.playlist30)return routeState.playlist30
 if(g.key==='reviews'||g.key==='making')return [group25('reviews'),group25('making')]
 return datesList25
}
function exitStory25(){
 if(routeState.prev&&history.length>1)backToList()
 else replacePage(player25?.g.filters30?listLink30(player25.g.filters30):'#daily')
}
function stepStory25(step,group=false,auto=false){
 const s=player25
 if(!s)return
 mark25(s)
 let g=s.g,i=s.i+step
 if(group||!g.items[i]){
  const q=storyQueue25(g),target=q[q.indexOf(g)+step]
  if(!target){
   if(step<0)return renderStory25(g,0)
   if(auto||!group)return finish25(s)
   return
  }
  g=target;i=step<0&&!group?g.items.length-1:0
 }
 renderStory25(g,i)
}
function finish25(s){
 if(s.done)return
 s.done=true
 if(s.video)s.video.pause()
 const end=$('storyEnd25')
 end.hidden=false
 end.innerHTML=`<div><span>${I.Check}</span><strong>${routeState.batch29?'That’s the full batch.':`You're all caught up.`}</strong><a href="#daily">Explore Daily ${I.ArrowRight}</a><button data-s25="replay">${I.RotateCcw} Replay</button></div>`
 $('pause25').hidden=true
}
function heading25(s){
 const {f,g}=s
 if(g.key==='reviews'){
  const note=proofs22.get(f.id).note
  const piece=picturedPiece31(note,g.filters30?.category)
  return `<div class="reviewStory25">${stars21()}<span>${noteDate21(note)}</span></div><h2>“${esc(note.quote)}”</h2><a class="source25" href="${esc(append30('#reviews/notes?view='+f.id,g.filters30))}">${piece?"View store review":"View review"} ${I.ChevronRight}</a>`
 }
 if(g.key==='making')return `<div class="eyebrow25">${esc(f.kind)}</div><h2>${esc(f.title)}</h2><a class="source25" href="#watch/${f.id}?view=${f.view}">${item(f.id).name} ${I.ChevronRight}</a>`
 return `<div class="eyebrow25">Completed · ${g.title}</div><h2>${esc(f.title)}</h2><a class="source25" href="${esc(append30('#orders/'+f.id,g.filters30))}">View client order ${I.ChevronRight}</a>`
}
function renderStory25(g,i,start=0){
 stopStory25()
 const f=g.items[i],root=$('story25'),image=photo25(f)
 const s=player25={g,f,i,start,paused:false,elapsed:0,last:performance.now(),duration:g.key==='reviews'?8500:5600,failed:false}
 const label=g.key==='reviews'?'Reviews':g.key==='making'?'Making':'Daily'
 const piece=label==='Reviews'&&picturedPiece31(proofs22.get(f.id).note,g.filters30?.category)
 const title=label==='Daily'?short25(g):piece?piece[0].toUpperCase()+piece.slice(1)+' pictured':label==='Reviews'?'Client photos':'Wrapped Initial'
 const savedID=label==='Daily'?orderKey22(f):f.id
 const mediaTag=f.video?`<video id="video25" muted playsinline webkit-playsinline preload="metadata" poster="${image}" aria-label="${esc(f.title)}"></video>`:''
 root.innerHTML=`<div class="storyBox25 ${g.key==='reviews'&&proofs22.get(f.id).note.quote.length>50?'longCaption25':''}">
  <div class="storyBg25"><img alt="" src="${image}"></div>
  <div class="storyMedia25"><img alt="${esc(f.title)}" src="${image}">${mediaTag}</div>
  <div class="storyTaps25"><button data-s25="previous" aria-label="Previous story"></button><button data-s25="next" aria-label="Next story"></button></div>
  <div class="storyTop25">
   <div class="meter25" aria-hidden="true">${g.items.map((_,n)=>`<i><b ${n===i?'id="meter25"':''} style="transform:scaleX(${n<i?1:0})"></b></i>`).join('')}</div>
   <div class="storyTools25"><button class="profile25" data-s25="index" aria-label="Choose a story"><span><img alt="" src="${A.h0}"></span><b>${label} ${I.ChevronDown}<small>${title} · ${i+1}/${g.items.length}</small></b></button>
    <button data-act="instagram" class="storyHelp25" aria-label="${legacyHelp31}" title="${legacyHelp31}">${instaMark} Help</button>
    <button id="pause25" data-s25="pause" aria-label="Pause story">${I.Pause}</button>
    <button data-s25="exit" aria-label="Close stories">${I.X}</button>
   </div>
  </div>
  <div class="storyBottom25">
   <div class="storyMeta25"><div id="caption25">${heading25(s)}</div><a class="archive25" href="#daily">${I.LayoutGrid} Daily</a></div>
   <div class="storyActions25"><a id="sms25" href="${esc(text25(s))}" target="_top">${I.MessageCircle} Message Us</a>${heart(savedID,'storyHeart25')}<button data-s25="share" aria-label="Share this story">${I.Share}</button></div>
  </div>
  <div id="cue25" hidden></div>
  <div id="storyEnd25" hidden></div>
 </div>`
 s.meter=$('meter25')
 s.video=$('video25')
 syncStory25(s)
 badges()
 bindGestures25(s,root.querySelector('.storyTaps25'))
 if(s.video)loadStoryVideo25(s)
 let seenHint=true
 try{seenHint=sessionStorage.getItem('tip25');sessionStorage.setItem('tip25','1')}catch{}
 if(!seenHint)cue25(s,'Tap to skip · Hold to pause',2300)
 s.raf=requestAnimationFrame(t=>tick25(s,t))
}
function cue25(s,text,ms=1600){
 if(s!==player25)return
 clearTimeout(s.hintTimer)
 const cue=$('cue25')
 cue.hidden=false;cue.textContent=text
 s.hintTimer=setTimeout(()=>cue.hidden=true,ms)
}
function loadStoryVideo25(s){
 const v=s.video
 v.muted=true
 v.addEventListener('loadedmetadata',()=>{
  if(s!==player25||s.failed)return
  if(s.start>0&&s.start<v.duration)v.currentTime=s.start
  if(s.start>=v.duration){s.start=0;syncStory25(s)}
 })
 v.addEventListener('playing',()=>{if(s===player25){s.buffer=0;s.playing=true}})
 v.addEventListener('ended',()=>{if(s===player25&&!s.failed&&!s.done)stepStory25(1,false,true)})
 v.addEventListener('error',()=>fallback25(s))
 v.src=media[s.f.id].video
}
function fallback25(s){
 if(s!==player25||s.failed)return
 s.video.pause()
 s.failed=true
 s.video.hidden=true
 s.elapsed=0;s.start=0
 $('caption25').innerHTML='<div class="eyebrow25">Video unavailable · Still photo</div><h2>The finished pendant</h2><a class="source25" href="#watch/h23?view=video">Open product video '+I.ChevronRight+'</a>'
 $('sms25').href=text25(s)
 syncStory25(s)
}
function tick25(s,time){
 if(s!==player25||s.done)return
 const delta=Math.min(160,Math.max(0,time-s.last));s.last=time
 const v=s.failed?null:s.video
 const frozen=!!(modal.open||document.hidden||s.paused||s.press)
 if(frozen){if(v&&!v.paused)v.pause()}
 else{
  if(v){
   if(v.paused&&!v.ended&&!s.promise){
    s.promise=v.play().catch(err=>{
     if(s!==player25||err.name==='AbortError')return
     if(err.name==='NotAllowedError'&&!s.paused){pause25(s,true);cue25(s,'Press play to start the video')}
     else fallback25(s)
    }).finally(()=>s.promise=null)
   }
   if(!s.playing||v.readyState<3){s.buffer=(s.buffer||0)+delta;if(s.buffer>6500)fallback25(s)}
   if(s.sec!==Math.floor(v.currentTime)){$('sms25').href=text25(s);s.sec=Math.floor(v.currentTime)}
  }else s.elapsed+=delta
  const progress=v?(v.duration?v.currentTime/v.duration:0):s.elapsed/s.duration
  if(progress>.18)mark25(s)
  s.meter.style.transform='scaleX('+Math.min(1,progress)+')'
  if(!v&&progress>=1)return stepStory25(1,false,true)
 }
 s.raf=requestAnimationFrame(t=>tick25(s,t))
}
function pause25(s,paused){
 s.paused=paused
 const button=$('pause25')
 button.innerHTML=paused?I.Play:I.Pause
 button.setAttribute('aria-label',paused?'Resume story':'Pause story')
 if(paused&&s.video&&!s.failed){s.video.pause();syncStory25(s,true)}
}
function bindGestures25(s,area){
 area.oncontextmenu=e=>e.preventDefault()
 area.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0||s.done)return
  s.press={x:e.clientX,y:e.clientY,at:performance.now(),id:e.pointerId}
  e.target.setPointerCapture(e.pointerId)
 }
 area.onpointercancel=()=>s.press=null
 area.onlostpointercapture=()=>s.press=null
 area.onpointerup=e=>{
  const p=s.press
  if(!p||p.id!==e.pointerId||s!==player25)return
  s.press=null
  const dx=e.clientX-p.x,dy=e.clientY-p.y
  if(dy>65&&dy>Math.abs(dx))return exitStory25()
  if(Math.abs(dx)>48&&Math.abs(dx)>Math.abs(dy)*1.2)return stepStory25(dx<0?1:-1,true)
  if(Math.hypot(dx,dy)>14||performance.now()-p.at>320)return
  stepStory25(e.target.closest('button')?.dataset.s25==='previous'?-1:1)
 }
}
function index25(s){
 openPanel('daily','storyGrid25',s.g.title,`<div class="scroll6">${tiles25(s.g,true,s.i)}<a class="line6" href="#daily">${I.LayoutGrid} Browse Daily ${I.ChevronRight}</a></div>`)
}
function shareStory25(s){
 const t=s.video&&!s.failed?s.video.currentTime:0
 const base=/^https?:$/.test(location.protocol)?location.origin+location.pathname:'./365D4U.html'
 const link=base+slide25(s.g,s.i,t)
 if(t)syncStory25(s,true)
 openPanel('daily','share','Share this story',`<div class="scroll6">
 <div class="identity6"><img alt="" src="${photo25(s.f)}"><div><strong>${esc(s.f.title)}</strong><small>${s.g.title}</small></div></div>
 <p class="scopeNote6">This preview link works on the same Wi-Fi.</p>
 <div class="linkBox6"><input readonly aria-label="Story link" id="shareURL6" value="${esc(link)}"><button id="copy6">${I.Copy} Copy</button></div>
 <div id="copyStatus6" role="status"></div>
 ${navigator.share&&isSecureContext?'<button class="line6" id="native6">'+I.Share+' Share via… '+I.ChevronRight+'</button>':''}</div>`)
 const input=$('shareURL6'),msg=$('copyStatus6')
 input.onclick=()=>input.select()
 $('copy6').onclick=async()=>{
  let success=false
  if(isSecureContext&&navigator.clipboard?.writeText)try{await navigator.clipboard.writeText(link);success=true}catch{}
  if(!success){input.select();input.setSelectionRange(0,link.length);try{success=document.execCommand('copy')}catch{}}
  msg.textContent=success?'Link copied.':'Select Copy from the highlighted link.'
 }
 if($('native6'))$('native6').onclick=()=>navigator.share({title:s.f.title+' | 365D4U',url:link}).catch(()=>{})
}
document.addEventListener('click',e=>{
 const s=player25
 if(!s||modal.open)return
 if(e.target.closest('#sms25')){
  $('sms25').href=text25(s)
  pause25(s,true)
  return
 }
 const action=e.target.closest('[data-s25]')?.dataset.s25
 if(action==='exit')return exitStory25()
 if(action==='pause')return pause25(s,!s.paused)
 if(action==='index')return index25(s)
 if(action==='share')return shareStory25(s)
 if(action==='replay')return renderStory25(storyQueue25(s.g)[0],0)
 if(e.detail===0&&['next','previous'].includes(action))stepStory25(action==='next'?1:-1)
})
document.addEventListener('keydown',e=>{
 const s=player25
 if(!s||modal.open||e.ctrlKey||e.altKey||e.metaKey)return
 if(e.key==='Escape')return exitStory25()
 if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();return stepStory25(e.key==='ArrowLeft'?-1:1,e.shiftKey)}
 if(e.key===' '&&!e.target.closest('button,a')&&!s.done){e.preventDefault();pause25(s,!s.paused)}
})
document.addEventListener('visibilitychange',()=>{
 const s=player25
 if(!s)return
 s.press=null;s.last=performance.now()
 if(document.hidden)s.video?.pause()
})
