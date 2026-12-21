// Each design, client order, or source review has one vertical position.
// Image IDs remain separate only for links, gallery selections and favorites.
const seenKey22='365d4u:preview-v44:seen'
const impressions22=new Set()
try{for(const k of JSON.parse(sessionStorage.getItem(seenKey22)||'[]'))impressions22.add(k)}catch{}
function pieceKey23(id,key){
 return id==='notes'?'review/'+(key||'note1').replace(/b$/,''):id
}
function rememberMedia22(){
 if(!viewer)return
 impressions22.add(pieceKey23(viewer.ids[viewer.index],currentKey21()))
 try{sessionStorage.setItem(seenKey22,JSON.stringify([...impressions22]))}catch{}
}
function mock22(id,key){
 return Object.hasOwn(mockViews22,id)&&Object.hasOwn(mockViews22[id],key)?mockViews22[id][key]:''
}
const demoView22=(id,k)=>Boolean(mock22(id,k))||id==='h23'&&['sketch','study'].includes(k)
// Keep links keyed by their original media index even when the visible group changes.
function gallery22(v,id){
 return orderedViews23(v,id)
}
function setOrigin22(v,id){
 v.origin22??={}
 v.origin22[v.index]??=viewKeys21(id)[v.frame]
}
function sideways22(v,id,step){
 const keys=viewKeys21(id),ordered=gallery22(v,id)
 const pos=ordered.indexOf(keys[v.frame])
 return ordered[(pos+step+ordered.length)%ordered.length]
}
// Backtracking follows the actual path, including skipped cards and the last
// photo the shopper opened. A dedicated stock stream has exactly one slot per SKU family.
function nextIndex22(v,dir){
 const back=v.back22||[],ahead=v.ahead22||[]
 if(dir<0&&back.length)return back.at(-1)
 if(dir>0&&ahead.length)return ahead.at(-1)
 const n=v.ids.length
 for(let step=1;step<n;step++){
  const j=(v.index+n+dir*step)%n,id=v.ids[j]
  const key=v.views?.[j]||(id==='notes'?'note1':'photo')
  if(pieceKey23(id,key)===pieceKey23(v.ids[v.index],currentKey21()))continue
  if(dir>0&&v.discovery22&&(impressions22.has(pieceKey23(id,key))||back.includes(j)))continue
  return j
 }
 return v.index
}
function savePath22(v,dir){
 const back=v.back22??=[],ahead=v.ahead22??=[]
 if(dir>0){if(ahead.length)ahead.pop();back.push(v.index)}
 else{if(back.length)back.pop();ahead.push(v.index)}
 if(back.length>v.ids.length)back.shift()
 if(ahead.length>v.ids.length)ahead.shift()
}
function readySwitch22(v){
 if(item(v.ids[v.index])?.kind!=='ready')return ''
 if(!v.return22&&v.ids.every(id=>item(id)?.kind==='ready'))return '<span class="readyBadge22">Ready to Ship</span>'
 return '<button class="onlyReady22" data-act="onlyReady22" aria-pressed="'+Boolean(v.return22)+'">'+(v.return22?'Back to feed':'More in stock')+I.ChevronDown+'</button>'
}
function toggleStock22(){
 if(!viewer||item(page.id)?.kind!=='ready')return
 const old=viewer
 if(old.return22){
  viewer=old.return22
  // Resume the exact piece and image the user paused when entering stock-only browsing.
  if(viewer.ids[viewer.index]===page.id)activate21(viewer,page.id,old.frame)
 }else{
  const ids=matches({type:'ready',kind:'all',sort:'featured',facet:'All'}).map(p=>p.id)
  const index=ids.indexOf(page.id)
  old.visited[old.index]=currentKey21()
  viewer={ids,views:ids.map(id=>cover23(item(id))),label:'Ready to Ship',index,visited:{},return22:old}
  activate21(viewer,page.id,old.frame)
 }
 setOrigin22(viewer,viewer.ids[viewer.index])
 updateView21()
 renderViewer()
}
function resetStream22(){
 impressions22.clear()
 try{sessionStorage.removeItem(seenKey22)}catch{}
 clearToast()
 const scope=viewer?.filters30?filteredScope30(viewer.filters30):homeScope21()
 viewer={...scope,index:0,visited:{}}
 const id=viewer.ids[0]
 activate21(viewer,id,frame21(id,'?view='+viewer.views[0]))
 setOrigin22(viewer,id)
 updateView21()
 renderViewer(1)
}
function endStream22(){
 clearToast()
 app.insertAdjacentHTML('beforeend','<aside id="savedCue" class="endStream22"><span>You’re all caught up</span><button data-act="restart22">Start over '+I.RotateCcw+'</button>'+icon('dismiss','X','Dismiss')+'</aside>')
 toastTimer=setTimeout(clearToast,4200)
}
let focusDelay22
function stageTap22(e){
 clearTimeout(focusDelay22)
 const previous=lastTap
 if(previous&&previous.id===page.id&&performance.now()-previous.time<=340&&Math.hypot(e.clientX-previous.x,e.clientY-previous.y)<=40){
  $('reel').classList.remove('quiet22')
  doubleFavorite(e)
  return
 }
 const target=$('focused')
 lastTap={id:page.id,x:e.clientX,y:e.clientY,time:performance.now()}
 focusDelay22=setTimeout(()=>{
  if(!viewer||modal.open||target!==$('focused')||swipe)return
  lastTap=null
  const clean=$('reel').classList.toggle('quiet22')
  $('status').textContent=clean?'Controls hidden. Tap to show.':'Controls shown.'
 },345)
}
