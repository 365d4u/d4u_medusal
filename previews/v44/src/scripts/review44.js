// The store review dataset has no link to an order line. Only surface a
// curated visual comparison, never infer a SKU, price or a verified purchase.
const stylePairs44={
 note1:{pendants:['h25','h46','h23'],chains:['s8','s14']},
 note2:{pendants:['h4','h43','h41'],chains:['h19']},
 note3:{chains:['h5','h12'],pendants:['h22','h17','h20']},
 note4:{},
 note5:{pendants:['h42','h11','h10'],chains:['s8']},
 note6:{pendants:['h22','h17','h25'],chains:['h19','s8'],rings:['h18','r9']},
 note7:{pendants:['h23','h46','h25'],chains:['h19']}
}
// A For You shelf starts the same review-only player as the Reviews tab.
function reviewPlayLink44(current){
 const f=clean30('reviews',{category:current?.category})
 const items=groupsFor30(f)[0]?.items
 if(!items||items.length<2)return ''
 const href=append30(entryURL21('notes',Number(items[0].id.slice(4))-1),f)
 return `<a data-play44="1" href="${esc(href)}" class="playAll29" aria-label="Play all customer reviews">${I.Play} Play all</a>`
}
function matches44(note,part){
 return (stylePairs44[reviewKey44(note)]?.[part]||[]).map(item).filter(p=>p?.cat.toLowerCase()===part)
}
function label44(part){
 const label=reviewPiece31[part]
 return label[0].toUpperCase()+label.slice(1)
}
function origin44(note){
 const url=note.source||pages8.reviews+'#:~:text='+igEncode(note.quote)
 return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="Read the original store review">Original ${I.ArrowUpRight}</a>`
}
function reference44(note,part){
 return referenceChip43({photo:note.src,title:reviewTitle44(note,part)},{detail:'Customer photo · '+noteDate21(note)})
}
function subjects44(note,part){
 const tags=tags30[reviewKey44(note)]
 if(tags.length<2)return ''
 return `<div class="subjects44" role="group" aria-label="Choose a piece in this photo">${tags.map(k=>`<button data-act="pick44:${k}" aria-pressed="${k===part}">${label44(k)}</button>`).join('')}</div>`
}
function reviewBody44(){
 const v=viewer,note=reviewNotes21[v.frame],extra=!!(note.extraSrc&&v.extra21),part=activeReviewPart44(note)
 const many=tags30[reviewKey44(note)].length>1
 const auto=activeChannel27()==='reviews'&&v.ids.length>1
 const pager=note.extraSrc?`<nav class="photos44" aria-label="Photos from this review">
 ${[note.label,note.extraLabel].map((name,i)=>`<button data-act="angle:${i}" aria-pressed="${extra===!!i}" aria-label="${esc(name)}, photo ${i+1} of 2"><i></i></button>`).join('')}
 <button class="photoCount44" data-act="angle:${extra?0:1}" aria-label="${extra?'Previous':'Next'} photo">${extra?2:1}/2 ${I.Images}</button></nav>`:''
 const bar=auto&&v.auto44?`<div class="time44" aria-hidden="true"><i id="progress44"></i></div>`:''
 const state=auto?`<button class="play44" data-act="play44" aria-label="${v.auto44?'Pause reviews':'Play reviews'}">${v.auto44?I.Pause:I.Play} <span>${v.index+1}/${v.ids.length}</span></button>`:''
 const similar=matches44(note,part).length?`<button data-act="similar44" class="action36 alt36" aria-haspopup="dialog">Similar Styles ${I.ChevronRight}</button>`:''
 const select=many?`<button data-act="piece44" class="select44" aria-haspopup="dialog" aria-label="Choose piece, ${label44(part)} selected">${label44(part)} ${I.ChevronDown}</button>`:''
 return `${viewBar10()}<div class="stage6 floatMedia review44">
  ${voiceHero21(extra?note.extraSrc:note.src,extra?note.extraAlt:note.alt)}
  ${bar}
  <div class="tools44">${icon('zoom44','Maximize2','Enlarge customer photo')}${state}</div>
  ${pager}
  <nav class="social6 floatRail" aria-label="Review actions">${heart(activeProof22(),'socialSave')}${icon('share44','Send','Share review')}</nav>
  <section class="floatingSummary caption44" aria-label="Customer review">
   <div class="meta44">${stars21(note)}<time datetime="${note.date}">${noteDate21(note)}</time>${origin44(note)}${select}</div>
   <button class="quote44" data-act="quote44" aria-haspopup="dialog"><span>“${esc(note.quote)}”</span>${I.ChevronUp}</button>
   <div class="actions36">
    <button data-act="ask44" class="action36 main36" aria-label="Message Us about the ${esc(reviewSubject44(note,part))} in this photo" aria-haspopup="dialog">${I.Headphones} Message Us</button>${similar}
   </div>
  </section>
 </div>`
}
function askReview44(note,part){
 const text=reviewText22(note,!!viewer.extra21,part)
 const context={header:reference44(note,part)+subjects44(note,part)}
 // The review itself is the reference. No second step, no free-text form.
 show('Message Us',inquiryContent41(text,'365D4U · Customer review',context))
 modal.className='contactPicker41 ask44'
 $('sheetTitle').tabIndex=-1
 $('sheetTitle').focus({preventScroll:true})
}
function similarStyles44(note,part){
 const cards=matches44(note,part).map(p=>{
  const price=p.kind==='ready'?'Ready to Ship · $'+p.price:'Custom · From $'+Math.min(...p.tiers.map(t=>t.price))+' · Demo'
  return `<a class="match44" href="#watch/${p.id}?channel=styles"><img src="${A[p.id]}" alt=""><span><strong>${esc(p.name)}</strong><small>${price}</small></span>${I.ChevronRight}</a>`
 }).join('')
 openPanel('notes','similar44','Similar Styles',`<div class="scroll6 content44">
  ${reference44(note,part)}${subjects44(note,part)}
  <p>Inspired by this photo. The exact piece hasn’t been confirmed.</p>
  ${cards}
  <button class="askLink44" data-act="ask44">${I.Headphones} Message Us about this photo</button>
 </div>`)
}
function reviewAction44(act,id){
 const note=reviewNotes21[viewer.frame],part=activeReviewPart44(note)
 switch(act){
  case 'piece44':
   openPanel('notes','piece44','Which piece?',`<div class="scroll6 content44">${reference44(note,part)}${subjects44(note,part)}</div>`)
   break
  case 'pick44':{
   if(!pickReview44(note,id))return
   updateView21()
   renderViewer()
   if(modal.classList.contains('ask44'))askReview44(note,id)
   else if(modal.classList.contains('panel-similar44'))similarStyles44(note,id)
   else modal.close()
   break
  }
  case 'ask44':askReview44(note,part);break
  case 'similar44':similarStyles44(note,part);break
  case 'quote44':
   openPanel('notes','quote44','Customer review',`<div class="scroll6 content44">
    ${reference44(note,part)}
    <blockquote>“${esc(note.quote)}”</blockquote>
    <div class="source44">${stars21(note)}${origin44(note)}</div>
    <button class="askLink44" data-act="ask44">${I.Headphones} Message Us</button>
   </div>`)
   break
  case 'share44':{
   const base=previewAddress6('').split('#')[0]
   const link=base+'#reviews/notes?view='+activeProof22()+'&part='+part
   share6({id:'notes',name:'Customer review'},{link,identity:reference44(note,part)})
   break
  }
  case 'zoom44':{
   const extra=viewer.extra21&&note.extraSrc
   show(extra?esc(note.extraLabel):'Customer photo',`<div class="zoom44"><button type="button" data-act="scale44" aria-label="Zoom in" aria-pressed="false"><img src="${extra?note.extraSrc:note.src}" alt="${esc(extra?note.extraAlt:note.alt)}"></button></div>`,true)
   break
  }
  case 'scale44':{
   const area=modal.querySelector('.zoom44'),btn=area.querySelector('button')
   const on=btn.classList.toggle('large44')
   btn.setAttribute('aria-pressed',on)
   btn.setAttribute('aria-label',on?'Zoom out':'Zoom in')
   area.scrollLeft=(area.scrollWidth-area.clientWidth)/2
   area.scrollTop=(area.scrollHeight-area.clientHeight)/2
   break
  }
  case 'play44':playReviews44(!viewer.auto44);break
 }
}

// One clock bound to the active viewer. No background advance in another tab,
// under a sheet, or while the visitor is holding or dragging a photo.
let reviewClock44=0
function mountReviews44(){
 cancelAnimationFrame(reviewClock44)
 const v=viewer
 if(!v?.review||!v.auto44||activeChannel27()!=='reviews')return
 const key=activeProof22()
 if(v.clockKey44!==key){v.ms44=0;v.clockKey44=key}
 const ms=v.extra21?3800:8000,el=$('progress44')
 let last=performance.now()
 const tick=now=>{
  if(v!==viewer||!v.auto44||!v.review||key!==activeProof22())return
  if(!document.hidden&&!modal.open&&!swipe&&!$('reel')?.classList.contains('quiet22'))v.ms44+=Math.min(180,Math.max(0,now-last))
  last=now
  if(el)el.style.transform='scaleX('+Math.min(1,v.ms44/ms)+')'
  if(v.ms44<ms){reviewClock44=requestAnimationFrame(tick);return}
  v.ms44=0
  if(!v.extra21&&reviewNotes21[v.frame].extraSrc)return angle(1,1)
  if(v.index+1>=v.ids.length){
   v.done44=key
   playReviews44(false)
   return
  }
  // A previous manual visit to the packaging must not skip the main photo.
  delete v.visited[v.index+1]
  turnPiece(1)
 }
 reviewClock44=requestAnimationFrame(tick)
}
function playReviews44(on){
 const v=viewer
 if(!v?.review||v.ids.length<2||activeChannel27()!=='reviews')return
 v.auto44=on
 if(on&&v.done44===activeProof22()&&v.index===v.ids.length-1){
  v.done44=null
  v.ahead22=[]
  delete v.visited[0]
  turnPiece(1)
  return
 }
 if(on)v.done44=null
 renderViewer()
}
