const isLetter=p=>p.family==='Initials'||p.family==='Names'
const single=['h23','h44']
const neck=p=>p.cat==='Chains'
const themed=products.filter(isLetter)
const hasClip=id=>!!media[id]?.video

const captions={
 h23:'A sculpted R with pointed edges, a pavé wrap and a second message set down the side.',
 h22:'A name in flowing script, with a row of emerald-cut stones following each curve.',
 h24:'Two letters framed by a coiled snake. Choose your initials and the metal tones for each detail.',
 h46:'Old English lettering framed with a sculpted bird and a wrap of stones.',
 h6:'A 1.5-inch cross with a rose gold finish and a mix of stone cuts. Pendant only.'
}
let dialogStart=null,galleryIndex=0,stageIndex=0,storyAngle=25
const stageLabels=['Sketch','3D study','Finished','Video']
const choosePhoto=(id,n)=>n?media[id].images[n]:A[id]
const bareBack=(words='Back')=>`<button class="subBack" data-act="return">${I.ArrowLeft}${words}</button>`
const splitCard=(id,label,kicker,title,cta)=>`<a class="feature ${id==='names'?'featureName':'featureStory'}" href="#${id}" aria-label="${label}"><img alt="" src="${A[id==='names'?'h14':'h23']}" loading="lazy"><div><span class="overline">${kicker}</span><h2>${title}</h2><span class="featureLink">${cta} ${I.ArrowUpRight}</span></div></a>`
let visibleMovies=new Map(),vWatcher,preferred=null
const noAuto=()=>matchMedia('(prefers-reduced-motion: reduce)').matches||navigator.connection?.saveData
let waiting=null, delayPlay
function clearPending(){clearTimeout(delayPlay);waiting=null}
function pausePins(){clearPending();for(const film of visibleMovies.keys())if(!film.paused)film.pause()}
function runVisible(){
 const candidates=[...visibleMovies].filter(([v,ratio])=>ratio>=.53&&v.dataset.off!=='1')
 let chosen=candidates.find(([v])=>v===preferred)?.[0]
 if(!chosen&&!noAuto())chosen=candidates.sort((a,b)=>b[1]-a[1])[0]?.[0]
 if(modal.open||document.hidden)chosen=null
 for(const [v] of visibleMovies)if(v!==chosen&&!v.paused)v.pause()
 if(chosen!==waiting)clearPending()
 if(chosen&&chosen.paused&&chosen!==waiting){
  waiting=chosen;delayPlay=setTimeout(()=>{
  waiting=null;if(!chosen.isConnected||modal.open||document.hidden||chosen.dataset.off==='1')return
  chosen.muted=true
  if(!chosen.hasAttribute('src'))chosen.src=media[chosen.dataset.movie].video
  chosen.play().catch(()=>{})
  },1250)
 }
}
function watchMedia(){
 vWatcher?.disconnect();pausePins();visibleMovies.clear();preferred=null
 vWatcher=new IntersectionObserver(entries=>{
  for(const e of entries)if(e.target.isConnected)visibleMovies.set(e.target,e.intersectionRatio)
  runVisible()
 },{threshold:[0,.53,.76,1]})
 for(const v of app.querySelectorAll('.swatch')){
  const id=v.dataset.movie,button=v.closest('article').querySelector('.playPin')
  const reflect=()=>{button.innerHTML=v.paused?I.Play:I.Pause;button.setAttribute('aria-label',(v.paused?'Play ':'Pause ')+item(id).name+' video')}
  v.addEventListener('playing',reflect);v.addEventListener('pause',reflect)
  v.addEventListener('error',()=>{v.dataset.off='1';button.innerHTML=I.RotateCcw;button.setAttribute('aria-label','Retry video');v.hidden=true})
  vWatcher.observe(v)
 }
}
function playFilm(id){
 const v=app.querySelector(`video[data-movie="${id}"]`)
 if(!v)return
 if(!v.paused){clearPending();v.dataset.off='1';preferred=null;v.pause();return}
 pausePins();preferred=v;v.dataset.off='';v.hidden=false;v.muted=true
 if(!v.src||v.error)v.src=media[id].video
 v.play().catch(()=>{})
}
const nameGroups={all:['All',p=>true],names:['Names',p=>p.family==='Names'],one:['One initial',p=>single.includes(p.id)],two:['Two initials',p=>p.family==='Initials'&&!single.includes(p.id)],chains:['Chains',neck]}
function namesPage(){
 const filter=Object.hasOwn(nameGroups,page.id)?page.id:'all'
 const designs=themed.filter(nameGroups[filter][1])
 const order=['h14','h46','h23','h17','h22','h25','h15','h48']
 const rank=p=>order.includes(p.id)?order.indexOf(p.id):order.length
 designs.sort((a,b)=>rank(a)-rank(b))
 const hero=`<div class="nameHero"><img src="${A.h22}" alt="Cursive name pendant on a rose gold chain"><div class="heroType"><span class="overline">The collection</span><h1>Names &amp;<br><em>Initials</em></h1><button data-act="personal">Design yours ${I.ArrowUpRight}</button></div><a class="heroSpot" href="#watch/h22" aria-label="View Cursive Name pendant">${I.Plus}</a></div>`
 return `<main class="discover namePage"><div class="subTop">${bareBack(prior[entry]&&prior[entry]!=='#home'?'Back':'Explore')}<span>${themed.length} custom pieces</span></div>${hero}
 <nav class="rail" aria-label="Collection filters"><div class="railInner">${Object.entries(nameGroups).map(([k,[label]])=>`<a class="pill ${k===filter?'active':''}" href="#names${k==='all'?'':'/'+k}" ${filter===k?'aria-current="page"':''}>${label}</a>`).join('')}</div></nav>
 ${grid(designs)}${splitCard('story','Visit the studio','Inside the studio','Behind the <em>R.</em>','See how it’s made')}${endCTA()}</main>`
}
function getSimilar(p){
 const score=q=>Number(q.family===p.family)*10+Number(q.cat===p.cat)*3+Number(isLetter(p)&&isLetter(q))*2+Number(p.kind===q.kind)
 return products.filter(q=>p.id!==q.id).sort((a,b)=>score(b)-score(a)).slice(0,8)
}
function deck(id){
 return viewKeys21(id).map(key=>key==='video'?null:viewSrc21(id,key))
}
function videoView(id){
 return `<video class="movie" poster="${A[id]}" controls muted playsinline preload="metadata" src="${media[id].video}" aria-label="${item(id).name} showcase"></video><span class="filmUnavailable" hidden>Video unavailable. View the photos or reconnect to try again.</span>`
}
function zoom(id){
 const src=page.route==='story'?(viewSrc21('h23','photo3')):deck(id)[viewer?.frame||0]||A[id]
 show(viewer&&demoView22(id,currentKey21())?'Illustration · Demo':'Closer look','<img src="'+esc(src)+'" data-fallback="'+id+'" alt="'+esc(item(id).name)+'">',true)
}
function studioBody(){
 const captions=[
 ['One letter, two stories','The R is the focal point. A second name runs down the side, framed by pointed edges and a winding vine.'],
 ['Give the letter depth','Rotate the study to see how the wrap sits above the letter. A custom design can be reviewed from several angles before casting.'],
 ['Set in rose tones','Small round stones follow the curves. Rectangular stones fill the broad strokes of the R. Tap to look closer.'],
 ['Turn it over','Watch the finished pendant turn in the light. Look for the honeycomb pattern on the back and the raised side lettering.']
 ]
 const [title,line]=captions[stageIndex]
 const display=stageIndex<2?rStudy(stageIndex===1):stageIndex===2?`<button class="finishPhoto" data-act="zoom:h23" aria-label="View finished pendant"><img src="${media.h23.images[2]}" data-fallback="h23" alt="Finished rose-tone R pendant with lettering on the side">${I.Maximize2}</button>`:videoView('h23')
 return `<div class="studioVisual phase${stageIndex} swipeBox">${display}<span class="stageCredit">${stageIndex<2?'Design illustration':stageIndex===2?'Studio photograph':'Studio film'}</span></div>
 <div class="storyText">
 <nav class="stageTabs" aria-label="Design stages">${stageLabels.map((s,i)=>`<button data-act="stage:${i}" aria-pressed="${i===stageIndex}">${s}</button>`).join('')}</nav>
 ${stageIndex===1?`<label class="turn">${I.RotateCcw}<input type="range" min="0" max="55" value="${storyAngle}" id="turn" aria-label="Rotate 3D study"><output id="angle">${storyAngle}°</output></label>`:''}
 <small class="overline">0${stageIndex+1} &nbsp;/&nbsp; 04</small><h2>${title}</h2><p>${line}</p>
 <div class="stageNext">${stageIndex<3?`<button class="under" data-act="stage:${stageIndex+1}">${['See the 3D study','Reveal the pendant','Watch the video'][stageIndex]} ${I.ArrowRight}</button>`:`<a class="under" href="#watch/h23">View the pendant ${I.ArrowRight}</a>`}</div>
 <div class="buy4"><button class="cta" data-act="similar">Create something similar ${I.ArrowUpRight}</button>${heart('h23','round')}</div></div>`
}
function studio(){
 stageIndex=Math.max(0,['sketch','study','finish','video'].indexOf(page.id))
 return `<main class="storyPage"><div class="subTop">${bareBack(prior[entry]&&prior[entry]!=='#home'?'Back':'Explore')}<a href="#watch/h23">Wrapped Initial ${I.ArrowUpRight}</a></div>
 <div class="storyHead"><span class="overline">Inside the studio &nbsp; / &nbsp; No. 01</span><h1>From sketch to <em>reality.</em></h1></div>
 <section class="studioBody" id="stages">${studioBody()}</section><section class="related"><h2>More initials</h2>${grid(getSimilar(item('h23')).slice(0,4))}</section></main>`
}
function stage(i){
 stageIndex=(i+4)%4
 $('stages').querySelector('video')?.pause()
 $('stages').innerHTML=studioBody()
 if(stageIndex===1)setStudyAngle(storyAngle)
 badges()
 if($('stages').getBoundingClientRect().top<0)$('stages').scrollIntoView({block:'start'})
 if(stageIndex===3)$('stages').querySelector('video')?.play().catch(()=>{})
}
