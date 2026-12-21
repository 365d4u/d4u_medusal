// These are the two existing catalog photos, not a simulated recoloring.
// A bag can contain both finishes. Resolve its image from the line, not the reel.
function stockImg43(id,key){
 const finish=key==null?picked6[id]?.[1]:Number(key.split('-')[2])
 if(id==='s8'&&finish==null&&viewer&&page.id===id&&currentKey21()==='photo2')return A['s8-photo2']
 return id==='s8'&&finish===1 ? A['s8-photo2'] : A[id]
}
function finishNote43(id){
 const finish=picked6[id]?.[1]
 if(id==='s8')return stockImg43(id)===A['s8-photo2']?'White tone shown':'Gold tone shown'
 return finish===3||finish==null?'Two-tone shown':'Sample only · Two-tone shown'
}
function stockThumb43(p){
 const id=p.id
 return `<button class="stockThumb43" type="button" data-act="zoom43:${id}" aria-expanded="false" aria-label="Enlarge finish photo"><img data-thumb43="${id}" src="${stockImg43(id)}" alt="${finishNote43(id)}"><i>${I.Maximize2||I.Plus}</i></button>`
}
function syncFinish43(id){
 for(const img of document.querySelectorAll(`[data-thumb43="${id}"]`)){
  img.src=stockImg43(id)
  img.alt=finishNote43(id)
 }
 for(const note of document.querySelectorAll(`[data-shown43="${id}"]`))note.textContent=finishNote43(id)
}
function zoomFinish43(id){
 const button=modal.querySelector(`[data-act="zoom43:${id}"]`)
 if(!button)return
 const expanded=button.getAttribute('aria-expanded')!=='true'
 button.setAttribute('aria-expanded',String(expanded))
 button.setAttribute('aria-label',expanded?'Shrink finish photo':'Enlarge finish photo')
 button.querySelector('i').innerHTML=expanded?I.X:I.Maximize2||I.Plus
 button.scrollIntoView?.({block:'nearest'})
}

// A tap on a recently viewed reference only changes the local draft. The saved
// set, original filters and last viewed piece stay intact.
function referenceChip43(row,options={}){
 const {canRemove=false,amount='',detail=''}=options
 const photo=`<img src="${esc(row.photo)}" alt="">`
 const title=`<div><b>${esc(row.title)}</b>${detail?'<small>'+esc(detail)+'</small>':''}</div>`
 const rest=amount?`<strong>${amount}</strong>`:''
 if(!canRemove)return `<div class="piece42">${photo}${title}${rest}</div>`
 return `<button type="button" class="piece42 included43" data-act="toggle34:0" aria-label="Remove ${esc(row.title)} from this message">
 ${photo}${title}<i>${I.X}</i></button>`
}
function stockDetail43(row){
 return row.detail.replace(/Metal undecided(?: · )?/,'')||(isInquiryOnly42(row.id)?'Cross pendant':'')
}
function shortContact43(row,message,attachable,fromSaved){
 let header='',preview=message
 if(row){
  const product=row.kind==='custom'||row.kind==='ready'
  const detail=row.kind==='ready'?stockDetail43(row):row.kind==='custom'?(row.spec||'Custom · Free quote'):row.detail
  header=referenceChip43(row,{canRemove:true,detail})
  if(product)preview=row.ask.split('\n')[0]
 }else if(attachable){
  header=`<button type="button" class="restore43" data-act="toggle34:0">${I.Plus} Include ${esc(attachable.title)}</button>`
 }
 const extras=`<span class="extras43">
  ${fromSaved?`<button type="button" data-act="saved34">${I.ChevronLeft} Back</button>`:saved.size&&!inquiry34.board?`<button type="button" data-act="saved34">${I.Heart} Use saved (${saved.size})</button>`:''}
  <button type="button" data-act="instagram">${instaMark} Old account · ${legacyIG31} ${I.ArrowRight}</button></span>`
 return inquiryContent41(message,'365D4U - Jewelry inquiry',{header,preview,note:extras})
}

// Picking a finish changes the photo under the sheet immediately. When a
// stacked sheet closes, retain that photo without losing the feed filters or
// adding another history entry. Looking through photos alone never picks a SKU.
function previewFinish43(id,finish){
 if(id!=='s8'||!viewer||page.id!==id||!page.panel)return
 const key=finish===1?'photo2':'photo'
 const frame=viewKeys21(id).indexOf(key)
 if(frame<0)return
 viewer.finish43=key
 viewer.frame=frame
 viewer.visited[viewer.index]=key
 renderAngle()
}
function returnToFinish43(state){
 if(!viewer?.finish43||page?.id!=='s8'||!page.panel||state.hash.split('?')[0]!=='#watch/s8')return
 const params=new URLSearchParams(state.hash.split('?')[1])
 if(viewer.finish43==='photo')params.delete('view')
 else params.set('view',viewer.finish43)
 state.hash='#watch/s8'+(params.toString()?'?'+params:'')
 state.visited={...state.visited,[viewer.index]:viewer.finish43}
 state.frame=viewer.frame
 delete viewer.finish43
 history.replaceState(state,'',state.hash)
}
